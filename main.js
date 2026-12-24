// GALLETITA 💗 — proceso principal de Electron
const { app, BrowserWindow, ipcMain, dialog, protocol, session, globalShortcut, shell, net } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { ChatSources } = require('./chat-sources');

const DIAG = process.argv.includes('--diag');
const CABLETEST = process.argv.includes('--cabletest');
const SMOKE = process.argv.includes('--smoke-test') || DIAG || CABLETEST;

// La prueba automática usa una biblioteca temporal para no tocar la del usuario,
// y un WAV de prueba (tono de 1 s) para comprobar importación y reproducción.
let SMOKE_WAV = null;
if (SMOKE) {
  const dir = path.join(require('node:os').tmpdir(), 'resonar-smoke');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  app.setPath('userData', dir);
  const rate = 48000, n = rate;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round(Math.sin(i * 2 * Math.PI * 440 / rate) * 6000), 44 + i * 2);
  SMOKE_WAV = path.join(dir, 'Tono de prueba.wav');
  fs.writeFileSync(SMOKE_WAV, buf);
}

// Permite reproducir audio sin gesto previo del usuario (soundboard / monitoreo).
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

// Esquema propio "app://" — contexto seguro para getUserMedia, setSinkId y AudioWorklet.
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
]);

const APP_ROOT = __dirname;
let LIB_DIR;      // carpeta con los sonidos e imágenes copiados
let LIB_FILE;     // library.json (sonidos + ajustes)

const AUDIO_EXT = ['mp3', 'wav', 'ogg', 'oga', 'flac', 'm4a', 'aac', 'webm', 'opus'];
const IMAGE_EXT = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg'];
const MIME = {
  html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8',
  json: 'application/json', map: 'application/json', wasm: 'application/wasm', svg: 'image/svg+xml',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', flac: 'audio/flac',
  m4a: 'audio/mp4', aac: 'audio/aac', webm: 'audio/webm',
};

function ensureLibrary() {
  if (!SMOKE) {
    // Carpeta de datos: %APPDATA%\GALLETITA (se migran las de versiones anteriores, "Erome sound" y "Resonar").
    const dataDir = path.join(app.getPath('appData'), 'GALLETITA');
    const oldDir = ['Erome sound', 'Resonar']
      .map((n) => path.join(app.getPath('appData'), n))
      .find((d) => fs.existsSync(path.join(d, 'library.json')));
    if (!fs.existsSync(path.join(dataDir, 'library.json')) && oldDir) {
      fs.mkdirSync(dataDir, { recursive: true });
      if (fs.existsSync(path.join(oldDir, 'library'))) {
        fs.cpSync(path.join(oldDir, 'library'), path.join(dataDir, 'library'), { recursive: true });
      }
      fs.copyFileSync(path.join(oldDir, 'library.json'), path.join(dataDir, 'library.json'));
    }
    app.setPath('userData', dataDir);
  }
  LIB_DIR = path.join(app.getPath('userData'), 'library');
  LIB_FILE = path.join(app.getPath('userData'), 'library.json');
  fs.mkdirSync(LIB_DIR, { recursive: true });
  if (!fs.existsSync(LIB_FILE)) {
    fs.writeFileSync(LIB_FILE, JSON.stringify({ boards: [], settings: {} }, null, 2));
  }
}

// Devuelve { boards: [{ id, name, sounds }], activeBoardId, settings }.
// Convierte el formato antiguo ({ sounds }) en una soundboard llamada "Principal".
function readLibrary() {
  let data = {};
  try { data = JSON.parse(fs.readFileSync(LIB_FILE, 'utf8')) || {}; } catch { /* archivo dañado o vacío */ }
  let boards = Array.isArray(data.boards) ? data.boards.filter((b) => b && b.id) : [];
  boards.forEach((b) => { if (!Array.isArray(b.sounds)) b.sounds = []; if (!b.name) b.name = 'Soundboard'; });
  if (!boards.length) {
    boards = [{ id: crypto.randomUUID(), name: 'Principal', sounds: Array.isArray(data.sounds) ? data.sounds : [] }];
  }
  const activeBoardId = boards.some((b) => b.id === data.activeBoardId) ? data.activeBoardId : boards[0].id;
  return { boards, activeBoardId, settings: data.settings || {} };
}

function writeLibrary(data) {
  const tmp = LIB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, LIB_FILE);
}

// Copia un archivo a la biblioteca con un nombre único y devuelve el nombre.
function copyIntoLibrary(src) {
  const ext = path.extname(src).toLowerCase();
  const name = crypto.randomUUID() + ext;
  fs.copyFileSync(src, path.join(LIB_DIR, name));
  return name;
}

function extOk(file, list) {
  return list.includes(path.extname(file).slice(1).toLowerCase());
}

function addSoundFiles(paths) {
  return paths
    .filter((p) => extOk(p, AUDIO_EXT) && fs.existsSync(p))
    .map((p) => ({
      id: crypto.randomUUID(),
      name: path.basename(p, path.extname(p)),
      audio: copyIntoLibrary(p),
      image: null,
      volume: 1,
    }));
}

// ---------- Atajos globales ----------
let mainWin = null;
// Chat del stream (Twitch, Kick, YouTube, TikTok) leído directamente, sin programas intermedios.
const toUi = (ch, data) => { if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send(ch, data); };
let chat = null;
let hotkeyCfg = { list: [], global: true };
let hotkeysSuspended = false;

// Todos los atajos funcionan en todo Windows (también con GALLETITA en segundo plano).
function canBeGlobal() { return true; }

function registerHotkeys() {
  globalShortcut.unregisterAll();
  if (hotkeysSuspended || !hotkeyCfg.global) return [];
  const ok = [];
  for (const accel of hotkeyCfg.list) {
    if (!canBeGlobal(accel)) continue;
    try {
      if (globalShortcut.register(accel, () => mainWin && mainWin.webContents.send('hotkey:fired', accel))) ok.push(accel);
    } catch { /* atajo no válido para Windows */ }
  }
  return ok;
}

// Lee del registro qué micrófonos tienen efectos de Windows (APO) y si están desactivados.
function windowsCaptureEffects() {
  return new Promise((resolve) => {
    const base = 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\MMDevices\\Audio\\Capture';
    require('node:child_process').execFile('reg', ['query', base, '/s'], { maxBuffer: 32 * 1024 * 1024, windowsHide: true }, (err, out) => {
      if (err || !out) return resolve([]);
      const devs = new Map();
      let cur = null, section = '';
      for (const line of out.split(/\r?\n/)) {
        const key = line.match(/\\Capture\\(\{[^}]+\})(?:\\(\w+))?\s*$/);
        if (key) {
          cur = devs.get(key[1]) || { state: 0, name: '', iface: '', effects: false, sysFxDisabled: false };
          devs.set(key[1], cur);
          section = key[2] || '';
          continue;
        }
        if (!cur) continue;
        const v = line.match(/^\s+(\S+)\s+REG_\w+\s+(.*)$/);
        if (!v) continue;
        const [, name, val] = v;
        if (!section && name === 'DeviceState') cur.state = parseInt(val, 16);
        if (section === 'Properties' && name === '{a45c254e-df1c-4efd-8020-67d146a850e0},2') cur.name = val.trim();
        if (section === 'Properties' && name === '{b3f8fa53-0004-438e-9003-51a46e139bfc},6') cur.iface = val.trim();
        if (section === 'FxProperties' && name.toLowerCase().startsWith('{d04e05a6-594b-4fb6-a80d-01af5eed7d1d}')) cur.effects = true;
        if (section === 'FxProperties' && name.toLowerCase() === '{1da5d803-d492-4edd-8c23-e0c0ffee7f0e},5') cur.sysFxDisabled = parseInt(val, 16) === 1;
      }
      resolve([...devs.values()].filter((d) => d.state === 1 && d.iface));
    });
  });
}

function setupIpc() {
  ipcMain.handle('app:version', () => app.getVersion()); // versión de package.json
  ipcMain.handle('audio:windowsEffects', () => windowsCaptureEffects());

  // Grabaciones para análisis: %APPDATA%\GALLETITA\analisis\<fecha-hora>\
  const analysisBase = () => path.join(app.getPath('userData'), 'analisis');
  ipcMain.handle('analysis:save', (_e, files) => {
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
    const dir = path.join(analysisBase(), stamp);
    fs.mkdirSync(dir, { recursive: true });
    for (const f of Array.isArray(files) ? files : []) {
      const name = path.basename(String(f?.name || ''));
      if (!/^[\w.-]+$/.test(name)) continue;
      let data = f.data;
      if (typeof data === 'string' && data.startsWith('data:')) data = Buffer.from(data.split(',')[1], 'base64');
      else if (data instanceof ArrayBuffer) data = Buffer.from(data);
      else if (ArrayBuffer.isView(data)) data = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
      fs.writeFileSync(path.join(dir, name), data);
    }
    return dir;
  });
  ipcMain.handle('analysis:open', (_e, dir) => {
    const base = analysisBase();
    const target = path.resolve(dir || base);
    if (target !== base && !target.startsWith(base + path.sep)) return false;
    fs.mkdirSync(target, { recursive: true });
    return shell.openPath(target);
  });
  ipcMain.handle('hotkeys:set', (_e, cfg) => {
    hotkeyCfg = { list: Array.isArray(cfg?.list) ? cfg.list.filter((s) => typeof s === 'string' && s) : [], global: cfg?.global !== false };
    return registerHotkeys();
  });
  chat = new ChatSources((msg) => toUi('chat:message', msg), (platform, state, text) => toUi('chat:status', { platform, state, text }));
  ipcMain.handle('chat:set', (e, cfg) => { if (e.sender === mainWin?.webContents) chat.configure(cfg); return true; });
  // Comentarios que lee chat-scraper.js en las ventanas ocultas (solo se aceptan de ellas).
  ipcMain.on('chatsrc:page', (e, data) => { if (chat.isHidden(e.sender.id) && data && typeof data === 'object') chat.fromPage(e.sender.id, data); });
  ipcMain.handle('hotkeys:suspend', (_e, on) => { hotkeysSuspended = !!on; return registerHotkeys(); });

  ipcMain.handle('library:load', () => readLibrary());
  ipcMain.handle('library:save', (_e, data) => { writeLibrary(data); if (!SMOKE) schedulePhoneBoxSync(); return true; });
  ipcMain.on('remote:volume', (e, v) => { if (!SMOKE && e.sender === mainWin?.webContents && Number.isFinite(v)) require('./phonebox-sync').pushVolume(v).catch(() => {}); });
  ipcMain.on('remote:playing', (e, p) => { if (!SMOKE && e.sender === mainWin?.webContents) reportPlaying(p); });

  ipcMain.handle('sounds:pick', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    const r = await dialog.showOpenDialog(win, {
      title: 'Agregar sonidos',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Audio', extensions: AUDIO_EXT }],
    });
    return r.canceled ? [] : addSoundFiles(r.filePaths);
  });

  ipcMain.handle('sounds:addPaths', (_e, paths) => addSoundFiles(Array.isArray(paths) ? paths : []));

  // Grabación de lo que suena en el equipo (renderer/recording.js): se guarda en la biblioteca como un sonido más.
  ipcMain.handle('recording:save', (e, name, data) => {
    if (e.sender !== mainWin?.webContents || !(data instanceof ArrayBuffer) || !data.byteLength) return null;
    const audio = crypto.randomUUID() + '.webm';
    fs.writeFileSync(path.join(LIB_DIR, audio), Buffer.from(data));
    // Las grabaciones empiezan al 150 % de volumen (se cambia en el panel de cada una).
    return { id: crypto.randomUUID(), name: String(name || 'Grabación').slice(0, 60), audio, image: null, volume: 1.5, rec: true };
  });

  ipcMain.handle('image:pick', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    const r = await dialog.showOpenDialog(win, {
      title: 'Elegir imagen para el sonido',
      properties: ['openFile'],
      filters: [{ name: 'Imágenes', extensions: IMAGE_EXT }],
    });
    return r.canceled ? null : copyIntoLibrary(r.filePaths[0]);
  });

  ipcMain.handle('image:addPath', (_e, p) => (p && extOk(p, IMAGE_EXT) && fs.existsSync(p) ? copyIntoLibrary(p) : null));

  // Tamaño y fecha de modificación de los archivos de la biblioteca (vista de lista).
  ipcMain.handle('library:stat', (_e, names) => {
    const out = {};
    for (const n of Array.isArray(names) ? names : []) {
      if (!n) continue;
      try {
        const st = fs.statSync(path.join(LIB_DIR, path.basename(n)));
        out[n] = { size: st.size, mtime: st.mtimeMs };
      } catch { /* el archivo ya no existe */ }
    }
    return out;
  });

  ipcMain.handle('library:deleteFiles', (_e, names) => {
    for (const n of names || []) {
      if (!n) continue;
      const full = path.join(LIB_DIR, path.basename(n));
      try { fs.unlinkSync(full); } catch { /* ya no existe */ }
    }
    return true;
  });

  ipcMain.handle('update:check', async () => { try { return await checkUpdate(); } catch (e) { return { error: String(e?.message || e) }; } });
  ipcMain.handle('update:install', () => installUpdate());
  ipcMain.handle('update:openPage', () => shell.openExternal(require('./updater').RELEASES_URL));

  ipcMain.on('smoke:result', async (e, result) => {
    if (!SMOKE) return;
    try {
      const img = await e.sender.capturePage();
      const shot = path.join(app.getPath('userData'), 'captura.png');
      fs.writeFileSync(shot, img.toPNG());
      result.screenshot = shot;
    } catch (err) { result.screenshotError = String(err); }
    console.log('SMOKE_RESULT ' + JSON.stringify(result));
    app.exit(result && result.ok ? 0 : 1);
  });
}

function setupProtocol() {
  protocol.handle('app', async (req) => {
    const url = new URL(req.url);
    const rel = decodeURIComponent(url.pathname);
    let base, file;
    if (rel.startsWith('/library/')) {
      base = LIB_DIR;
      file = path.join(LIB_DIR, path.basename(rel));
    } else {
      base = APP_ROOT;
      file = path.normalize(path.join(APP_ROOT, rel));
    }
    if (!file.startsWith(base)) return new Response('Prohibido', { status: 403 });
    try {
      const body = await fs.promises.readFile(file);
      const type = MIME[path.extname(file).slice(1).toLowerCase()] || 'application/octet-stream';
      return new Response(body, { status: 200, headers: { 'Content-Type': type, 'Cache-Control': 'no-cache' } });
    } catch {
      if (SMOKE) console.log('[app://] no encontrado:', req.url);
      return new Response('No encontrado', { status: 404 });
    }
  });
}

// ---------- Versiones nuevas (campana) ----------
// Se busca al abrir y cada 3 horas. La ventana pregunta; aquí solo se descarga cuando el usuario dice «Actualizar ahora».
const UPDATE_EVERY = 3 * 60 * 60 * 1000;
// Solo sin empaquetar: permite probar el aviso haciéndose pasar por una versión anterior.
const CURRENT_VERSION = (!app.isPackaged && process.env.GALLETITA_TEST_VERSION) || app.getVersion();
let update = null;       // { version, name, url, size, sha256 }
let updating = false;

// Un solo exe (ver instalar.js): homeExe es el archivo que abren los accesos directos, la barra de tareas y PhoneBox.
const APP_ID = 'com.galletita.soundboard';
const RUNNING_EXE = process.env.PORTABLE_EXECUTABLE_FILE || '';
let homeExe = RUNNING_EXE;

// Lo que Windows guarda al anclar la ventana. Sin esto se anclaría la copia temporal, que se borra al cerrar.
function applyAppDetails() {
  if (!homeExe || !mainWin || mainWin.isDestroyed()) return;
  mainWin.setAppDetails({ appId: APP_ID, appIconPath: homeExe, appIconIndex: 0, relaunchCommand: `"${homeExe}"`, relaunchDisplayName: 'GALLETITA' });
}

async function settleExe() {
  if (!RUNNING_EXE) return;
  const arg = process.argv.find((a) => a.startsWith('--instalar-en='));
  try {
    homeExe = await require('./instalar').settle({
      running: RUNNING_EXE, version: app.getVersion(), target: arg ? arg.slice('--instalar-en='.length) : '', dataDir: app.getPath('userData'),
    });
  } catch (e) { console.error('No se pudo dejar GALLETITA en un solo exe:', e.message); return; }
  applyAppDetails();
  schedulePhoneBoxSync(500);
  const roaming = app.getPath('appData');
  require('./updater').retargetShortcuts(shell, [
    app.getPath('desktop'),
    path.join(roaming, 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    path.join(roaming, 'Microsoft', 'Internet Explorer', 'Quick Launch', 'User Pinned', 'TaskBar'),
  ], homeExe, APP_ID);
}

async function checkUpdate() {
  if (updating) return { version: update?.version || null };
  update = await require('./updater').checkLatest(net.fetch, CURRENT_VERSION);
  toUi('update:state', { type: 'found', version: update?.version || null });
  return { version: update?.version || null };
}

async function installUpdate() {
  if (updating) return { ok: false, error: 'ya se está descargando' };
  if (!update) return { ok: false, error: 'no hay ninguna versión nueva' };
  updating = true;
  try {
    const up = require('./updater');
    // Se descarga aparte; al abrirse, la versión nueva reemplaza este mismo exe.
    const staging = require('./instalar').stagingDir(app.getPath('userData'));
    fs.mkdirSync(staging, { recursive: true });
    let last = -1;
    const exe = await up.download(net.fetch, update, [staging], (p) => {
      const pct = Math.floor(p * 100);
      if (pct !== last) { last = pct; toUi('update:state', { type: 'progress', pct }); }
    });
    if (SMOKE) return { ok: true, exe };
    await new Promise((resolve, reject) => {
      const child = require('node:child_process').spawn(exe, homeExe ? [`--instalar-en=${homeExe}`] : [], { detached: true, stdio: 'ignore' });
      child.once('error', reject);
      child.once('spawn', () => { child.unref(); resolve(); });
    });
    // El exe nuevo tarda unos segundos en desempaquetarse; esta ventana se cierra antes para no compartir la biblioteca.
    setTimeout(() => app.quit(), 300);
    return { ok: true };
  } catch (e) {
    updating = false;
    return { ok: false, error: String(e?.message || e) };
  } finally {
    if (SMOKE) updating = false;
  }
}

function startUpdateChecks() {
  const run = () => checkUpdate().catch((e) => console.error('No se pudo buscar una versión nueva:', e.message));
  setTimeout(run, 5000);
  setInterval(run, UPDATE_EVERY);
}

function createWindow() {
  const win = mainWin = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#0f1117',
    title: 'GALLETITA',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  if (SMOKE) win.showInactive(); else win.once('ready-to-show', () => win.show());
  // Las ventanas ocultas del chat no deben mantener viva la app al cerrar la principal.
  win.on('closed', () => { mainWin = null; chat?.stopAll(); app.quit(); });
  if (CABLETEST) { win.loadURL('app://local/renderer/cabletest.html' + (process.env.CABLETEST_QS || '')); return; }
  win.loadURL('app://local/renderer/index.html' + (SMOKE ? '?smoke=1&wav=' + encodeURIComponent(SMOKE_WAV) + '&view=' + (process.env.RESONAR_VIEW || 'board') + (DIAG ? '&diag=1' : '') : ''));
  if (SMOKE) {
    win.webContents.on('console-message', (event) => console.log('[renderer]', event.message));
    setTimeout(() => { console.log('SMOKE_RESULT {"ok":false,"error":"timeout"}'); app.exit(2); }, DIAG ? 60000 : 20000);
  }
}

// ---------- PhoneBox (tocar sonidos desde el teléfono) ----------
// Control local: solo escucha en 127.0.0.1. PhoneBox llama, p. ej.:  curl.exe -s http://127.0.0.1:8795/play?id=<id>
// Ninguna página web puede tocar sonidos: se rechaza todo lo que venga de un navegador (Origin, Referer o
// Sec-Fetch-*; también un <img src="http://127.0.0.1:8795/..."> los manda) y cualquier Host que no sea este
// equipo (evita el «DNS rebinding»). Solo GET, y la ventana solo acepta ids de sonidos y acciones que existen.
const REMOTE_PORT = 8795;
const LOCAL_HOSTS = new Set([`127.0.0.1:${REMOTE_PORT}`, `localhost:${REMOTE_PORT}`]);
function fromBrowser(h) {
  return !!(h.origin || h.referer || h['sec-fetch-site'] || h['sec-fetch-mode'] || h['sec-fetch-dest']);
}
function startRemote() {
  const http = require('node:http');
  const srv = http.createServer((req, res) => {
    const reply = (code, text) => { res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end(text); };
    if (req.method !== 'GET' || fromBrowser(req.headers) || !LOCAL_HOSTS.has(String(req.headers.host || '').toLowerCase())) return reply(403, 'no');
    if ((req.url || '').length > 512) return reply(414, 'no');
    let url;
    try { url = new URL(req.url, 'http://127.0.0.1'); } catch { return reply(400, 'no'); }
    if (url.pathname === '/ping') return reply(200, 'GALLETITA ' + app.getVersion());
    if (!mainWin || mainWin.isDestroyed()) return reply(503, 'sin ventana');
    // /focus → trae la ventana de GALLETITA al frente (botón «Abrir GALLETITA» de PhoneBox).
    if (url.pathname === '/focus') {
      if (mainWin.isMinimized()) mainWin.restore();
      mainWin.show();
      mainWin.setAlwaysOnTop(true); mainWin.focus(); mainWin.moveTop(); mainWin.setAlwaysOnTop(false);
      return reply(200, 'ok');
    }
    // /vol?80 → volumen general al 80 % (0–150), desde la página de PhoneBox.
    if (url.pathname === '/vol') {
      const q = url.search.slice(1);
      if (!/^\d{1,3}$/.test(q) || +q > 150) return reply(400, 'no');
      mainWin.webContents.send('remote:cmd', { type: 'vol', value: +q });
      return reply(200, 'ok');
    }
    // /num?5 → el sonido nº 5 de la página de PhoneBox (0 = Parar). Ver phonebox-sync.js.
    if (url.pathname === '/num') {
      const q = url.search.slice(1);
      if (!/^\d{1,6}$/.test(q)) return reply(400, 'no');
      const n = parseInt(q, 10);
      if (n === 0) { mainWin.webContents.send('remote:cmd', { type: 'action', id: 'stop' }); return reply(200, 'ok'); }
      const sid = require('./phonebox-sync').numMap(readLibrary().boards || [])[n - 1];
      if (!sid) return reply(404, 'no existe');
      mainWin.webContents.send('remote:cmd', { type: 'play', id: sid });
      return reply(200, 'ok');
    }
    const id = url.searchParams.get('id');
    if ((url.pathname === '/play' || url.pathname === '/action') && id) {
      mainWin.webContents.send('remote:cmd', { type: url.pathname.slice(1), id });
      return reply(200, 'ok');
    }
    reply(404, 'no existe');
  });
  srv.on('error', (e) => console.error('Control remoto no disponible:', e.message));
  srv.listen(REMOTE_PORT, '127.0.0.1');
}

// Avisa a PhoneBox de qué suena (para la línea naranja de progreso en el teléfono).
function reportPlaying(p) {
  const pb = require('./phonebox-sync');
  let n = 0;
  if (p && typeof p.id === 'string') n = pb.numMap(readLibrary().boards || []).indexOf(p.id) + 1;
  const data = n > 0 ? { n, pos: Number(p.pos) || 0, dur: Number(p.duration) || 0, at: Date.now() } : { n: 0, at: Date.now() };
  pb.pushPlaying(data).catch(() => {}); // si PhoneBox no está abierto, no pasa nada
}

// Sincroniza las teclas de PhoneBox con la biblioteca (al abrir y cada vez que cambia).
// Si PhoneBox no está abierto, lo vuelve a intentar cada minuto.
let pbTimer = null;
function schedulePhoneBoxSync(delay = 2000) {
  clearTimeout(pbTimer);
  pbTimer = setTimeout(async () => {
    try {
      const lib = readLibrary();
      const r = await require('./phonebox-sync').syncPhoneBox(lib.boards || [], REMOTE_PORT, LIB_DIR, lib.settings || {}, homeExe || (app.isPackaged ? process.execPath : ''));
      if (r.changed) console.log(`PhoneBox: página GALLETITA con ${r.sounds} sonidos`);
    } catch (e) {
      console.error('PhoneBox no sincronizado:', e.message);
      schedulePhoneBoxSync(60000);
    }
  }, delay);
}

app.whenReady().then(() => {
  ensureLibrary();
  setupProtocol();
  setupIpc();
  // Concede acceso al micrófono y a la selección de dispositivos de salida.
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => {
    cb(['media', 'speaker-selection', 'audioCapture', 'display-capture'].includes(permission));
  });
  session.defaultSession.setPermissionCheckHandler((_wc, permission) =>
    ['media', 'speaker-selection', 'audioCapture'].includes(permission));
  // «Grabar audio»: entrega el sonido del equipo. El vídeo es la propia ventana (Chromium obliga a dar uno)
  // y recording.js lo corta al instante; la pantalla no se captura. Solo se acepta de la ventana principal.
  session.defaultSession.setDisplayMediaRequestHandler((request, cb) => {
    if (!mainWin || mainWin.isDestroyed() || request.frame !== mainWin.webContents.mainFrame) return cb({});
    cb({ video: request.frame, audio: 'loopback' });
  });
  createWindow();
  applyAppDetails();
  if (!SMOKE) { settleExe(); startRemote(); schedulePhoneBoxSync(3000); reportPlaying(null); startUpdateChecks(); }
});

app.on('will-quit', () => { globalShortcut.unregisterAll(); chat?.stopAll(); });
app.on('window-all-closed', () => app.quit());
