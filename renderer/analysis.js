// Análisis de una grabación: WAV, espectrograma y resumen con números.
// Pensado para revisar el sonido sin oírlo: saturación, cortes, chasquidos, ruido de fondo,
// reparto de frecuencias y diferencias entre el micrófono en bruto y lo que sale por el cable.

const LABELS = {
  microfono: '1. Micrófono en bruto (lo que entra a GALLETITA)',
  voz: '2. Voz procesada (dentro de GALLETITA, antes del cable)',
  cable: '3. Salida del cable virtual (lo que oyen los demás)',
};
const dB = (v) => 20 * Math.log10(Math.abs(v) + 1e-12);
const r1 = (v) => Math.round(v * 10) / 10;

// ---------- WAV (32 bits en coma flotante: exacto, sin pérdida) ----------
export function encodeWav(channels, sampleRate) {
  const nCh = channels.length, n = channels[0].length;
  const buf = new ArrayBuffer(44 + n * nCh * 4);
  const v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + n * nCh * 4, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 3, true); v.setUint16(22, nCh, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * nCh * 4, true); v.setUint16(32, nCh * 4, true); v.setUint16(34, 32, true);
  str(36, 'data'); v.setUint32(40, n * nCh * 4, true);
  let o = 44;
  for (let i = 0; i < n; i++) for (let c = 0; c < nCh; c++) { v.setFloat32(o, channels[c][i], true); o += 4; }
  return buf;
}

// ---------- FFT ----------
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        const nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr;
      }
    }
  }
}

const N_FFT = 2048, HOP = 512;
const HANN = Float32Array.from({ length: N_FFT }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N_FFT - 1)));

// Espectro (dBFS) por tramas.
function spectrogram(x) {
  const frames = [];
  const re = new Float32Array(N_FFT), im = new Float32Array(N_FFT);
  const norm = 2 / HANN.reduce((a, b) => a + b, 0);
  for (let s = 0; s + N_FFT <= x.length; s += HOP) {
    for (let i = 0; i < N_FFT; i++) { re[i] = x[s + i] * HANN[i]; im[i] = 0; }
    fft(re, im);
    const mag = new Float32Array(N_FFT / 2);
    for (let k = 0; k < N_FFT / 2; k++) mag[k] = 20 * Math.log10(Math.hypot(re[k], im[k]) * norm + 1e-12);
    frames.push(mag);
  }
  return frames;
}

// ---------- Números ----------
const mono = (chs) => {
  if (chs.length === 1) return chs[0];
  const m = new Float32Array(chs[0].length);
  for (let i = 0; i < m.length; i++) m[i] = (chs[0][i] + chs[1][i]) / 2;
  return m;
};

function stats(chs, rate, spec) {
  const x = mono(chs);
  let peak = 0, clipped = 0, clicks = 0, sum = 0;
  for (const c of chs) for (let i = 0; i < c.length; i++) { const a = Math.abs(c[i]); if (a > peak) peak = a; if (a >= 0.999) clipped++; }
  for (let i = 0; i < x.length; i++) sum += x[i] * x[i];
  // Chasquido: un salto brusco entre dos muestras que no encaja con la pendiente de alrededor.
  for (let i = 2; i < x.length - 1; i++) {
    const d = x[i] - x[i - 1], before = x[i - 1] - x[i - 2], after = x[i + 1] - x[i];
    if (Math.abs(d) > 0.15 && Math.abs(d) > 6 * (Math.abs(before) + Math.abs(after)) / 2 + 0.02) clicks++;
  }
  // Nivel en bloques de 10 ms.
  const blk = Math.round(rate / 100), lv = [];
  for (let i = 0; i + blk <= x.length; i += blk) { let s = 0; for (let j = i; j < i + blk; j++) s += x[j] * x[j]; lv.push(10 * Math.log10(s / blk + 1e-12)); }
  const sorted = [...lv].sort((a, b) => a - b), pct = (p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
  const floor = pct(0.1), speech = pct(0.9);
  // Corte: silencio casi digital (< -80 dB) de 10–200 ms en medio de voz (> -45 dB antes y después).
  let dropouts = 0;
  for (let i = 1; i < lv.length - 1; i++) {
    if (lv[i] < -80 && lv[i - 1] > -45) {
      let j = i; while (j < lv.length && lv[j] < -80) j++;
      if (j < lv.length && j - i <= 20 && lv[j] > -45) dropouts++;
      i = j;
    }
  }
  // Reparto de energía por bandas (solo tramas con voz, relativo a la banda más fuerte).
  const bands = [['graves <150 Hz', 20, 150], ['cuerpo 150-500', 150, 500], ['medios 500-2k', 500, 2000],
    ['presencia 2k-5k', 2000, 5000], ['brillo 5k-10k', 5000, 10000], ['aire >10k', 10000, 20000]];
  const binHz = rate / N_FFT, energy = bands.map(() => 0);
  let used = 0;
  for (const fr of spec) {
    let tot = 0; for (let k = 1; k < fr.length; k++) tot += Math.pow(10, fr[k] / 10);
    if (10 * Math.log10(tot + 1e-12) < speech - 15) continue; // solo cuando hablas
    used++;
    bands.forEach(([, lo, hi], b) => { for (let k = Math.ceil(lo / binHz); k <= Math.min(fr.length - 1, Math.floor(hi / binHz)); k++) energy[b] += Math.pow(10, fr[k] / 10); });
  }
  const maxE = Math.max(...energy, 1e-20);
  const bandDb = Object.fromEntries(bands.map(([name], b) => [name, used ? r1(10 * Math.log10(energy[b] / maxE + 1e-12)) : null]));
  // Frecuencia más alta con contenido real (detecta sonido "apagado" o cortado en agudos).
  let topHz = 0;
  if (used) {
    for (let k = Math.floor(20000 / binHz); k > 0; k--) {
      let e = 0; for (const fr of spec) e += Math.pow(10, fr[k] / 10);
      if (10 * Math.log10(e / spec.length + 1e-12) > floor - 6 && 10 * Math.log10(e / spec.length + 1e-12) > -100) { topHz = Math.round(k * binHz); break; }
    }
  }
  return {
    picoDbFS: r1(dB(peak)), rmsDbFS: r1(10 * Math.log10(sum / x.length + 1e-12)),
    vozDbFS_p90: r1(speech), ruidoFondoDbFS_p10: r1(floor), margenVozRuidoDb: r1(speech - floor),
    muestrasSaturadas: clipped, chasquidos: clicks, cortes: dropouts,
    energiaPorBandasDb: bandDb, frecuenciaMaxConContenidoHz: topHz,
  };
}

// Retraso de b respecto a a (ms), por correlación de envolventes de 1 ms.
function delayMs(a, b, rate) {
  const step = Math.round(rate / 1000), env = (x) => { const e = []; for (let i = 0; i + step <= x.length; i += step) { let s = 0; for (let j = i; j < i + step; j++) s += Math.abs(x[j]); e.push(s / step); } return e; };
  const ea = env(a), eb = env(b);
  let best = 0, bestLag = null;
  for (let lag = 0; lag <= 300; lag++) {
    let s = 0, na = 0, nb = 0;
    for (let i = 0; i + lag < eb.length && i < ea.length; i++) { s += ea[i] * eb[i + lag]; na += ea[i] * ea[i]; nb += eb[i + lag] * eb[i + lag]; }
    const c = s / Math.sqrt(na * nb + 1e-20);
    if (c > best) { best = c; bestLag = lag; }
  }
  return best > 0.5 ? bestLag : null;
}

// ---------- Imagen del espectrograma ----------
function colorFor(t) { // 0…1 → negro, violeta, naranja, amarillo claro
  const stops = [[0, 0, 0, 4], [0.3, 80, 18, 123], [0.6, 221, 81, 58], [0.85, 252, 175, 60], [1, 252, 253, 191]];
  for (let i = 1; i < stops.length; i++) if (t <= stops[i][0]) {
    const [t0, ...c0] = stops[i - 1], [t1, ...c1] = stops[i], f = (t - t0) / (t1 - t0);
    return c0.map((c, k) => Math.round(c + (c1[k] - c) * f));
  }
  return stops[stops.length - 1].slice(1);
}

function drawSpectrograms(specs, rate, seconds) {
  const W = 1000, H = 230, top = 28, left = 64, panelGap = 18;
  const names = Object.keys(specs);
  const canvas = document.createElement('canvas');
  canvas.width = left + W + 20;
  canvas.height = names.length * (H + top + panelGap) + 30;
  const g = canvas.getContext('2d');
  g.fillStyle = '#111'; g.fillRect(0, 0, canvas.width, canvas.height);
  const fMin = 50, fMax = 20000, binHz = rate / N_FFT;
  const yOf = (f) => H - (Math.log(f / fMin) / Math.log(fMax / fMin)) * H;
  names.forEach((name, p) => {
    const frames = specs[name], y0 = p * (H + top + panelGap) + top;
    g.fillStyle = '#fff'; g.font = 'bold 15px Segoe UI, sans-serif';
    g.fillText(LABELS[name] || name, left, y0 - 9);
    const img = g.createImageData(W, H);
    for (let x = 0; x < W; x++) {
      const fr = frames[Math.min(frames.length - 1, Math.floor((x / W) * frames.length))];
      if (!fr) continue;
      for (let y = 0; y < H; y++) {
        const f = fMin * Math.pow(fMax / fMin, (H - y) / H);
        const k = Math.min(fr.length - 1, Math.round(f / binHz));
        const t = Math.max(0, Math.min(1, (fr[k] + 110) / 110)); // -110 … 0 dBFS
        const [r, gg, b] = colorFor(t);
        const o = (y * W + x) * 4;
        img.data[o] = r; img.data[o + 1] = gg; img.data[o + 2] = b; img.data[o + 3] = 255;
      }
    }
    g.putImageData(img, left, y0);
    g.font = '12px Segoe UI, sans-serif'; g.fillStyle = '#bbb'; g.strokeStyle = 'rgba(255,255,255,0.18)';
    for (const f of [100, 200, 500, 1000, 2000, 5000, 10000, 20000]) {
      const y = y0 + yOf(f);
      g.fillText(f >= 1000 ? f / 1000 + ' kHz' : f + ' Hz', 6, y + 4);
      g.beginPath(); g.moveTo(left, y); g.lineTo(left + W, y); g.stroke();
    }
  });
  g.fillStyle = '#bbb'; g.font = '12px Segoe UI, sans-serif';
  for (let s = 0; s <= seconds; s++) g.fillText(s + ' s', left + (s / seconds) * W - 6, canvas.height - 10);
  return canvas.toDataURL('image/png');
}

// ---------- Todo junto ----------
export function analyze(rec, seconds, context) {
  const files = [];
  const specs = {}, summary = { fecha: new Date().toISOString(), segundos: seconds, frecuenciaMuestreo: rec.sampleRate, ...context, senales: {} };
  const fileNames = { microfono: '1-microfono-bruto.wav', voz: '2-voz-procesada.wav', cable: '3-salida-cable.wav' };
  for (const [name, chs] of Object.entries(rec.signals)) {
    specs[name] = spectrogram(mono(chs));
    summary.senales[name] = { descripcion: LABELS[name], archivo: fileNames[name], ...stats(chs, rec.sampleRate, specs[name]) };
    files.push({ name: fileNames[name], data: encodeWav(chs, rec.sampleRate) });
  }
  const s = rec.signals;
  if (s.microfono && s.voz) summary.retrasoVozMs = delayMs(s.microfono[0], s.voz[0], rec.sampleRate);
  if (s.voz && s.cable) summary.retrasoCableMs = delayMs(s.voz[0], mono(s.cable), rec.sampleRate);
  files.push({ name: 'espectrograma.png', data: drawSpectrograms(specs, rec.sampleRate, seconds) });
  files.push({ name: 'resumen.json', data: JSON.stringify(summary, null, 2) });
  return { files, summary };
}
