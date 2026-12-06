// Writes icons/icon{16,32,48,128}.png (blue rounded square with a white upload arrow). Built-ins only.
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

// Shape coverage in unit coordinates (0..1).
function inside(x, y) {
  const r = 0.16;
  const dx = Math.max(r - x, 0, x - (1 - r));
  const dy = Math.max(r - y, 0, y - (1 - r));
  if (dx * dx + dy * dy > r * r) return 0;
  // Arrow: head triangle and shaft.
  const head = y >= 0.2 && y <= 0.5 && Math.abs(x - 0.5) <= (y - 0.2) * 0.9;
  const shaft = y > 0.5 && y <= 0.62 && Math.abs(x - 0.5) <= 0.11;
  const base = y >= 0.74 && y <= 0.82 && x >= 0.22 && x <= 0.78;
  return head || shaft || base ? 2 : 1;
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
          const v = inside((px + (sx + 0.5) / S) / size, (py + (sy + 0.5) / S) / size);
          if (v) a++;
          if (v === 2) w++;
        }
      }
      const n = S * S;
      const o = py * (size * 4 + 1) + 1 + px * 4;
      const wf = a ? w / a : 0;
      raw[o] = Math.round(0x4a + (255 - 0x4a) * wf);
      raw[o + 1] = Math.round(0x7d + (255 - 0x7d) * wf);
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
