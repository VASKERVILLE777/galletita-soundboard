// Prueba automática (GALLETITA-Rust.exe --prueba): recorre las funciones con una biblioteca temporal y deja
// el resultado en resultado.json. No toca la biblioteca del usuario.
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function tone() {
  const rate = 48000, n = rate, v = new DataView(new ArrayBuffer(44 + n * 2));
  const text = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  text(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); text(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); text(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.round(Math.sin((i * 2 * Math.PI * 440) / rate) * 6000), true);
  return new File([v.buffer], 'Tono de prueba.wav');
}

export async function run(g) {
  const { api, engine, $ } = g;
  const out = {}, check = async (name, fn) => {
    try { out[name] = await fn(); } catch (e) { out[name] = { ok: false, error: String((e && e.stack) || e) }; }
  };
  engine.setSfxVolume(15);

  await check('importar', async () => {
    const s = await api.uploadSound(tone());
    g.sounds.push(s, { ...(await api.uploadSound(tone())), name: 'Otro' });
    g.renderTabs(); g.renderGrid();
    const st = (await api.statFiles([s.audio]))[s.audio];
    return { ok: s.name === 'Tono de prueba' && st.size === 96044 && (await api.uploadSound(new File(['x'], 'malo.exe'))) === null };
  });
  await check('reproducir', async () => {
    const [a, b] = g.sounds;
    await g.toggleSound(a); await wait(400);
    const db = engine.sfxLevelDb(), solo = engine.isPlaying(a.id);
    await g.playSound(b);
    const exclusive = engine.playing.size === 1 && engine.isPlaying(b.id);
    g.pauseResume(); const paused = !engine.isPlaying(b.id) && !!g.paused;
    g.pauseResume(); await wait(50); const resumed = engine.isPlaying(b.id);
    const closed = $('soundPanel').hidden; // reproducir no abre el panel; el doble clic sí
    engine.stopAll();
    document.querySelectorAll('.pad')[1].dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    const card = closed && !$('soundPanel').hidden && $('spName').value === 'Otro';
    $('spClose').click();
    return { ok: solo && db > -60 && exclusive && paused && resumed && card, db, solo, exclusive, paused, resumed, card };
  });
  await check('recorte', async () => {
    const [a] = g.sounds;
    a.trimStart = 0.2; a.trimEnd = 0.6;
    await g.playSound(a); const d = engine.info(a.id).duration; engine.stopAll();
    delete a.trimStart; delete a.trimEnd;
    return { ok: Math.abs(d - 0.4) < 0.001 };
  });
  await check('biblioteca', async () => {
    g.boards.push({ id: crypto.randomUUID(), name: 'Prueba 2', sounds: [] });
    g.renderTabs(); await g.flush();
    const names = (await api.loadLibrary()).boards.map((b) => `${b.name}:${b.sounds.length}`);
    return { ok: names.join() === 'Principal:2,Prueba 2:0', names };
  });
  await check('atajos', async () => {
    g.settings.hotkeys.pause = 'Ctrl+Alt+F11'; g.settings.hotkeys.next = 'Ctrl+Alt+Shift+Right';
    await g.syncHotkeys();
    const got = [...g.globalSet];
    const handled = g.handleAccel('Ctrl+Alt+F11'); engine.stopAll();
    await api.suspendHotkeys(true); const off = await api.setHotkeys({ list: ['Ctrl+Alt+F11'], global: true });
    await api.suspendHotkeys(false);
    return { ok: got.length === 2 && handled && off.length === 0, got };
  });
  await check('salidas', () => ({ ok: engine.activeOutputs().length > 0 && g.outputs.every((o) => o.label), names: g.outputs.map((o) => o.label), activas: engine.activeOutputs().length, puentes: engine.sides.map((s) => s.ctx.state), error: engine.bridgeError }));
  await check('grabar', async () => {
    await g.recording.start();
    const started = g.recording.isRecording();
    await wait(500); await g.playSound(g.sounds[0]); await wait(1500);
    const s = await g.recording.stop({ quiet: true });
    engine.stopAll();
    if (!s) return { ok: false, started, aviso: $('toast').textContent };
    const ch = (await engine.loadBuffer(g.mediaUrl(s.audio))).getChannelData(0);
    let peak = 0, cross = 0;
    for (let i = 1; i < ch.length; i++) { peak = Math.max(peak, Math.abs(ch[i])); if (ch[i - 1] < 0 && ch[i] >= 0) cross++; }
    const seconds = ch.length / 48000, board = g.boards.find((b) => b.sounds.includes(s));
    return { ok: started && seconds > 1.5 && seconds < 3 && peak > 0.001 && board.name === 'Grabaciones' && s.rec, seconds, peak, cross };
  });
  await check('descargar', async () => {
    const url = g.descarga;
    if (!url) return { ok: true, omitida: true };
    $('dlBtn').click();
    const listed = $('dlBoard').options.length === g.boards.length;
    const target = g.boards.find((b) => b.name === 'Prueba 2');
    $('dlBoard').value = target.id; $('dlUrl').value = url; $('dlGo').click();
    for (let i = 0; i < 3000 && $('dlBtn').classList.contains('busy'); i++) await wait(100);
    const s = target.sounds[0], aviso = $('dlText').textContent;
    if (!s) { $('dlBtn').click(); return { ok: false, listed, aviso }; }
    const original = s.name;
    $('dlName').value = 'Nombre puesto'; $('dlSave').click();
    const renamed = s.name === 'Nombre puesto' && $('dlPanel').hidden && $('dlNaming').hidden;
    const buf = await engine.loadBuffer(g.mediaUrl(s.audio));
    let peak = 0;
    for (const v of buf.getChannelData(0)) peak = Math.max(peak, Math.abs(v));
    return { ok: listed && renamed && buf.duration > 1 && peak > 0.01, original, renamed, audio: s.audio, segundos: buf.duration, peak, aviso, stat: (await api.statFiles([s.audio]))[s.audio] };
  });
  await check('chat', async () => {
    g.settings.ttsOn = false;
    g.settings.chatSources.twitch = { on: true, channel: 'twitch' };
    g.chatCtl.connect();
    for (let i = 0; i < 150 && !g.chatCtl.isOpen(); i++) await wait(100);
    g.chatCtl.handle({ platform: 'kick', id: 'p1', name: 'Prueba', text: 'hola', donation: '' });
    const r = { ok: g.chatCtl.isOpen() && document.querySelector('.chat-item')?.textContent === 'KickPruebahola', twitch: $('src_twitch_st').textContent };
    g.chatCtl.disconnect();
    return r;
  });
  await check('voces', async () => { for (let i = 0; i < 20 && !g.chatCtl.voices().length; i++) await wait(100); return { ok: g.chatCtl.voices().length > 0, n: g.chatCtl.voices().length }; });
  await check('seleccion', async () => {
    g.selectBoard(g.boards[0].id); g.setSelecting(true); $('selAll').click();
    const n = document.querySelectorAll('.pad.selected').length; $('selAll').click(); g.setSelecting(false);
    return { ok: n === 2 };
  });
  await check('actualizaciones', async () => {
    const r = await api.checkUpdate();
    g.updates.found('9.9.9'); const asked = g.updates.isOpen() && $('bellBtn').classList.contains('new') && !$('updAsk').hidden; $('updLater').click();
    const later = !g.updates.isOpen() && g.settings.updateLater === '9.9.9';
    g.updates.found(null);
    return { ok: !r.error && asked && later, r };
  });
  await check('barra', async () => ({ ok: await api.appearance({ fondo: '#041a22', texto: '#f1faf7', tema: 'lluvia', animado: true }) }));
  await check('fondo', async () => {
    const f = g.background.frames(); await wait(1000);
    return { ok: true, cuadrosPorSegundo: g.background.frames() - f, activa: document.hasFocus() };
  });
  out.ok = Object.values(out).every((x) => x.ok);
  out.navegador = navigator.userAgent;
  return out;
}
