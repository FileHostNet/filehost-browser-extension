// Builds dist/filehost-extension-chrome.zip and dist/filehost-extension-firefox.zip (plus unpacked dist/chrome and dist/firefox).
// Node built-ins only: node build.mjs
import { deflateRawSync } from 'node:zlib';
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const dist = join(root, 'dist');
const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));

function targetManifest(target) {
  const m = structuredClone(manifest);
  if (target === 'firefox') {
    delete m.minimum_chrome_version;
    m.background = { scripts: ['src/background.js'], type: 'module' };
    // What is sent to FileHost.net, shown by Firefox when it is installed (addons.mozilla.org asks for it;
    // Firefox knows it from 140). Same in ve_integrations_firefox_manifest() on the site.
    m.browser_specific_settings = {
      gecko: {
        id: 'extension@filehost.net',
        strict_min_version: '140.0',
        data_collection_permissions: { required: ['authenticationInfo', 'browsingActivity', 'websiteContent'] },
      },
    };
  }
  return m;
}

function listFiles(dir) {
  const out = [];
  for (const name of readdirSync(join(root, dir)).sort()) {
    const rel = `${dir}/${name}`;
    const abs = join(root, rel);
    if (statSync(abs).isDirectory()) out.push(...listFiles(rel));
    else out.push({ rel, abs });
  }
  return out;
}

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

function zip(entries) {
  const locals = [];
  const central = [];
  let offset = 0;
  const time = 0x6000; // 12:00:00
  const date = ((2026 - 1980) << 9) | (12 << 5) | 6;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const comp = deflateRawSync(data, { level: 9 });
    const crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6);
    lh.writeUInt16LE(8, 8);
    lh.writeUInt16LE(time, 10);
    lh.writeUInt16LE(date, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    locals.push(lh, nameBuf, comp);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt16LE(time, 12);
    ch.writeUInt16LE(date, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE(offset, 42);
    central.push(ch, nameBuf);
    offset += lh.length + nameBuf.length + comp.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

for (const old of ['chrome', 'firefox']) rmSync(join(dist, old), { recursive: true, force: true }); // dist/submission (store/make-submission.mjs) stays
mkdirSync(dist, { recursive: true });

const assets = ['src', 'icons', '_locales'].flatMap((d) => listFiles(d));
for (const target of ['chrome', 'firefox']) {
  const entries = [{ name: 'manifest.json', data: Buffer.from(JSON.stringify(targetManifest(target), null, 2) + '\n') }];
  for (const f of assets) entries.push({ name: f.rel, data: readFileSync(f.abs) });
  const file = join(dist, `filehost-extension-${target}.zip`);
  writeFileSync(file, zip(entries));
  for (const e of entries) {
    const p = join(dist, target, e.name);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, e.data);
  }
  console.log(`${file} (${entries.length} files)`);
}
