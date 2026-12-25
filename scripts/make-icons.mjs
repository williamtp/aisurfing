// Generates the app icons (PNG) with no dependencies: gradient tile with a white wave.
import fs from "node:fs";
import zlib from "node:zlib";
import path from "node:path";
import { fileURLToPath } from "node:url";

const outDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "app", "icons");
fs.mkdirSync(outDir, { recursive: true });

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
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

function icon(size) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  const A = [0x5b, 0x7c, 0xff]; // blue
  const B = [0xb4, 0x6c, 0xff]; // purple
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const u = x / size, v = y / size;
      const t = (u + v) / 2;
      let rgb = A.map((a, i) => Math.round(a + (B[i] - a) * t));
      // two waves
      const w1 = 0.56 + 0.08 * Math.sin(u * Math.PI * 2.2 + 0.4);
      const w2 = 0.70 + 0.06 * Math.sin(u * Math.PI * 2.2 + 1.4);
      const band = 0.045;
      if (Math.abs(v - w1) < band) rgb = [255, 255, 255];
      else if (Math.abs(v - w2) < band * 0.7) rgb = rgb.map((c) => Math.round(c + (255 - c) * 0.55));
      // small "sun" dot
      const dx = u - 0.68, dy = v - 0.3;
      if (dx * dx + dy * dy < 0.008) rgb = [255, 255, 255];
      const o = y * (size * 4 + 1) + 1 + x * 4;
      raw[o] = rgb[0]; raw[o + 1] = rgb[1]; raw[o + 2] = rgb[2]; raw[o + 3] = 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

for (const s of [180, 192, 512]) {
  fs.writeFileSync(path.join(outDir, `icon-${s}.png`), icon(s));
  console.log(`wrote icons/icon-${s}.png`);
}
