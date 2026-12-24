// GALLETITA — aviso de versiones nuevas (releases de GitHub) y descarga del exe.
// No toca la biblioteca: los sonidos y ajustes viven en %APPDATA%\GALLETITA, aparte del exe.
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');

const REPO = 'VASKERVILLE777/galletita-soundboard';
const LATEST_URL = `https://api.github.com/repos/${REPO}/releases/latest`;
const RELEASES_URL = `https://github.com/${REPO}/releases`;
const DOWNLOAD_PREFIX = `${RELEASES_URL}/download/`;
const EXE_RE = /^GALLETITA-\d+\.\d+\.\d+\.exe$/;
const STALL_MS = 60000; // sin recibir datos durante este tiempo → se da por cortada la descarga

const parse = (v) => { const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(v || '').trim()); return m ? m.slice(1).map(Number) : null; };

// Compara número por número: 1.9.10 es más nueva que 1.9.9.
function isNewer(a, b) {
  const x = parse(a), y = parse(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

// Devuelve { version, name, url, size, sha256 } si hay una versión más nueva con su exe; si no, null.
function pickUpdate(release, current) {
  const v = parse(release?.tag_name);
  if (!v || release.draft || release.prerelease) return null;
  const version = v.join('.');
  if (!isNewer(version, current)) return null;
  const a = (release.assets || []).find((x) => x.name === `GALLETITA-${version}.exe` && x.state === 'uploaded');
  const sha = /^sha256:([0-9a-f]{64})$/i.exec(a?.digest || '');
  // Solo se acepta el exe de nuestro repositorio y con su huella, para poder comprobarlo.
  if (!a || !sha || !String(a.browser_download_url).startsWith(DOWNLOAD_PREFIX)) return null;
  return { version, name: a.name, url: a.browser_download_url, size: a.size, sha256: sha[1].toLowerCase() };
}

async function checkLatest(fetchFn, current) {
  const res = await fetchFn(LATEST_URL, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'GALLETITA' },
    signal: AbortSignal.timeout(20000),
  });
  if (res.status === 404) return null; // todavía no hay versiones publicadas
  if (!res.ok) throw new Error(`GitHub respondió ${res.status}`);
  return pickUpdate(await res.json(), current);
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', (d) => h.update(d)).on('error', reject).on('end', () => resolve(h.digest('hex')));
  });
}

// Primera carpeta en la que se puede escribir.
function writableDir(dirs) {
  for (const d of dirs.filter(Boolean)) {
    const probe = path.join(d, `.galletita-${process.pid}.tmp`);
    try { fs.writeFileSync(probe, ''); fs.unlinkSync(probe); return d; } catch { /* sin permiso: la siguiente */ }
  }
  throw new Error('no hay una carpeta donde guardar la versión nueva');
}

// Descarga el exe y lo comprueba antes de darle su nombre final.
async function download(fetchFn, up, dirs, onProgress = () => {}) {
  if (!EXE_RE.test(up.name)) throw new Error('nombre de archivo no válido');
  const dir = writableDir(dirs);
  const dest = path.join(dir, up.name);
  if (fs.existsSync(dest) && await sha256File(dest) === up.sha256) return dest; // ya se había descargado
  const part = dest + '.part';
  const ctl = new AbortController();
  let stall = null;
  const alive = () => { clearTimeout(stall); stall = setTimeout(() => ctl.abort(), STALL_MS); };
  let fd = null;
  try {
    alive();
    const res = await fetchFn(up.url, { headers: { 'User-Agent': 'GALLETITA' }, signal: ctl.signal });
    if (!res.ok || !res.body) throw new Error(`GitHub respondió ${res.status}`);
    fd = await fs.promises.open(part, 'w');
    const hash = crypto.createHash('sha256');
    let got = 0;
    for await (const chunk of res.body) {
      alive();
      got += chunk.length;
      if (got > up.size) throw new Error('la descarga no coincide con la publicada');
      hash.update(chunk);
      await fd.writeFile(chunk);
      onProgress(got / up.size);
    }
    await fd.close(); fd = null;
    if (got !== up.size || hash.digest('hex') !== up.sha256) throw new Error('la descarga llegó incompleta o dañada');
    fs.renameSync(part, dest);
    return dest;
  } finally {
    clearTimeout(stall);
    if (fd) await fd.close().catch(() => {});
    fs.rmSync(part, { force: true });
  }
}

// Los accesos directos (y anclados) que abrían un exe de GALLETITA con número, o la copia temporal que se
// desempaqueta al abrirlo, pasan a abrir el exe fijo.
const TEMP_COPY_RE = /\\Temp\\[^\\]+\\GALLETITA\.exe$/i;
function retargetShortcuts(shell, folders, home, appId) {
  const changed = [];
  for (const folder of folders) {
    let names = [];
    try { names = fs.readdirSync(folder).filter((n) => /galletita/i.test(n) && /\.lnk$/i.test(n)); } catch { continue; }
    for (const n of names) {
      const lnk = path.join(folder, n);
      try {
        const target = shell.readShortcutLink(lnk).target;
        if (target.toLowerCase() === home.toLowerCase()) continue;
        if (!EXE_RE.test(path.basename(target)) && !TEMP_COPY_RE.test(target)) continue;
        if (shell.writeShortcutLink(lnk, 'update', { target: home, cwd: path.dirname(home), icon: home, iconIndex: 0, appUserModelId: appId })) changed.push(lnk);
      } catch { /* acceso directo ilegible: se deja como está */ }
    }
  }
  return changed;
}

module.exports = { RELEASES_URL, isNewer, pickUpdate, checkLatest, download, retargetShortcuts };
