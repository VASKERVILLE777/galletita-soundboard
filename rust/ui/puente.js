// Une la interfaz con la parte de Rust (src/app.rs): cada función es una petición a /api/…
async function post(cmd, body, name) {
  const r = await fetch('/api/' + cmd + (name ? '?' + encodeURIComponent(name) : ''), { method: 'POST', body });
  if (!r.ok) throw new Error(await r.text());
  return r.json();
}
const call = (cmd, arg) => post(cmd, arg === undefined ? undefined : JSON.stringify(arg));
const send = (cmd, arg) => { call(cmd, arg).catch((e) => console.warn(cmd, e.message)); };
const upload = async (cmd, file) => post(cmd, await file.arrayBuffer(), file.name);

// Avisos que llegan de Rust.
const listeners = {};
const on = (channel) => (cb) => { (listeners[channel] ||= []).push(cb); };
window.__aviso = (channel, data) => { for (const cb of listeners[channel] || []) cb(data); };
window.__salir = () => send('app.quit');

// Servidor de desarrollo (src/dev.rs): los avisos se piden cada poco.
if (location.port) setInterval(async () => { for (const [c, d] of await (await fetch('/dev/events')).json()) window.__aviso(c, d); }, 100);

export const api = {
  appVersion: () => call('app.version'),
  quit: window.__salir,
  loadLibrary: () => call('library.load'),
  saveLibrary: (data) => call('library.save', data),
  statFiles: (names) => call('library.stat', names),
  deleteFiles: (names) => call('library.delete', names),
  pickSounds: () => call('sounds.pick'),
  uploadSound: (file) => upload('sounds.upload', file),
  pickImage: () => call('image.pick'),
  uploadImage: (file) => upload('image.upload', file),
  setHotkeys: (cfg) => call('hotkeys.set', cfg),
  suspendHotkeys: (v) => call('hotkeys.suspend', v),
  startRecording: () => call('recording.start'),
  stopRecording: (name) => call('recording.stop', name),
  onRecordingEnded: on('recording:ended'),
  downloadAudio: (url) => call('download.run', url),
  cancelDownload: () => send('download.cancel'),
  onDownload: on('download:state'),
  // Barra de la ventana (fondo y texto) y estilo que copia la página de PhoneBox.
  appearance: (look) => call('window.look', look),
  reportVolume: (v) => send('remote.volume', v),
  reportPlaying: (p) => send('remote.playing', p),
  onRemote: on('remote:cmd'),
  onHotkey: on('hotkey:fired'),
  onMinimized: on('window:minimized'),
  setChat: (cfg) => call('chat.set', cfg),
  onChatMessage: on('chat:message'),
  onChatStatus: on('chat:status'),
  checkUpdate: () => call('update.check'),
  installUpdate: () => call('update.install'),
  openReleases: () => send('update.page'),
  onUpdate: on('update:state'),
  testResult: (r) => send('test.result', r),
};
