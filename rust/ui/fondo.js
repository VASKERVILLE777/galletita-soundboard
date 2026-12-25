// Fondo animado: ciudad de noche detrás de un vidrio con lluvia. Cada estilo de vidrio tiene sus colores.
// Se detiene cuando GALLETITA no es la ventana activa (por ejemplo, con un juego delante), para no gastar.
const NIGHT = ['255,170,80', '255,110,95', '255,214,140', '110,225,205', '255,140,170'];
export const THEMES = {
  lluvia: { name: 'Lluvia', sky: ['#041a22', '#0b3d46', '#0a2f3a'], b: ['rgba(6,34,43,.75)', 'rgba(4,24,32,.6)'], c: NIGHT, k: 1, rain: 'rgba(200,235,235,.16)', tr: '190,232,232', sh: 'rgba(2,20,26,.28)' },
  frosted: { name: 'Frosted Glass', sky: ['#dcecee', '#a9d0d2', '#7fb3ba'], b: ['rgba(70,130,142,.30)', 'rgba(110,165,172,.38)'], c: ['255,176,84', '255,128,112', '255,226,150', '70,185,175', '255,150,180'], k: 1.5, rain: 'rgba(255,255,255,.55)', tr: '255,255,255', sh: 'rgba(30,90,100,.20)' },
  dark: { name: 'Dark Glass', sky: ['#020507', '#04161a', '#07302f'], b: ['rgba(0,6,8,.72)', 'rgba(4,22,25,.8)'], c: ['255,170,80', '60,210,180', '40,160,150', '255,196,110', '90,235,205'], k: 0.8, rain: 'rgba(170,230,220,.12)', tr: '150,225,212', sh: 'rgba(0,0,0,.4)' },
  liquid: { name: 'Liquid Glass', sky: ['#0a3f9e', '#1477d8', '#4fc0ee'], b: ['rgba(6,46,130,.42)', 'rgba(20,96,196,.40)'], c: ['255,186,96', '255,236,180', '130,240,255', '190,255,240', '255,150,170'], k: 1.35, rain: 'rgba(225,246,255,.34)', tr: '225,246,255', sh: 'rgba(4,30,96,.25)', lens: true },
  clear: { name: 'Clear Glass', sky: ['#041a22', '#0a3d47', '#0a2f3a'], b: ['rgba(4,24,32,.6)', 'rgba(6,34,43,.75)'], c: NIGHT, k: 0.72, rain: 'rgba(200,235,235,.2)', tr: '200,238,238', sh: 'rgba(2,20,26,.28)' },
  neumorfico: { name: 'Glass Neumorphism', sky: ['#c3ccf2', '#aebbea', '#a3b2e6'], b: ['rgba(132,148,214,.26)', 'rgba(150,166,226,.30)'], c: ['255,190,120', '255,170,190', '255,255,255', '150,205,255', '214,190,255'], k: 1.1, rain: 'rgba(255,255,255,.5)', tr: '255,255,255', sh: 'rgba(80,96,170,.22)' },
};
const FRAME = 32; // ms: unos 30 cuadros por segundo

const rnd = (i) => { const x = Math.sin(i * 127.1 + 11.7) * 43758.5453; return x - Math.floor(x); };
const canvas = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h });

// La ciudad borrosa no cambia: se dibuja una sola vez por tamaño y estilo.
export function city(w, h, P) {
  const o = canvas(w, h), x = o.getContext('2d'), g = x.createLinearGradient(0, 0, 0, h);
  P.sky.forEach((k, i) => g.addColorStop(i / (P.sky.length - 1), k));
  x.fillStyle = g; x.fillRect(0, 0, w, h);
  for (let i = 0; i < 16; i++) {
    const bw = w * (0.05 + rnd(i) * 0.08), bh = h * (0.25 + rnd(i + 30) * 0.5);
    x.fillStyle = P.b[i % 2]; x.fillRect((i / 16) * w, h - bh, bw, bh);
  }
  x.filter = 'blur(5px)';
  for (let i = 0; i < 120; i++) {
    const r = w * (0.006 + rnd(i + 600) ** 2 * 0.034);
    x.fillStyle = `rgba(${P.c[i % 5]},${((0.16 + rnd(i + 800) * 0.34) * P.k).toFixed(2)})`;
    x.beginPath(); x.arc(rnd(i + 200) * w, h * (0.28 + rnd(i + 400) * 0.72), r, 0, 7); x.fill();
  }
  return o;
}

// level(): cuánto suena ahora (0–1); la ciudad se enciende un poco con los golpes.
// awake(): si vale la pena moverlo ahora. PhoneBox usa este mismo archivo (src/phonebox.rs) con menos cuadros.
// area(w, h): la ciudad completa y qué parte se ve, cuando este dibujo es solo un trozo de la pantalla.
export function setupBackground(el, { level, lensPanels, awake = () => document.hasFocus(), frame = FRAME, area = (w, h) => ({ w, h, x: 0, y: 0 }) }) {
  const x = el.getContext('2d', { alpha: false });
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const drops = Array.from({ length: 120 }, (_, i) => ({
    x: rnd(i), y: rnd(i + 1000) * 1.1 - 0.05, r: i < 26 ? 7 + rnd(i + 60) * 7 : 1.5 + rnd(i + 60) * 4.5, run: i < 26, s: rnd(i + 300) * 6,
  }));
  let theme = 'lluvia', wanted = true, minimized = false;
  let bg = null, small = null, snap = null, raf = 0, last = 0, t = 6, glow = 0, frames = 0;

  const moving = () => wanted && !still.matches && !minimized && !document.hidden && awake();

  function draw(dt) {
    const w = Math.max(1, el.clientWidth), h = Math.max(1, el.clientHeight), P = THEMES[theme];
    if (!bg || el.width !== w || el.height !== h) {
      el.width = w; el.height = h;
      const a = area(w, h);
      bg = canvas(w, h);
      bg.getContext('2d').drawImage(city(a.w, a.h, P), -a.x, -a.y);
      small = canvas(160, 100); // lo que se ve, al revés, dentro de cada gota
      const q = small.getContext('2d');
      q.translate(0, 100); q.scale(1, -1); q.drawImage(bg, 0, 0, 160, 100);
    }
    x.drawImage(bg, 0, 0);
    if (glow > 0.02) { x.fillStyle = `rgba(255,176,90,${(glow * 0.2).toFixed(3)})`; x.fillRect(0, 0, w, h); }
    x.strokeStyle = P.rain; x.lineWidth = 1.2; x.beginPath();
    for (let i = 0; i < 70; i++) {
      const Y = ((rnd(i + 70) * h + t * (700 + rnd(i) * 500)) % (h + 80)) - 60, X = rnd(i + 140) * w;
      x.moveTo(X, Y); x.lineTo(X - 4, Y + 46);
    }
    x.stroke();
    for (const d of drops) {
      const r = d.r;
      if (d.run && dt) {
        d.y += Math.max(0, Math.sin(t * 0.7 + d.s) + 0.25) * (0.1 + r * 0.012) * (1 + glow) * dt;
        if (d.y > 1.05) { d.y = -0.04; d.x = (d.x + 0.37) % 1; }
      }
      const Y = d.y * h, X = d.x * w + (d.run ? Math.sin(Y * 0.02 + d.s) * 5 : 0);
      if (d.run) {
        const g = x.createLinearGradient(0, Y - 110, 0, Y);
        g.addColorStop(0, `rgba(${P.tr},0)`); g.addColorStop(1, `rgba(${P.tr},.28)`);
        x.fillStyle = g; x.fillRect(X - r * 0.45, Y - 110, r * 0.9, 110);
      }
      x.save(); x.beginPath(); x.ellipse(X, Y, r, r * (d.run ? 1.3 : 1.08), 0, 0, 7); x.clip();
      x.drawImage(small, (d.x * 130) | 0, 30, 30, 40, X - r, Y - r * 1.35, r * 2, r * 2.7);
      x.fillStyle = P.sh; x.fillRect(X - r, Y - r * 1.4, r * 2, r * 0.8); x.restore();
      x.fillStyle = 'rgba(255,255,255,.8)'; x.beginPath(); x.arc(X - r * 0.3, Y + r * 0.45, Math.max(0.6, r * 0.17), 0, 7); x.fill();
    }
    if (P.lens && x.roundRect) lens(w, h);
  }

  // Liquid Glass: los bordes de los paneles deforman lo que hay detrás, como una lente.
  function lens(w, h) {
    const panels = [...lensPanels()];
    if (!panels.length) return;
    if (!snap || snap.width !== w || snap.height !== h) snap = canvas(w, h);
    snap.getContext('2d').drawImage(el, 0, 0);
    for (const e of panels) {
      const b = e.getBoundingClientRect(), R = Math.min(b.height / 2, parseFloat(getComputedStyle(e).borderTopLeftRadius) || 0);
      if (b.width < 60 || b.height < 40) continue;
      for (let i = 0; i < 13; i++) {
        const d = i * 2, s = 1.03 + 0.17 * (1 - i / 12) ** 2, sw = b.width / s, sh = b.height / s;
        if (b.height - 2 * d <= 0) break;
        x.save(); x.beginPath(); x.roundRect(b.x + d, b.y + d, b.width - 2 * d, b.height - 2 * d, Math.max(2, R - d)); x.clip();
        x.drawImage(snap, Math.max(0, b.x + (b.width - sw) / 2), Math.max(0, b.y + (b.height - sh) / 2), sw, sh, b.x, b.y, b.width, b.height);
        x.restore();
      }
    }
  }

  function tick(now) {
    raf = 0;
    const go = moving();
    if (go && now - last < frame) { kick(); return; }
    const dt = go ? Math.min(0.1, (now - last) / 1000) : 0;
    last = now; t += dt; frames++;
    glow = go ? Math.max(level(), glow * 0.9) : 0;
    draw(dt);
    if (go) kick();
  }
  function kick() { if (!raf) raf = requestAnimationFrame(tick); }

  for (const e of ['focus', 'blur', 'resize']) addEventListener(e, kick);
  document.addEventListener('visibilitychange', kick);
  still.addEventListener('change', kick);
  kick();
  return {
    set(name, on) { if (name !== theme) bg = null; theme = THEMES[name] ? name : 'lluvia'; wanted = on; kick(); },
    wake: kick,
    minimized(v) { minimized = v; kick(); },
    frames: () => frames,
  };
}
