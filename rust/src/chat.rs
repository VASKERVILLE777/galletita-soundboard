// Lectura directa del chat del stream, sin programas intermedios ni iniciar sesión.
//
//  Twitch:  chat IRC público por WebSocket (usuario anónimo «justinfan»).
//  YouTube: se busca el directo y se lee su chat con la API interna de la página (todos los mensajes).
//  Kick y TikTok: se abre su página de chat en una ventana oculta y silenciada, y ui/lector-chat.js lee
//           los comentarios nuevos. Es lo más frágil: si cambian su web, puede dejar de funcionar.
use crate::app::Host;
use regex::Regex;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::net::TcpStream;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const PLATFORMS: [&str; 4] = ["twitch", "kick", "youtube", "tiktok"];
const UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

struct Source {
    channel: String,
    ctx: Arc<Ctx>,
    page: Sender<Value>,
}

pub struct Chat {
    host: Arc<dyn Host>,
    sources: Mutex<HashMap<&'static str, Source>>,
}

struct Ctx {
    host: Arc<dyn Host>,
    platform: &'static str,
    channel: String,
    /// Identifica la ventana oculta de esta fuente (los mensajes de una anterior se descartan).
    id: u64,
    stopped: AtomicBool,
}

// Cómo termina un intento de conexión.
enum End {
    /// No tiene sentido reintentar (canal mal escrito, no existe).
    Fatal(String),
    /// Reintentar en tantos segundos; sin número, con espera creciente.
    Retry(String, Option<u64>),
}
use End::{Fatal, Retry};

fn retry(text: impl Into<String>) -> End {
    Retry(text.into(), None)
}

impl Ctx {
    fn on(&self) -> bool {
        !self.stopped.load(Ordering::Relaxed)
    }
    fn status(&self, state: &str, text: &str) {
        if self.on() {
            self.host.emit("chat:status", &json!({ "platform": self.platform, "state": state, "text": text }));
        }
    }
    fn message(&self, id: Option<&str>, name: &str, text: &str, donation: &str) {
        if self.on() {
            self.host.emit("chat:message", &json!({ "platform": self.platform, "id": id, "name": name, "text": text, "donation": donation }));
        }
    }
    /// Espera sin bloquear la parada. Devuelve false si hay que terminar.
    fn sleep(&self, d: Duration) -> bool {
        let end = Instant::now() + d;
        while self.on() && Instant::now() < end {
            std::thread::sleep(Duration::from_millis(200).min(end.saturating_duration_since(Instant::now())));
        }
        self.on()
    }
}

impl Chat {
    pub fn new(host: Arc<dyn Host>) -> Chat {
        Chat { host, sources: Mutex::new(HashMap::new()) }
    }

    /// cfg = { on, sources: { twitch: { on, channel }, kick, youtube, tiktok } }
    pub fn configure(&self, cfg: &Value) {
        static NEXT: AtomicU64 = AtomicU64::new(1);
        let mut sources = self.sources.lock().unwrap();
        let on = cfg["on"] == true;
        for p in PLATFORMS {
            let c = &cfg["sources"][p];
            let enabled = on && c["on"] == true;
            let channel = c["channel"].as_str().unwrap_or("").trim().to_string();
            let want = enabled && !channel.is_empty();
            if sources.get(p).is_some_and(|s| !want || s.channel != channel) {
                stop(sources.remove(p).unwrap());
            }
            if !want {
                let text = if enabled { "Escribe el nombre de tu canal." } else { "Desactivado." };
                self.host.emit("chat:status", &json!({ "platform": p, "state": "off", "text": text }));
            } else if !sources.contains_key(p) {
                let (page, rx) = channel_pair();
                let ctx = Arc::new(Ctx { host: self.host.clone(), platform: p, channel: channel.clone(), id: NEXT.fetch_add(1, Ordering::Relaxed), stopped: AtomicBool::new(false) });
                let c = ctx.clone();
                std::thread::spawn(move || run(&c, &rx));
                sources.insert(p, Source { channel, ctx, page });
            }
        }
    }

    /// Lo que manda ui/lector-chat.js desde una ventana oculta.
    pub fn from_page(&self, id: u64, data: Value) {
        if let Some(s) = self.sources.lock().unwrap().values().find(|s| s.ctx.id == id) {
            let _ = s.page.send(data);
        }
    }

    pub fn stop_all(&self) {
        for (_, s) in self.sources.lock().unwrap().drain() {
            stop(s);
        }
    }
}

fn channel_pair() -> (Sender<Value>, Receiver<Value>) {
    channel()
}

fn stop(s: Source) {
    s.ctx.stopped.store(true, Ordering::Relaxed);
    s.ctx.host.close_page(s.ctx.id);
}

fn run(c: &Ctx, page: &Receiver<Value>) {
    let mut fails = 0;
    while c.on() {
        let t0 = Instant::now();
        let end = match c.platform {
            "twitch" => twitch(c),
            "youtube" => youtube(c),
            _ => web_page(c, page),
        };
        let (text, wait) = match end {
            Fatal(text) => return c.status("error", &text),
            Retry(text, wait) => (text, wait),
        };
        if t0.elapsed() > Duration::from_secs(60) {
            fails = 0; // estuvo conectado un buen rato
        }
        let wait = wait.unwrap_or_else(|| (3u64 << fails.min(5)).min(60));
        fails += 1;
        c.status("wait", &format!("{text} Reintento en {wait} s."));
        c.sleep(Duration::from_secs(wait));
    }
}

fn re(s: &str) -> Regex {
    Regex::new(s).expect("expresión válida")
}

// ---------------- Twitch ----------------
fn twitch_channel(input: &str) -> String {
    let s = input.to_lowercase();
    let s = s.rsplit("twitch.tv/").next().unwrap_or("").split(['/', '?', '#']).next().unwrap_or("");
    s.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_').collect()
}

#[derive(Debug, PartialEq)]
enum Irc {
    Ping,
    Joined,
    Gone,
    Msg { id: String, name: String, text: String, bits: u64 },
    Other,
}

fn irc_line(line: &str) -> Irc {
    if line.starts_with("PING") {
        return Irc::Ping;
    }
    let (tags, rest) = match line.strip_prefix('@') {
        Some(l) => l.split_once(' ').unwrap_or(("", "")),
        None => ("", line),
    };
    let Some((prefix, rest)) = rest.strip_prefix(':').and_then(|r| r.split_once(' ')) else { return Irc::Other };
    let (cmd, params) = rest.split_once(' ').unwrap_or((rest, ""));
    let text = params.split_once(" :").map_or("", |(_, t)| t);
    match cmd {
        "366" | "ROOMSTATE" => Irc::Joined,
        "NOTICE" if ["suspended", "does not exist", "unavailable"].iter().any(|w| text.contains(w)) => Irc::Gone,
        "PRIVMSG" => {
            let tag = |k: &str| tags.split(';').find_map(|t| t.strip_prefix(k)?.strip_prefix('=')).unwrap_or("");
            let name = match tag("display-name") {
                "" => prefix.split('!').next().unwrap_or(""),
                n => n,
            };
            let text = text.strip_prefix("\u{1}ACTION ").map_or(text, |t| t.trim_end_matches('\u{1}'));
            Irc::Msg { id: tag("id").into(), name: name.replace("\\s", " "), text: text.into(), bits: tag("bits").parse().unwrap_or(0) }
        }
        _ => Irc::Other,
    }
}

fn twitch(c: &Ctx) -> End {
    use tungstenite::{stream::MaybeTlsStream, Error, Message};
    let chan = twitch_channel(&c.channel);
    if chan.is_empty() {
        return Fatal("Escribe el nombre de tu canal de Twitch.".into());
    }
    c.status("wait", "Conectando…");
    const HOST: &str = "irc-ws.chat.twitch.tv";
    let connect = || -> Result<_, String> {
        let tcp = TcpStream::connect((HOST, 443)).map_err(|e| e.to_string())?;
        tcp.set_read_timeout(Some(Duration::from_secs(15))).map_err(|e| e.to_string())?;
        tcp.set_write_timeout(Some(Duration::from_secs(15))).map_err(|e| e.to_string())?;
        let (ws, _) = tungstenite::client_tls(format!("wss://{HOST}/"), tcp).map_err(|e| e.to_string())?;
        if let MaybeTlsStream::NativeTls(s) = ws.get_ref() {
            s.get_ref().set_read_timeout(Some(Duration::from_secs(1))).map_err(|e| e.to_string())?;
        }
        Ok(ws)
    };
    let mut ws = match connect() {
        Ok(ws) => ws,
        Err(_) => return retry("No se pudo conectar con Twitch."),
    };
    let nick = 10000 + uuid::Uuid::new_v4().as_u128() % 80000;
    for l in ["CAP REQ :twitch.tv/tags twitch.tv/commands".into(), "PASS SCHMOOPIIE".into(), format!("NICK justinfan{nick}"), format!("JOIN #{chan}")] {
        if ws.send(Message::text(l)).is_err() {
            return retry("Se cortó la conexión con Twitch.");
        }
    }
    let mut last = Instant::now();
    while c.on() {
        let text = match ws.read() {
            Ok(Message::Text(t)) => t.to_string(),
            Ok(Message::Close(_)) => break,
            Ok(_) => continue,
            // Sin mensajes en este segundo. Twitch manda PING cada 5 minutos: si no llega nada, está cortado.
            Err(Error::Io(e)) if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) => {
                if last.elapsed() > Duration::from_secs(400) {
                    break;
                }
                continue;
            }
            Err(_) => break,
        };
        last = Instant::now();
        for line in text.split("\r\n").filter(|l| !l.is_empty()) {
            match irc_line(line) {
                Irc::Ping => {
                    let _ = ws.send(Message::text("PONG :tmi.twitch.tv"));
                }
                Irc::Joined => c.status("on", &format!("Leyendo el chat de twitch.tv/{chan}.")),
                Irc::Gone => return Fatal("Ese canal de Twitch no existe o está suspendido.".into()),
                Irc::Msg { id, name, text, bits } => {
                    let donation = if bits > 0 { format!("{bits} bits") } else { String::new() };
                    c.message(Some(&id).filter(|i| !i.is_empty()).map(|s| s.as_str()), &name, &text, &donation);
                }
                Irc::Other => {}
            }
        }
    }
    let _ = ws.close(None);
    retry("Se cortó la conexión con Twitch.")
}

// ---------------- YouTube ----------------
fn yt_video(input: &str) -> Option<String> {
    if let Some(m) = re(r"(?:v=|youtu\.be/|/live/|/shorts/)([\w-]{11})").captures(input) {
        return Some(m[1].into());
    }
    re(r"^[\w-]{11}$").is_match(input).then(|| input.into())
}

fn yt_channel_url(input: &str) -> String {
    let s = input.trim().trim_end_matches('/');
    if re(r"youtube\.com/(channel/|c/|user/|@)").is_match(s) {
        let s = re(r"/(live|streams|videos|featured)$").replace(s, "").to_string();
        let s = if s.starts_with("http") { s } else { format!("https://{s}") };
        return format!("{s}/live");
    }
    format!("https://www.youtube.com/@{}/live", s.trim_start_matches('@'))
}

// Objeto JSON que aparece en la página después de `marker`.
fn json_after(html: &str, marker: &str) -> Option<Value> {
    let rest = &html[html.find(marker)?..];
    serde_json::Deserializer::from_str(&rest[rest.find('{')?..]).into_iter().next()?.ok()
}

// Los emojis normales quedan como carácter; los personalizados se quitan.
fn yt_text(runs: &Value) -> String {
    let all: String = runs.as_array().into_iter().flatten().map(|r| match r["text"].as_str() {
        Some(t) => t,
        None if r["emoji"]["isCustomEmoji"] != true => r["emoji"]["emojiId"].as_str().unwrap_or(""),
        None => " ",
    }).collect();
    all.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn first_value(v: &Value) -> &Value {
    v.as_object().and_then(|o| o.values().next()).unwrap_or(&Value::Null)
}

fn youtube(c: &Ctx) -> End {
    c.status("wait", "Buscando tu directo en YouTube…");
    youtube_read(c).unwrap_or_else(|e| retry(format!("No se pudo leer YouTube ({e}).")))
}

fn youtube_read(c: &Ctx) -> Result<End, String> {
    let agent = crate::updater::agent(Some(Duration::from_secs(30)));
    let get = |url: &str| -> Result<(u16, String), String> {
        let mut r = agent.get(url).header("User-Agent", UA).header("Accept-Language", "es-ES,es;q=0.9,en;q=0.8").header("Cookie", "SOCS=CAI; CONSENT=YES+").call().map_err(|e| e.to_string())?;
        Ok((r.status().as_u16(), r.body_mut().read_to_string().map_err(|e| e.to_string())?))
    };
    let vid = match yt_video(&c.channel) {
        Some(v) => v,
        None => {
            let (status, html) = get(&yt_channel_url(&c.channel))?;
            if status == 404 {
                return Ok(Fatal("No existe ese canal de YouTube.".into()));
            }
            match re(r#"<link rel="canonical" href="https://www\.youtube\.com/watch\?v=([\w-]{11})""#).captures(&html) {
                Some(m) => m[1].to_string(),
                None => return Ok(Retry("Tu canal no está en directo ahora.".into(), Some(60))),
            }
        }
    };
    let (_, html) = get(&format!("https://www.youtube.com/live_chat?is_popout=1&v={vid}"))?;
    let find = |r: &str| re(r).captures(&html).map(|m| m[1].to_string());
    let key = find(r#""INNERTUBE_API_KEY":"([^"]+)""#);
    let ver = find(r#""INNERTUBE_CONTEXT_CLIENT_VERSION":"([^"]+)""#).unwrap_or_else(|| "2.20250101.00.00".into());
    let data = json_after(&html, "ytInitialData").unwrap_or(Value::Null);
    let lcr = &data["contents"]["liveChatRenderer"];
    if !lcr.is_object() {
        return Ok(Retry("Ese directo no tiene chat (o ya terminó).".into(), Some(60)));
    }
    // El segundo elemento del menú es «Chat en directo» (todos los mensajes); el primero, «Chat destacado».
    let menu = &lcr["header"]["liveChatHeaderRenderer"]["viewSelector"]["sortFilterSubMenuRenderer"]["subMenuItems"];
    let mut cont = menu[1]["continuation"]["reloadContinuationData"]["continuation"].as_str().or_else(|| first_value(&lcr["continuations"][0])["continuation"].as_str()).unwrap_or("").to_string();
    if cont.is_empty() {
        return Ok(Retry("No se encontró el chat del directo.".into(), Some(60)));
    }
    c.status("on", &format!("Leyendo el chat del directo de YouTube ({vid})."));
    let url = format!("https://www.youtube.com/youtubei/v1/live_chat/get_live_chat?prettyPrint=false{}", key.map(|k| format!("&key={k}")).unwrap_or_default());
    let mut first = true;
    while c.on() {
        let body = json!({ "context": { "client": { "clientName": "WEB", "clientVersion": ver, "hl": "es" } }, "continuation": cont });
        let mut r = agent.post(&url).header("User-Agent", UA).header("Cookie", "SOCS=CAI").send_json(&body).map_err(|e| e.to_string())?;
        if r.status().as_u16() != 200 {
            return Err(format!("get_live_chat {}", r.status().as_u16()));
        }
        let j: Value = r.body_mut().read_json().map_err(|e| e.to_string())?;
        let live = &j["continuationContents"]["liveChatContinuation"];
        // La primera respuesta trae mensajes antiguos: no se leen.
        for a in live["actions"].as_array().into_iter().flatten().filter(|_| !first) {
            let item = &a["addChatItemAction"]["item"];
            let t = [&item["liveChatTextMessageRenderer"], &item["liveChatPaidMessageRenderer"]].into_iter().find(|t| t.is_object());
            if let Some(t) = t {
                let name = t["authorName"]["simpleText"].as_str().unwrap_or("¿?").trim_start_matches('@');
                c.message(t["id"].as_str(), name, &yt_text(&t["message"]["runs"]), t["purchaseAmountText"]["simpleText"].as_str().unwrap_or(""));
            }
        }
        first = false;
        let next = first_value(&live["continuations"][0]);
        let Some(n) = next["continuation"].as_str() else { return Ok(Retry("El directo terminó.".into(), Some(60))) };
        cont = n.into();
        let ms = next["timeoutMs"].as_u64().unwrap_or(3000).clamp(1000, 8000);
        c.sleep(Duration::from_millis(ms));
    }
    Ok(retry(""))
}

// ---------------- Kick y TikTok ----------------
fn page_target(platform: &str, input: &str) -> Option<(String, String)> {
    let cut = |s: &str| s.split(['/', '?', '#']).next().unwrap_or("").trim_start_matches('@').to_string();
    if platform == "kick" {
        let s = input.trim().to_lowercase();
        let slug: String = cut(s.rsplit("kick.com/").next()?).chars().filter(|c| c.is_ascii_alphanumeric() || "_-".contains(*c)).collect();
        return (!slug.is_empty()).then(|| (format!("https://kick.com/popout/{slug}/chat"), format!("kick.com/{slug}")));
    }
    let user: String = cut(input.trim().rsplit("tiktok.com/").next()?).chars().filter(|c| c.is_ascii_alphanumeric() || "_.".contains(*c)).collect();
    (!user.is_empty()).then(|| (format!("https://www.tiktok.com/@{user}/live"), format!("tiktok.com/@{user}")))
}

fn web_page(c: &Ctx, page: &Receiver<Value>) -> End {
    let kick = c.platform == "kick";
    let Some((url, label)) = page_target(c.platform, &c.channel) else {
        return Fatal(if kick { "Escribe el nombre de tu canal de Kick." } else { "Escribe tu usuario de TikTok (@nombre)." }.into());
    };
    c.status("wait", if kick { "Abriendo el chat de Kick…" } else { "Abriendo tu LIVE de TikTok…" });
    while page.try_recv().is_ok() {} // restos de un intento anterior
    c.host.open_page(c.id, &url);
    let opened = Instant::now();
    let mut ready = false;
    let end = loop {
        if !c.on() {
            break retry("");
        }
        match page.recv_timeout(Duration::from_secs(1)) {
            Ok(d) if d["state"] == "on" => {
                ready = true;
                c.status("on", &format!("Leyendo el chat de {label}."));
            }
            Ok(d) if d["state"] == "notfound" => break Retry(if kick { "No se encontró ese canal de Kick." } else { "No se encontró el chat: ¿estás en LIVE?" }.into(), Some(60)),
            Ok(d) if d["state"] == "closed" => break retry("La página del chat se cerró."),
            Ok(d) => {
                if let (Some(n), Some(t)) = (d["msg"]["name"].as_str(), d["msg"]["text"].as_str()) {
                    c.message(None, n, t, "");
                }
            }
            // La página ni siquiera cargó (sin internet, por ejemplo).
            Err(RecvTimeoutError::Timeout) if !ready && opened.elapsed() > Duration::from_secs(60) => break retry("No se pudo abrir el chat."),
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => break retry(""),
        }
    };
    c.host.close_page(c.id);
    end
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lee_lineas_de_twitch() {
        let l = "@badge-info=;bits=100;display-name=Ana\\sLu;id=abc :ana!ana@ana.tmi.twitch.tv PRIVMSG #canal :hola :) a todos";
        assert_eq!(irc_line(l), Irc::Msg { id: "abc".into(), name: "Ana Lu".into(), text: "hola :) a todos".into(), bits: 100 });
        assert_eq!(irc_line(":ana!a@a PRIVMSG #c :\u{1}ACTION baila\u{1}"), Irc::Msg { id: "".into(), name: "ana".into(), text: "baila".into(), bits: 0 });
        assert_eq!(irc_line("PING :tmi.twitch.tv"), Irc::Ping);
        assert_eq!(irc_line("@emote-only=0;room-id=1 :tmi.twitch.tv ROOMSTATE #canal"), Irc::Joined);
        assert_eq!(irc_line("@msg-id=msg_channel_suspended :tmi.twitch.tv NOTICE #c :This channel does not exist or has been suspended."), Irc::Gone);
    }

    #[test]
    fn entiende_nombres_y_enlaces() {
        assert_eq!(twitch_channel("https://www.twitch.tv/Ibai?x=1"), "ibai");
        assert_eq!(yt_video("https://youtu.be/dQw4w9WgXcQ").as_deref(), Some("dQw4w9WgXcQ"));
        assert_eq!(yt_video("@canalitolol"), None);
        assert_eq!(yt_channel_url("www.youtube.com/@yo/streams/"), "https://www.youtube.com/@yo/live");
        assert_eq!(yt_channel_url("@yo"), "https://www.youtube.com/@yo/live");
        assert_eq!(page_target("kick", "https://kick.com/Yo_1?a").unwrap().0, "https://kick.com/popout/yo_1/chat");
        assert_eq!(page_target("tiktok", "https://www.tiktok.com/@yo.tu/live").unwrap().0, "https://www.tiktok.com/@yo.tu/live");
        assert!(page_target("kick", "??").is_none());
    }

    #[test]
    fn saca_el_json_de_youtube() {
        let v = json_after(r#"var ytInitialData = {"a":"};{"};</script>"#, "ytInitialData").unwrap();
        assert_eq!(v["a"], "};{");
        assert_eq!(yt_text(&json!([{ "text": "hola " }, { "emoji": { "emojiId": "😀" } }, { "emoji": { "emojiId": "x", "isCustomEmoji": true } }])), "hola 😀");
    }
}
