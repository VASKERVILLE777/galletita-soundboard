// Diagnóstico de ruido (solo para pruebas: npm run diag).
// Graba el micrófono real antes y después del procesado con distintas configuraciones
// y mide nivel de ruido, chasquidos y cortes.

function recorder(ctx, node, seconds) {
  return new Promise((resolve) => {
    const sp = ctx.createScriptProcessor(4096, 1, 1);
    const sink = ctx.createGain();
    sink.gain.value = 0;
    const chunks = [];
    let n = 0;
    const total = Math.round(ctx.sampleRate * seconds);
    sp.onaudioprocess = (e) => {
      const d = e.inputBuffer.getChannelData(0);
      chunks.push(new Float32Array(d));
      n += d.length;
      if (n >= total) {
        sp.disconnect(); node.disconnect(sp);
        const out = new Float32Array(n);
        let o = 0;
        for (const c of chunks) { out.set(c, o); o += c.length; }
        resolve(out);
      }
    };
    node.connect(sp);
    sp.connect(sink).connect(ctx.destination);
  });
}

function stats(x, rate) {
  let sum = 0, peak = 0, clicks = 0;
  for (let i = 0; i < x.length; i++) {
    const v = x[i];
    sum += v * v;
    if (Math.abs(v) > peak) peak = Math.abs(v);
    if (i && Math.abs(v - x[i - 1]) > 0.2) clicks++;
  }
  // nivel por bloques de 10 ms → percentiles (ruido de fondo ≈ p20) y cambios bruscos
  const blk = Math.round(rate / 100);
  const lv = [];
  for (let i = 0; i + blk <= x.length; i += blk) {
    let s = 0;
    for (let j = i; j < i + blk; j++) s += x[j] * x[j];
    lv.push(10 * Math.log10(s / blk + 1e-12));
  }
  const sorted = [...lv].sort((a, b) => a - b);
  let jumps = 0; // saltos de >20 dB entre bloques de 10 ms (puerta "tartamudeando")
  for (let i = 1; i < lv.length; i++) if (Math.abs(lv[i] - lv[i - 1]) > 20) jumps++;
  const db = (v) => Math.round(v * 10) / 10;
  return {
    rmsDb: db(10 * Math.log10(sum / x.length + 1e-12)),
    floorDb: db(sorted[Math.floor(sorted.length * 0.2)]),
    medianDb: db(sorted[Math.floor(sorted.length * 0.5)]),
    peakDb: db(20 * Math.log10(peak + 1e-12)),
    clicks, jumps,
  };
}

export async function runDiag(engine, applyConfig, seconds = 4) {
  const results = [];
  const configs = [
    { name: 'supresor apagado', nsOn: false, intensity: 0, mode: 'max' },
    { name: 'ligero 70%', nsOn: true, intensity: 70, mode: 'light' },
    { name: 'máximo 70%', nsOn: true, intensity: 70, mode: 'max' },
    { name: 'máximo 100%', nsOn: true, intensity: 100, mode: 'max' },
  ];
  for (const c of configs) {
    applyConfig(c);
    await new Promise((r) => setTimeout(r, 600)); // que se reconstruya la cadena
    const [raw, out] = await Promise.all([
      recorder(engine.ctx, engine.highpass, seconds),
      recorder(engine.ctx, engine.micMute, seconds),
    ]);
    results.push({ config: c.name, entrada: stats(raw, engine.ctx.sampleRate), salida: stats(out, engine.ctx.sampleRate) });
  }
  // Antes de la puerta: cuánto ruido quita cada red neuronal por sí sola (modo máximo).
  applyConfig({ nsOn: true, intensity: 70, mode: 'max' });
  await new Promise((r) => setTimeout(r, 600));
  const [inp, afterGtcrn, afterBoth] = await Promise.all([
    recorder(engine.ctx, engine.highpass, seconds),
    recorder(engine.ctx, engine.gtcrn, seconds),
    recorder(engine.ctx, engine.hissCut, seconds),
  ]);
  const r = engine.ctx.sampleRate;
  return { results, redes: { entrada: stats(inp, r), trasGTCRN: stats(afterGtcrn, r), trasGTCRNyRNNoise: stats(afterBoth, r) } };
}
