// Control local para PhoneBox: http://127.0.0.1:8795 (solo este equipo).
// Ninguna página web puede tocar sonidos: se rechaza todo lo que venga de un navegador (Origin, Referer o
// Sec-Fetch-*) y cualquier Host que no sea este equipo (evita el «DNS rebinding»). Solo GET.
use crate::app::App;
use serde_json::json;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, Instant};

pub const PORT: u16 = 8795;

pub fn start(app: Arc<App>) {
    std::thread::spawn(move || {
        // La GALLETITA de Electron usa el mismo puerto: si está abierta, PhoneBox sigue con ella hasta que se cierre.
        let listener = loop {
            match TcpListener::bind(("127.0.0.1", PORT)) {
                Ok(l) => break l,
                Err(_) => std::thread::sleep(Duration::from_secs(20)),
            }
        };
        app.phonebox.active.store(true, Ordering::Relaxed);
        app.phonebox.schedule(Duration::from_secs(2));
        for s in listener.incoming().flatten() {
            let app = app.clone();
            std::thread::spawn(move || {
                let _ = serve(&app, s);
            });
        }
    });
}

fn serve(app: &App, mut s: TcpStream) -> std::io::Result<()> {
    s.set_read_timeout(Some(Duration::from_secs(3)))?;
    s.set_write_timeout(Some(Duration::from_secs(3)))?;
    let (mut buf, mut chunk, t0) = (Vec::new(), [0u8; 2048], Instant::now());
    while !buf.windows(4).any(|w| w == b"\r\n\r\n") {
        let n = s.read(&mut chunk)?;
        if n == 0 || buf.len() > 16384 || t0.elapsed() > Duration::from_secs(5) {
            return Ok(());
        }
        buf.extend_from_slice(&chunk[..n]);
    }
    let (code, text) = answer(app, &String::from_utf8_lossy(&buf));
    write!(s, "HTTP/1.1 {code} -\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{text}", text.len())
}

fn allowed(head: &str) -> bool {
    let mut host = String::new();
    for l in head.split("\r\n").skip(1) {
        let Some((k, v)) = l.split_once(':') else { continue };
        match k.trim().to_ascii_lowercase().as_str() {
            "host" => host = v.trim().to_ascii_lowercase(),
            "origin" | "referer" | "sec-fetch-site" | "sec-fetch-mode" | "sec-fetch-dest" => return false,
            _ => {}
        }
    }
    head.starts_with("GET ") && (host == format!("127.0.0.1:{PORT}") || host == format!("localhost:{PORT}"))
}

fn answer(app: &App, head: &str) -> (u16, String) {
    let no = |c: u16| (c, "no".to_string());
    let ok = || (200, "ok".to_string());
    if !allowed(head) {
        return no(403);
    }
    let target = head.split(' ').nth(1).unwrap_or("");
    if target.len() > 512 {
        return no(414);
    }
    let (path, q) = target.split_once('?').unwrap_or((target, ""));
    let number = |max: u32| q.parse::<u32>().ok().filter(|n| q.bytes().all(|b| b.is_ascii_digit()) && *n <= max);
    match path {
        "/ping" => (200, format!("GALLETITA {} (Rust)", crate::VERSION)),
        "/focus" => {
            app.host.focus();
            ok()
        }
        // /vol?80 → volumen general al 80 % (0–150)
        "/vol" => match number(150) {
            Some(v) => {
                app.host.emit("remote:cmd", &json!({ "type": "vol", "value": v }));
                ok()
            }
            None => no(400),
        },
        // /num?5 → el sonido nº 5 de la página de PhoneBox (0 = Parar)
        "/num" => match number(999_999) {
            None => no(400),
            Some(0) => {
                app.host.emit("remote:cmd", &json!({ "type": "action", "id": "stop" }));
                ok()
            }
            Some(n) => match crate::phonebox::num_map(&app.library.read()["boards"]).get(n as usize - 1) {
                Some(id) => {
                    app.host.emit("remote:cmd", &json!({ "type": "play", "id": id }));
                    ok()
                }
                None => (404, "no existe".into()),
            },
        },
        "/play" | "/action" => match q.split('&').find_map(|p| p.strip_prefix("id=")).filter(|i| !i.is_empty()) {
            Some(id) => {
                app.host.emit("remote:cmd", &json!({ "type": &path[1..], "id": crate::app::unescape(id) }));
                ok()
            }
            None => (404, "no existe".into()),
        },
        _ => (404, "no existe".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rechaza_navegadores_y_otros_equipos() {
        assert!(allowed("GET /num?1 HTTP/1.1\r\nHost: 127.0.0.1:8795\r\n\r\n"));
        assert!(!allowed("POST /num?1 HTTP/1.1\r\nHost: 127.0.0.1:8795\r\n\r\n"));
        assert!(!allowed("GET /num?1 HTTP/1.1\r\nHost: malo.com\r\n\r\n"));
        assert!(!allowed("GET /num?1 HTTP/1.1\r\nHost: localhost:8795\r\nSec-Fetch-Site: cross-site\r\n\r\n"));
        assert!(!allowed("GET /num?1 HTTP/1.1\r\n\r\n"));
    }
}
