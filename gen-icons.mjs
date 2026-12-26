// Writes icons/icon{16,32,48,128}.png (the FileHost mark). Built-ins only.
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
};

// The FileHost mark (assets/img/brand/mark.svg on the site) in its 32 x 32 units: 0 outside, 1 blue, 2 white.
function round(x, y, x0, y0, x1, y1, r) {
  const dx = Math.max(x0 + r - x, 0, x - (x1 - r));
  const dy = Math.max(y0 + r - y, 0, y - (y1 - r));
  return x >= x0 && x <= x1 && y >= y0 && y <= y1 && dx * dx + dy * dy <= r * r;
}
function mark(x, y, scale) {
  if (!round(x, y, 0, 0, 32, 32, 7)) return 0;
  const v = (y - 16) / scale + 16;
  const u = (x - 16) / scale + 16 + Math.tan((14 * Math.PI) / 180) * v - 3.24;
  const bar = (top, right) => u <= right - ((v - top) * 2.5) / 6.5 && round(u, v, 14, top, 40, top + 6.5, 1.2);
  return round(u, v, 6, 4, 12.5, 28, 1.2) || bar(4, 27.5) || bar(13.5, 23.5) ? 2 : 1;
}
// Small icons fill their square; the stores ask for 16 px of space around the 128 px one.
function inside(x, y, size) {
  const pad = size === 128 ? 16 / 128 : 0;
  const at = (n) => ((n - pad) / (1 - 2 * pad)) * 32;
  return mark(at(x), at(y), size <= 32 ? 0.72 : 0.64);
}

function png(size) {
  const S = 4;
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let py = 0; py < size; py++) {
    raw[py * (size * 4 + 1)] = 0;
    for (let px = 0; px < size; px++) {
      let a = 0, w = 0;
      for (let sy = 0; sy < S; sy++) {
        for (let sx = 0; sx < S; sx++) {
          const v = inside((px + (sx + 0.5) / S) / size, (py + (sy + 0.5) / S) / size, size);
          if (v) a++;
          if (v === 2) w++;
        }
      }
      const n = S * S;
      const o = py * (size * 4 + 1) + 1 + px * 4;
      const wf = a ? w / a : 0;
      raw[o] = Math.round(0x2a + (255 - 0x2a) * wf);
      raw[o + 1] = Math.round(0x62 + (255 - 0x62) * wf);
      raw[o + 2] = 255;
      raw[o + 3] = Math.round((a / n) * 255);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

mkdirSync(join(here, 'icons'), { recursive: true });
for (const s of [16, 32, 48, 128]) writeFileSync(join(here, 'icons', `icon${s}.png`), png(s));
console.log('icons written');
