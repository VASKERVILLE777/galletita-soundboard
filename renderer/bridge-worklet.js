// Puente de audio entre dos AudioContext (uno por dispositivo de salida).
// El contexto principal (audífonos) envía la mezcla "para los demás" al contexto
// de la salida virtual (p. ej. CABLE Input) mediante un MessagePort.
// Se usa porque en Electron/Chromium enviar un MediaStream a otro dispositivo
// con setSinkId entrega silencio.

const CHUNK = 512; // muestras por mensaje (4 bloques de 128)

class BridgeSend extends AudioWorkletProcessor {
  constructor() {
    super();
    this.peer = null;
    this.active = false;
    this.bufL = new Float32Array(CHUNK);
    this.bufR = new Float32Array(CHUNK);
    this.fill = 0;
    this.port.onmessage = (e) => {
      if (e.data && e.data.port) this.peer = e.data.port;
      if (e.data && 'active' in e.data) this.active = e.data.active;
    };
  }

  process(inputs) {
    const inp = inputs[0];
    if (!this.peer || !this.active) return true;
    const n = inp && inp[0] ? inp[0].length : 128;
    const l = inp && inp[0];
    const r = inp && (inp[1] || inp[0]);
    for (let i = 0; i < n; i++) {
      this.bufL[this.fill] = l ? l[i] : 0;
      this.bufR[this.fill] = r ? r[i] : 0;
      if (++this.fill === CHUNK) {
        const L = this.bufL, R = this.bufR;
        let pk = 0; for (let k = 0; k < CHUNK; k++) pk = Math.max(pk, Math.abs(L[k]));
        this.peak = Math.max(this.peak || 0, pk);
        this.peer.postMessage({ l: L, r: R }, [L.buffer, R.buffer]);
        this.sent = (this.sent || 0) + 1;
        if (this.sent % 47 === 0) { this.port.postMessage({ stats: { sent: this.sent, sendPeak: this.peak } }); this.peak = 0; }
        this.bufL = new Float32Array(CHUNK);
        this.bufR = new Float32Array(CHUNK);
        this.fill = 0;
      }
    }
    return true;
  }
}

// Receptor con compensación de deriva: los audífonos y el cable virtual tienen relojes distintos
// (nunca van exactamente a 48000 Hz los dos). En vez de quedarse sin audio (cortes) o tirar trozos
// (saltos), se lee un poquito más rápido o más lento (máx. ±0,2 %, inaudible) con interpolación
// cúbica para mantener el colchón estable. Si aun así se vacía, se funde a silencio sin chasquido.
class BridgeRecv extends AudioWorkletProcessor {
  constructor() {
    super();
    this.size = sampleRate; // 1 s de búfer circular
    this.l = new Float32Array(this.size);
    this.r = new Float32Array(this.size);
    this.w = 0;              // posición de escritura (entera)
    this.rd = 0;             // posición de lectura (fraccionaria)
    this.target = Math.round(sampleRate * 0.04); // colchón de 40 ms contra la variación de llegada
    this.fillAvg = this.target;
    this.avgCoef = Math.exp(-128 / (1.0 * sampleRate)); // promedio de ~1 s (evita "vibrato")
    this.primed = false;
    this.fade = 0;           // 0…1, fundido de entrada/salida
    this.fadeStep = 1 / (0.005 * sampleRate);
    this.lastL = 0; this.lastR = 0;
    this.underruns = 0;
    this.port.onmessage = (e) => {
      if (e.data && e.data.port) e.data.port.onmessage = (m) => this.push(m.data);
    };
  }

  avail() { let a = this.w - this.rd; if (a < 0) a += this.size; return a; }

  push({ l, r }) {
    this.recv = (this.recv || 0) + 1;
    if (this.recv % 47 === 0) this.port.postMessage({ stats: { recv: this.recv, count: Math.round(this.avail()), primed: this.primed, underruns: this.underruns, ratio: this.ratio } });
    for (let i = 0; i < l.length; i++) {
      this.l[this.w] = l[i];
      this.r[this.w] = r[i];
      this.w = (this.w + 1) % this.size;
    }
    // Atasco grande (p. ej. el PC se congeló): saltar al colchón objetivo.
    if (this.avail() > this.target * 6) { this.rd = (this.w - this.target + this.size) % this.size; this.fillAvg = this.target; }
  }

  // Interpolación cúbica (Catmull-Rom) en la posición fraccionaria p.
  _cubic(buf, p) {
    const s = this.size, i = Math.floor(p), t = p - i;
    const y0 = buf[(i - 1 + s) % s], y1 = buf[i % s], y2 = buf[(i + 1) % s], y3 = buf[(i + 2) % s];
    return y1 + 0.5 * t * (y2 - y0 + t * (2 * y0 - 5 * y1 + 4 * y2 - y3 + t * (3 * (y1 - y2) + y3 - y0)));
  }

  process(_inputs, outputs) {
    const out = outputs[0];
    const n = out[0].length;
    if (!this.primed && this.avail() >= this.target) { this.primed = true; this.fillAvg = this.avail(); }
    if (this.primed) {
      this.fillAvg = this.avgCoef * this.fillAvg + (1 - this.avgCoef) * this.avail();
      const err = (this.fillAvg - this.target) / this.target;
      // cerca del objetivo: máx. ±0,2 % (inaudible); muy lejos (p. ej. al arrancar): hasta ±0,5 % para recuperarse rápido
      const lim = Math.abs(err) > 0.75 ? 0.005 : 0.002;
      this.ratio = 1 + Math.max(-lim, Math.min(lim, err * 0.004));
    }
    for (let i = 0; i < n; i++) {
      let L, R;
      if (this.primed && this.avail() > 3) {
        L = this._cubic(this.l, this.rd); R = this._cubic(this.r, this.rd);
        this.rd += this.ratio; if (this.rd >= this.size) this.rd -= this.size;
        this.lastL = L; this.lastR = R;
        if (this.fade < 1) this.fade = Math.min(1, this.fade + this.fadeStep);
      } else {
        if (this.primed) { this.primed = false; this.underruns++; } // se vació: esperar el colchón otra vez
        L = this.lastL; R = this.lastR;
        this.fade = Math.max(0, this.fade - this.fadeStep);
      }
      out[0][i] = L * this.fade;
      if (out[1]) out[1][i] = R * this.fade;
    }
    return true;
  }
}

registerProcessor('galletita-bridge-send', BridgeSend);
registerProcessor('galletita-bridge-recv', BridgeRecv);
