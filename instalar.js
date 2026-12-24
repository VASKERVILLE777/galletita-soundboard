// GALLETITA — un solo exe: la app vive siempre en el mismo archivo (GALLETITA.exe) y cada actualización lo reemplaza,
// así los accesos directos, la barra de tareas y PhoneBox abren siempre la última versión.
//
// Windows no deja tocar un exe abierto. Por eso la versión nueva se descarga aparte (en %APPDATA%\GALLETITA\actualizacion),
// se abre desde ahí con «--instalar-en=<ruta>» y, cuando la vieja termina de cerrarse, se copia encima de ella.
const path = require('node:path');
const fs = require('node:fs');
const { isNewer } = require('./updater');

const FIXED_NAME = 'GALLETITA.exe';
const VERSIONED = /^GALLETITA-\d+\.\d+\.\d+(?: ?\(\d+\))?\.exe$/i; // también «GALLETITA-2.0.3 (1).exe» de las descargas
const same = (a, b) => !!a && !!b && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const stagingDir = (dataDir) => path.join(dataDir, 'actualizacion');
const stateFile = (dataDir) => path.join(dataDir, 'instalacion.json');
function readState(dataDir) {
  try { return JSON.parse(fs.readFileSync(stateFile(dataDir), 'utf8')) || {}; } catch { return {}; }
}
function writeState(dataDir, st) { fs.writeFileSync(stateFile(dataDir), JSON.stringify(st, null, 2)); }

// Copia el exe encima del fijo. Primero a un temporal: si algo falla, el que había queda intacto.
async function replaceExe(from, to, { tries = 60, wait = 1000 } = {}) {
  const part = to + '.part';
  try {
    await fs.promises.copyFile(from, part);
    for (let i = 1; ; i++) {
      try { await fs.promises.rename(part, to); return; } catch (e) {
        if (i >= tries || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e;
        await sleep(wait); // la versión vieja todavía se está cerrando
      }
    }
  } finally {
    await fs.promises.rm(part, { force: true }).catch(() => {});
  }
}

// Decide dónde vive la app. running = exe que se abrió; target = lo que pidió la actualización (--instalar-en).
function plan({ running, version, state, target, dataDir }) {
  const known = state.home && fs.existsSync(state.home) ? state.home : '';
  if (target && /\.exe$/i.test(target) && path.isAbsolute(target)) return { home: target, copy: !same(running, target) };
  const inStaging = same(path.dirname(running), stagingDir(dataDir));
  if (!VERSIONED.test(path.basename(running)) && !inStaging) return { home: running, copy: false };
  if (known && !same(known, running)) return { home: known, copy: isNewer(version, state.version) };
  if (inStaging) return { home: running, copy: false };
  // Primera vez con un exe con número: pasa a llamarse GALLETITA.exe en la misma carpeta.
  const home = path.join(path.dirname(running), FIXED_NAME);
  if (fs.existsSync(home)) return { home: running, copy: false }; // no se pisa un archivo que no conocemos
  return { home, copy: true, retire: running };
}

// Se llama al abrir. Devuelve la ruta del exe fijo (o la del que se abrió, si no se pudo reemplazar).
async function settle({ running, version, target, dataDir, wait }) {
  const state = readState(dataDir);
  const p = plan({ running, version, state, target, dataDir });
  let retire = state.retire || '';
  if (p.copy) {
    await replaceExe(running, p.home, wait);
    if (p.retire) retire = p.retire;
  }
  // El exe con número que se convirtió en GALLETITA.exe sobra en cuanto deja de estar abierto.
  if (retire && !same(retire, running) && !same(retire, p.home)) {
    try { fs.rmSync(retire, { force: true }); retire = ''; } catch { /* sigue abierto: la próxima vez */ }
  }
  const next = { home: p.home, version: p.copy || same(p.home, running) ? version : state.version };
  if (retire) next.retire = retire;
  writeState(dataDir, next);
  // Descargas ya instaladas (la que está abierta no se puede borrar: se borra al abrir la próxima vez).
  if (!same(path.dirname(running), stagingDir(dataDir))) fs.rmSync(stagingDir(dataDir), { recursive: true, force: true, maxRetries: 3 });
  return p.home;
}

module.exports = { settle, plan, replaceExe, stagingDir, readState, VERSIONED };
