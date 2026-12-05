// Grabadora para el análisis de audio: copia exactamente lo que recibe (sin tocarlo)
// y lo manda en bloques de 4096 muestras. Empieza al recibir { start: frames }.
const BLOCK = 4096;

class Recorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.left = 0;
    this.fill = 0;
    this.l = new Float32Array(BLOCK);
    this.r = new Float32Array(BLOCK);
    this.port.onmessage = (e) => { if (e.data && e.data.start) { this.left = e.data.start; this.fill = 0; } };
  }

  flush(done) {
    this.port.postMessage({ l: this.l.slice(0, this.fill), r: this.r.slice(0, this.fill), done });
    this.fill = 0;
  }

  process(inputs) {
    if (this.left <= 0) return true;
    const inp = inputs[0];
    const a = inp && inp[0], b = inp && (inp[1] || inp[0]);
    const n = Math.min(128, this.left);
    for (let i = 0; i < n; i++) {
      this.l[this.fill] = a ? a[i] : 0;
      this.r[this.fill] = b ? b[i] : 0;
      if (++this.fill === BLOCK) this.flush(false);
    }
    this.left -= n;
    if (this.left <= 0) this.flush(true);
    return true;
  }
}

registerProcessor('galletita-recorder', Recorder);
