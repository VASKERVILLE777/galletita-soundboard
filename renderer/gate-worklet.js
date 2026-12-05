// Puerta de ruido suave (AudioWorklet).
// A diferencia de una puerta "todo o nada", abre y cierra con fundidos
// (ataque rápido, liberación lenta) y deja pasar un poco de señal cuando está cerrada,
// así no se oyen chasquidos ni "estática" cuando el ruido ronda el umbral.
class SoftGate extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'threshold', defaultValue: -50, minValue: -100, maxValue: 0, automationRate: 'k-rate' },
      { name: 'floor', defaultValue: -30, minValue: -80, maxValue: 0, automationRate: 'k-rate' }, // atenuación con la puerta cerrada (dB)
      { name: 'release', defaultValue: 120, minValue: 10, maxValue: 2000, automationRate: 'k-rate' }, // ms para cerrar
    ];
  }

  constructor() {
    super();
    this.env = 0;          // envolvente de nivel (RMS suavizado)
    this.gain = 0;         // ganancia actual de la puerta
    this.holdLeft = 0;     // muestras restantes de "hold" antes de cerrar
    const sr = sampleRate;
    this.envCoef = Math.exp(-1 / (0.010 * sr));      // detector de 10 ms
    this.attackCoef = Math.exp(-1 / (0.004 * sr));   // abre en ~4 ms
    this.releaseMs = 120;
    this.releaseCoef = Math.exp(-1 / (0.120 * sr));  // cierra según 'release'
    this.holdSamples = Math.round(0.150 * sr);       // mantiene abierta 150 ms
  }

  process(inputs, outputs, params) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || !input.length) return true;
    const thrDb = params.threshold[0];
    const openLin = Math.pow(10, thrDb / 20);
    const closeLin = Math.pow(10, (thrDb - 6) / 20); // histéresis de 6 dB
    const floorLin = Math.pow(10, params.floor[0] / 20);
    const rel = params.release[0];
    if (rel !== this.releaseMs) {
      this.releaseMs = rel;
      this.releaseCoef = Math.exp(-1 / ((rel / 1000) * sampleRate));
      this.holdSamples = Math.round(Math.min(0.15, rel / 1000) * sampleRate);
    }
    const n = input[0].length;
    for (let i = 0; i < n; i++) {
      // detector sobre la mezcla de canales
      let s = 0;
      for (let c = 0; c < input.length; c++) s += input[c][i] * input[c][i];
      s /= input.length;
      this.env = this.envCoef * this.env + (1 - this.envCoef) * s;
      const level = Math.sqrt(this.env);

      let target;
      if (level >= openLin) { target = 1; this.holdLeft = this.holdSamples; }
      else if (this.holdLeft > 0) { target = 1; this.holdLeft--; }
      else if (level >= closeLin && this.gain > 0.5) target = 1;
      else target = floorLin;

      const coef = target > this.gain ? this.attackCoef : this.releaseCoef;
      this.gain = coef * this.gain + (1 - coef) * target;
      for (let c = 0; c < output.length; c++) output[c][i] = (input[c] || input[0])[i] * this.gain;
    }
    return true;
  }
}

registerProcessor('galletita-soft-gate', SoftGate);
