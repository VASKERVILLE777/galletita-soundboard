// Une todo: recibe lo que pide la interfaz (ui/puente.js) y sirve sus archivos.
use crate::chat::Chat;
use crate::download::Downloader;
use crate::library::{Library, AUDIO_EXT, IMAGE_EXT};
use crate::phonebox::PhoneBox;
use crate::recording::Recorder;
use crate::updater::{self, Update};
use include_dir::{include_dir, Dir};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

static UI: Dir = include_dir!("$CARGO_MANIFEST_DIR/ui");

/// Lo que hace la ventana de Windows (win.rs).
pub trait Host: Send + Sync {
    fn emit(&self, channel: &str, data: &Value);
    /// Registra los atajos globales (y suelta los anteriores). Devuelve los que Windows aceptó.
    fn set_hotkeys(&self, list: Vec<String>) -> Vec<String>;
    fn pick_files(&self, title: &str, kind: &str, exts: &[&str], many: bool) -> Vec<PathBuf>;
    fn open_page(&self, id: u64, url: &str);
    fn close_page(&self, id: u64);
    fn open_url(&self, url: &str);
    fn focus(&self);
    /// Pinta la barra de título (fondo y texto, «#rrggbb»). Devuelve si Windows lo aceptó.
    fn title_bar(&self, back: &str, ink: &str) -> bool;
    /// Cierra GALLETITA; si se indica un exe, lo abre al salir.
    fn quit(&self, relaunch: Option<PathBuf>);
}

pub struct Response {
    pub status: u16,
    pub mime: &'static str,
    pub body: Vec<u8>,
}

impl Response {
    fn json(v: &Value) -> Response {
        Response { status: 200, mime: "application/json", body: v.to_string().into_bytes() }
    }
    fn error(status: u16, text: &str) -> Response {
        Response { status, mime: "text/plain; charset=utf-8", body: text.as_bytes().to_vec() }
    }
}

struct Hotkeys {
    list: Vec<String>,
    global: bool,
    suspended: bool,
}

pub struct App {
    pub library: Arc<Library>,
    pub host: Arc<dyn Host>,
    pub chat: Chat,
    pub phonebox: PhoneBox,
    data: PathBuf,
    exe: PathBuf,
    hotkeys: Mutex<Hotkeys>,
    recorder: Mutex<Option<Recorder>>,
    downloader: Downloader,
    update: Mutex<Option<Update>>,
    updating: AtomicBool,
    /// Prueba automática: ruta de un sonido y dónde dejar el resultado.
    pub test: bool,
}

pub fn unescape(s: &str) -> String {
    let b = s.as_bytes();
    let (mut out, mut i) = (Vec::with_capacity(b.len()), 0);
    while i < b.len() {
        let hex = (b[i] == b'%').then(|| b.get(i + 1..i + 3)).flatten().and_then(|h| std::str::from_utf8(h).ok()).and_then(|h| u8::from_str_radix(h, 16).ok());
        out.push(hex.unwrap_or(b[i]));
        i += if hex.is_some() { 3 } else { 1 };
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn mime(name: &str) -> &'static str {
    match crate::library::ext_of(name).as_str() {
        "html" => "text/html; charset=utf-8",
        "js" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "woff2" => "font/woff2",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" | "oga" | "opus" => "audio/ogg",
        "flac" => "audio/flac",
        "m4a" => "audio/mp4",
        "aac" => "audio/aac",
        "webm" => "audio/webm",
        _ => "application/octet-stream",
    }
}

fn strings(v: &Value) -> Vec<String> {
    v.as_array().into_iter().flatten().filter_map(|s| s.as_str().map(String::from)).collect()
}

impl App {
    pub fn new(host: Arc<dyn Host>, library: Library, data: &Path, exe: &Path, test: bool) -> Arc<App> {
        let library = Arc::new(library);
        Arc::new(App {
            phonebox: PhoneBox::new(library.clone(), exe.into()),
            chat: Chat::new(host.clone()),
            library,
            host,
            data: data.into(),
            exe: exe.into(),
            hotkeys: Mutex::new(Hotkeys { list: vec![], global: true, suspended: false }),
            recorder: Mutex::new(None),
            downloader: Downloader::new(data),
            update: Mutex::new(None),
            updating: AtomicBool::new(false),
            test,
        })
    }

    /// Atiende una petición de la interfaz. Puede tardar: nunca se llama desde el hilo de la ventana.
    pub fn handle(self: &Arc<Self>, method: &str, path: &str, query: &str, body: &[u8]) -> Response {
        if let Some(cmd) = path.strip_prefix("/api/") {
            if method != "POST" {
                return Response::error(405, "no");
            }
            return match self.command(cmd, &unescape(query), body) {
                Ok(v) => Response::json(&v),
                Err(e) => Response::error(500, &e),
            };
        }
        if let Some(name) = path.strip_prefix("/library/") {
            let name = unescape(name);
            return match self.library.file(&name).and_then(|p| std::fs::read(p).ok()) {
                Some(body) => Response { status: 200, mime: mime(&name), body },
                None => Response::error(404, "No encontrado"),
            };
        }
        let file = if path == "/" { "index.html" } else { path.trim_start_matches('/') };
        match UI.get_file(file) {
            Some(f) => Response { status: 200, mime: mime(file), body: f.contents().to_vec() },
            None => Response::error(404, "No encontrado"),
        }
    }

    fn command(self: &Arc<Self>, cmd: &str, query: &str, body: &[u8]) -> Result<Value, String> {
        // Los archivos llegan tal cual en el cuerpo, con su nombre en la dirección.
        match cmd {
            "sounds.upload" => return Ok(self.library.add_upload(query, body).unwrap_or(Value::Null)),
            "image.upload" => return Ok(json!(self.library.store(query, body, IMAGE_EXT))),
            _ => {}
        }
        let arg: Value = if body.is_empty() { Value::Null } else { serde_json::from_slice(body).map_err(|e| e.to_string())? };
        Ok(match cmd {
            "app.version" => json!(crate::VERSION),
            "window.look" => {
                self.phonebox.look(&arg["tema"], &arg["animado"]);
                json!(self.host.title_bar(arg["fondo"].as_str().unwrap_or(""), arg["texto"].as_str().unwrap_or("")))
            }
            "app.quit" => {
                self.close();
                self.host.quit(None);
                Value::Null
            }
            "library.load" => self.library.read(),
            "library.save" => {
                self.library.write(&arg).map_err(|e| e.to_string())?;
                self.phonebox.schedule(Duration::from_secs(2));
                json!(true)
            }
            "library.stat" => self.library.stat(&strings(&arg)),
            "library.delete" => {
                self.library.delete(&strings(&arg));
                json!(true)
            }
            "sounds.pick" => self.library.add_paths(&self.host.pick_files("Agregar sonidos", "Audio", AUDIO_EXT, true)),
            "image.pick" => {
                let files = self.host.pick_files("Elegir imagen para el sonido", "Imágenes", IMAGE_EXT, false);
                json!(files.first().and_then(|p| self.library.copy_in(p, IMAGE_EXT)))
            }
            "hotkeys.set" => {
                let mut h = self.hotkeys.lock().unwrap();
                h.list = strings(&arg["list"]);
                h.global = arg["global"] != false;
                self.register(&h)
            }
            "hotkeys.suspend" => {
                let mut h = self.hotkeys.lock().unwrap();
                h.suspended = arg == true;
                self.register(&h)
            }
            "remote.volume" => {
                self.phonebox.volume(arg.as_f64().unwrap_or(0.0));
                Value::Null
            }
            "remote.playing" => {
                self.phonebox.playing(&self.library, &arg);
                Value::Null
            }
            "recording.start" => {
                let mut rec = self.recorder.lock().unwrap();
                if rec.is_none() {
                    let host = self.host.clone();
                    *rec = Some(Recorder::start(move || host.emit("recording:ended", &Value::Null))?);
                }
                json!(true)
            }
            "recording.stop" => {
                let rec = self.recorder.lock().unwrap().take().ok_or("no se estaba grabando")?;
                match rec.finish()? {
                    None => json!({ "silent": true }),
                    Some(flac) => self.library.add_recording(arg.as_str().unwrap_or("Grabación"), &flac).ok_or("no se pudo escribir el archivo")?,
                }
            }
            "download.run" => self.downloader.run(arg.as_str().unwrap_or(""), &self.library, &|text, pct| {
                self.host.emit("download:state", &json!({ "text": text, "pct": pct }));
            })?,
            "download.cancel" => {
                self.downloader.cancel();
                Value::Null
            }
            "chat.set" => {
                self.chat.configure(&arg);
                json!(true)
            }
            "update.check" => self.check_update().unwrap_or_else(|e| json!({ "error": e })),
            "update.install" => match self.install_update() {
                Ok(()) => json!({ "ok": true }),
                Err(e) => json!({ "ok": false, "error": e }),
            },
            "update.page" => {
                self.host.open_url(updater::RELEASES_URL);
                Value::Null
            }
            "test.result" if self.test => {
                std::fs::write(self.data.join("resultado.json"), serde_json::to_vec_pretty(&arg).unwrap()).map_err(|e| e.to_string())?;
                self.close();
                self.host.quit(None);
                Value::Null
            }
            _ => return Err(format!("orden desconocida: {cmd}")),
        })
    }

    fn register(&self, h: &Hotkeys) -> Value {
        json!(self.host.set_hotkeys(if h.suspended || !h.global { vec![] } else { h.list.clone() }))
    }

    fn check_update(&self) -> Result<Value, String> {
        if !self.updating.load(Ordering::Relaxed) {
            let found = updater::check(crate::VERSION)?;
            *self.update.lock().unwrap() = found;
        }
        let version = self.update.lock().unwrap().as_ref().map(|u| u.version.clone());
        self.host.emit("update:state", &json!({ "type": "found", "version": version }));
        Ok(json!({ "version": version }))
    }

    fn install_update(&self) -> Result<(), String> {
        let up = self.update.lock().unwrap().clone().ok_or("no hay ninguna versión nueva")?;
        if self.updating.swap(true, Ordering::Relaxed) {
            return Err("ya se está descargando".into());
        }
        let r = updater::download(&up, &self.data.join("actualizacion"), |pct| self.host.emit("update:state", &json!({ "type": "progress", "pct": pct })))
            .and_then(|new| updater::swap(&new, &self.exe));
        if r.is_ok() {
            self.close();
            self.host.quit(Some(self.exe.clone()));
        } else {
            self.updating.store(false, Ordering::Relaxed);
        }
        r
    }

    /// Se busca al abrir y cada 3 horas; solo se descarga cuando el usuario dice «Actualizar ahora».
    pub fn start_background(self: &Arc<Self>) {
        updater::clean(&self.exe);
        crate::remote::start(self.clone());
        let app = self.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(5));
            loop {
                let _ = app.check_update(); // sin internet: se intenta la próxima vez
                std::thread::sleep(Duration::from_secs(3 * 3600));
            }
        });
    }

    pub fn close(&self) {
        self.chat.stop_all();
        self.downloader.cancel();
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn decodifica_direcciones() {
        assert_eq!(super::unescape("Risa%20%C3%B1.mp3"), "Risa ñ.mp3");
        assert_eq!(super::unescape("100%"), "100%");
        assert_eq!(super::unescape("%zz%4"), "%zz%4");
    }
}
