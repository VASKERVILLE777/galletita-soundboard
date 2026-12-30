// «Descargar audio»: baja el sonido de un enlace (YouTube, TikTok, SoundCloud…) con yt-dlp y lo deja en la biblioteca.
//
// Se guarda la mejor pista de audio que ofrece la página, tal cual viene: convertirla a MP3 solo le quitaría calidad.
// Las herramientas se bajan de sus publicaciones oficiales la primera vez y quedan en la carpeta «descargador» de los
// datos: yt-dlp y deno (YouTube lo exige) siempre; ffmpeg solo si una página entrega el audio dentro de un vídeo.
use crate::library::{ext_of, Library, AUDIO_EXT};
use crate::updater::agent;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

const YTDLP: &str = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/";
const DENO: &str = "https://github.com/denoland/deno/releases/latest/download/";
const FFMPEG: &str = "https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/";
const EXE: &str = std::env::consts::EXE_SUFFIX;
#[cfg(windows)]
const YTDLP_FILE: &str = "yt-dlp.exe";
#[cfg(windows)]
const DENO_FILE: &str = "deno-x86_64-pc-windows-msvc.zip";
#[cfg(windows)]
const FFMPEG_FILE: (&str, &str) = ("ffmpeg-win32-x64.gz", "8883a3dffbd0a16cf4ef95206ea05283f78908dbfb118f73c83f4951dcc06d77");
#[cfg(not(windows))]
const YTDLP_FILE: &str = "yt-dlp_linux";
#[cfg(not(windows))]
const DENO_FILE: &str = "deno-x86_64-unknown-linux-gnu.zip";
#[cfg(not(windows))]
const FFMPEG_FILE: (&str, &str) = ("ffmpeg-linux-x64.gz", "bfe8a8fc511530457b528c48d77b5737527b504a3797a9bc4866aeca69c2dffa");

const CANCELLED: &str = "cancelada";
/// Los sonidos se cargan enteros en memoria para sonar al instante: más largo no es práctico.
const MAX_MINUTES: u32 = 30;
const UPDATE_EVERY: Duration = Duration::from_secs(3 * 86400);

pub struct Downloader {
    dir: PathBuf,
    busy: AtomicBool,
    cancelled: AtomicBool,
    pid: Mutex<Option<u32>>,
}

/// Lo que yt-dlp cuenta de la descarga.
#[derive(Default, Debug, PartialEq)]
struct Report {
    title: String,
    vcodec: String,
    protocol: String,
    /// Cuántos elementos tenía el enlace, si era una lista.
    count: u32,
    file: Option<PathBuf>,
    too_long: bool,
    error: String,
}

type Notify<'a> = &'a (dyn Fn(&str, Option<u32>) + Sync);

/// Comando sin ventana de consola.
fn command(program: impl AsRef<std::ffi::OsStr>) -> Command {
    let mut c = Command::new(program);
    c.stdin(Stdio::null());
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut c, 0x0800_0000); // CREATE_NO_WINDOW
    c
}

fn text(e: impl std::fmt::Display) -> String {
    e.to_string()
}

impl Downloader {
    pub fn new(data: &Path) -> Downloader {
        Downloader { dir: data.join("descargador"), busy: AtomicBool::new(false), cancelled: AtomicBool::new(false), pid: Mutex::new(None) }
    }

    fn tool(&self, name: &str) -> PathBuf {
        self.dir.join(format!("{name}{EXE}"))
    }

    fn alive(&self) -> Result<(), String> {
        if self.cancelled.load(Ordering::SeqCst) { Err(CANCELLED.into()) } else { Ok(()) }
    }

    /// Baja el audio de `url` y lo agrega a la biblioteca. Tarda; `notify` recibe el avance (texto y porcentaje).
    pub fn run(&self, url: &str, library: &Library, notify: Notify) -> Result<Value, String> {
        let url = link(url).ok_or("Pega un enlace completo, de los que empiezan por https://")?;
        if self.busy.swap(true, Ordering::SeqCst) {
            return Err("Ya hay una descarga en marcha.".into());
        }
        self.cancelled.store(false, Ordering::SeqCst);
        let tmp = self.dir.join("tmp");
        let r = self.download(&url, &tmp, library, notify);
        let _ = fs::remove_dir_all(&tmp);
        self.busy.store(false, Ordering::SeqCst);
        match r {
            Err(_) if self.cancelled.load(Ordering::SeqCst) => Ok(json!({ "cancelled": true })),
            r => r,
        }
    }

    /// Detiene la descarga en marcha, con los procesos que haya abierto.
    pub fn cancel(&self) {
        if !self.busy.load(Ordering::SeqCst) {
            return;
        }
        self.cancelled.store(true, Ordering::SeqCst);
        if let Some(pid) = *self.pid.lock().unwrap() {
            let pid = pid.to_string();
            let _ = if cfg!(windows) { command("taskkill").args(["/T", "/F", "/PID", &pid]).output() } else { command("kill").arg(&pid).output() };
        }
    }

    fn download(&self, url: &str, tmp: &Path, library: &Library, notify: Notify) -> Result<Value, String> {
        let _ = fs::remove_dir_all(tmp);
        fs::create_dir_all(tmp).map_err(text)?;
        let mut fresh = self.prepare(notify)?;
        let rep = loop {
            notify("Buscando el audio…", None);
            let rep = self.fetch_audio(url, tmp, notify)?;
            if rep.file.is_some() {
                break rep;
            }
            if rep.too_long {
                return Err(format!("Ese audio dura más de {MAX_MINUTES} minutos o es un directo: es demasiado largo para una soundboard."));
            }
            // Las páginas cambian a menudo: antes de rendirse, se prueba con el yt-dlp más nuevo.
            let known = explain(&rep.error);
            if fresh || known.is_some_and(|(_, last)| last) {
                return Err(known.map_or_else(|| format!("La página no dejó descargar ese audio. Prueba con otro enlace. (Detalle: {})", rep.error), |(t, _)| t.into()));
            }
            fresh = true;
            self.update(notify);
            self.alive()?;
        };
        let file = self.audio_only(rep.file.as_ref().unwrap(), &rep, tmp, notify)?;
        self.alive()?;
        let title: String = rep.title.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(120).collect();
        let sound = library.add_download(if title.is_empty() { "Audio descargado" } else { &title }, &file).ok_or("No se pudo guardar el audio en la biblioteca.")?;
        Ok(json!({ "sound": sound, "count": rep.count }))
    }

    /// Deja listas las herramientas. Devuelve si yt-dlp es el más nuevo.
    fn prepare(&self, notify: Notify) -> Result<bool, String> {
        let fail = |e: String| format!("No se pudo preparar el descargador: {e}");
        let label = "Preparando el descargador (solo la primera vez)…";
        let mark = self.dir.join("actualizado");
        let mut fresh = false;
        if !self.tool("yt-dlp").is_file() {
            let sums = get_text(&format!("{YTDLP}SHA2-256SUMS")).map_err(fail)?;
            let sha = sum_of(&sums, YTDLP_FILE).ok_or_else(|| fail("falta la huella de yt-dlp".into()))?;
            let part = self.fetch(&format!("{YTDLP}{YTDLP_FILE}"), &sha, &|p| notify(label, Some(p * 35 / 100))).map_err(fail)?;
            install(&part, &self.tool("yt-dlp")).map_err(fail)?;
            let _ = fs::write(&mark, b"");
            fresh = true;
        }
        if !self.tool("deno").is_file() {
            let sums = get_text(&format!("{DENO}{DENO_FILE}.sha256sum")).map_err(fail)?;
            let sha = sum_of(&sums, "").ok_or_else(|| fail("falta la huella de deno".into()))?;
            let part = self.fetch(&format!("{DENO}{DENO_FILE}"), &sha, &|p| notify(label, Some(35 + p * 65 / 100))).map_err(fail)?;
            let name = format!("deno{EXE}");
            let out = self.dir.join("deno.nuevo");
            let r = fs::File::open(&part).map_err(text).and_then(|f| {
                let mut z = zip::ZipArchive::new(f).map_err(text)?;
                let mut entry = z.by_name(&name).map_err(text)?;
                std::io::copy(&mut entry, &mut fs::File::create(&out).map_err(text)?).map_err(text)
            });
            let _ = fs::remove_file(&part);
            r.map_err(fail)?;
            install(&out, &self.tool("deno")).map_err(fail)?;
        }
        let old = fs::metadata(&mark).and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_none_or(|d| d > UPDATE_EVERY);
        if !fresh && old {
            self.update(notify);
            fresh = true;
        }
        self.alive()?;
        Ok(fresh)
    }

    // yt-dlp se actualiza solo y comprueba su propia descarga. Si falla, se sigue con el que hay.
    fn update(&self, notify: Notify) {
        notify("Actualizando el descargador…", None);
        let mut c = command(self.tool("yt-dlp"));
        c.args(["--ignore-config", "-U"]);
        if self.output(c).is_ok_and(|(ok, _)| ok) {
            let _ = fs::write(self.dir.join("actualizado"), b"");
        }
    }

    fn ffmpeg(&self, notify: Notify) -> Result<PathBuf, String> {
        let exe = self.tool("ffmpeg");
        if !exe.is_file() {
            let (file, sha) = FFMPEG_FILE;
            let fail = |e: String| format!("No se pudo preparar el descargador: {e}");
            let part = self.fetch(&format!("{FFMPEG}{file}"), sha, &|p| notify("Preparando el extractor de audio (solo la primera vez)…", Some(p))).map_err(fail)?;
            let out = self.dir.join("ffmpeg.nuevo");
            let r = fs::File::open(&part).and_then(|f| std::io::copy(&mut flate2::read::GzDecoder::new(f), &mut fs::File::create(&out)?));
            let _ = fs::remove_file(&part);
            r.map_err(text).map_err(fail)?;
            install(&out, &exe).map_err(fail)?;
        }
        Ok(exe)
    }

    /// Baja un archivo y lo comprueba contra su huella publicada.
    fn fetch(&self, url: &str, sha: &str, progress: &dyn Fn(u32)) -> Result<PathBuf, String> {
        let res = agent(Some(Duration::from_secs(30 * 60))).get(url).header("User-Agent", "GALLETITA").call().map_err(text)?;
        if res.status().as_u16() != 200 {
            return Err(format!("GitHub respondió {}", res.status().as_u16()));
        }
        let total = res.body().content_length().unwrap_or(0).max(1);
        let part = self.dir.join("herramienta.part");
        let mut from = res.into_body().into_reader();
        let mut to = fs::File::create(&part).map_err(text)?;
        let (mut hash, mut got, mut last, mut buf) = (Sha256::new(), 0u64, u32::MAX, vec![0u8; 1 << 16]);
        loop {
            self.alive()?;
            let n = from.read(&mut buf).map_err(text)?;
            if n == 0 {
                break;
            }
            hash.update(&buf[..n]);
            to.write_all(&buf[..n]).map_err(text)?;
            got += n as u64;
            let pct = (got * 100 / total).min(100) as u32;
            if pct != last {
                last = pct;
                progress(pct);
            }
        }
        drop(to);
        let hex: String = hash.finalize().iter().map(|b| format!("{b:02x}")).collect();
        if hex != sha {
            let _ = fs::remove_file(&part);
            return Err("la descarga llegó incompleta o dañada".into());
        }
        Ok(part)
    }

    fn fetch_audio(&self, url: &str, tmp: &Path, notify: Notify) -> Result<Report, String> {
        let mut c = command(self.tool("yt-dlp"));
        c.args(["--ignore-config", "--encoding", "utf-8", "--color", "never", "--newline", "--progress", "--no-quiet", "--no-mtime", "--no-part", "--fixup", "never"])
            .args(["--retries", "5", "--socket-timeout", "20", "-N", "4", "--no-playlist", "-I", "1"])
            .args(["--match-filters", &format!("!is_live & duration<=?{}", MAX_MINUTES * 60)])
            .args(["-f", "ba/b", "-o", "audio.%(ext)s", "-P"])
            .arg(tmp)
            .args(["--print", "before_dl:@T|%(vcodec)s|%(protocol)s|%(playlist_count)s|%(title)s", "--print", "after_move:@F|%(filepath)s"])
            .args(["--progress-template", "download:@P|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s"])
            .arg("--js-runtimes")
            .arg(format!("deno:{}", self.tool("deno").display()));
        if self.tool("ffmpeg").is_file() {
            c.arg("--ffmpeg-location").arg(&self.dir);
        }
        c.args(["--", url]).stdout(Stdio::piped()).stderr(Stdio::piped());
        let rep = Mutex::new(Report::default());
        let last = Mutex::new(None);
        let read = |from: &mut dyn Read| {
            let (mut r, mut buf) = (BufReader::new(from), vec![]);
            while r.read_until(b'\n', &mut buf).is_ok_and(|n| n > 0) {
                let pct = parse(&mut rep.lock().unwrap(), String::from_utf8_lossy(&buf).trim_end());
                buf.clear();
                if pct.is_some() && std::mem::replace(&mut *last.lock().unwrap(), pct) != pct {
                    notify("Descargando el audio…", pct);
                }
            }
        };
        let mut child = self.spawn(c)?;
        let (mut out, mut err) = (child.stdout.take().unwrap(), child.stderr.take().unwrap());
        std::thread::scope(|s| {
            s.spawn(|| read(&mut err));
            read(&mut out);
        });
        self.wait(&mut child)?;
        self.alive()?;
        let mut rep = rep.into_inner().unwrap();
        // Solo cuenta lo que quedó en la carpeta temporal.
        rep.file = rep.file.filter(|f| f.parent() == Some(tmp) && f.is_file());
        Ok(rep)
    }

    /// Si la página dio un vídeo (o trozos de emisión), saca la pista de audio sin volver a comprimirla.
    fn audio_only(&self, file: &Path, rep: &Report, tmp: &Path, notify: Notify) -> Result<PathBuf, String> {
        let ext = ext_of(&file.to_string_lossy());
        if is_plain_audio(&ext, rep) {
            return Ok(file.into());
        }
        let ffmpeg = self.ffmpeg(notify)?;
        self.alive()?;
        notify("Sacando el audio…", None);
        let mut why = String::new();
        let first = if matches!(ext.as_str(), "webm" | "mkv") { ("copy", "webm", "sonido.webm") } else { ("copy", "mp4", "sonido.m4a") };
        // Si ese audio no cabe en su contenedor, se pasa a FLAC, que tampoco pierde calidad.
        for (codec, format, name) in [first, ("flac", "flac", "sonido.flac")] {
            let out = tmp.join(name);
            let mut c = command(&ffmpeg);
            c.args(["-v", "error", "-y", "-nostdin", "-i"]).arg(file).args(["-map", "0:a:0", "-vn", "-c:a", codec, "-f", format]).arg(&out);
            let (ok, log) = self.output(c)?;
            self.alive()?;
            if ok && fs::metadata(&out).is_ok_and(|m| m.len() > 0) {
                return Ok(out);
            }
            why = log;
        }
        Err(if why.contains("matches no streams") { "Ese vídeo no tiene sonido.".into() } else { "No se encontró un audio que se pueda guardar en ese enlace.".into() })
    }

    // Cada proceso queda anotado para poder cancelarlo.
    fn spawn(&self, mut c: Command) -> Result<std::process::Child, String> {
        let mut pid = self.pid.lock().unwrap();
        self.alive()?;
        let child = c.spawn().map_err(|e| format!("No se pudo abrir el descargador: {e}"))?;
        *pid = Some(child.id());
        Ok(child)
    }

    fn wait(&self, child: &mut std::process::Child) -> Result<bool, String> {
        let r = child.wait();
        *self.pid.lock().unwrap() = None;
        r.map(|s| s.success()).map_err(text)
    }

    fn output(&self, mut c: Command) -> Result<(bool, String), String> {
        c.stdout(Stdio::null()).stderr(Stdio::piped());
        let mut child = self.spawn(c)?;
        let mut log = vec![];
        let _ = child.stderr.take().unwrap().read_to_end(&mut log);
        Ok((self.wait(&mut child)?, String::from_utf8_lossy(&log).into_owned()))
    }
}

/// El primer enlace http(s) del texto pegado.
fn link(s: &str) -> Option<String> {
    let start = |w: &str| ["https://", "http://"].iter().any(|p| w.len() > p.len() && w.get(..p.len()).is_some_and(|h| h.eq_ignore_ascii_case(p)));
    s.split_whitespace().find(|w| start(w)).map(String::from)
}

fn is_plain_audio(ext: &str, rep: &Report) -> bool {
    AUDIO_EXT.contains(&ext) && !rep.protocol.starts_with("m3u8") && (ext != "webm" || rep.vcodec == "none")
}

/// Lee una línea de yt-dlp. Devuelve el porcentaje si es de avance.
fn parse(rep: &mut Report, line: &str) -> Option<u32> {
    if let Some(r) = line.strip_prefix("@P|") {
        let n: Vec<Option<f64>> = r.split('|').map(|x| x.trim().parse().ok()).collect();
        let total = n.get(1).copied().flatten().or(n.get(2).copied().flatten()).filter(|t| *t > 0.0)?;
        return Some((n[0]? / total * 100.0).clamp(0.0, 100.0) as u32);
    }
    if let Some(r) = line.strip_prefix("@T|") {
        let mut it = r.splitn(4, '|');
        let mut next = || it.next().unwrap_or("").to_string();
        (rep.vcodec, rep.protocol, rep.count, rep.title) = (next(), next(), next().parse().unwrap_or(1), next());
    } else if let Some(r) = line.strip_prefix("@F|") {
        rep.file = Some(r.into());
    } else if let Some(r) = line.strip_prefix("ERROR:") {
        rep.error = r.trim().into();
    } else if line.contains("does not pass filter") {
        rep.too_long = true;
    }
    None
}

/// Los errores más comunes, en cristiano. El segundo valor dice si no sirve de nada volver a intentarlo.
fn explain(error: &str) -> Option<(&'static str, bool)> {
    let e = error.to_lowercase();
    let has = |xs: &[&str]| xs.iter().any(|x| e.contains(x));
    Some(if e.is_empty() {
        ("No se encontró ningún audio en ese enlace.", false)
    } else if has(&["drm"]) {
        ("Ese audio tiene protección anticopia (DRM) y no se puede descargar. Pasa, por ejemplo, con Spotify.", true)
    } else if has(&["unsupported url", "no video formats", "no video could be found"]) {
        ("No se encontró ningún audio en ese enlace. Prueba con el enlace directo del vídeo o la canción.", false)
    } else if has(&["getaddrinfo", "timed out", "unable to connect", "failed to resolve", "connection refused"]) {
        ("No se pudo conectar con la página. Revisa tu internet e inténtalo otra vez.", true)
    } else if has(&["not available in your country", "geo restrict", "geo-restrict"]) {
        ("Ese audio está bloqueado en tu país.", true)
    } else if has(&["confirm you", "not a bot"]) {
        ("La página pidió comprobar que no eres un robot. Inténtalo de nuevo en unos minutos.", false)
    } else if has(&["available to everyone", "certain audiences", "restricted video", "age-restricted", "confirm your age"]) {
        ("Esa publicación está restringida: la página solo la muestra a quien inició sesión (suele ser por edad o porque la cuenta lo decidió así). GALLETITA solo descarga lo que se ve sin iniciar sesión.", true)
    } else if has(&["sign in", "log in", "login", "cookies", "private", "registered users", "authentication"]) {
        ("Esa página pide iniciar sesión, así que GALLETITA no puede descargar el audio.", false)
    } else if has(&["video unavailable", "has been removed", "404"]) {
        ("Ese enlace no existe o fue eliminado.", false)
    } else if has(&["no space left"]) {
        ("No queda espacio en el disco.", true)
    } else if has(&["403", "429"]) {
        ("La página rechazó la descarga. Inténtalo de nuevo en unos minutos.", false)
    } else {
        return None;
    })
}

fn get_text(url: &str) -> Result<String, String> {
    let mut res = agent(Some(Duration::from_secs(30))).get(url).header("User-Agent", "GALLETITA").call().map_err(text)?;
    if res.status().as_u16() != 200 {
        return Err(format!("GitHub respondió {}", res.status().as_u16()));
    }
    res.body_mut().read_to_string().map_err(text)
}

/// La huella SHA-256 de `file` en una lista de huellas (con `file` vacío, la primera que aparezca).
fn sum_of(sums: &str, file: &str) -> Option<String> {
    sums.lines()
        .filter(|l| file.is_empty() || l.split_whitespace().last().is_some_and(|w| w.trim_start_matches('*') == file))
        .flat_map(str::split_whitespace)
        .find(|w| w.len() == 64 && w.bytes().all(|b| b.is_ascii_hexdigit()))
        .map(str::to_lowercase)
}

fn install(from: &Path, to: &Path) -> Result<(), String> {
    #[cfg(unix)]
    fs::set_permissions(from, std::os::unix::fs::PermissionsExt::from_mode(0o755)).map_err(text)?;
    fs::rename(from, to).map_err(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encuentra_el_enlace() {
        assert_eq!(link(" mira https://youtu.be/abc?x=1 jaja").as_deref(), Some("https://youtu.be/abc?x=1"));
        assert_eq!(link("HTTPS://a.com").as_deref(), Some("HTTPS://a.com"));
        for bad in ["", "hola", "--exec calc", "file:///c:/x", "https://", "ñandú"] {
            assert_eq!(link(bad), None, "{bad}");
        }
    }

    #[test]
    fn entiende_a_yt_dlp() {
        let mut r = Report::default();
        assert_eq!(parse(&mut r, "@T|none|https|NA|Uno | dos ñ"), None);
        assert_eq!((r.vcodec.as_str(), r.count, r.title.as_str()), ("none", 1, "Uno | dos ñ"));
        assert_eq!(parse(&mut r, "@P|50|NA|200.0"), Some(25));
        assert_eq!(parse(&mut r, "@P|50|NA|NA"), None);
        assert!(is_plain_audio("webm", &r) && !is_plain_audio("mp4", &r));
        parse(&mut r, "@T|vp9|https|3|x");
        assert!(!is_plain_audio("webm", &r) && is_plain_audio("mp3", &r));
        assert_eq!(r.count, 3);
        parse(&mut r, "[download] x does not pass filter (!is_live), skipping ..");
        assert!(r.too_long);
    }

    #[test]
    fn explica_los_errores() {
        let (t, last) = explain("[Instagram] X: This content isn't available to everyone: It can't be seen by certain audiences.").unwrap();
        assert!(t.contains("restringida") && last);
        assert!(explain("[Instagram] X: empty media response. use --cookies").unwrap().0.contains("iniciar sesión"));
        assert!(explain("algo raro").is_none());
    }

    #[test]
    fn lee_las_huellas() {
        let (a, b) = ("a".repeat(64), "B".repeat(64));
        let sums = format!("{a}  yt-dlp\n{b}  yt-dlp.exe\n");
        assert_eq!(sum_of(&sums, "yt-dlp.exe"), Some("b".repeat(64)));
        assert_eq!(sum_of(&sums, "otro"), None);
        assert_eq!(sum_of(&format!("Algorithm : SHA256\nHash : {b}\nPath : C:\\x.zip"), ""), Some("b".repeat(64)));
    }
}
