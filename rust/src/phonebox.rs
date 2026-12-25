// GALLETITA ↔ PhoneBox: mantiene al día una página «GALLETITA» en PhoneBox con las soundboards y los sonidos.
//
// Al tocar un sonido, la página llama a phonebox.run('gtt', n); PhoneBox ejecuta phonebox-tap.js con wscript y
// GALLETITA recibe /num?n (ver remote.rs). Solo se tocan la tecla y la página con id «gtt…».
use crate::library::{mtime_ms, Library};
use base64::Engine;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const KEY_ID: &str = "gtt";
const PAGE_ID: &str = "gtt-galletita";
const PAGE: &str = include_str!("phonebox.html");
// La página del teléfono usa los mismos archivos que la ventana: si el diseño cambia, cambian los dos.
const CSS: &str = include_str!("../ui/estilos.css");
const BACKGROUND: &str = include_str!("../ui/fondo.js");
const FONT: &[u8] = include_bytes!("../ui/gabarito.woff2");
const COOKIE: &[u8] = include_bytes!("../ui/galleta.png");
// La ciudad de fondo de cada estilo, quieta: llena los bordes de la pantalla donde PhoneBox no deja poner la página.
// Se generan con city() de ui/fondo.js a 820 × 360.
const PICTURES: [(&str, &[u8]); 6] = [
    ("lluvia", include_bytes!("../assets/phonebox/lluvia.jpg")),
    ("frosted", include_bytes!("../assets/phonebox/frosted.jpg")),
    ("dark", include_bytes!("../assets/phonebox/dark.jpg")),
    ("liquid", include_bytes!("../assets/phonebox/liquid.jpg")),
    ("clear", include_bytes!("../assets/phonebox/clear.jpg")),
    ("neumorfico", include_bytes!("../assets/phonebox/neumorfico.jpg")),
];

pub struct PhoneBox {
    /// Solo se habla con PhoneBox cuando esta GALLETITA es la que atiende el control local.
    pub active: AtomicBool,
    tx: Mutex<Sender<Duration>>,
}

impl PhoneBox {
    pub fn new(library: Arc<Library>, exe: PathBuf) -> PhoneBox {
        let (tx, rx) = channel::<Duration>();
        std::thread::spawn(move || {
            let mut due: Option<Instant> = None;
            loop {
                let wait = due.map_or(Duration::from_secs(3600), |d| d.saturating_duration_since(Instant::now()));
                match rx.recv_timeout(wait) {
                    Ok(d) => due = Some(Instant::now() + d),
                    Err(RecvTimeoutError::Disconnected) => return,
                    Err(RecvTimeoutError::Timeout) if due.is_some() => {
                        // Si PhoneBox no está abierto, se intenta otra vez en un minuto.
                        due = sync(&library, &exe).err().map(|_| Instant::now() + Duration::from_secs(60));
                    }
                    Err(_) => {}
                }
            }
        });
        PhoneBox { active: AtomicBool::new(false), tx: Mutex::new(tx) }
    }

    pub fn schedule(&self, delay: Duration) {
        if self.active.load(Ordering::Relaxed) {
            let _ = self.tx.lock().unwrap().send(delay);
        }
    }

    fn push(&self, name: &'static str, body: Value) {
        if self.active.load(Ordering::Relaxed) {
            std::thread::spawn(move || request("POST", &format!("/api/push/{name}"), Some(&body), None));
        }
    }

    /// Qué suena, desde qué segundo y cuánto dura (línea naranja en el teléfono).
    pub fn playing(&self, library: &Library, p: &Value) {
        let n = p["id"].as_str().and_then(|id| num_map(&library.read()["boards"]).iter().position(|x| x == id)).map_or(0, |i| i + 1);
        let at = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64);
        self.push("galletita", if n > 0 {
            json!({ "n": n, "pos": p["pos"].as_f64().unwrap_or(0.0), "dur": p["duration"].as_f64().unwrap_or(0.0), "at": at })
        } else {
            json!({ "n": 0, "at": at })
        });
    }

    /// Estilo de vidrio y si el fondo se mueve: el teléfono cambia al momento.
    pub fn look(&self, theme: &Value, moving: &Value) {
        self.push("galletita-tema", look(theme, moving));
        if self.active.load(Ordering::Relaxed) {
            let theme = theme.clone();
            std::thread::spawn(move || picture(&theme));
        }
    }

    pub fn volume(&self, v: f64) {
        self.push("galletita-vol", json!({ "v": v.round() }));
    }
}

fn look(theme: &Value, moving: &Value) -> Value {
    json!({ "tema": theme.as_str().unwrap_or("lluvia"), "animado": moving != &json!(false) })
}

fn port() -> u16 {
    std::env::var_os("APPDATA")
        .and_then(|a| std::fs::read_to_string(Path::new(&a).join("PhoneBox").join("running-port")).ok())
        .and_then(|s| s.trim().parse().ok())
        .unwrap_or(8765)
}

fn request(method: &str, path: &str, body: Option<&Value>, version: Option<&str>) -> Result<(Value, Option<String>), String> {
    let (bytes, ver) = call(method, path, body.map(|b| b.to_string().into_bytes()), "application/json", version)?;
    Ok((serde_json::from_slice(&bytes).unwrap_or(Value::Null), ver))
}

/// Pone detrás de la página la ciudad del estilo elegido, si no está ya.
fn picture(theme: &Value) -> Result<(), String> {
    let jpg = PICTURES.iter().find(|p| theme == p.0).unwrap_or(&PICTURES[0]).1;
    if call("GET", &format!("/api/wallpaper?page={PAGE_ID}"), None, "", None).is_ok_and(|(now, _)| now == jpg) {
        return Ok(());
    }
    call("POST", &format!("/api/settings/wallpaper?page={PAGE_ID}"), Some(jpg.to_vec()), "image/jpeg", None).map(|_| ())
}

fn call(method: &str, path: &str, body: Option<Vec<u8>>, kind: &str, version: Option<&str>) -> Result<(Vec<u8>, Option<String>), String> {
    let agent: ureq::Agent = ureq::Agent::config_builder().http_status_as_error(false).proxy(None).timeout_global(Some(Duration::from_secs(5))).build().into();
    let url = format!("http://127.0.0.1:{}{path}", port());
    let mut req = ureq::http::Request::builder().method(method).uri(&url).header("Content-Type", kind);
    if let Some(v) = version {
        req = req.header("X-Config-Version", v);
    }
    let mut res = match body {
        Some(b) => agent.run(req.body(b).map_err(|e| e.to_string())?),
        None => agent.run(req.body(()).map_err(|e| e.to_string())?),
    }.map_err(|e| e.to_string())?;
    let status = res.status().as_u16();
    if !(200..300).contains(&status) {
        return Err(format!("PhoneBox respondió {status}"));
    }
    let ver = res.headers().get("x-config-version").and_then(|v| v.to_str().ok()).map(String::from);
    let bytes = res.body_mut().with_config().limit(200 << 20).read_to_vec().map_err(|e| e.to_string())?;
    Ok((bytes, ver))
}

/// Sonidos en el orden de la biblioteca: posición + 1 = número que manda el teléfono.
pub fn num_map(boards: &Value) -> Vec<String> {
    let all = |v: &Value| v.as_array().cloned().unwrap_or_default();
    all(boards).iter().flat_map(|b| all(&b["sounds"])).map(|s| s["id"].as_str().unwrap_or("").to_string()).collect()
}

// Miniatura de la imagen de un sonido: el teléfono la ve sin pedir nada al PC.
fn thumb(lib: &Library, file: &Value) -> String {
    let make = || -> Option<String> {
        let img = image::ImageReader::open(lib.file(file.as_str()?)?).ok()?.with_guessed_format().ok()?.decode().ok()?;
        let small = img.resize_to_fill(96, 96, image::imageops::FilterType::Triangle).to_rgb8();
        let mut jpg = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpg, 70).encode_image(&small).ok()?;
        Some(format!("data:image/jpeg;base64,{}", base64::engine::general_purpose::STANDARD.encode(jpg)))
    };
    make().unwrap_or_default()
}

fn data_url(mime: &str, bytes: &[u8]) -> String {
    format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes))
}

/// La página sin los sonidos: colores, fondo, letra y galletita de la app.
fn design() -> &'static str {
    static PAGE_WITH_DESIGN: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    PAGE_WITH_DESIGN.get_or_init(|| {
        let colors = CSS.split("/* ---------- Estilos ---------- */").nth(1).and_then(|s| s.split("/* ---------- Base").next()).unwrap_or("");
        let mut png = std::io::Cursor::new(Vec::new());
        if let Ok(img) = image::load_from_memory(COOKIE) {
            let _ = img.resize(112, 112, image::imageops::FilterType::Lanczos3).write_to(&mut png, image::ImageFormat::Png);
        }
        PAGE.replacen("@@COLORES@@", colors, 1)
            .replacen("@@LETRA@@", &data_url("font/woff2", FONT), 1)
            .replacen("@@GALLETA@@", &data_url("image/png", png.get_ref()), 1)
            .replacen("@@FONDO@@", &BACKGROUND.replace("export ", ""), 1)
    })
}

fn page_html(lib: &Library, data: &Value) -> String {
    // El mismo orden que tiene GALLETITA en el PC (vista de lista por nombre o fecha; si no, el orden propio).
    let ls = &data["settings"]["listSort"];
    let sort = if data["settings"]["viewSize"] == "list" && (ls["by"] == "name" || ls["by"] == "date") {
        json!({ "by": ls["by"], "dir": if ls["dir"] == "desc" { "desc" } else { "asc" } })
    } else {
        Value::Null
    };
    let mut n = 0;
    let boards: Vec<Value> = data["boards"].as_array().into_iter().flatten().map(|b| {
        let sounds: Vec<Value> = b["sounds"].as_array().into_iter().flatten().map(|s| {
            n += 1;
            let name = s["name"].as_str().map(str::trim).filter(|s| !s.is_empty()).unwrap_or("Sonido");
            let t = s["audio"].as_str().and_then(|a| std::fs::metadata(lib.file(a)?).ok()).map_or(0, |m| mtime_ms(&m));
            json!({ "n": n, "name": name, "img": thumb(lib, &s["image"]), "t": t })
        }).collect();
        json!({ "name": b["name"], "color": b["color"], "sounds": sounds })
    }).collect();
    design().replacen("@@ORDEN@@", &sort.to_string(), 1).replacen("@@DATOS@@", &Value::from(boards).to_string().replace('<', "\\u003c"), 1)
}

// Lo ejecuta PhoneBox para tocar un sonido sin abrir ninguna ventana (wscript no tiene consola).
fn tap_script(exe: &Path) -> Result<PathBuf, String> {
    let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).ok_or("sin carpeta de usuario")?;
    let file = Path::new(&home).join(".galletita").join("phonebox-tap.js");
    let exe = json!(exe.to_string_lossy()).to_string();
    let src = format!(
        "// GALLETITA: lo usa PhoneBox para tocar un sonido sin abrir ninguna ventana (wscript no tiene consola).\r\n\
         var a = WScript.Arguments, n = a.length ? a(a.length - 1) : '';\r\n\
         try {{ var x = new ActiveXObject('MSXML2.ServerXMLHTTP'); x.setTimeouts(1000, 1000, 2000, 2000); \
         x.open('GET', 'http://127.0.0.1:{}/' + (n == '-1' ? 'focus' : +n <= -1000 ? 'vol?' + (-n - 1000) : 'num?' + n), false); x.send(); }} catch (e) {{\r\n  \
         if (n == '-1' && {exe}) new ActiveXObject('WScript.Shell').Run('\"' + {exe} + '\"', 1, false);\r\n}}\r\n",
        crate::remote::PORT
    );
    if std::fs::read_to_string(&file).ok().as_deref() != Some(&src) {
        std::fs::create_dir_all(file.parent().unwrap()).map_err(|e| e.to_string())?;
        std::fs::write(&file, src).map_err(|e| e.to_string())?;
    }
    Ok(file)
}

/// Si `now` ya tiene todo lo de `want` (PhoneBox agrega campos suyos a los objetos).
fn has(now: &Value, want: &Value) -> bool {
    match (now, want) {
        (Value::Object(n), Value::Object(w)) => w.iter().all(|(k, v)| n.get(k).is_some_and(|x| has(x, v))),
        (Value::Number(a), Value::Number(b)) => a.as_f64() == b.as_f64(),
        _ => now == want,
    }
}

/// Mete la tecla y la página en la configuración de PhoneBox. Devuelve false si ya estaba igual.
fn merge(cfg: &mut Value, key: Value, page: Value) -> bool {
    let before = cfg.clone();
    // Se respeta lo que se cambie a mano en PhoneBox (icono, color, nombre, si la página se muestra).
    for (list, id, item, keep) in [("shortcuts", KEY_ID, key, &["icon", "color", "label"][..]), ("pages", PAGE_ID, page, &["icon", "title", "enabled"][..])] {
        let mut out = cfg[list].as_array().cloned().unwrap_or_default();
        out.retain(|x| x["id"] == id || !x["id"].as_str().is_some_and(|i| i == KEY_ID || i.starts_with("gtt-")));
        match out.iter_mut().find(|x| x["id"] == id) {
            Some(old) => {
                for (k, v) in item.as_object().unwrap() {
                    if old.get(k).is_none_or(|o| !keep.contains(&k.as_str()) && !has(o, v)) {
                        old[k] = v.clone();
                    }
                }
            }
            None => out.push(item),
        }
        cfg[list] = Value::Array(out);
    }
    *cfg != before
}

fn sync(lib: &Library, exe: &Path) -> Result<(), String> {
    let (mut cfg, version) = request("GET", "/api/settings", None, None)?;
    if !cfg.is_object() {
        return Err("PhoneBox mandó una configuración que no se entiende".into());
    }
    let data = lib.read();
    let total = num_map(&data["boards"]).len().max(1);
    let script = tap_script(exe)?.to_string_lossy().to_string();
    // PhoneBox pasa las comillas tal cual: solo se ponen si la ruta tiene espacios.
    let args = if script.contains(char::is_whitespace) { format!("\"{script}\"") } else { script };
    // -1000…-1150 = volumen 0…150 %, -1 = abrir GALLETITA, 0 = parar.
    let key = json!({ "id": KEY_ID, "label": "GALLETITA", "icon": "🍪", "color": "#000000", "cmd": "wscript.exe", "args": args,
        "toggle": false, "subPageHold": false, "value": { "min": -1150, "max": total, "step": 1 } });
    let page = json!({ "id": PAGE_ID, "title": "GALLETITA", "icon": "🍪", "enabled": true,
        // Sin márgenes ni esquinas: la página llega hasta donde PhoneBox deja en la pantalla.
        "appearance": { "pagePadding": 0, "gap": 0, "radius": 0, "padding": 0, "border": false, "shadow": false },
        "photoBg": { "enabled": true, "source": "image", "dim": 0, "blur": 0 },
        "widgets": [{ "id": "galletita", "type": "html", "x": 0, "y": 0, "w": 12, "h": 6, "options": { "html": page_html(lib, &data), "swipe": false } }] });
    if merge(&mut cfg, key, page) {
        request("PUT", "/api/settings", Some(&cfg), version.as_deref())?;
    }
    // Con un PhoneBox anterior a esta función, la página sigue igual pero con bordes.
    let _ = picture(&data["settings"]["tema"]);
    // PhoneBox guarda este valor, así la página ya abre con el estilo de la app.
    request("POST", "/api/push/galletita-tema", Some(&look(&data["settings"]["tema"], &data["settings"]["fondoAnimado"])), None)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn solo_toca_lo_suyo() {
        let mut cfg = json!({ "tema": 1, "shortcuts": [{ "id": "obs" }, { "id": "gtt", "icon": "X", "cmd": "viejo" }, { "id": "gtt-7" }], "pages": [{ "id": "mia" }] });
        let (key, page) = (json!({ "id": "gtt", "icon": "🍪", "cmd": "wscript.exe" }), json!({ "id": "gtt-galletita", "title": "GALLETITA" }));
        assert!(merge(&mut cfg, key.clone(), page.clone()));
        assert_eq!(cfg, json!({ "tema": 1, "shortcuts": [{ "id": "obs" }, { "id": "gtt", "icon": "X", "cmd": "wscript.exe" }],
            "pages": [{ "id": "mia" }, { "id": "gtt-galletita", "title": "GALLETITA" }] }));
        assert!(!merge(&mut cfg, key, page));
        // Lo que PhoneBox agrega por su cuenta no cuenta como cambio.
        let page = json!({ "id": "gtt-galletita", "photoBg": { "dim": 0 } });
        assert!(merge(&mut cfg, json!({ "id": "gtt" }), page.clone()));
        cfg["pages"][1]["photoBg"] = json!({ "dim": 0.0, "cropX": null });
        cfg["pages"][1]["pictureRev"] = json!(7);
        assert!(!merge(&mut cfg, json!({ "id": "gtt" }), page));
    }

    #[test]
    fn pagina_con_datos_escapados() {
        let d = std::env::temp_dir().join(format!("galletita-pb-{}", crate::library::new_id()));
        let lib = Library::open(&d, None).unwrap();
        let data = json!({ "boards": [{ "name": "A", "sounds": [{ "id": "1", "name": "</script>@@ORDEN@@" }] }], "settings": { "viewSize": "list", "listSort": { "by": "date", "dir": "desc" } } });
        let h = page_html(&lib, &data);
        assert!(h.contains(r#""name":"\u003c/script>@@ORDEN@@""#) && h.contains(r#"S={"by":"date","dir":"desc"}"#) && !h.contains("@@DATOS@@"));
        // Trae los colores, el fondo, la letra y la galletita de la app.
        assert!(h.contains("body[data-tema=neumorfico]") && h.contains("\nfunction setupBackground(") && !h.contains("export ") && h.contains("font/woff2;base64,d09GMg") && h.contains("image/png;base64,iVBOR"));
        for mark in ["COLORES", "LETRA", "GALLETA", "FONDO"] {
            assert!(!h.contains(&format!("@@{mark}@@")));
        }
        assert_eq!(num_map(&data["boards"]), ["1"]);
    }
}
