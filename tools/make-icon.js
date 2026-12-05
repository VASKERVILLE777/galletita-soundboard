// Genera assets/icon.png (corazón rosa 256×256, fondo transparente) sin dependencias.
// Uso: node tools/make-icon.js
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const N = 256, SS = 4; // supermuestreo para bordes suaves
const PINK = [255, 77, 166];

// Curva implícita del corazón: (x²+y²−1)³ − x²y³ ≤ 0
const inside = (x, y) => Math.pow(x * x + y * y - 1, 3) - x * x * y * y * y <= 0;

const raw = Buffer.alloc(N * (N * 4 + 1));
for (let py = 0; py < N; py++) {
  raw[py * (N * 4 + 1)] = 0; // filtro "none"
  for (let px = 0; px < N; px++) {
    let hits = 0;
    for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) {
      const x = ((px + (sx + 0.5) / SS) / N - 0.5) * 2.7;
      const y = -(((py + (sy + 0.5) / SS) / N - 0.53) * 2.7);
      if (inside(x, y)) hits++;
    }
    const o = py * (N * 4 + 1) + 1 + px * 4;
    // leve degradado vertical para dar volumen
    const shade = 1 - (py / N) * 0.18;
    raw[o] = Math.round(PINK[0] * shade);
    raw[o + 1] = Math.round(PINK[1] * shade);
    raw[o + 2] = Math.round(PINK[2] * shade);
    raw[o + 3] = Math.round((hits / (SS * SS)) * 255);
  }
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
};
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(N, 0); ihdr.writeUInt32BE(N, 4);
ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
]);
const out = path.join(__dirname, '..', 'assets', 'icon.png');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, png);
console.log('Icono creado:', out);
