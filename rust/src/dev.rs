// Solo para desarrollo (no Windows): sirve la interfaz en http://127.0.0.1:9123 para probarla en un navegador.
// Los avisos hacia la interfaz se leen con GET /dev/events.
use crate::app::{App, Host};
use crate::library::Library;
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

#[derive(Default)]
struct DevHost {
    events: Mutex<Vec<Value>>,
}

impl Host for DevHost {
    fn emit(&self, channel: &str, data: &Value) {
        self.events.lock().unwrap().push(json!([channel, data]));
    }
    fn title_bar(&self, _: &str, _: &str) -> bool {
        true
    }
    fn set_hotkeys(&self, list: Vec<String>) -> Vec<String> {
        list.into_iter().filter(|a| crate::hotkeys::parse(a).is_some()).collect()
    }
    fn pick_files(&self, _: &str, _: &str, _: &[&str], _: bool) -> Vec<PathBuf> {
        vec![]
    }
    fn open_page(&self, id: u64, url: &str) {
        println!("abrir página {id}: {url}");
    }
    fn close_page(&self, _: u64) {}
    fn open_url(&self, url: &str) {
        println!("abrir {url}");
    }
    fn focus(&self) {}
    fn quit(&self, _: Option<PathBuf>) {
        std::process::exit(0);
    }
}

pub fn run() {
    let data = PathBuf::from(std::env::args().nth(1).expect("uso: GALLETITA-Rust <carpeta de datos> [--prueba]"));
    let test = std::env::args().any(|a| a == "--prueba");
    let host = Arc::new(DevHost::default());
    let lib = Library::open(&data, None).expect("no se pudo abrir la biblioteca");
    let app = App::new(host.clone(), lib, &data, &data.join("GALLETITA-Rust"), test);
    crate::remote::start(app.clone());
    let l = TcpListener::bind("127.0.0.1:9123").expect("puerto 9123 ocupado");
    println!("http://127.0.0.1:9123/");
    for s in l.incoming().flatten() {
        let (app, host) = (app.clone(), host.clone());
        std::thread::spawn(move || serve(&app, &host, s));
    }
}

fn serve(app: &Arc<App>, host: &DevHost, s: TcpStream) -> Option<()> {
    let mut r = BufReader::new(s.try_clone().ok()?);
    let (mut line, mut len) = (String::new(), 0);
    r.read_line(&mut line).ok()?;
    let mut parts = line.split(' ');
    let (method, target) = (parts.next()?.to_string(), parts.next()?.to_string());
    loop {
        let mut h = String::new();
        r.read_line(&mut h).ok()?;
        if h.trim().is_empty() {
            break;
        }
        if let Some(v) = h.to_ascii_lowercase().strip_prefix("content-length:") {
            len = v.trim().parse().ok()?;
        }
    }
    let mut body = vec![0; len];
    r.read_exact(&mut body).ok()?;
    let (path, query) = target.split_once('?').unwrap_or((&target, ""));
    let (status, mime, out) = if path == "/dev/events" {
        (200, "application/json", Value::from(std::mem::take(&mut *host.events.lock().unwrap())).to_string().into_bytes())
    } else {
        let a = app.handle(&method, path, query, &body);
        (a.status, a.mime, a.body)
    };
    let mut s = s;
    write!(s, "HTTP/1.1 {status} -\r\nContent-Type: {mime}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", out.len()).ok()?;
    s.write_all(&out).ok()
}
