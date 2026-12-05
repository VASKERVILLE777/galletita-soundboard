// GALLETITA 💗 — interfaz
import { AudioEngine } from './audio-engine.js';
import { setupChat } from './chat.js';

const api = window.resonar;
const $ = (id) => document.getElementById(id);
const SMOKE = new URLSearchParams(location.search).has('smoke');

const DEFAULTS = {
  outputs: null,        // dispositivos donde suenan los sonidos (deviceId); null = aún sin elegir
  sfxVolume: 100,
  exclusive: true,      // un solo sonido a la vez
  globalHotkeys: true,  // atajos que funcionan con la app en segundo plano
  hotkeys: {},
  // Chat en vivo (Social Stream Ninja) y lectura en voz alta
  chatOn: false,
  chatSources: null,     // { twitch: { on, channel }, kick, youtube, tiktok }
  ttsOn: true,
  ttsVoice: '',
  ttsRate: 110,
  ttsVolume: 100,
  ttsReadName: true,
  ttsSkipCommands: true,
  ttsSkipBots: true,
  ttsSkipLinks: true,
  ttsMaxLen: 200,
  ttsMaxQueue: 5,
};

let boards = [];          // [{ id, name, sounds }]
let activeBoardId = null;
let sounds = [];          // sonidos de la soundboard activa (mismo array que activeBoard().sounds)
let settings = { ...DEFAULTS };
const engine = new AudioEngine();
let chatCtl = null; // control del chat en vivo
const playInfo = new Map(); // id → { start, duration }

// ---------------- Persistencia ----------------
let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => api.saveLibrary({ boards, activeBoardId, settings }), 250);
}

// ---------------- Soundboards (pestañas) ----------------
const activeBoard = () => boards.find((b) => b.id === activeBoardId) || boards[0];

function askName(title, initial = '') {
  const dlg = $('renameDlg');
  const input = $('renameInput');
  $('renameTitle').textContent = title;
  input.value = initial;
  dlg.returnValue = '';
  dlg.showModal();
  input.select();
  // Enter guarda (sin esto, el formulario usaba el primer botón, «Cancelar»).
  input.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); dlg.close('ok'); } };
  return new Promise((resolve) => {
    dlg.onclose = () => {
      const v = input.value.trim();
      resolve(dlg.returnValue === 'ok' && v ? v : null);
    };
  });
}

function selectBoard(id) {
  const b = boards.find((x) => x.id === id);
  if (!b) return;
  activeBoardId = b.id;
  sounds = b.sounds;
  $('search').value = '';
  if (selecting) { selected.clear(); updateSelectBar(); } // la selección es de una sola soundboard
  updateBoardTitle();
  renderGrid();
  // Al elegir una soundboard se muestra su vista.
  document.querySelector('.nav-item[data-view="board"]')?.click();
  save();
}

async function newBoard() {
  const name = await askName('Nueva soundboard', `Soundboard ${boards.length + 1}`);
  if (!name) return;
  const b = { id: crypto.randomUUID(), name, sounds: [] };
  boards.push(b);
  renderTabs();
  selectBoard(b.id);
  toast(`Soundboard «${name}» creada. Agrégale sonidos.`);
}

async function renameBoard(b) {
  const name = await askName('Renombrar soundboard', b.name);
  if (!name) return;
  b.name = name;
  save(); renderTabs();
}

function deleteBoard(b) {
  if (boards.length <= 1) { toast('Debe quedar al menos una soundboard.'); return; }
  if (!confirm(`¿Eliminar la soundboard «${b.name}» y sus ${b.sounds.length} sonido(s)? No se puede deshacer.`)) return;
  for (const s of b.sounds) {
    engine.stop(s.id);
    engine.forget(mediaUrl(s.audio));
  }
  const idx = boards.indexOf(b);
  boards.splice(idx, 1);
  releaseFiles(b.sounds.flatMap((s) => [s.audio, s.image]));
  renderTabs();
  if (activeBoardId === b.id) selectBoard(boards[Math.max(0, idx - 1)].id);
  else save();
  syncHotkeys();
}

// Paleta de 32 colores para el nombre de cada soundboard.
const PALETTE = [
  '#ffffff', '#ff4d4d', '#ff7a45', '#ffa940', '#ffc53d', '#ffec3d', '#bae637', '#73d13d',
  '#36cfc9', '#40a9ff', '#597ef7', '#9254de', '#f759ab', '#ff85c0', '#ffadd2', '#ffd6e7',
  '#d4380d', '#d46b08', '#d48806', '#7cb305', '#389e0d', '#08979c', '#096dd9', '#1d39c4',
  '#531dab', '#c41d7f', '#eb2f96', '#a0d911', '#13c2c2', '#2f54eb', '#ff9c6e', '#b37feb',
];

// Lista vertical de soundboards en la barra lateral.
function renderTabs() {
  const list = $('boardList');
  list.textContent = '';
  for (const b of boards) {
    const li = document.createElement('li');
    li.className = 'board-item' + (b.id === activeBoardId ? ' active' : '');
    li.dataset.id = b.id;
    li.title = 'Clic para abrir · doble clic para renombrar';

    const name = document.createElement('span');
    name.className = 'board-name';
    name.textContent = b.name;
    if (b.color) name.style.color = b.color;
    const count = document.createElement('span');
    count.className = 'board-count';
    count.textContent = b.sounds.length;
    const tools = document.createElement('span');
    tools.className = 'board-tools';
    tools.append(
      iconBtn('🎨', 'Color del nombre', (ev) => openPalette(b, ev)),
      iconBtn('✎', 'Renombrar', () => renameBoard(b)),
      iconBtn('✕', 'Eliminar', () => deleteBoard(b), 'danger'),
    );
    li.append(name, count, tools);
    li.addEventListener('click', () => selectBoard(b.id));
    li.addEventListener('dblclick', () => renameBoard(b));
    list.appendChild(li);
  }
  updateBoardTitle();
}

function updateBoardTitle() {
  const b = activeBoard();
  if (!b) return;
  $('boardTitle').textContent = b.name;
  $('boardTitle').style.color = b.color || '';
  document.querySelectorAll('.board-item').forEach((li) => li.classList.toggle('active', li.dataset.id === b.id));
}

let paletteBoard = null;
function openPalette(b, ev) {
  paletteBoard = b;
  const pal = $('palette');
  const grid = $('paletteGrid');
  grid.textContent = '';
  for (const c of PALETTE) {
    const sw = document.createElement('button');
    sw.className = 'swatch' + ((b.color || '#ffffff') === c ? ' selected' : '');
    sw.style.background = c;
    sw.title = c;
    sw.addEventListener('click', () => setBoardColor(c === '#ffffff' ? null : c));
    grid.appendChild(sw);
  }
  pal.hidden = false;
  const r = (ev?.currentTarget || ev?.target)?.getBoundingClientRect?.() || { right: 240, top: 120 };
  pal.style.left = Math.min(window.innerWidth - pal.offsetWidth - 10, r.right + 8) + 'px';
  pal.style.top = Math.min(window.innerHeight - pal.offsetHeight - 10, Math.max(10, r.top - 20)) + 'px';
}
function setBoardColor(c) {
  if (!paletteBoard) return;
  paletteBoard.color = c;
  $('palette').hidden = true;
  save(); renderTabs();
}
$('paletteReset').addEventListener('click', () => setBoardColor(null));
document.addEventListener('mousedown', (e) => {
  const pal = $('palette');
  if (!pal.hidden && !pal.contains(e.target) && !e.target.closest('.board-tools')) pal.hidden = true;
});
$('newBoardBtn').addEventListener('click', newBoard);

const mediaUrl = (name) => `app://local/library/${encodeURIComponent(name)}`;

function toast(msg, ms = 3200) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { t.hidden = true; }, ms);
}

// ---------------- Navegación ----------------
document.querySelectorAll('.nav-item').forEach((b) => {
  b.addEventListener('click', () => {
    document.querySelectorAll('.nav-item').forEach((x) => x.classList.toggle('active', x === b));
    document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-' + b.dataset.view));
  });
});

// ---------------- Soundboard ----------------
function hueFor(str) {
  let h = 0;
  for (const c of str) h = (h * 31 + c.charCodeAt(0)) % 360;
  return h;
}
function initials(name) {
  const parts = name.trim().split(/[\s_\-.]+/).filter(Boolean);
  return ((parts[0]?.[0] || '♪') + (parts[1]?.[0] || '')).toUpperCase();
}

function renderGrid() {
  const grid = $('grid');
  const q = $('search').value.trim().toLowerCase();
  grid.textContent = '';
  const list = sounds.filter((s) => !q || s.name.toLowerCase().includes(q));
  $('emptyState').hidden = sounds.length > 0;

  list.forEach((s) => {
    const pad = document.createElement('div');
    pad.className = 'pad' + (engine.isPlaying(s.id) ? ' playing' : '') + (selected.has(s.id) ? ' selected' : '');
    pad.dataset.id = s.id;

    const art = document.createElement('button');
    art.className = 'pad-art';
    art.title = 'Reproducir / detener';
    if (s.image) {
      // Fondo: la misma imagen ampliada y desenfocada; encima, la imagen entera y centrada.
      const bg = document.createElement('img');
      bg.className = 'art-bg';
      bg.src = mediaUrl(s.image);
      bg.alt = '';
      const img = document.createElement('img');
      img.className = 'art-fg';
      img.src = mediaUrl(s.image);
      img.alt = '';
      art.append(bg, img);
    } else {
      const h = hueFor(s.id);
      const ini = document.createElement('span');
      ini.className = 'initials';
      ini.textContent = initials(s.name);
      art.appendChild(ini);
    }
    const ind = document.createElement('span');
    ind.className = 'play-ind';
    ind.textContent = engine.isPlaying(s.id) ? '■' : '▶';
    art.appendChild(ind);
    if (s.hotkey) {
      const key = document.createElement('span');
      key.className = 'key bound';
      key.textContent = prettyAccel(s.hotkey);
      key.title = 'Atajo asignado';
      art.appendChild(key);
    }
    const prog = document.createElement('div');
    prog.className = 'progress';
    art.appendChild(prog);
    const check = document.createElement('span');
    check.className = 'sel-check';
    art.appendChild(check);
    art.addEventListener('click', () => (selecting ? toggleSelected(s) : toggleSound(s)));

    const body = document.createElement('div');
    body.className = 'pad-body';
    const name = document.createElement('div');
    name.className = 'pad-name';
    name.textContent = s.name;
    name.title = s.name;

    const tools = document.createElement('div');
    tools.className = 'pad-tools';
    const vol = document.createElement('input');
    vol.type = 'range'; vol.min = 0; vol.max = 150; vol.value = Math.round((s.volume ?? 1) * 100);
    vol.title = `Volumen de este sonido: ${vol.value}%`;
    vol.addEventListener('input', () => {
      s.volume = vol.value / 100;
      vol.title = `Volumen de este sonido: ${vol.value}%`;
      engine.setSoundVolume(s.id, s.volume);
      save();
    });
    tools.append(
      vol,
      iconBtn('⌨', s.hotkey ? `Atajo: ${prettyAccel(s.hotkey)} (clic para cambiar)` : 'Asignar atajo de teclado', () => bindSound(s), s.hotkey ? 'on' : ''),
      iconBtn('🖼', 'Cambiar imagen', () => changeImage(s)),
      iconBtn('✎', 'Renombrar', () => renameSound(s)),
      iconBtn('✕', 'Eliminar', () => deleteSound(s), 'danger'),
    );
    if (s.image) tools.insertBefore(iconBtn('⌫', 'Quitar imagen', () => removeImage(s)), tools.children[3]);

    body.append(name, tools);
    pad.append(art, body);

    // Arrastrar una imagen sobre un sonido para asignarla
    pad.addEventListener('dragover', (e) => { e.preventDefault(); e.stopPropagation(); pad.classList.add('drop-target'); });
    pad.addEventListener('dragleave', () => pad.classList.remove('drop-target'));
    pad.addEventListener('drop', async (e) => {
      e.preventDefault(); e.stopPropagation();
      pad.classList.remove('drop-target');
      document.body.classList.remove('dragging');
      const file = e.dataTransfer.files[0];
      if (!file) return;
      if (file.type.startsWith('image/')) {
        const stored = await api.addImagePath(api.pathForFile(file));
        if (stored) setImage(s, stored);
      } else {
        await addFiles(e.dataTransfer.files);
      }
    });

    grid.appendChild(pad);
  });
  const count = document.querySelector(".board-item.active .board-count");
  if (count) count.textContent = sounds.length;
}

function iconBtn(text, title, onClick, extra = '') {
  const b = document.createElement('button');
  b.className = 'icon-btn ' + extra;
  b.textContent = text;
  b.title = title;
  b.addEventListener('click', (e) => { e.stopPropagation(); onClick(e); });
  return b;
}

function padEl(id) { return document.querySelector(`.pad[data-id="${id}"]`); }
function markPlaying(id, on) {
  const p = padEl(id);
  if (!p) return;
  p.classList.toggle('playing', on);
  const ind = p.querySelector('.play-ind');
  if (ind) ind.textContent = on ? '■' : '▶';
  if (!on) { const pr = p.querySelector('.progress'); if (pr) pr.style.width = '0'; }
}

// ---------------- Reproducción ----------------
let lastId = null;   // último sonido reproducido (para iniciar / anterior / siguiente)
let paused = null;   // { id, offset } cuando está en pausa

function findSound(id) {
  for (const b of boards) {
    const s = b.sounds.find((x) => x.id === id);
    if (s) return { s, board: b };
  }
  return null;
}

async function playSound(s, offset = 0) {
  paused = null;
  lastId = s.id;
  const p = padEl(s.id);
  p?.classList.add('loading');
  try {
    const ok = await engine.play(s.id, mediaUrl(s.audio), s.volume ?? 1, () => {
      if (!engine.isPlaying(s.id)) { playInfo.delete(s.id); markPlaying(s.id, false); }
    }, { exclusive: settings.exclusive, offset });
    if (!ok) return;
    const info = engine.info(s.id);
    playInfo.set(s.id, { start: info.startedAt, duration: info.duration });
    markPlaying(s.id, true);
  } catch (err) {
    toast(`No se pudo reproducir «${s.name}»: ${err.message || err}`);
  } finally {
    p?.classList.remove('loading');
  }
}

async function toggleSound(s) {
  if (engine.isPlaying(s.id)) { engine.stop(s.id); paused = null; return; }
  await playSound(s);
}

function stopPlayback() { paused = null; engine.stopAll(); }

function startPlayback() {
  if (paused) return pauseResume();
  if (engine.playing.size) return;
  const f = lastId && findSound(lastId);
  const s = f ? f.s : sounds[0];
  if (s) playSound(s);
}

function pauseResume() {
  if (lastId && engine.isPlaying(lastId)) {
    paused = { id: lastId, offset: engine.position(lastId) };
    engine.stop(lastId);
    toast('⏸ En pausa', 1200);
  } else if (paused) {
    const f = findSound(paused.id);
    if (f) playSound(f.s, paused.offset);
  } else startPlayback();
}

function stepSound(dir) {
  const list = activeBoard().sounds;
  if (!list.length) return;
  const i = list.findIndex((x) => x.id === lastId);
  const n = i < 0 ? (dir > 0 ? 0 : list.length - 1) : (i + dir + list.length) % list.length;
  playSound(list[n]);
}

// ---------------- Atajos de teclado (key binds) ----------------
const ACTIONS = [
  { id: 'stop', label: 'Detener reproducción', run: stopPlayback },
  { id: 'start', label: 'Iniciar reproducción', run: startPlayback },
  { id: 'pause', label: 'Pausar / reanudar reproducción', run: pauseResume },
  { id: 'prev', label: 'Reproducir sonido anterior', run: () => stepSound(-1) },
  { id: 'next', label: 'Reproducir sonido siguiente', run: () => stepSound(1) },
  { id: 'chatSkip', label: 'Saltar comentario del chat (lectura en voz alta)', run: () => chatCtl?.skip() },
];

const CODE_KEYS = {
  Space: 'Space', Tab: 'Tab', Enter: 'Enter', NumpadEnter: 'Enter', Backspace: 'Backspace', Delete: 'Delete',
  Insert: 'Insert', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown', Escape: 'Esc',
  ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
  Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Semicolon: ';', Quote: "'", Comma: ',',
  Period: '.', Slash: '/', Backslash: '\\', Backquote: '`',
  NumpadAdd: 'numadd', NumpadSubtract: 'numsub', NumpadMultiply: 'nummult', NumpadDivide: 'numdiv', NumpadDecimal: 'numdec',
  MediaPlayPause: 'MediaPlayPause', MediaTrackNext: 'MediaNextTrack', MediaTrackPrevious: 'MediaPreviousTrack', MediaStop: 'MediaStop',
};
function keyFromCode(code) {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit\d$/.test(code)) return code.slice(5);
  if (/^F\d{1,2}$/.test(code)) return code;
  if (/^Numpad\d$/.test(code)) return 'num' + code.slice(6);
  return CODE_KEYS[code] || null;
}
// Convierte una pulsación en un atajo estilo "Ctrl+Shift+F1".
function accelFromEvent(e) {
  const key = keyFromCode(e.code);
  if (!key) return null;
  const mods = [];
  if (e.ctrlKey) mods.push('Ctrl');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  if (e.metaKey) mods.push('Super');
  return [...mods, key].join('+');
}
// Tecla suelta de escribir o moverse: como atajo global, deja de escribirse en las demás apps.
function blocksTyping(accel) {
  const parts = accel.split('+');
  if (parts.some((m) => m === 'Ctrl' || m === 'Alt' || m === 'Super')) return false;
  return /^[A-Z0-9]$|^(Space|Enter|Tab|Backspace|Delete|Esc|Up|Down|Left|Right)$|^[-=[\];',./\\`]$/.test(parts[parts.length - 1]);
}
function prettyAccel(accel) {
  if (!accel) return '';
  const names = { Up: '↑', Down: '↓', Left: '←', Right: '→', Space: 'Espacio', Esc: 'Esc', Super: 'Win', Delete: 'Supr', Insert: 'Insert', Backspace: 'Retroceso' };
  return accel.split('+').map((p) => names[p] || p.replace(/^num(\d)$/, 'Num $1').replace(/^num(add|sub|mult|div|dec)$/, (_, o) => 'Num ' + { add: '+', sub: '−', mult: '×', div: '÷', dec: '.' }[o])).join(' + ');
}

let globalSet = new Set(); // atajos registrados como globales en el proceso principal
let capturing = false;

function hotkeyMap() {
  const m = new Map();
  for (const a of ACTIONS) if (settings.hotkeys[a.id]) m.set(settings.hotkeys[a.id], { type: 'action', action: a });
  for (const b of boards) for (const s of b.sounds) if (s.hotkey) m.set(s.hotkey, { type: 'sound', id: s.id });
  return m;
}

async function syncHotkeys() {
  const list = [...hotkeyMap().keys()];
  const registered = await api.setHotkeys({ list, global: settings.globalHotkeys });
  globalSet = new Set(registered || []);
  renderSettings();
}

function handleAccel(accel) {
  if (capturing) return false;
  const t = hotkeyMap().get(accel);
  if (!t) return false;
  if (t.type === 'action') t.action.run();
  else { const f = findSound(t.id); if (f) toggleSound(f.s); }
  return true;
}
api.onHotkey((accel) => handleAccel(accel));

// Los atajos globales se pausan mientras capturas una tecla o escribes en GALLETITA
// (buscador, nombres, Session ID…), para que p. ej. «1» se pueda escribir ahí.
let typingInApp = false, suspendedNow = false;
const isTextField = (el) => el && el.matches && el.matches('input:not([type=range]):not([type=checkbox]), textarea, select');
function updateSuspend() {
  const want = capturing || typingInApp;
  if (want !== suspendedNow) { suspendedNow = want; api.suspendHotkeys(want); }
}
document.addEventListener('focusin', (e) => { typingInApp = isTextField(e.target); updateSuspend(); });
document.addEventListener('focusout', () => setTimeout(() => { typingInApp = isTextField(document.activeElement); updateSuspend(); }, 0));
window.addEventListener('blur', () => { typingInApp = false; updateSuspend(); }); // fuera de la app: atajos activos
window.addEventListener('focus', () => { typingInApp = isTextField(document.activeElement); updateSuspend(); });

// Diálogo para capturar una tecla o combinación.
function captureKey(title) {
  const dlg = $('keyDlg');
  $('keyTitle').textContent = title;
  $('keyPreview').textContent = 'Pulsa una tecla o combinación…';
  capturing = true;
  updateSuspend();
  dlg.returnValue = '';
  dlg.showModal();
  return new Promise((resolve) => {
    let result;
    const onKey = (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.code === 'Escape' && !e.ctrlKey && !e.altKey && !e.shiftKey) { dlg.close('cancel'); return; }
      const a = accelFromEvent(e);
      if (!a) { $('keyPreview').textContent = 'Pulsa también una tecla (no solo Ctrl/Alt/Shift)…'; return; }
      result = a;
      dlg.close('ok');
    };
    dlg.addEventListener('keydown', onKey, true);
    dlg.onclose = () => {
      dlg.removeEventListener('keydown', onKey, true);
      capturing = false;
      updateSuspend();
      if (dlg.returnValue === 'ok') resolve(result);
      else if (dlg.returnValue === 'clear') resolve('');
      else resolve(null);
    };
  });
}

// Quita un atajo de quien lo tenga (sonido o acción) antes de asignarlo a otro.
function releaseAccel(accel, keep) {
  if (!accel) return;
  for (const a of ACTIONS) if (settings.hotkeys[a.id] === accel && keep !== a.id) {
    settings.hotkeys[a.id] = ''; toast(`El atajo ${prettyAccel(accel)} se quitó de «${a.label}».`);
  }
  for (const b of boards) for (const s of b.sounds) if (s.hotkey === accel && keep !== s.id) {
    s.hotkey = ''; toast(`El atajo ${prettyAccel(accel)} se quitó de «${s.name}».`);
  }
}

function describeScope(accel) {
  if (!accel) return '';
  if (!settings.globalHotkeys) return 'solo con la app activa';
  if (!globalSet.has(accel)) return 'no disponible como global (otra app lo usa)';
  return blocksTyping(accel) ? 'global · esa tecla no se escribe en otras apps' : 'global';
}

async function bindSound(s) {
  const a = await captureKey(`Atajo para «${s.name}»`);
  if (a === null) return;
  releaseAccel(a, s.id);
  s.hotkey = a;
  save(); renderGrid(); await syncHotkeys();
  if (a) toast(`«${s.name}» → ${prettyAccel(a)} (${describeScope(a)})`);
}

async function bindAction(action) {
  const a = await captureKey(`Atajo para «${action.label}»`);
  if (a === null) return;
  releaseAccel(a, action.id);
  settings.hotkeys[action.id] = a;
  save(); renderGrid(); await syncHotkeys();
}

function renderSettings() {
  const tbody = $('actionRows');
  if (!tbody) return;
  tbody.textContent = '';
  for (const a of ACTIONS) tbody.appendChild(hotkeyRow(a.label, '', settings.hotkeys[a.id], () => bindAction(a), () => {
    settings.hotkeys[a.id] = ''; save(); syncHotkeys();
  }));
  const sb = $('soundRows');
  sb.textContent = '';
  let any = false;
  for (const b of boards) for (const s of b.sounds) {
    if (!s.hotkey) continue; // solo los sonidos con atajo
    any = true;
    sb.appendChild(hotkeyRow(s.name, b.name, s.hotkey, () => bindSound(s), () => {
      s.hotkey = ''; save(); renderGrid(); syncHotkeys();
    }));
  }
  $('soundRowsEmpty').hidden = any;
}

function hotkeyRow(label, board, accel, onAssign, onClear) {
  const tr = document.createElement('tr');
  tr.title = 'Clic para asignar un atajo';
  const c1 = document.createElement('td');
  c1.textContent = label;
  if (board) { const sm = document.createElement('small'); sm.textContent = '  ·  ' + board; c1.appendChild(sm); }
  const c2 = document.createElement('td');
  c2.className = 'hk';
  if (accel) {
    const k = document.createElement('kbd'); k.textContent = prettyAccel(accel); c2.appendChild(k);
    const sc = document.createElement('small'); sc.textContent = ' ' + describeScope(accel); c2.appendChild(sc);
  } else c2.innerHTML = '<span class="none">— sin asignar —</span>';
  const c3 = document.createElement('td');
  c3.className = 'hk-actions';
  if (accel) c3.appendChild(iconBtn('✕', 'Quitar atajo', onClear, 'danger'));
  tr.append(c1, c2, c3);
  tr.addEventListener('click', onAssign);
  return tr;
}

async function addFiles(fileList) {
  const paths = [...fileList].map((f) => api.pathForFile(f)).filter(Boolean);
  const added = await api.addSoundPaths(paths);
  if (!added.length) { toast('No se encontró ningún archivo de audio compatible.'); return; }
  sounds.push(...added);
  save(); renderGrid();
  toast(`${added.length} sonido(s) agregado(s). Usa 🖼 para ponerles imagen.`);
}

$('addSoundBtn').addEventListener('click', async () => {
  const added = await api.pickSounds();
  if (!added.length) return;
  sounds.push(...added);
  save(); renderGrid();
  toast(`${added.length} sonido(s) agregado(s). Usa 🖼 para ponerles imagen.`);
});

async function changeImage(s) {
  const stored = await api.pickImage();
  if (stored) setImage(s, stored);
}
// Borra archivos de la biblioteca que ya no usa ningún sonido (varias pueden compartir imagen).
function releaseFiles(names) {
  const used = new Set();
  for (const b of boards) for (const x of b.sounds) { used.add(x.audio); if (x.image) used.add(x.image); }
  const free = [...new Set(names)].filter((n) => n && !used.has(n));
  if (free.length) api.deleteFiles(free);
}
function setImage(s, stored) {
  const old = s.image;
  s.image = stored;
  if (old) releaseFiles([old]);
  save(); renderGrid();
}
function removeImage(s) {
  const old = s.image;
  s.image = null;
  releaseFiles([old]);
  save(); renderGrid();
}

async function renameSound(s) {
  const v = await askName('Renombrar sonido', s.name);
  if (v) { s.name = v; save(); renderGrid(); }
}

function deleteSound(s) {
  if (!confirm(`¿Eliminar «${s.name}» de esta soundboard?`)) return;
  engine.stop(s.id);
  engine.forget(mediaUrl(s.audio));
  const i = sounds.indexOf(s);
  if (i >= 0) sounds.splice(i, 1);
  releaseFiles([s.audio, s.image]);
  save(); renderGrid(); renderTabs(); syncHotkeys();
}

$('stopAllBtn').addEventListener('click', () => stopPlayback());

// ---------------- Selección de varios sonidos ----------------
let selecting = false;
const selected = new Set(); // ids
function setSelecting(on) {
  selecting = on;
  selected.clear();
  document.body.classList.toggle('selecting', on);
  $('selectBtn').classList.toggle('on', on);
  $('selectBtn').textContent = on ? '✕ Cancelar selección' : '☑ Seleccionar';
  $('selectBar').hidden = !on;
  updateSelectBar();
  renderGrid();
}
function toggleSelected(s) {
  if (selected.has(s.id)) selected.delete(s.id); else selected.add(s.id);
  padEl(s.id)?.classList.toggle('selected', selected.has(s.id));
  updateSelectBar();
}
function selectedSounds() { return sounds.filter((s) => selected.has(s.id)); }
function updateSelectBar() {
  const n = selected.size;
  $('selCount').textContent = n === 1 ? '1 sonido seleccionado' : n + ' sonidos seleccionados';
  for (const id of ['selImage', 'selNoImage', 'selDelete']) $(id).disabled = n === 0;
  $('selNoImage').disabled = !selectedSounds().some((s) => s.image);
  const visible = [...document.querySelectorAll('#grid .pad')].map((p) => p.dataset.id);
  const all = visible.length > 0 && visible.every((id) => selected.has(id));
  $('selAll').textContent = all ? 'Quitar todos' : 'Seleccionar todos';
}
$('selectBtn').addEventListener('click', () => setSelecting(!selecting));
// Un clic en cualquier otra parte del programa termina la selección.
document.addEventListener('click', (e) => {
  if (!selecting || !e.isTrusted) return;
  if (e.target.closest('.pad-art, #selectBar, #selectBtn, dialog')) return;
  setSelecting(false);
});
$('selAll').addEventListener('click', () => {
  const visible = [...document.querySelectorAll('#grid .pad')].map((p) => p.dataset.id);
  const all = visible.every((id) => selected.has(id));
  for (const id of visible) all ? selected.delete(id) : selected.add(id);
  renderGrid(); updateSelectBar();
});
$('selImage').addEventListener('click', async () => {
  const list = selectedSounds();
  if (!list.length) return;
  const stored = await api.pickImage();
  if (!stored) return;
  const old = list.map((s) => s.image);
  for (const s of list) s.image = stored; // la misma imagen para todos (un solo archivo)
  releaseFiles(old);
  save(); renderGrid();
  toast(`Imagen cambiada en ${list.length} sonido(s).`);
});
$('selNoImage').addEventListener('click', () => {
  const list = selectedSounds().filter((s) => s.image);
  const old = list.map((s) => s.image);
  for (const s of list) s.image = null;
  releaseFiles(old);
  save(); renderGrid(); updateSelectBar();
});
$('selDelete').addEventListener('click', () => {
  const list = selectedSounds();
  if (!list.length) return;
  if (!confirm(`¿Eliminar ${list.length === 1 ? '«' + list[0].name + '»' : list.length + ' sonidos'} de esta soundboard? No se puede deshacer.`)) return;
  const files = [];
  for (const s of list) {
    engine.stop(s.id);
    engine.forget(mediaUrl(s.audio));
    files.push(s.audio, s.image);
    const i = sounds.indexOf(s);
    if (i >= 0) sounds.splice(i, 1);
  }
  releaseFiles(files);
  save(); renderTabs(); syncHotkeys();
  toast(`${list.length} sonido(s) eliminado(s).`);
  setSelecting(false);
});
$('search').addEventListener('input', renderGrid);

// Arrastrar archivos de audio a la ventana
let dragDepth = 0;
window.addEventListener('dragenter', (e) => { e.preventDefault(); dragDepth++; document.body.classList.add('dragging'); });
window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dragging'); } });
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', async (e) => {
  e.preventDefault();
  dragDepth = 0;
  document.body.classList.remove('dragging');
  if (e.dataTransfer.files.length) await addFiles(e.dataTransfer.files);
});

// Atajos de teclado
// Con la ventana activa: atajos no globales y Esc.
window.addEventListener('keydown', (e) => {
  if (capturing || e.repeat) return;
  if (e.target.matches('input:not([type=range]), select, textarea') || $('renameDlg').open) return;
  const accel = accelFromEvent(e);
  if (accel && !globalSet.has(accel) && hotkeyMap().has(accel)) { e.preventDefault(); handleAccel(accel); return; }
  if (e.key === 'Escape') { if (selecting) setSelecting(false); else stopPlayback(); }
});

// ---------------- Controles del soundboard ----------------
function bindRange(id, key, fmt, apply) {
  const el = $(id), out = $(id + 'Out');
  el.value = settings[key];
  const show = () => { if (out) out.textContent = fmt(Number(el.value)); };
  show();
  el.addEventListener('input', () => { settings[key] = Number(el.value); show(); apply(settings[key]); save(); });
}
function bindToggle(id, key, apply) {
  const el = $(id);
  el.checked = !!settings[key];
  el.addEventListener('change', () => { settings[key] = el.checked; apply(el.checked); save(); });
}
const pct = (v) => `${v}%`;
const db = (v) => `${v > 0 ? '+' : ''}${v} dB`;

// ---------------- Salidas: en qué dispositivos suenan los sonidos ----------------
const isVirtualDev = (label) => /cable|virtual|voicemeeter|voicemod/i.test(label || '');
let outputDevs = []; // salidas reales (sin «Predeterminado» ni «Comunicaciones»)

async function refreshDevices() {
  const { outputs } = await AudioEngine.listDevices();
  outputDevs = outputs.filter((o) => o.deviceId !== 'default' && o.deviceId !== 'communications');
  const real = (id) => outputDevs.find((o) => o.deviceId === id);
  // «Predeterminado de Windows» se cambia por el dispositivo real que es ahora.
  const defLabel = outputs.find((o) => o.deviceId === 'default')?.label.replace(/^Default - |^Predeterminado - /, '');
  const defId = outputDevs.find((o) => o.label === defLabel)?.deviceId;
  if (settings.outputs == null) {
    // Primera vez (o venía de la versión con dos listas): audífonos + CABLE Input si existe.
    const list = [];
    const head = settings.outputId && settings.outputId !== 'default' ? settings.outputId : defId;
    if (settings.sfxToHead !== false && head) list.push(head);
    const cable = settings.virtualId || outputDevs.find((o) => /^CABLE Input/i.test(o.label))?.deviceId;
    if (settings.sfxToVirt !== false && cable) list.push(cable);
    settings.outputs = list;
    for (const k of ['outputId', 'virtualId', 'virtualChosen', 'sfxToHead', 'sfxToVirt']) delete settings[k];
    save();
  }
  if (settings.outputs.includes('default') && defId) { settings.outputs = settings.outputs.map((id) => (id === 'default' ? defId : id)); save(); }
  renderOutputs();
  return { outputs };
}

function renderOutputs() {
  const box = $('outputList');
  box.textContent = '';
  for (const d of outputDevs) {
    const row = document.createElement('label');
    row.className = 'out-row' + (isVirtualDev(d.label) ? ' virtual' : '');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = settings.outputs.includes(d.deviceId);
    cb.addEventListener('change', () => {
      settings.outputs = cb.checked ? [...settings.outputs, d.deviceId] : settings.outputs.filter((id) => id !== d.deviceId);
      save(); applyOutputs();
    });
    const name = document.createElement('span');
    name.className = 'out-name';
    name.textContent = d.label || 'Salida sin nombre';
    const tag = document.createElement('small');
    tag.textContent = /^CABLE Input/i.test(d.label) ? 'Discord y OBS (CABLE Output)' : isVirtualDev(d.label) ? 'Salida virtual' : 'Altavoces o audífonos';
    row.append(cb, document.createElement('i'), name, tag);
    box.appendChild(row);
  }
  const present = settings.outputs.filter((id) => outputDevs.some((o) => o.deviceId === id));
  const names = present.map((id) => outputDevs.find((o) => o.deviceId === id).label.replace(/\s*\(.*\)\s*$/, ''));
  $('outputSummary').textContent = names.length ? names.join(' · ') : 'ninguna salida';
  $('outputSummary').classList.toggle('none', !names.length);
  const warn = $('deviceWarn');
  if (!outputDevs.some((o) => isVirtualDev(o.label))) {
    warn.hidden = false;
    warn.innerHTML = 'No se detectó un cable de audio virtual. Para que Discord u OBS oigan tus sonidos, instala <b>VB-CABLE</b> (gratis) y márcalo aquí.';
  } else if (!present.length) {
    warn.hidden = false;
    warn.textContent = 'No hay ninguna salida marcada: los sonidos no se oirán en ningún sitio.';
  } else warn.hidden = true;
}

async function applyOutputs() {
  // Las salidas virtuales van primero: la primera recibe el audio directo, sin puente.
  const present = settings.outputs.filter((id) => outputDevs.some((o) => o.deviceId === id));
  const label = (id) => outputDevs.find((o) => o.deviceId === id)?.label;
  present.sort((x, y) => isVirtualDev(label(y)) - isVirtualDev(label(x)));
  renderOutputs();
  try { await engine.setOutputs(present); }
  catch (err) { toast('No se pudo usar alguna salida: ' + (err.message || err)); }
}

$('refreshDevices').addEventListener('click', async () => { await refreshDevices(); applyOutputs(); });
$('outputSummary').addEventListener('click', () => document.querySelector('.nav-item[data-view="settings"]').click());
navigator.mediaDevices.addEventListener('devicechange', async () => { await refreshDevices(); applyOutputs(); });

// Barra de progreso de los sonidos que suenan.
function progressLoop() {
  for (const [id, info] of playInfo) {
    const pr = padEl(id)?.querySelector('.progress');
    if (pr) pr.style.width = Math.min(100, ((engine.ctx.currentTime - info.start) / info.duration) * 100) + '%';
  }
  requestAnimationFrame(progressLoop);
}

// ---------------- Arranque ----------------
async function main() {
  const lib = await api.loadLibrary();
  boards = lib.boards;
  activeBoardId = lib.activeBoardId;
  sounds = activeBoard().sounds;
  settings = { ...DEFAULTS, ...lib.settings };
  settings.hotkeys = { ...(settings.hotkeys || {}) };
  if (!lib.settings.noMicV1) {
    // GALLETITA ya no usa el micrófono: se borran sus ajustes y el atajo de silenciar.
    for (const k of ['inputId', 'inputChosen', 'micVolume', 'muted', 'monitorOn', 'monitorSource', 'monitorVolume', 'voiceVolume',
      'voicePro', 'humFilter', 'humHz', 'eqBass', 'eqMid', 'eqTreble', 'micToVirt', 'bass', 'mid', 'treble', 'nsOn', 'nsIntensity',
      'nsMode', 'bypassSystem', 'gateOn', 'gateThreshold', 'gateReduction', 'gateRelease', 'audioV3', 'audioV4']) delete settings[k];
    delete settings.hotkeys.mute;
    settings.noMicV1 = true;
  }
  renderTabs();

  await engine.init();

  bindRange('sfxVolume', 'sfxVolume', pct, (v) => engine.setSfxVolume(v));
  bindToggle('exclusive', 'exclusive', (v) => { if (v) { const keep = lastId; for (const id of [...engine.playing.keys()]) if (id !== keep) engine.stop(id); } });
  bindToggle('globalHotkeys', 'globalHotkeys', () => syncHotkeys());

  engine.setSfxVolume(settings.sfxVolume);
  renderGrid();
  await syncHotkeys();
  chatCtl = setupChat({ settings, save, toast, $, api });
  save();

  const devs = await refreshDevices();
  await applyOutputs();
  await engine.resume();
  requestAnimationFrame(progressLoop);

  if (SMOKE) {
    // Prueba automática: importa un WAV, lo reproduce y mide el nivel del bus del soundboard.
    const wav = new URLSearchParams(location.search).get('wav');
    const added = await api.addSoundPaths([wav]);
    sounds.push(...added); save(); renderGrid();
    await toggleSound(added[0]);
    await new Promise((r) => setTimeout(r, 700));
    const sfxDb = engine.sfxLevelDb();
    const playing = engine.isPlaying(added[0].id);
    // Varias soundboards: crear, renombrar y comprobar que se guardan.
    const b2 = { id: crypto.randomUUID(), name: 'Prueba 2', sounds: [] };
    boards.push(b2); selectBoard(b2.id);
    b2.name = 'Renombrada'; renderTabs();
    const more = await api.addSoundPaths([wav]); sounds.push(...more); renderGrid();
    await api.saveLibrary({ boards, activeBoardId, settings });
    const reloaded = await api.loadLibrary();
    const savedBoards = reloaded.boards.map((b) => `${b.name}:${b.sounds.length}`);
    // Reproducción exclusiva, pausa/reanudar y atajos.
    const sA = boards[0].sounds[0], sB = b2.sounds[0];
    sB.hotkey = '1'; settings.hotkeys.pause = 'Ctrl+Alt+F11'; settings.hotkeys.next = 'Right'; settings.hotkeys.stop = '-';
    await syncHotkeys(); renderGrid();
    engine.stopAll();
    await playSound(sA); await playSound(sB);
    const exclusiveOk = engine.playing.size === 1 && engine.isPlaying(sB.id);
    pauseResume();
    const pausedOk = !engine.isPlaying(sB.id) && !!paused;
    pauseResume();
    await new Promise((r) => setTimeout(r, 50));
    const resumedOk = engine.isPlaying(sB.id);
    engine.stopAll();
    const smokeHotkeys = { registered: [...globalSet], handled: handleAccel('Ctrl+Alt+F11'), scope1: describeScope('1') };
    // Chat en vivo: conexión real (anónima) al chat de Twitch de un canal y un mensaje simulado.
    settings.ttsOn = false; // sin voz durante la prueba
    settings.chatSources.twitch = { on: true, channel: 'twitch' };
    chatCtl.connect();
    for (let i = 0; i < 80 && !chatCtl.isOpen(); i++) await new Promise((r) => setTimeout(r, 100));
    chatCtl.handle({ platform: 'kick', id: 'p1', name: 'Prueba', text: 'hola desde el chat', donation: '' });
    const smokeChat = { open: chatCtl.isOpen(), status: $('chatStatus').textContent, twitch: $('src_twitch_st').textContent, received: document.querySelector('.chat-item')?.textContent || null };
    chatCtl.disconnect();
    // Selección múltiple: seleccionar todos y comprobar que la barra lo cuenta.
    selectBoard(boards[0].id); setSelecting(true); $('selAll').click();
    const smokeSelect = { count: $('selCount').textContent, marked: document.querySelectorAll('.pad.selected').length };
    if (new URLSearchParams(location.search).get('view') !== 'select') setSelecting(false);
    else { selectBoard(b2.id); setSelecting(true); $('selAll').click(); }
    const smokeView = new URLSearchParams(location.search).get('view');
    if (smokeView) document.querySelector(`.nav-item[data-view="${smokeView}"]`)?.click();
    await new Promise((r) => setTimeout(r, 300));
    api.smokeResult({
      ok: true, smokeSelect, smokeChat, savedBoards, exclusiveOk, pausedOk, resumedOk, smokeHotkeys,
      soundImported: added.length === 1, soundPlaying: playing, sfxLevelDb: Math.round(sfxDb),
      ctxState: engine.ctx.state, activeOutputs: engine.activeOutputs().map((id) => outputDevs.find((o) => o.deviceId === id)?.label), sideStates: engine.sides.map((s) => s.ctx.state),
      outputs: devs.outputs.map((d) => d.label), actions: ACTIONS.map((a) => a.id), sounds: sounds.length,
    });
  }
}

main().catch((err) => {
  console.error(err);
  toast('Error al iniciar: ' + (err.message || err), 10000);
  if (SMOKE) api.smokeResult({ ok: false, error: String(err && err.stack || err) });
});
