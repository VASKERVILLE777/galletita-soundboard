// Procesadores de voz limpios (AudioWorklet), sin ganancias ocultas.
//
// galletita-voice:
//   1) Nivelador automático (opcional): solo actúa mientras hablas. Si tu voz llega baja la sube
//      poco a poco y si llega muy fuerte la baja, hasta un máximo de ±maxGain dB. En silencio
//      se queda quieto (no sube el ruido de fondo).
//   2) Compresor suave (opcional): 2:1 por encima de -18 dBFS, sin ganancia de compensación.
//   3) Limitador con anticipación ("lookahead" de 3 ms): ve venir los picos y los baja antes
//      de que lleguen, así nunca pasa del techo y no hay recorte (saturación).
const dbToLin = (d) => Math.pow(10, d / 20);
const linToDb = (v) => 20 * Math.log10(v + 1e-12);

class VoiceProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'autoLevel', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'target', defaultValue: -20, minValue: -40, maxValue: -6, automationRate: 'k-rate' }, // dBFS RMS de la voz
      { name: 'maxGain', defaultValue: 12, minValue: 0, maxValue: 24, automationRate: 'k-rate' },
      { name: 'comp', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'ceiling', defaultValue: -1, minValue: -12, maxValue: 0, automationRate: 'k-rate' }, // dBFS
    ];
  }

  constructor() {
    super();
    const sr = sampleRate;
    // Nivelador
    this.lvlEnv = 0;                                   // RMS lento (para el nivel de la voz)
    this.lvlCoef = Math.exp(-1 / (0.4 * sr));
    this.fastEnv = 0;                                  // RMS rápido (para saber si hablas)
    this.fastCoef = Math.exp(-1 / (0.03 * sr));
    this.agcDb = 0;
    this.upPerSample = 6 / sr;                         // sube como mucho 6 dB/s
    this.downPerSample = 12 / sr;                      // baja como mucho 12 dB/s
    // Compresor
    this.cEnv = 0;
    this.cAtt = Math.exp(-1 / (0.010 * sr));
    this.cRel = Math.exp(-1 / (0.150 * sr));
    this.cGainDb = 0;
    // Limitador con anticipación
    this.look = Math.round(0.003 * sr);
    this.bufLen = 0;
    this.buf = null;
    this.reqBuf = new Float32Array(this.look + 1);
    this.pos = 0;
    this.limGain = 1;
    this.limRel = Math.exp(-1 / (0.080 * sr));
  }

  _ensure(ch) {
    if (this.bufLen === ch) return;
    this.bufLen = ch;
    this.buf = Array.from({ length: ch }, () => new Float32Array(this.look + 1));
  }

  process(inputs, outputs, params) {
    const input = inputs[0];
    const output = outputs[0];
    if (!output.length) return true;
    const nCh = output.length;
    this._ensure(nCh);
    const n = output[0].length;
    const auto = params.autoLevel[0] >= 0.5;
    const target = params.target[0];
    const maxGain = params.maxGain[0];
    const comp = params.comp[0] >= 0.5;
    const ceil = dbToLin(params.ceiling[0]);
    const L = this.look + 1;

    for (let i = 0; i < n; i++) {
      // Muestra de entrada (todos los canales comparten la misma ganancia).
      let sq = 0, peak = 0;
      const xs = this._xs || (this._xs = new Float32Array(8));
      for (let c = 0; c < nCh; c++) {
        const x = input && input.length ? (input[c] || input[0])[i] : 0;
        xs[c] = x;
        sq += x * x;
      }
      sq /= nCh;

      // 1) Nivelador
      let g = 1;
      if (auto) {
        this.fastEnv = this.fastCoef * this.fastEnv + (1 - this.fastCoef) * sq;
        const fastDb = 10 * Math.log10(this.fastEnv + 1e-12);
        if (fastDb > -50) { // hablando: medir y ajustar
          this.lvlEnv = this.lvlCoef * this.lvlEnv + (1 - this.lvlCoef) * sq;
          const lvlDb = 10 * Math.log10(this.lvlEnv + 1e-12);
          const want = Math.max(-maxGain, Math.min(maxGain, target - lvlDb));
          const d = want - this.agcDb;
          this.agcDb += d > 0 ? Math.min(d, this.upPerSample) : Math.max(d, -this.downPerSample);
        }
        g = dbToLin(this.agcDb);
      } else if (this.agcDb !== 0) {
        this.agcDb = 0;
      }

      // 2) Compresor suave
      if (comp) {
        const lvl = sq * g * g;
        this.cEnv = (lvl > this.cEnv ? this.cAtt : this.cRel) * this.cEnv + (1 - (lvl > this.cEnv ? this.cAtt : this.cRel)) * lvl;
        const eDb = 10 * Math.log10(this.cEnv + 1e-12);
        const thr = -18, ratio = 2, knee = 6;
        let over = eDb - thr, red = 0;
        if (over > knee / 2) red = over * (1 - 1 / ratio);
        else if (over > -knee / 2) { const k = over + knee / 2; red = (k * k) / (2 * knee) * (1 - 1 / ratio); }
        g *= dbToLin(-red);
      }

      // 3) Limitador: guarda la muestra y la ganancia necesaria; usa la mínima de los próximos 3 ms.
      for (let c = 0; c < nCh; c++) {
        const y = xs[c] * g;
        this.buf[c][this.pos] = y;
        const a = Math.abs(y);
        if (a > peak) peak = a;
      }
      this.reqBuf[this.pos] = peak > ceil ? ceil / peak : 1;
      let need = 1;
      for (let k = 0; k < L; k++) if (this.reqBuf[k] < need) need = this.reqBuf[k];
      this.limGain = need < this.limGain ? need : this.limRel * this.limGain + (1 - this.limRel) * need;
      const outPos = (this.pos + 1) % L; // la muestra más antigua (3 ms de retraso)
      for (let c = 0; c < nCh; c++) {
        let y = this.buf[c][outPos] * this.limGain;
        if (y > ceil) y = ceil; else if (y < -ceil) y = -ceil; // seguro final
        output[c][i] = y;
      }
      this.pos = outPos;
    }
    return true;
  }
}

registerProcessor('galletita-voice', VoiceProcessor);
