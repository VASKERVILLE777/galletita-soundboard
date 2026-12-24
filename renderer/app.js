// GALLETITA 💗 — interfaz
import { AudioEngine } from './audio-engine.js';
import { setupChat } from './chat.js';
import { setupUpdates } from './updates.js';
import { setupRecording } from './recording.js';

const api = window.resonar;
const $ = (id) => document.getElementById(id);
const SMOKE = new URLSearchParams(location.search).has('smoke');

const DEFAULTS = {
  outputs: null,        // dispositivos donde suenan los sonidos (deviceId); null = aún sin elegir
  sfxVolume: 100,
  exclusive: true,      // un solo sonido a la vez
  globalHotkeys: true,  // atajos que funcionan con la app en segundo plano
  hotkeys: {},
  recordingsBoardId: null, // soundboard de las grabaciones (por id: se puede renombrar sin problema)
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
  viewSize: 'medium',    // tamaño de los sonidos: large | medium | small | list
  updateLater: '',       // versión para la que se eligió «Más tarde» (no se vuelve a preguntar sola)
  listSort: null,        // orden en la vista de lista: { by: 'name' | 'date', dir: 'asc' | 'desc' } (null = orden propio)
};

let boards = [];          // [{ id, name, sounds }]
let activeBoardId = null;
let sounds = [];          // sonidos de la soundboard activa (mismo array que activeBoard().sounds)
let settings = { ...DEFAULTS };
const engine = new AudioEngine();
let chatCtl = null; // control del chat en vivo
let recording = null; // grabación de lo que suena en el equipo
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

// Soundboard donde van las grabaciones. Se recuerda por su id, así que cambiarle el nombre no afecta.
// Si no existe (primera grabación, o se eliminó), se crea «Grabaciones».
function recordingsBoard() {
  let b = boards.find((x) => x.id === settings.recordingsBoardId);
  if (!b) {
    b = boards.find((x) => x.name.trim().toLowerCase() === 'grabaciones');
    if (!b) { b = { id: crypto.randomUUID(), name: 'Grabaciones', sounds: [] }; boards.push(b); }
    settings.recordingsBoardId = b.id;
  }
  return b;
}

// Guarda la grabación en su soundboard.
async function storeRecording(s) {
  const b = recordingsBoard();
  b.sounds.push(s);
  renderTabs();
  if (activeBoardId === b.id) renderGrid();
  clearTimeout(saveTimer);
  await api.saveLibrary({ boards, activeBoardId, settings });
}

// Pregunta si se quiere editar ahora (nombre, recorte, volumen…) o dejarla como está.
function askEditRecording(s) {
  const dlg = $('recDlg');
  const b = recordingsBoard();
  $('recDlgText').textContent = `«${s.name}» está en la soundboard «${b.name}». ¿Quieres editarla o dejarla así?`;
  dlg.returnValue = '';
  dlg.onclose = () => {
    if (dlg.returnValue !== 'edit' || !b.sounds.includes(s)) return;
    selectBoard(b.id);
    openPanel(s.id);
    $('spName')?.select(); // lista para escribirle el nombre
  };
  if (!dlg.open) dlg.showModal();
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
    li.addEventListener('click', () => { if (!boardDragJustEnded) selectBoard(b.id); });
    li.addEventListener('dblclick', () => renameBoard(b));
    li.addEventListener('pointerdown', (e) => startBoardDrag(e, li));
    // Soltar sonidos aquí los mueve a esta soundboard.
    li.addEventListener('dragover', (e) => {
      if (!isSoundDrag(e) || b.id === activeBoardId) return;
      e.preventDefault(); e.stopPropagation();
      e.dataTransfer.dropEffect = 'move';
      li.classList.add('drop-target');
    });
    li.addEventListener('dragleave', () => li.classList.remove('drop-target'));
    li.addEventListener('drop', (e) => {
      if (!isSoundDrag(e)) return;
      e.preventDefault(); e.stopPropagation();
      li.classList.remove('drop-target');
      const ids = dragIds || e.dataTransfer.getData(SOUND_DRAG).split(',').filter(Boolean);
      moveSounds(ids, b);
    });
    list.appendChild(li);
  }
  updateBoardTitle();
}

// Reordenar soundboards: mantener presionada una y arrastrarla arriba o abajo.
let boardDragJustEnded = false;
function startBoardDrag(e, li) {
  if (e.button !== 0 || e.target.closest('button')) return;
  const list = $('boardList');
  const startY = e.clientY;
  let origTop = 0, dragging = false;
  const move = (ev) => {
    if (!dragging) {
      if (Math.abs(ev.clientY - startY) < 6) return;
      dragging = true;
      origTop = li.offsetTop;
      li.classList.add('board-dragging');
      document.body.classList.add('reordering-boards');
      try { li.setPointerCapture(e.pointerId); } catch { /* sin captura */ }
    }
    ev.preventDefault();
    // Colocar la soundboard antes de la primera cuya mitad quede debajo del puntero.
    const others = [...list.children].filter((x) => x !== li);
    const before = others.find((x) => { const r = x.getBoundingClientRect(); return ev.clientY < r.top + r.height / 2; });
    if (before ? li.nextElementSibling !== before : list.lastElementChild !== li) list.insertBefore(li, before || null);
    li.style.transform = `translateY(${ev.clientY - startY - (li.offsetTop - origTop)}px)`;
  };
  const up = () => {
    removeEventListener('pointermove', move);
    removeEventListener('pointerup', up);
    removeEventListener('pointercancel', up);
    if (!dragging) return;
    li.style.transform = '';
    li.classList.remove('board-dragging');
    document.body.classList.remove('reordering-boards');
    const order = [...list.children].map((x) => x.dataset.id);
    const changed = order.some((id, i) => boards[i]?.id !== id);
    if (changed) {
      boards.sort((a, b2) => order.indexOf(a.id) - order.indexOf(b2.id));
      save();
    }
    boardDragJustEnded = true;
    setTimeout(() => { boardDragJustEnded = false; }, 0);
    renderTabs();
  };
  addEventListener('pointermove', move);
  addEventListener('pointerup', up);
  addEventListener('pointercancel', up);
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
const DEFAULT_ICON = '../assets/default-sound.png'; // icono de los sonidos sin imagen

// La versión del menú lateral sale de package.json, así siempre coincide.
api.appVersion?.().then((v) => { if (v) $('appVersion').textContent = `Versión ${v}`; });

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
  const list = sortForList(sounds.filter((s) => !q || s.name.toLowerCase().includes(q)));
  $('emptyState').hidden = sounds.length > 0;

  // Encabezado de columnas (solo se ve en la vista de lista, como en el Explorador).
  if (list.length) {
    const head = document.createElement('div');
    head.className = 'list-head';
    head.title = 'Clic para ordenar';
    const sort = settings.listSort;
    for (const [cls, txt, by] of [['lc-name', 'Nombre', 'name'], ['lc-date', 'Fecha de modificación', 'date'], ['lc-type', 'Tipo'], ['lc-size', 'Tamaño']]) {
      const c = document.createElement('span');
      c.className = cls;
      c.textContent = txt;
      if (sort && sort.by === by) {
        const arrow = document.createElement('span');
        arrow.className = 'sort-arrow';
        arrow.textContent = sort.dir === 'desc' ? '˅' : '˄';
        c.appendChild(arrow);
      }
      head.appendChild(c);
    }
    head.addEventListener('click', (e) => { e.stopPropagation(); openSortMenu(e.clientX, e.clientY); });
    grid.appendChild(head);
  }
  loadFileStats(list);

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
      // Sin imagen propia: la galleta plateada por defecto.
      const img = document.createElement('img');
      img.className = 'art-default';
      img.src = DEFAULT_ICON;
      img.alt = '';
      art.appendChild(img);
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
    // Un clic reproduce tras una espera corta; si llega un segundo clic (doble clic)
    // se cancela y solo se abre el panel, sin sonar.
    art.addEventListener('click', (e) => {
      if (selecting) { if (e.detail === 1) toggleSelected(s); return; }
      clearTimeout(clickTimer);
      if (e.detail > 1) return;
      clickTimer = setTimeout(() => toggleSound(s), DBLCLICK_MS);
    });

    const body = document.createElement('div');
    body.className = 'pad-body';
    body.title = 'Doble clic para editar';
    const name = document.createElement('div');
    name.className = 'pad-name';
    name.textContent = s.name;
    name.title = s.name;

    // Línea de información (solo lectura); los controles están en el panel lateral.
    const meta = document.createElement('div');
    meta.className = 'pad-meta';
    meta.innerHTML = padMetaHtml(s);

    // Columnas de la vista de lista: fecha, tipo y tamaño del archivo.
    const cols = document.createElement('div');
    cols.className = 'list-cols';
    const st = fileStats.get(s.audio);
    for (const [cls, txt] of [['lc-date', st ? fmtDate(st.mtime) : ''], ['lc-type', fileType(s.audio)], ['lc-size', st ? fmtSize(st.size) : '']]) {
      const c = document.createElement('span');
      c.className = cls;
      c.textContent = txt;
      cols.appendChild(c);
    }

    body.append(name, meta, cols);
    // Casilla de selección para la vista de lista (en las otras vistas está sobre la imagen).
    const lcheck = document.createElement('span');
    lcheck.className = 'list-check';
    lcheck.addEventListener('click', (e) => { if (selecting) { e.stopPropagation(); toggleSelected(s); } });
    pad.appendChild(lcheck);
    // En la vista de lista toda la fila reproduce con un clic (no solo el icono).
    body.addEventListener('click', (e) => {
      if (!$('grid').classList.contains('size-list')) return;
      if (selecting) { if (e.detail === 1) toggleSelected(s); return; }
      clearTimeout(clickTimer);
      if (e.detail > 1) return;
      clickTimer = setTimeout(() => toggleSound(s), DBLCLICK_MS);
    });
    pad.append(art, body);
    if (s.id === panelId) pad.classList.add('editing');
    pad.addEventListener('contextmenu', (e) => { e.preventDefault(); clearTimeout(clickTimer); openSoundMenu(s, e.clientX, e.clientY); });
    pad.addEventListener('dblclick', (e) => { if (!selecting) { e.preventDefault(); clearTimeout(clickTimer); openPanel(s.id); } });

    // Arrastrar el sonido (o todos los seleccionados) a otra soundboard de la barra lateral.
    pad.draggable = true;
    pad.addEventListener('dragstart', (e) => {
      clearTimeout(clickTimer);
      const ids = selecting && selected.has(s.id) ? selectedSounds().map((x) => x.id) : [s.id];
      dragIds = ids;
      e.dataTransfer.setData(SOUND_DRAG, ids.join(','));
      e.dataTransfer.effectAllowed = 'move';
      const ghost = $('dragGhost');
      ghost.textContent = ids.length === 1 ? s.name : `${ids.length} sonidos`;
      e.dataTransfer.setDragImage(ghost, 12, 12);
      document.body.classList.add('moving-sounds');
      for (const id of ids) padEl(id)?.classList.add('drag-src');
    });
    pad.addEventListener('dragend', () => {
      dragIds = null;
      document.body.classList.remove('moving-sounds');
      document.querySelectorAll('.drag-src').forEach((p) => p.classList.remove('drag-src'));
      document.querySelectorAll('.board-item.drop-target').forEach((li) => li.classList.remove('drop-target'));
    });

    // Arrastrar una imagen sobre un sonido para asignarla
    pad.addEventListener('dragover', (e) => {
      if (!isFileDrag(e)) return;
      e.preventDefault(); e.stopPropagation(); pad.classList.add('drop-target');
    });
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
  renderPanel();
}

// ---------------- Datos de archivo para la vista de lista ----------------
const fileStats = new Map(); // nombre en la biblioteca → { size, mtime }
async function loadFileStats(list) {
  const missing = [...new Set(list.map((s) => s.audio).filter((n) => n && !fileStats.has(n)))];
  if (!missing.length || !api.statFiles) return;
  const res = await api.statFiles(missing);
  for (const n of missing) fileStats.set(n, res[n] || null);
  // Si la lista está ordenada por fecha, reordenar ahora que ya se conocen las fechas.
  if (listSortActive() && settings.listSort.by === 'date') { renderGrid(); return; }
  for (const s of list) {
    const st = fileStats.get(s.audio);
    const row = padEl(s.id);
    if (!st || !row) continue;
    row.querySelector('.list-cols .lc-date').textContent = fmtDate(st.mtime);
    row.querySelector('.list-cols .lc-size').textContent = fmtSize(st.size);
  }
}
// ---------------- Ordenar la vista de lista (clic en los encabezados) ----------------
const listSortActive = () => settings.viewSize === 'list' && settings.listSort && ['name', 'date'].includes(settings.listSort.by);
const nameCollator = new Intl.Collator('es', { numeric: true, sensitivity: 'base' });
function sortForList(list) {
  if (!listSortActive()) return list;
  const { by, dir } = settings.listSort;
  const sign = dir === 'desc' ? -1 : 1;
  const mtime = (s) => fileStats.get(s.audio)?.mtime || 0;
  return [...list].sort((a, b) => sign * (by === 'date' ? mtime(a) - mtime(b) : nameCollator.compare(a.name, b.name)));
}
function openSortMenu(x, y) {
  let menu = $('sortMenu');
  if (!menu) {
    menu = document.createElement('div');
    menu.id = 'sortMenu';
    menu.className = 'view-menu sort-menu';
    document.body.appendChild(menu);
    document.addEventListener('mousedown', (e) => { if (!menu.hidden && !menu.contains(e.target)) menu.hidden = true; });
    window.addEventListener('blur', () => { menu.hidden = true; });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') menu.hidden = true; });
  }
  const sort = settings.listSort || { by: null, dir: 'asc' };
  menu.textContent = '';
  const item = (label, on, fn) => {
    const b = document.createElement('button');
    b.className = on ? 'on' : '';
    const dot = document.createElement('span');
    dot.className = 'vm-dot';
    b.append(dot, label);
    b.addEventListener('click', () => { fn(); menu.hidden = true; save(); renderGrid(); });
    menu.appendChild(b);
  };
  const set = (patch) => { settings.listSort = { by: sort.by || 'name', dir: sort.dir || 'asc', ...patch }; };
  item('Nombre', sort.by === 'name', () => set({ by: 'name' }));
  item('Fecha de modificación', sort.by === 'date', () => set({ by: 'date' }));
  menu.appendChild(Object.assign(document.createElement('div'), { className: 'menu-sep' }));
  item('Ascendente', sort.dir !== 'desc', () => set({ dir: 'asc' }));
  item('Descendente', sort.dir === 'desc', () => set({ dir: 'desc' }));
  menu.hidden = false;
  const r = menu.getBoundingClientRect();
  menu.style.left = Math.min(x, innerWidth - r.width - 8) + 'px';
  menu.style.top = Math.min(y + 4, innerHeight - r.height - 8) + 'px';
}

function fmtDate(ms) {
  const d = new Date(ms);
  const p2 = (n) => String(n).padStart(2, '0');
  const h = d.getHours() % 12 || 12;
  return `${p2(d.getDate())}/${p2(d.getMonth() + 1)}/${d.getFullYear()} ${p2(h)}:${p2(d.getMinutes())} ${d.getHours() < 12 ? 'a. m.' : 'p. m.'}`;
}
function fmtSize(b) {
  if (b < 1024) return `${b} bytes`;
  const units = ['KB', 'MB', 'GB'];
  let v = b / 1024, i = 0;
  while (v >= 1000 && i < units.length - 1) { v /= 1024; i++; }
  const txt = v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2);
  return `${txt} ${units[i]}`;
}
function fileType(name) {
  const ext = (String(name || '').split('.').pop() || '').toUpperCase();
  return ext ? `Audio ${ext}` : 'Audio';
}

// ---------------- Mover sonidos entre soundboards (arrastrar) ----------------
const SOUND_DRAG = 'application/x-galletita-sounds';
let dragIds = null; // ids que se están arrastrando
const isFileDrag = (e) => [...e.dataTransfer.types].includes('Files');
const isSoundDrag = (e) => !!dragIds || [...e.dataTransfer.types].includes(SOUND_DRAG);

function moveSounds(ids, target) {
  const from = activeBoard();
  if (!target || target === from) return;
  const moving = from.sounds.filter((x) => ids.includes(x.id));
  if (!moving.length) return;
  for (const s of moving) {
    from.sounds.splice(from.sounds.indexOf(s), 1);
    target.sounds.push(s);
    selected.delete(s.id);
  }
  if (moving.some((s) => s.id === panelId)) closePanel();
  save(); renderTabs(); renderGrid();
  if (selecting) updateSelectBar();
  toast(moving.length === 1 ? `«${moving[0].name}» movido a «${target.name}».` : `${moving.length} sonidos movidos a «${target.name}».`);
}

// ---------------- Tamaño de los sonidos (vista) ----------------
const VIEW_SIZES = { large: 'Iconos grandes', medium: 'Iconos medianos', small: 'Iconos pequeños', list: 'Lista' };
const VIEW_ICONS = { large: '▢', medium: '▦', small: '⁘', list: '☰' };
function applyViewSize() {
  const size = VIEW_SIZES[settings.viewSize] ? settings.viewSize : 'medium';
  const grid = $('grid');
  for (const k of Object.keys(VIEW_SIZES)) grid.classList.toggle('size-' + k, k === size);
  $('viewBtn').textContent = `${VIEW_ICONS[size]} ${VIEW_SIZES[size]} ▾`;
  document.querySelectorAll('#viewMenu button').forEach((b) => b.classList.toggle('on', b.dataset.size === size));
}
$('viewBtn').addEventListener('click', (e) => { e.stopPropagation(); $('viewMenu').hidden = !$('viewMenu').hidden; });
document.querySelectorAll('#viewMenu button').forEach((b) => b.addEventListener('click', () => {
  settings.viewSize = b.dataset.size;
  $('viewMenu').hidden = true;
  applyViewSize(); save(); renderGrid();
}));
document.addEventListener('mousedown', (e) => {
  if (!$('viewMenu').hidden && !e.target.closest('.view-menu-wrap')) $('viewMenu').hidden = true;
});

const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
// El volumen solo se ve y se cambia en el panel lateral; el atajo ya aparece sobre el icono.
function padMetaHtml() { return ''; }

// ---------------- Panel lateral de un sonido (doble clic) ----------------
let panelId = null;
let clickTimer = null;    // clic pendiente sobre una tarjeta (se cancela si es doble clic)
const DBLCLICK_MS = 230;  // espera para distinguir clic de doble clic
function openPanel(id) {
  panelId = id;
  document.querySelectorAll('.pad.editing').forEach((p) => p.classList.remove('editing'));
  padEl(id)?.classList.add('editing');
  renderPanel();
}
function closePanel() {
  panelId = null;
  document.querySelectorAll('.pad.editing').forEach((p) => p.classList.remove('editing'));
  $('soundPanel').hidden = true;
}
$('spClose').addEventListener('click', closePanel);
// Los cambios ya se guardan solos; el botón los escribe al momento, cierra el panel y lo confirma.
$('spSave').addEventListener('click', async () => {
  const s = sounds.find((x) => x.id === panelId);
  closePanel();
  if (!s) return;
  clearTimeout(saveTimer);
  await api.saveLibrary({ boards, activeBoardId, settings });
  renderGrid();
  toast(`«${s.name}» guardado en la soundboard «${activeBoard().name}».`);
});

function renderPanel() {
  const panel = $('soundPanel');
  const s = panelId && sounds.find((x) => x.id === panelId);
  if (!s) { if (panelId) closePanel(); return; }
  panel.hidden = false;
  const body = $('spBody');
  body.textContent = '';

  const art = document.createElement('div');
  art.className = 'sp-art';
  if (s.image) {
    art.innerHTML = `<img class="art-bg" alt=""><img class="art-fg" alt="">`;
    art.querySelectorAll('img').forEach((i) => { i.src = mediaUrl(s.image); });
  } else {
    art.innerHTML = `<img class="art-default" alt="">`;
    art.querySelector('img').src = DEFAULT_ICON;
  }

  // Nombre: se escribe aquí mismo. Si queda vacío, se conserva el anterior.
  const name = document.createElement('input');
  name.id = 'spName';
  name.className = 'text-in sp-name';
  name.maxLength = 60;
  name.title = 'Nombre del sonido';
  name.value = s.name;
  name.addEventListener('input', () => {
    const v = name.value.trim();
    if (!v) return;
    s.name = v;
    const label = padEl(s.id)?.querySelector('.pad-name');
    if (label) label.textContent = v;
    save();
  });
  name.addEventListener('blur', () => { if (!name.value.trim()) name.value = s.name; });
  name.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); $('spSave').click(); }
    else if (e.key === 'Escape') { e.preventDefault(); closePanel(); }
  });

  const play = document.createElement('button');
  play.id = 'spPlay';
  play.className = 'btn primary sp-play';
  play.textContent = engine.isPlaying(s.id) ? '■ Detener' : '▶ Reproducir';
  play.addEventListener('click', () => toggleSound(s));

  // Volumen
  const volSec = section('Volumen');
  const row = document.createElement('div');
  row.className = 'sp-vol';
  const vol = document.createElement('input');
  vol.type = 'range'; vol.min = 0; vol.max = 150; vol.value = Math.round((s.volume ?? 1) * 100);
  const out = document.createElement('output');
  out.textContent = vol.value + '%';
  vol.addEventListener('input', () => {
    s.volume = vol.value / 100;
    out.textContent = vol.value + '%';
    engine.setSoundVolume(s.id, s.volume);
    save();
  });
  row.append(vol, out);
  volSec.append(row);

  // Atajo
  const keySec = section('Atajo de teclado');
  const keyBtn = document.createElement('button');
  keyBtn.className = 'sp-row';
  keyBtn.innerHTML = s.hotkey
    ? `<kbd>${esc(prettyAccel(s.hotkey))}</kbd><small>${esc(describeScope(s.hotkey))}</small><span class="sp-go">Cambiar</span>`
    : `<span class="sp-none">Sin atajo</span><span class="sp-go">Asignar</span>`;
  keyBtn.addEventListener('click', () => bindSound(s));
  keySec.append(keyBtn);

  // Imagen
  const imgSec = section('Imagen');
  const imgRow = document.createElement('div');
  imgRow.className = 'sp-btns';
  imgRow.append(spBtn('🖼 ' + (s.image ? 'Cambiar' : 'Poner imagen'), () => changeImage(s)));
  if (s.image) imgRow.append(spBtn('⌫ Quitar', () => removeImage(s), 'ghost'));
  imgSec.append(imgRow);

  // Acciones
  const actSec = section('Sonido');
  const actRow = document.createElement('div');
  actRow.className = 'sp-btns';
  actRow.append(spBtn('✎ Renombrar', () => renameSound(s)), spBtn('✕ Eliminar', () => deleteSound(s), 'danger'));
  actSec.append(actRow);

  // Cabecera compacta: imagen pequeña a la izquierda y el nombre al lado.
  const top = document.createElement('div');
  top.className = 'sp-top';
  top.append(art, name);
  body.append(top, play, trimSection(s, section, spBtn), volSec, keySec, imgSec, actSec);

  function section(title) {
    const d = document.createElement('div');
    d.className = 'sp-sec';
    const h = document.createElement('div');
    h.className = 'sp-label';
    h.textContent = title;
    d.append(h);
    return d;
  }
  function spBtn(text, fn, extra = '') {
    const b = document.createElement('button');
    b.className = 'btn small ' + extra;
    b.textContent = text;
    b.addEventListener('click', fn);
    return b;
  }
}

// ---------------- Recortar un sonido ----------------
// Se guarda dónde empieza y dónde termina (s.trimStart / s.trimEnd, en segundos); el archivo no se toca.
const fmtT = (t) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;
function trimSection(s, section, spBtn) {
  const sec = section('Recortar');
  const wrap = document.createElement('div');
  wrap.className = 'sp-trim';
  const canvas = document.createElement('canvas');
  canvas.className = 'sp-wave';
  const hIni = document.createElement('div');
  const hFin = document.createElement('div');
  hIni.className = 'sp-handle ini';
  hFin.className = 'sp-handle fin';
  hIni.title = 'Inicio: arrástrala';
  hFin.title = 'Final: arrástrala';
  // Línea naranja que marca por dónde va el audio mientras suena (o dónde quedó en pausa).
  const cabezal = document.createElement('div');
  cabezal.className = 'sp-playhead';
  wrap.append(canvas, cabezal, hIni, hFin);
  // Regla de tiempo bajo la onda.
  const regla = document.createElement('div');
  regla.className = 'sp-ruler';
  const info = document.createElement('div');
  info.className = 'sp-trim-info';
  info.textContent = 'Cargando…';
  const btns = document.createElement('div');
  btns.className = 'sp-btns';
  const reset = spBtn('↺ Restablecer', () => {
    delete s.trimStart; delete s.trimEnd;
    save(); dibujar();
  }, 'ghost');
  btns.append(reset);
  sec.append(wrap, regla, info, btns);

  let dur = 0, picos = null;
  const ini = () => Math.min(s.trimStart || 0, dur);
  const fin = () => (s.trimEnd == null ? dur : Math.min(s.trimEnd, dur));

  function dibujar() {
    if (!dur) return;
    const w = (canvas.width = Math.round(canvas.clientWidth * devicePixelRatio));
    const h = (canvas.height = Math.round(canvas.clientHeight * devicePixelRatio));
    const g = canvas.getContext('2d');
    const a = (ini() / dur) * w, b = (fin() / dur) * w;
    for (let x = 0; x < w; x++) {
      const p = picos[Math.floor((x / w) * picos.length)] || 0;
      const alto = Math.max(1, p * h * 0.9);
      g.fillStyle = x >= a && x <= b ? '#e9e9ee' : '#4a4a55';
      g.fillRect(x, (h - alto) / 2, 1, alto);
    }
    hIni.style.left = (ini() / dur) * 100 + '%';
    hFin.style.left = (fin() / dur) * 100 + '%';
    const recortado = ini() > 0 || fin() < dur;
    info.textContent = `${fmtT(ini())} – ${fmtT(fin())}  ·  ${(fin() - ini()).toFixed(1)} s` + (recortado ? '' : ' (completo)');
    reset.disabled = !recortado;
    if (regla.dataset.dur !== String(dur)) {
      regla.dataset.dur = String(dur);
      regla.innerHTML = '';
      for (let i = 0; i <= 4; i++) {
        const m = document.createElement('span');
        m.style.left = i * 25 + '%';
        m.textContent = fmtT((dur * i) / 4);
        regla.append(m);
      }
    }
  }

  // Sigue la reproducción: la posición del motor cuenta desde el inicio del recorte.
  function seguir() {
    if (!sec.isConnected) return;
    let t = null;
    const pos = engine.position(s.id);
    if (pos != null) t = ini() + pos;
    else if (paused?.id === s.id) t = ini() + paused.offset;
    if (t != null && dur) {
      cabezal.style.display = 'block';
      cabezal.style.left = (Math.min(t, dur) / dur) * 100 + '%';
      cabezal.classList.toggle('pausa', pos == null);
    } else cabezal.style.display = 'none';
    requestAnimationFrame(seguir);
  }

  // Arrastrar una barra (o pulsar en la onda: mueve la barra más cercana).
  function mover(e, cual) {
    const r = canvas.getBoundingClientRect();
    const t = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * dur;
    const MIN = 0.1;
    if (cual === 'ini') s.trimStart = Math.min(t, fin() - MIN);
    else s.trimEnd = Math.max(t, ini() + MIN);
    if (s.trimStart <= 0.001) delete s.trimStart;
    if (s.trimEnd != null && s.trimEnd >= dur - 0.001) delete s.trimEnd;
    dibujar();
  }
  function empezar(e, cual) {
    if (!dur) return;
    e.preventDefault();
    if (!cual) {
      const r = canvas.getBoundingClientRect();
      const t = ((e.clientX - r.left) / r.width) * dur;
      cual = Math.abs(t - ini()) <= Math.abs(t - fin()) ? 'ini' : 'fin';
    }
    if (engine.isPlaying(s.id)) engine.stop(s.id);
    mover(e, cual);
    const mv = (ev) => mover(ev, cual);
    const up = () => {
      removeEventListener('pointermove', mv);
      removeEventListener('pointerup', up);
      save();
    };
    addEventListener('pointermove', mv);
    addEventListener('pointerup', up);
  }
  hIni.addEventListener('pointerdown', (e) => { e.stopPropagation(); empezar(e, 'ini'); });
  hFin.addEventListener('pointerdown', (e) => { e.stopPropagation(); empezar(e, 'fin'); });
  canvas.addEventListener('pointerdown', (e) => empezar(e, null));

  engine.loadBuffer(mediaUrl(s.audio)).then((buf) => {
    dur = buf.duration;
    // Picos de 400 tramos, normalizados para que la onda se vea aunque el sonido sea flojo.
    const N = 400, datos = buf.getChannelData(0), paso = Math.max(1, Math.floor(datos.length / N));
    picos = new Float32Array(N);
    let max = 0;
    for (let i = 0; i < N; i++) {
      let p = 0;
      for (let j = i * paso, f = Math.min(datos.length, j + paso); j < f; j += 4) p = Math.max(p, Math.abs(datos[j]));
      picos[i] = p; max = Math.max(max, p);
    }
    if (max > 0) for (let i = 0; i < N; i++) picos[i] /= max;
    requestAnimationFrame(dibujar);
    requestAnimationFrame(seguir);
  }).catch(() => { info.textContent = 'No se pudo leer el audio'; });
  return sec;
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
  if (id === panelId && $('spPlay')) $('spPlay').textContent = on ? '■ Detener' : '▶ Reproducir';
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
    }, { exclusive: settings.exclusive, offset, trimStart: s.trimStart || 0, trimEnd: s.trimEnd ?? null, level: !!s.rec });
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
  { id: 'record', label: 'Iniciar / detener la grabación de lo que escuchas', run: () => recording?.toggle() },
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
// Control desde PhoneBox (u otro programa del PC): tocar un sonido o lanzar una acción.
api.onRemote((c) => {
  if (c?.type === 'play') { const f = findSound(c.id); if (f) toggleSound(f.s); }
  else if (c?.type === 'vol' && Number.isFinite(c.value)) {
    const v = Math.max(0, Math.min(150, Math.round(c.value)));
    settings.sfxVolume = v; engine.setSfxVolume(v); save();
    $('sfxVolume').value = v; $('sfxVolumeOut').textContent = pct(v);
    api.reportVolume?.(v);
  }
  else if (c?.type === 'action') { const a = ACTIONS.find((x) => x.id === c.id); if (a) a.run(); }
});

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

// ---------------- Menú contextual de un sonido (clic derecho) ----------------
function deleteSounds(list) {
  if (!list.length) return;
  if (list.length === 1) { deleteSound(list[0]); return; }
  if (!confirm(`¿Eliminar ${list.length} sonidos de esta soundboard? No se puede deshacer.`)) return;
  const files = [];
  for (const s of list) {
    engine.stop(s.id);
    engine.forget(mediaUrl(s.audio));
    files.push(s.audio, s.image);
    const i = sounds.indexOf(s);
    if (i >= 0) sounds.splice(i, 1);
    selected.delete(s.id);
    if (s.id === panelId) closePanel();
  }
  releaseFiles(files);
  save(); renderGrid(); renderTabs(); syncHotkeys();
  if (selecting) updateSelectBar();
  toast(`${list.length} sonidos eliminados.`);
}
// Copia sonidos a una soundboard (puede ser la misma). Comparten los archivos de la
// biblioteca, que solo se borran cuando ningún sonido los usa. El atajo no se copia.
function copySounds(list, target) {
  if (!target || !list.length) return;
  const copies = list.map((s) => {
    const c = JSON.parse(JSON.stringify(s));
    c.id = crypto.randomUUID();
    delete c.hotkey;
    if (target === activeBoard()) c.name = s.name + ' (copia)';
    return c;
  });
  target.sounds.push(...copies);
  save(); renderTabs(); renderGrid();
  toast(copies.length === 1 ? `«${list[0].name}» copiado a «${target.name}».` : `${copies.length} sonidos copiados a «${target.name}».`);
}
function closeSoundMenu() {
  const m = $('soundMenu');
  if (m) m.hidden = true;
}
function openSoundMenu(s, x, y) {
  let menu = $('soundMenu');
  if (!menu) {
    menu = document.createElement('div');
    menu.id = 'soundMenu';
    menu.className = 'view-menu ctx-menu';
    document.body.appendChild(menu);
    document.addEventListener('mousedown', (e) => { if (!menu.hidden && !menu.contains(e.target)) closeSoundMenu(); });
    window.addEventListener('blur', closeSoundMenu);
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSoundMenu(); });
    document.addEventListener('scroll', closeSoundMenu, true);
  }
  // Si el sonido es parte de la selección, el menú actúa sobre todos los seleccionados.
  const list = selecting && selected.has(s.id) ? selectedSounds() : [s];
  const many = list.length > 1;
  const cur = activeBoard();
  menu.textContent = '';
  const item = (label, fn, opts = {}) => {
    const b = document.createElement('button');
    if (opts.danger) b.classList.add('danger');
    b.disabled = !!opts.disabled;
    const txt = document.createElement('span');
    txt.className = 'ctx-label';
    txt.textContent = label;
    b.appendChild(txt);
    if (fn) b.addEventListener('click', () => { closeSoundMenu(); fn(); });
    return b;
  };
  const sub = (label, entries) => {
    const wrap = document.createElement('div');
    wrap.className = 'ctx-sub';
    const b = item(label, null, { disabled: !entries.length });
    const arrow = document.createElement('span');
    arrow.className = 'ctx-arrow';
    arrow.textContent = '›';
    b.appendChild(arrow);
    const panel = document.createElement('div');
    panel.className = 'view-menu ctx-menu ctx-panel';
    panel.hidden = true;
    for (const [txt, fn] of entries) panel.appendChild(item(txt, fn));
    const show = () => {
      if (!entries.length) return;
      menu.querySelectorAll('.ctx-panel').forEach((p) => { if (p !== panel) p.hidden = true; });
      panel.hidden = false;
      const r = b.getBoundingClientRect();
      const pr = panel.getBoundingClientRect();
      const left = r.right + pr.width + 4 > innerWidth ? r.left - pr.width - 4 : r.right + 4;
      panel.style.left = left + 'px';
      panel.style.top = Math.max(8, Math.min(r.top - 5, innerHeight - pr.height - 8)) + 'px';
    };
    b.addEventListener('mouseenter', show);
    b.addEventListener('click', show);
    wrap.append(b, panel);
    return wrap;
  };
  const hideSubs = () => menu.querySelectorAll('.ctx-panel').forEach((p) => { p.hidden = true; });

  const modify = item('Modificar', () => openPanel(s.id), { disabled: many });
  modify.addEventListener('mouseenter', hideSubs);
  menu.appendChild(modify);
  menu.appendChild(sub('Copiar a', boards.map((b) => [b === cur ? `${b.name} (esta)` : b.name, () => copySounds(list, b)])));
  menu.appendChild(sub('Mover a', boards.filter((b) => b !== cur).map((b) => [b.name, () => moveSounds(list.map((x) => x.id), b)])));
  menu.appendChild(Object.assign(document.createElement('div'), { className: 'menu-sep' }));
  const del = item(many ? `Eliminar ${list.length} sonidos` : 'Eliminar', () => deleteSounds(list), { danger: true });
  del.addEventListener('mouseenter', hideSubs);
  menu.appendChild(del);

  menu.hidden = false;
  const r = menu.getBoundingClientRect();
  menu.style.left = Math.max(8, Math.min(x, innerWidth - r.width - 8)) + 'px';
  menu.style.top = Math.max(8, Math.min(y, innerHeight - r.height - 8)) + 'px';
}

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

// Seleccionar arrastrando el ratón desde un espacio vacío (rectángulo de selección, como en el Explorador).
let marqueeJustEnded = false;
document.querySelector('main').addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || !$('view-board').classList.contains('active')) return;
  if (e.target.closest('.pad, button, input, select, textarea, a, label, .board-bar, #selectBar, .view-head, .list-head, .view-menu, #soundPanel, dialog')) return;
  const x0 = e.clientX, y0 = e.clientY;
  const additive = e.ctrlKey || e.shiftKey;
  let box = null, base = null, startedSelecting = false;
  const move = (ev) => {
    if (!box) {
      if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return;
      if (!selecting) { setSelecting(true); startedSelecting = true; }
      base = additive ? new Set(selected) : new Set();
      box = document.createElement('div');
      box.className = 'marquee';
      document.body.appendChild(box);
      document.body.classList.add('marquee-on');
    }
    ev.preventDefault();
    const l = Math.min(x0, ev.clientX), t = Math.min(y0, ev.clientY);
    const r = Math.max(x0, ev.clientX), b = Math.max(y0, ev.clientY);
    Object.assign(box.style, { left: l + 'px', top: t + 'px', width: r - l + 'px', height: b - t + 'px' });
    selected.clear();
    for (const id of base) selected.add(id);
    for (const pad of document.querySelectorAll('#grid .pad')) {
      const pr = pad.getBoundingClientRect();
      if (pr.right >= l && pr.left <= r && pr.bottom >= t && pr.top <= b) selected.add(pad.dataset.id);
    }
    for (const pad of document.querySelectorAll('#grid .pad')) pad.classList.toggle('selected', selected.has(pad.dataset.id));
    updateSelectBar();
  };
  const up = () => {
    removeEventListener('pointermove', move);
    removeEventListener('pointerup', up);
    removeEventListener('pointercancel', up);
    if (!box) return;
    box.remove();
    document.body.classList.remove('marquee-on');
    marqueeJustEnded = true;
    setTimeout(() => { marqueeJustEnded = false; }, 0);
    if (startedSelecting && !selected.size) setSelecting(false);
  };
  addEventListener('pointermove', move);
  addEventListener('pointerup', up);
  addEventListener('pointercancel', up);
});

// Un clic en cualquier otra parte del programa termina la selección.
document.addEventListener('click', (e) => {
  if (!selecting || !e.isTrusted || marqueeJustEnded) return;
  if (e.target.closest('.pad-art, .list-check, #grid.size-list .pad, #selectBar, #selectBtn, #soundMenu, dialog')) return;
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
window.addEventListener('dragenter', (e) => { e.preventDefault(); if (!isFileDrag(e)) return; dragDepth++; document.body.classList.add('dragging'); });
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
  if (e.key === 'Escape') { if (selecting) setSelecting(false); else if (panelId) closePanel(); else stopPlayback(); }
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
// La línea naranja bajo el volumen sigue al último sonido que empezó; también se le avisa a PhoneBox.
let nowSig = '';
function progressLoop() {
  let cur = null;
  for (const [id, info] of playInfo) {
    const pr = padEl(id)?.querySelector('.progress');
    if (pr) pr.style.width = Math.min(100, ((engine.ctx.currentTime - info.start) / info.duration) * 100) + '%';
    if (!cur || info.start >= cur.info.start) cur = { id, info };
  }
  const bar = $('nowBar');
  if (bar) bar.style.width = cur ? Math.min(100, ((engine.ctx.currentTime - cur.info.start) / cur.info.duration) * 100) + '%' : '0';
  const sig = cur ? cur.id + '@' + cur.info.start : '';
  if (sig !== nowSig) {
    nowSig = sig;
    api.reportPlaying?.(cur ? { id: cur.id, pos: Math.max(0, engine.ctx.currentTime - cur.info.start), duration: cur.info.duration } : null);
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
  if (!settings.recLevelV1) {
    // Grabaciones hechas antes de la 2.0.6: también se nivelan.
    for (const s of boards.find((b) => b.id === settings.recordingsBoardId)?.sounds || []) if (s.audio.endsWith('.webm')) s.rec = true;
    settings.recLevelV1 = true;
    save();
  }
  renderTabs();

  await engine.init();

  bindRange('sfxVolume', 'sfxVolume', pct, (v) => { engine.setSfxVolume(v); api.reportVolume?.(v); });
  api.reportVolume?.(settings.sfxVolume); // PhoneBox muestra el mismo volumen
  bindToggle('exclusive', 'exclusive', (v) => { if (v) { const keep = lastId; for (const id of [...engine.playing.keys()]) if (id !== keep) engine.stop(id); } });
  bindToggle('globalHotkeys', 'globalHotkeys', () => syncHotkeys());

  engine.setSfxVolume(settings.sfxVolume);
  applyViewSize();
  renderGrid();
  await syncHotkeys();
  recording = setupRecording({ $, api, toast, onSaved: storeRecording, onDone: askEditRecording });
  chatCtl = setupChat({ settings, save, toast, $, api });
  const updates = setupUpdates({ settings, save, $, api, flush: () => { clearTimeout(saveTimer); return api.saveLibrary({ boards, activeBoardId, settings }); } });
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
    // Grabación: ~2 s de lo que suena en el equipo mientras se reproduce el tono de prueba (con --mute-audio no suena nada).
    await playSound(sA); await recording.start();
    const smokeRecord = { started: recording.isRecording() };
    await new Promise((r) => setTimeout(r, 600)); await playSound(sA); await new Promise((r) => setTimeout(r, 1400));
    const recSound = await recording.stop();
    engine.stopAll();
    if (!recSound) smokeRecord.toast = $('toast').textContent;
    else {
      const ch = (await engine.loadBuffer(mediaUrl(recSound.audio))).getChannelData(0);
      let pk = 0, first = -1, last = -1, cross = 0;
      for (let i = 1; i < ch.length; i++) { pk = Math.max(pk, Math.abs(ch[i])); if (Math.abs(ch[i]) > 0.005) { if (first < 0) first = i; last = i; } if (ch[i - 1] < 0 && ch[i] >= 0) cross++; }
      const rb = recordingsBoard();
      Object.assign(smokeRecord, { seconds: ch.length / 48000, peak: pk, crossings: cross, soundFrom: first / 48000, soundTo: last / 48000, board: rb.name, dialog: $('recDlg').open });
      $('recDlg').close('edit'); await new Promise((r) => setTimeout(r, 100));
      smokeRecord.editing = panelId === recSound.id && activeBoardId === rb.id;
      smokeRecord.volume = document.querySelector('#spBody .sp-vol output').textContent;
      await playSound(recSound); await new Promise((r) => setTimeout(r, 400));
      const pl = engine.info(recSound.id);
      smokeRecord.level = { peak: pk, lvl: pl?.lvl, leveled: pk * pl?.lvl, gain: pl?.gain.gain.value };
      engine.setSoundVolume(recSound.id, 1); await new Promise((r) => setTimeout(r, 200));
      smokeRecord.level.gainAt100 = pl?.gain.gain.value;
      engine.stopAll();
      // Nombre y «Guardar» en el panel; un nombre vacío no borra el que había.
      const type = (v) => { $('spName').value = v; $('spName').dispatchEvent(new Event('input')); };
      smokeRecord.nameFocused = document.activeElement === $('spName');
      type('tert'); type('  ');
      const box = $('spSave').getBoundingClientRect();
      smokeRecord.saveVisible = box.height > 0 && box.bottom <= innerHeight && box.right <= innerWidth;
      $('spSave').click(); await new Promise((r) => setTimeout(r, 200));
      smokeRecord.saved = { closed: $('soundPanel').hidden, toast: $('toast').textContent, pad: padEl(recSound.id)?.querySelector('.pad-name')?.textContent,
        disk: (await api.loadLibrary()).boards.find((x) => x.id === rb.id).sounds.find((x) => x.id === recSound.id)?.name };
      // Renombrada, sigue siendo la misma; eliminada, se crea otra.
      rb.name = 'Mis audios';
      await storeRecording({ ...recSound, id: crypto.randomUUID() });
      smokeRecord.afterRename = `${rb.name}:${rb.sounds.length}`;
      const back = await api.loadLibrary();
      smokeRecord.persisted = back.settings.recordingsBoardId === rb.id;
      if (new URLSearchParams(location.search).get('view') === 'rec') { await new Promise((r) => setTimeout(r, 300)); return api.smokeResult({ ok: true, smokeRecord }); }
      closePanel();
    }
    const smokeUpdate = await updates.smokeTest();
    const smokeView = new URLSearchParams(location.search).get('view');
    if (smokeView) document.querySelector(`.nav-item[data-view="${smokeView}"]`)?.click();
    await new Promise((r) => setTimeout(r, 300));
    api.smokeResult({
      ok: true, smokeRecord, smokeUpdate, smokeSelect, smokeChat, savedBoards, exclusiveOk, pausedOk, resumedOk, smokeHotkeys,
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
