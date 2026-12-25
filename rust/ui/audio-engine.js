// Motor de audio de GALLETITA (Web Audio API): solo la soundboard.
//
// Sonidos → bus SFX → limitador (nunca pasa de -1 dBFS) → todas las salidas elegidas.
// La primera salida (la virtual, si hay una marcada) es la del contexto principal y recibe el audio
// directo, sin puentes. Cada salida extra tiene su propio contexto, alimentado por un puente con
// compensación de deriva (bridge-worklet.js), porque cada dispositivo lleva su propio reloj.

// Los procesadores se cargan desde la memoria: así no dependen de cómo entrega WebView2 los archivos.
const modules = new Map();
async function addModule(ctx, file) {
  if (!modules.has(file)) {
    const code = await (await fetch(file)).text();
    modules.set(file, URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
  }
  return ctx.audioWorklet.addModule(modules.get(file));
}

export class AudioEngine {
  constructor() {
    // Búfer de ~10 ms ('balanced'): con el mínimo, VB-CABLE recibe el audio a trompicones.
    this.ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'balanced' });
    const ctx = this.ctx;
    this.sfxBus = ctx.createGain();
    this.sfxAnalyser = ctx.createAnalyser();
    this.sfxAnalyser.fftSize = 1024;
    this.mixIn = ctx.createGain();   // aquí se inserta el limitador al cargar el worklet
    this.mixOut = ctx.createGain();
    this.sfxBus.connect(this.sfxAnalyser);
    this.sfxBus.connect(this.mixIn);
    this.mixIn.connect(this.mixOut);

    this.outputIds = [];   // dispositivos donde suenan los sonidos (deviceId)
    this.mainId = null;    // el del contexto principal
    this.sides = [];       // [{ id, ctx, send, sink }] salidas extra
    this.bridgeReady = false;
    this.buffers = new Map();   // url → AudioBuffer
    this.playing = new Map();   // id → { src, gain }
    this._levels = new WeakMap(); // AudioBuffer → última ganancia de levelGain
    this._meterBuf = new Float32Array(this.sfxAnalyser.fftSize);
  }

  async init() {
    try {
      await addModule(this.ctx, 'bridge-worklet.js');
      this.bridgeReady = true;
    } catch (err) {
      this.bridgeError = String(err && err.message || err);
      console.warn('Puente de audio no disponible:', err);
    }
    // Limitador con anticipación (voice-worklet.js): la suma de varios sonidos no llega a recortar.
    try {
      await addModule(this.ctx, 'voice-worklet.js');
      const lim = new AudioWorkletNode(this.ctx, 'galletita-voice', {
        numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit',
      });
      lim.parameters.get('ceiling').value = -1;
      this.mixIn.disconnect(this.mixOut);
      this.mixIn.connect(lim).connect(this.mixOut);
    } catch (err) {
      console.warn('Limitador no disponible:', err);
    }
  }

  resume() { if (this.ctx.state !== 'running') return this.ctx.resume(); }

  static async listDevices() {
    const all = await navigator.mediaDevices.enumerateDevices();
    return {
      inputs: all.filter((d) => d.kind === 'audioinput'),
      outputs: all.filter((d) => d.kind === 'audiooutput'),
    };
  }

  // ---------- Salidas ----------
  // ids: dispositivos donde deben sonar los sonidos, en orden (el primero va directo, sin puente).
  setOutputs(ids) {
    this.outputIds = [...new Set((ids || []).filter(Boolean))];
    const p = (this._routeP || Promise.resolve()).catch(() => {}).then(() => this._route());
    this._routeP = p;
    return p;
  }

  async _route() {
    if (typeof this.ctx.setSinkId !== 'function') throw new Error('setSinkId no soportado');
    const sinkOf = (id) => (id && id !== 'default' ? id : '');
    await this._closeSides();
    try { this.mixOut.disconnect(this.ctx.destination); } catch {}
    const [main, ...extra] = this.outputIds;
    this.mainId = main || null;
    if (!main) return; // ninguna salida marcada: los sonidos no suenan en ningún sitio
    if (this.ctx.sinkId !== sinkOf(main)) await this.ctx.setSinkId(sinkOf(main));
    this.mixOut.connect(this.ctx.destination);
    if (!this.bridgeReady) {
      if (extra.length) throw new Error(this.bridgeError || 'puente de audio no disponible');
      return;
    }
    const errors = [];
    for (const id of extra) {
      try { this.sides.push(await this._openSide(id, sinkOf(id))); }
      catch (err) { errors.push(err.message || String(err)); }
    }
    if (errors.length) throw new Error(errors.join('; '));
  }

  // Contexto de una salida extra: recibe la mezcla del principal por el puente.
  async _openSide(id, sinkId) {
    const send = new AudioWorkletNode(this.ctx, 'galletita-bridge-send', {
      numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 2, channelCountMode: 'explicit',
    });
    const sink = this.ctx.createGain();
    sink.gain.value = 0; // mantiene vivo el nodo emisor sin sonar
    send.connect(sink).connect(this.ctx.destination);
    this.mixOut.connect(send);
    let side;
    try {
      side = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive', sinkId });
      await addModule(side, 'bridge-worklet.js');
      const recv = new AudioWorkletNode(side, 'galletita-bridge-recv', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
      recv.connect(side.destination);
      const ch = new MessageChannel();
      recv.port.postMessage({ port: ch.port2 }, [ch.port2]);
      send.port.postMessage({ port: ch.port1, active: true }, [ch.port1]);
      await side.resume();
    } catch (err) {
      try { this.mixOut.disconnect(send); send.disconnect(); sink.disconnect(); } catch {}
      if (side) side.close().catch(() => {});
      throw err;
    }
    return { id, ctx: side, send, sink };
  }

  async _closeSides() {
    for (const s of this.sides) {
      s.send.port.postMessage({ active: false });
      try { this.mixOut.disconnect(s.send); } catch {}
      try { s.send.disconnect(); s.sink.disconnect(); } catch {}
      try { await s.ctx.close(); } catch {}
    }
    this.sides = [];
  }

  // Dispositivos donde está sonando ahora mismo.
  activeOutputs() { return this.mainId ? [this.mainId, ...this.sides.map((s) => s.id)] : []; }

  // ---------- Soundboard ----------
  _ramp(param, value) { param.setTargetAtTime(value, this.ctx.currentTime, 0.02); }
  setSfxVolume(pct) { this._ramp(this.sfxBus.gain, pct / 100); }

  sfxLevelDb() {
    this.sfxAnalyser.getFloatTimeDomainData(this._meterBuf);
    let peak = 0;
    for (let i = 0; i < this._meterBuf.length; i++) peak = Math.max(peak, Math.abs(this._meterBuf[i]));
    return peak > 0 ? 20 * Math.log10(peak) : -100;
  }

  async loadBuffer(url) {
    if (this.buffers.has(url)) return this.buffers.get(url);
    const res = await fetch(url);
    if (!res.ok) throw new Error('No se pudo leer el archivo de audio');
    const buf = await this.ctx.decodeAudioData(await res.arrayBuffer());
    this.buffers.set(url, buf);
    return buf;
  }

  // Ganancia que lleva el tramo [ini, fin] de una grabación a -1 dBFS de pico: el audio del equipo suele
  // llegar mucho más bajo que un MP3. Nunca baja el volumen y sube 26 dB como máximo.
  levelGain(buffer, ini, fin) {
    const key = ini + '|' + fin;
    const memo = this._levels.get(buffer);
    if (memo?.key === key) return memo.gain;
    let peak = 0;
    for (let c = 0; c < buffer.numberOfChannels; c++) {
      const d = buffer.getChannelData(c);
      const to = Math.min(d.length, Math.ceil(fin * buffer.sampleRate));
      for (let i = Math.floor(ini * buffer.sampleRate); i < to; i++) { const v = Math.abs(d[i]); if (v > peak) peak = v; }
    }
    const gain = peak > 0 ? Math.min(20, Math.max(1, 0.891 / peak)) : 1;
    this._levels.set(buffer, { key, gain });
    return gain;
  }

  isPlaying(id) { return this.playing.has(id); }

  // exclusive: detiene todos los demás sonidos (la última petición gana).
  // offset: segundos desde los que empezar, contados desde el inicio del recorte (para reanudar tras una pausa).
  // trimStart / trimEnd: recorte en segundos; el archivo no se modifica. trimEnd null = hasta el final.
  // level: nivela el volumen del tramo que suena (grabaciones).
  async play(id, url, volume = 1, onEnd, { exclusive = false, offset = 0, trimStart = 0, trimEnd = null, level = false } = {}) {
    const token = (this._playToken = (this._playToken || 0) + 1);
    await this.resume();
    const buffer = await this.loadBuffer(url);
    if (exclusive && token !== this._playToken) return false; // llegó otra petición mientras cargaba
    if (exclusive) this.stopAll(); else this.stop(id);
    const ini = Math.max(0, Math.min(trimStart || 0, buffer.duration - 0.05));
    const fin = trimEnd == null ? buffer.duration : Math.max(ini + 0.05, Math.min(trimEnd, buffer.duration));
    const dur = fin - ini;
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    const gain = this.ctx.createGain();
    const lvl = level ? this.levelGain(buffer, ini, fin) : 1;
    gain.gain.value = volume * lvl;
    // Envolvente de 5 ms en los cortes para que no suene un «clic» al empezar o terminar a mitad de onda.
    const env = this.ctx.createGain();
    src.connect(env).connect(gain).connect(this.sfxBus);
    src.onended = () => {
      if (this.playing.get(id)?.src === src) this.playing.delete(id);
      onEnd && onEnd();
    };
    const off = Math.max(0, Math.min(offset, dur - 0.01));
    const now = this.ctx.currentTime;
    const FADE = 0.005;
    if (ini > 0 || off > 0) {
      env.gain.setValueAtTime(0, now);
      env.gain.linearRampToValueAtTime(1, now + FADE);
    }
    if (fin < buffer.duration) {
      const finAt = now + (dur - off);
      env.gain.setValueAtTime(1, Math.max(now + FADE, finAt - FADE));
      env.gain.linearRampToValueAtTime(0, finAt);
    }
    this.playing.set(id, { src, gain, lvl, startedAt: now - off, duration: dur });
    src.start(0, ini + off, dur - off);
    return true;
  }

  // Posición actual (s) de un sonido en reproducción, o null.
  position(id) {
    const p = this.playing.get(id);
    return p ? this.ctx.currentTime - p.startedAt : null;
  }
  info(id) { return this.playing.get(id) || null; }

  setSoundVolume(id, volume) {
    const p = this.playing.get(id);
    if (p) this._ramp(p.gain.gain, volume * p.lvl);
  }

  stop(id) {
    const p = this.playing.get(id);
    if (!p) return;
    this.playing.delete(id);
    try { p.src.stop(); } catch {}
  }

  stopAll() { [...this.playing.keys()].forEach((id) => this.stop(id)); }
  forget(url) { this.buffers.delete(url); }
}
