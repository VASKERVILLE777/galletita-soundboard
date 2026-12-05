// Lectura directa del chat de tu stream, sin programas intermedios ni iniciar sesión.
//
//  Twitch:  chat IRC público por WebSocket (usuario anónimo «justinfan»).
//  Kick:    se abre la página del chat de tu canal en una ventana oculta y se leen los mensajes.
//  YouTube: se busca tu directo y se lee su chat con la API interna de la página (get_live_chat),
//           en modo «Chat en directo» (todos los mensajes, no solo los destacados).
//  TikTok:  igual, con tu LIVE (oculto y silenciado). Es lo más frágil: si TikTok cambia su web
//           puede dejar de funcionar.
//
// Cada fuente llama a emit({ platform, id, name, text, donation }) y a status(platform, state, text).
const { BrowserWindow, session } = require('electron');
const path = require('node:path');

const PARTITION = 'persist:galletita-chat';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let chatSession = null;
function getSession() {
  if (chatSession) return chatSession;
  chatSession = session.fromPartition(PARTITION);
  chatSession.setUserAgent(UA);
  // Ventanas ocultas: nada de vídeo, audio ni imágenes (solo hace falta el texto del chat).
  chatSession.webRequest.onBeforeRequest((d, cb) => {
    const media = d.resourceType === 'media' || d.resourceType === 'image' || /\.(flv|m3u8|mp4|ts)(\?|$)|pull-.*\/stage\//i.test(d.url);
    cb({ cancel: !!(d.webContents && hiddenWins.has(d.webContents.id) && media) });
  });
  chatSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  return chatSession;
}
const hiddenWins = new Set(); // ids de webContents de las ventanas ocultas

function fetchText(url, opts = {}) {
  return getSession().fetch(url, {
    ...opts,
    headers: { 'User-Agent': UA, 'Accept-Language': 'es-ES,es;q=0.9,en;q=0.8', Cookie: 'SOCS=CAI; CONSENT=YES+', ...(opts.headers || {}) },
  }).then(async (r) => ({ ok: r.ok, status: r.status, text: await r.text() }));
}

// Ventana oculta y silenciada (para Kick con Cloudflare y para TikTok).
function hiddenWindow(preload) {
  const win = new BrowserWindow({
    show: false, width: 1100, height: 800,
    webPreferences: {
      partition: PARTITION, contextIsolation: true, sandbox: true, nodeIntegration: false,
      backgroundThrottling: false, preload, offscreen: false,
    },
  });
  getSession();
  hiddenWins.add(win.webContents.id);
  win.webContents.setAudioMuted(true);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.on('closed', () => hiddenWins.delete(win.webContents?.id));
  return win;
}
function closeWin(win) { try { if (win && !win.isDestroyed()) { hiddenWins.delete(win.webContents.id); win.destroy(); } } catch {} }

// Base de cada fuente: reintentos con espera creciente y parada limpia.
class Source {
  constructor(platform, channel, emit, status) {
    Object.assign(this, { platform, channel, emit, status });
    this.stopped = false;
    this.retry = 0;
    this.timer = null;
  }
  set(state, text) { if (!this.stopped) this.status(this.platform, state, text); }
  again(text, seconds) {
    if (this.stopped) return;
    const wait = seconds ?? Math.min(60, 3 * 2 ** this.retry++);
    this.set('wait', `${text} Reintento en ${wait} s.`);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.start(), wait * 1000);
  }
  stop() { this.stopped = true; clearTimeout(this.timer); this.close?.(); }
}

// ---------------- Twitch ----------------
class Twitch extends Source {
  start() {
    if (this.stopped) return;
    const chan = this.channel.toLowerCase().replace(/^.*twitch\.tv\//, '').replace(/[^a-z0-9_]/g, '');
    if (!chan) { this.set('error', 'Escribe el nombre de tu canal de Twitch.'); return; }
    this.set('wait', 'Conectando…');
    const ws = (this.ws = new WebSocket('wss://irc-ws.chat.twitch.tv:443'));
    ws.onopen = () => {
      ws.send('CAP REQ :twitch.tv/tags twitch.tv/commands');
      ws.send('PASS SCHMOOPIIE');
      ws.send('NICK justinfan' + Math.floor(10000 + Math.random() * 80000));
      ws.send('JOIN #' + chan);
    };
    ws.onmessage = (e) => {
      for (const line of String(e.data).split('\r\n')) {
        if (!line) continue;
        if (line.startsWith('PING')) { ws.send('PONG :tmi.twitch.tv'); continue; }
        const m = line.match(/^(?:@(\S+) )?:(\S+?)(?:!\S+)? (\S+) (?:#\S+ )?:?(.*)$/);
        if (!m) continue;
        const [, rawTags, prefix, cmd, rest] = m;
        if (cmd === '366' || cmd === 'ROOMSTATE') { this.retry = 0; this.set('on', `Leyendo el chat de twitch.tv/${chan}.`); continue; }
        if (cmd === 'NOTICE' && /suspended|does not exist|unavailable/i.test(rest)) { this.set('error', 'Ese canal de Twitch no existe o está suspendido.'); continue; }
        if (cmd !== 'PRIVMSG') continue;
        const tags = Object.fromEntries((rawTags || '').split(';').map((kv) => kv.split('=')));
        let text = rest.replace(/^\x01ACTION (.*)\x01$/, '$1');
        const name = (tags['display-name'] || prefix).replace(/\\s/g, ' ');
        const bits = Number(tags.bits || 0);
        this.emit({ platform: 'twitch', id: tags.id, name, text, donation: bits ? `${bits} bits` : '' });
      }
    };
    ws.onclose = () => { if (this.ws === ws) this.again('Se cortó la conexión con Twitch.'); };
    ws.onerror = () => {};
  }
  close() { const ws = this.ws; this.ws = null; try { ws?.close(); } catch {} }
}

// ---------------- YouTube ----------------
function ytVideoIdFrom(input) {
  const m = input.match(/(?:v=|youtu\.be\/|\/live\/|\/shorts\/)([\w-]{11})/);
  return m ? m[1] : (/^[\w-]{11}$/.test(input) && !input.startsWith('@') ? input : null);
}
function ytChannelUrl(input) {
  const s = input.trim().replace(/\/+$/, '');
  if (/youtube\.com\/(channel\/|c\/|user\/|@)/.test(s)) return s.replace(/^(?!https?:)/, 'https://').replace(/\/(live|streams|videos|featured)$/, '') + '/live';
  return `https://www.youtube.com/@${s.replace(/^@/, '')}/live`;
}
function jsonAfter(html, marker) {
  const i = html.indexOf(marker);
  if (i < 0) return null;
  let start = html.indexOf('{', i), depth = 0, inStr = false, esc = false;
  for (let k = start; k < html.length; k++) {
    const c = html[k];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) { try { return JSON.parse(html.slice(start, k + 1)); } catch { return null; } }
  }
  return null;
}
// Texto del mensaje: los emojis normales quedan como carácter y los personalizados se quitan.
const ytRuns = (runs) => (runs || []).map((r) => r.text ?? (r.emoji && !r.emoji.isCustomEmoji ? r.emoji.emojiId || '' : ' ')).join('').replace(/\s+/g, ' ').trim();

class YouTube extends Source {
  async start() {
    if (this.stopped) return;
    const input = this.channel.trim();
    if (!input) { this.set('error', 'Escribe tu canal de YouTube (@nombre) o el enlace del directo.'); return; }
    this.set('wait', 'Buscando tu directo en YouTube…');
    try {
      let vid = ytVideoIdFrom(input);
      if (!vid) {
        const r = await fetchText(ytChannelUrl(input));
        if (r.status === 404) { this.set('error', 'No existe ese canal de YouTube.'); return; }
        const canon = r.text.match(/<link rel="canonical" href="https:\/\/www\.youtube\.com\/watch\?v=([\w-]{11})"/);
        if (!canon) { this.again('Tu canal no está en directo ahora.', 60); return; }
        vid = canon[1];
      }
      const page = await fetchText(`https://www.youtube.com/live_chat?is_popout=1&v=${vid}`);
      const key = page.text.match(/"INNERTUBE_API_KEY":"([^"]+)"/)?.[1];
      const ver = page.text.match(/"INNERTUBE_CONTEXT_CLIENT_VERSION":"([^"]+)"/)?.[1] || '2.20250101.00.00';
      const data = jsonAfter(page.text, 'ytInitialData');
      const lcr = data?.contents?.liveChatRenderer;
      if (!lcr) { this.again('Ese directo no tiene chat (o ya terminó).', 60); return; }
      const items = lcr.header?.liveChatHeaderRenderer?.viewSelector?.sortFilterSubMenuRenderer?.subMenuItems || [];
      // El segundo elemento es «Chat en directo» (todos los mensajes); el primero, «Chat destacado».
      let cont = items[1]?.continuation?.reloadContinuationData?.continuation
        || Object.values(lcr.continuations?.[0] || {})[0]?.continuation;
      if (!cont) { this.again('No se encontró el chat del directo.', 60); return; }
      this.retry = 0;
      this.set('on', `Leyendo el chat del directo de YouTube (${vid}).`);
      let first = true;
      while (!this.stopped) {
        const r = await getSession().fetch(`https://www.youtube.com/youtubei/v1/live_chat/get_live_chat?prettyPrint=false${key ? '&key=' + key : ''}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'User-Agent': UA, Cookie: 'SOCS=CAI' },
          body: JSON.stringify({ context: { client: { clientName: 'WEB', clientVersion: ver, hl: 'es' } }, continuation: cont }),
        });
        if (!r.ok) throw new Error('get_live_chat ' + r.status);
        const j = await r.json();
        const lcc = j?.continuationContents?.liveChatContinuation;
        if (!lcc) { this.again('El directo terminó.', 60); return; }
        if (!first) {
          for (const a of lcc.actions || []) {
            const it = a.addChatItemAction?.item;
            const t = it?.liveChatTextMessageRenderer || it?.liveChatPaidMessageRenderer;
            if (!t) continue;
            this.emit({ platform: 'youtube', id: t.id, name: (t.authorName?.simpleText || '¿?').replace(/^@/, ''), text: ytRuns(t.message?.runs), donation: t.purchaseAmountText?.simpleText || '' });
          }
        }
        first = false; // la primera respuesta trae mensajes antiguos: no se leen
        const c = Object.values(lcc.continuations?.[0] || {})[0];
        if (!c?.continuation) { this.again('El directo terminó.', 60); return; }
        cont = c.continuation;
        await sleep(Math.max(1000, Math.min(8000, Number(c.timeoutMs) || 3000)));
      }
    } catch (err) {
      this.again('No se pudo leer YouTube (' + (err.message || err) + ').');
    }
  }
}

// ---------------- Kick y TikTok: leer la página del chat en una ventana oculta ----------------
// Kick cambió su chat a un servidor que pide autenticación, y TikTok no tiene conexión pública:
// se abre la página del chat (oculta, silenciada y sin cargar vídeo ni imágenes) y chat-scraper.js
// lee los comentarios nuevos.
class PageSource extends Source {
  start() {
    if (this.stopped) return;
    const target = this.target();
    if (!target) { this.set('error', this.emptyText); return; }
    this.set('wait', this.openingText);
    closeWin(this.win);
    const win = (this.win = hiddenWindow(path.join(__dirname, 'chat-scraper.js')));
    this.wcId = win.webContents.id;
    win.webContents.on('render-process-gone', () => this.again('La página del chat se cerró.'));
    win.webContents.on('did-fail-load', (_e, code, desc, _url, isMain) => { if (isMain && code !== -3) { closeWin(this.win); this.again('No se pudo abrir el chat (' + desc + ').'); } });
    win.loadURL(target.url).catch(() => {});
    this.label = target.label;
  }
  // Mensajes del lector de la página (chat-scraper.js).
  fromPage(data) {
    if (data.state === 'on') { this.retry = 0; this.set('on', 'Leyendo el chat de ' + this.label + '.'); }
    else if (data.state === 'notfound') { closeWin(this.win); this.again(this.notFoundText, 60); }
    else if (data.msg) this.emit({ platform: this.platform, id: null, name: data.msg.name, text: data.msg.text, donation: '' });
  }
  close() { closeWin(this.win); this.win = null; }
}

class Kick extends PageSource {
  emptyText = 'Escribe el nombre de tu canal de Kick.';
  openingText = 'Abriendo el chat de Kick…';
  notFoundText = 'No se encontró ese canal de Kick.';
  target() {
    const slug = this.channel.toLowerCase().replace(/^.*kick\.com\//, '').replace(/[/?#].*$/, '').replace(/[^a-z0-9_-]/g, '');
    return slug && { url: 'https://kick.com/popout/' + slug + '/chat', label: 'kick.com/' + slug };
  }
}

class TikTok extends PageSource {
  emptyText = 'Escribe tu usuario de TikTok (@nombre).';
  openingText = 'Abriendo tu LIVE de TikTok…';
  notFoundText = 'No se encontró el chat: ¿estás en LIVE?';
  target() {
    const user = this.channel.trim().replace(/^.*tiktok\.com\/@?/, '').replace(/[/?#].*$/, '').replace(/^@/, '');
    return user && { url: 'https://www.tiktok.com/@' + encodeURIComponent(user) + '/live', label: 'tiktok.com/@' + user };
  }
}

const KINDS = { twitch: Twitch, kick: Kick, youtube: YouTube, tiktok: TikTok };

// Gestor: mantiene una fuente por plataforma según la configuración.
class ChatSources {
  constructor(emit, status) { this.emit = emit; this.status = status; this.sources = new Map(); }
  configure(cfg) {
    const want = new Map();
    if (cfg && cfg.on) for (const [p, c] of Object.entries(cfg.sources || {})) if (KINDS[p] && c?.on && String(c.channel || '').trim()) want.set(p, String(c.channel).trim());
    for (const [p, src] of this.sources) {
      if (want.get(p) !== src.channel) { src.stop(); this.sources.delete(p); this.status(p, 'off', 'Desconectado.'); }
    }
    for (const p of Object.keys(KINDS)) {
      if (!want.has(p)) { if (!this.sources.has(p)) this.status(p, 'off', cfg?.on && cfg.sources?.[p]?.on ? 'Escribe el nombre de tu canal.' : 'Desactivado.'); continue; }
      if (this.sources.has(p)) continue;
      const src = new KINDS[p](p, want.get(p), this.emit, this.status);
      this.sources.set(p, src);
      src.start();
    }
  }
  fromPage(wcId, data) {
    for (const src of this.sources.values()) if (src.wcId === wcId && src.fromPage) src.fromPage(data);
  }
  isHidden(wcId) { return hiddenWins.has(wcId); }
  stopAll() { for (const s of this.sources.values()) s.stop(); this.sources.clear(); }
}

module.exports = { ChatSources, KINDS };
