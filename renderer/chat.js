// Chat en vivo: recibe los comentarios de tu stream (Twitch, Kick, YouTube, TikTok), que lee
// directamente el proceso principal (chat-sources.js), y los lee en voz alta.

const MAX_LIST = 80;
const PLATFORMS = ['twitch', 'kick', 'youtube', 'tiktok'];
const PLAT_NAME = { twitch: 'Twitch', kick: 'Kick', youtube: 'YouTube', tiktok: 'TikTok' };
// Bots habituales de los chats (se ignoran si «Ignorar bots» está activado).
const BOTS = /^(nightbot|streamelements|streamlabs|moobot|fossabot|wizebot|botrixoficial|kickbot|sery_bot|soundalerts|streamlootsbot|own3d|botisimo|coebot|deepbot|phantombot|kofistreambot|\w*bot)$/i;

export function setupChat({ settings, save, toast, $, api }) {
  const seen = new Set(); // evita leer dos veces el mismo mensaje (por id)

  // ---------- Voz (síntesis de Windows) ----------
  const synth = window.speechSynthesis;
  let voices = [];
  function loadVoices() {
    voices = synth.getVoices();
    const sel = $('ttsVoice');
    const cur = settings.ttsVoice;
    sel.textContent = '';
    const sorted = [...voices].sort((a, b) => (b.lang.startsWith('es') - a.lang.startsWith('es')) || a.name.localeCompare(b.name));
    for (const v of sorted) sel.add(new Option(`${v.name} (${v.lang})`, v.voiceURI));
    const pick = sorted.find((v) => v.voiceURI === cur) || sorted.find((v) => v.lang.startsWith('es')) || sorted[0];
    if (pick) { sel.value = pick.voiceURI; settings.ttsVoice = pick.voiceURI; }
  }
  synth.addEventListener('voiceschanged', loadVoices);
  loadVoices();

  function shouldRead(msg, text) {
    if (!settings.ttsOn || !text) return false;
    if (settings.ttsSkipCommands && text.startsWith('!')) return false;
    if (settings.ttsSkipBots && msg.bot) return false;
    if (queued >= settings.ttsMaxQueue) return false; // no acumular retraso
    return true;
  }

  let queued = 0;
  function speak(msg, text) {
    let t = text;
    if (settings.ttsSkipLinks) t = t.replace(/https?:\/\/\S+/gi, 'enlace');
    if (t.length > settings.ttsMaxLen) t = t.slice(0, settings.ttsMaxLen) + '…';
    const name = (msg.chatname || '').trim();
    const line = settings.ttsReadName && name ? `${name} dice: ${t}` : t;
    const u = new SpeechSynthesisUtterance(line);
    const v = voices.find((x) => x.voiceURI === settings.ttsVoice);
    if (v) { u.voice = v; u.lang = v.lang; }
    u.rate = settings.ttsRate / 100;
    u.volume = settings.ttsVolume / 100;
    queued++;
    u.onend = u.onerror = () => { queued = Math.max(0, queued - 1); };
    synth.speak(u);
  }

  function skip() { synth.cancel(); queued = 0; }

  // ---------- Lista de comentarios ----------
  function addToList(msg, text, read) {
    const list = $('chatList');
    const li = document.createElement('li');
    li.className = 'chat-item' + (read ? ' read' : '');
    const who = document.createElement('span');
    who.className = 'chat-name';
    who.textContent = msg.chatname || '¿?';
    const plat = document.createElement('span');
    plat.className = 'chat-plat';
    plat.textContent = msg.type || '';
    const body = document.createElement('span');
    body.className = 'chat-text';
    body.textContent = text;
    li.append(plat, who, body);
    if (msg.hasDonation) {
      const d = document.createElement('span');
      d.className = 'chat-don';
      d.textContent = msg.hasDonation;
      li.appendChild(d);
    }
    list.prepend(li);
    while (list.children.length > MAX_LIST) list.lastChild.remove();
    $('chatEmpty').hidden = true;
  }

  // m = { platform, id, name, text, donation } (de chat-sources.js)
  function handle(m) {
    if (!m || typeof m !== 'object') return;
    const msg = { type: PLAT_NAME[m.platform] || m.platform || '', id: m.id, chatname: m.name, hasDonation: m.donation, bot: BOTS.test(m.name || '') };
    if (msg.id != null) {
      const key = `${m.platform}:${msg.id}`;
      if (seen.has(key)) return;
      seen.add(key);
      if (seen.size > 500) seen.delete(seen.values().next().value);
    }
    const text = String(m.text || '').replace(/\s+/g, ' ').trim();
    const read = shouldRead(msg, text);
    addToList(msg, text, read);
    if (read) speak(msg, text);
  }

  // ---------- Conexión ----------
  const states = {}; // plataforma → { state, text }
  function setStatus(txt, state) {
    const el = $('chatStatus');
    el.textContent = txt;
    el.className = 'chat-status ' + (state || '');
  }
  function updateOverall() {
    if (!settings.chatOn) { setStatus('Desconectado.', 'off'); return; }
    const active = PLATFORMS.filter((p) => settings.chatSources[p].on && settings.chatSources[p].channel.trim());
    if (!active.length) { setStatus('Marca al menos una plataforma y escribe tu canal.', 'off'); return; }
    const on = active.filter((p) => states[p]?.state === 'on');
    if (on.length) setStatus('Conectado: ' + on.map((p) => PLAT_NAME[p]).join(', ') + (on.length < active.length ? ' (los demás, esperando)' : '') + '.', 'on');
    else setStatus('Conectando…', 'wait');
  }
  api.onChatStatus(({ platform, state, text }) => {
    states[platform] = { state, text };
    const el = $('src_' + platform + '_st');
    if (el) { el.textContent = text; el.className = 'src-st ' + state; }
    updateOverall();
  });
  api.onChatMessage(handle);

  function apply() {
    api.setChat({ on: !!settings.chatOn, sources: settings.chatSources });
    updateOverall();
  }
  const connect = () => { settings.chatOn = true; $('chatOn').checked = true; save(); apply(); };
  const disconnect = () => { settings.chatOn = false; $('chatOn').checked = false; save(); apply(); };

  // ---------- Controles ----------
  // Ajustes: { chatOn, chatSources: { twitch: { on, channel }, … } }. Se borran los de Social Stream Ninja.
  if (!settings.chatSources) {
    settings.chatSources = {};
    settings.chatOn = !!settings.ssnOn;
  }
  for (const p of PLATFORMS) settings.chatSources[p] = { on: false, channel: '', ...(settings.chatSources[p] || {}) };
  delete settings.ssnSession; delete settings.ssnOn;
  save();
  for (const p of PLATFORMS) {
    const on = $('src_' + p + '_on'), ch = $('src_' + p + '_ch');
    on.checked = settings.chatSources[p].on;
    ch.value = settings.chatSources[p].channel;
    on.addEventListener('change', () => { settings.chatSources[p].on = on.checked; save(); apply(); });
    ch.addEventListener('change', () => {
      settings.chatSources[p].channel = ch.value.trim();
      if (ch.value.trim()) { settings.chatSources[p].on = true; on.checked = true; }
      save(); apply();
    });
    ch.addEventListener('keydown', (e) => { if (e.key === 'Enter') ch.blur(); });
  }

  const bindT = (id, key, fn) => {
    const el = $(id);
    el.checked = !!settings[key];
    el.addEventListener('change', () => { settings[key] = el.checked; save(); fn && fn(el.checked); });
  };
  const bindR = (id, key, fmt) => {
    const el = $(id), out = $(id + 'Out');
    el.value = settings[key];
    const show = () => { out.textContent = fmt(Number(el.value)); };
    show();
    el.addEventListener('input', () => { settings[key] = Number(el.value); show(); save(); });
  };
  bindT('chatOn', 'chatOn', apply);
  bindT('ttsOn', 'ttsOn', (on) => { if (!on) skip(); });
  bindT('ttsReadName', 'ttsReadName');
  bindT('ttsSkipCommands', 'ttsSkipCommands');
  bindT('ttsSkipBots', 'ttsSkipBots');
  bindT('ttsSkipLinks', 'ttsSkipLinks');
  bindR('ttsRate', 'ttsRate', (v) => (v / 100).toFixed(1) + '×');
  bindR('ttsVolume', 'ttsVolume', (v) => v + '%');
  bindR('ttsMaxLen', 'ttsMaxLen', (v) => v + ' letras');
  bindR('ttsMaxQueue', 'ttsMaxQueue', (v) => v + ' en espera');
  $('ttsVoice').addEventListener('change', (e) => { settings.ttsVoice = e.target.value; save(); });
  $('ttsSkip').addEventListener('click', skip);
  $('ttsTest').addEventListener('click', () => speak({ chatname: 'GALLETITA' }, 'Así sonarán los comentarios de tu chat.'));
  $('chatClear').addEventListener('click', () => { $('chatList').textContent = ''; $('chatEmpty').hidden = false; });

  apply();

  return { skip, handle, connect, disconnect, isOpen: () => PLATFORMS.some((p) => states[p]?.state === 'on'), states: () => states, voices: () => voices };
}
