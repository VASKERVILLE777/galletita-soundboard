const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('resonar', {
  appVersion: () => ipcRenderer.invoke('app:version'),
  loadLibrary: () => ipcRenderer.invoke('library:load'),
  saveLibrary: (data) => ipcRenderer.invoke('library:save', data),
  pickSounds: () => ipcRenderer.invoke('sounds:pick'),
  addSoundPaths: (paths) => ipcRenderer.invoke('sounds:addPaths', paths),
  pickImage: () => ipcRenderer.invoke('image:pick'),
  addImagePath: (p) => ipcRenderer.invoke('image:addPath', p),
  statFiles: (names) => ipcRenderer.invoke('library:stat', names),
  deleteFiles: (names) => ipcRenderer.invoke('library:deleteFiles', names),
  pathForFile: (file) => webUtils.getPathForFile(file),
  setHotkeys: (cfg) => ipcRenderer.invoke('hotkeys:set', cfg),
  suspendHotkeys: (on) => ipcRenderer.invoke('hotkeys:suspend', on),
  onHotkey: (cb) => ipcRenderer.on('hotkey:fired', (_e, accel) => cb(accel)),
  windowsEffects: () => ipcRenderer.invoke('audio:windowsEffects'),
  saveAnalysis: (files) => ipcRenderer.invoke('analysis:save', files),
  openAnalysis: (dir) => ipcRenderer.invoke('analysis:open', dir),
  setChat: (cfg) => ipcRenderer.invoke('chat:set', cfg),
  onChatMessage: (cb) => ipcRenderer.on('chat:message', (_e, m) => cb(m)),
  onChatStatus: (cb) => ipcRenderer.on('chat:status', (_e, s) => cb(s)),
  smokeResult: (result) => ipcRenderer.send('smoke:result', result),
});
