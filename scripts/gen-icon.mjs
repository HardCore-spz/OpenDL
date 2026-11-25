// Tạo build/icon.png (256x256) và build/icon.ico (PNG nhúng) không cần thư viện ngoài.
import { writeFileSync, mkdirSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const S = 256;
const px = Buffer.alloc(S * S * 4, 0);

const lerp = (a, b, t) => a + (b - a) * t;

function blend(x, y, r, g, b, a) {
  if (x < 0 || y < 0 || x >= S || y >= S) return;
  const i = (y * S + x) * 4;
  const sa = a / 255;
  px[i] = Math.round(px[i] * (1 - sa) + r * sa);
  px[i + 1] = Math.round(px[i + 1] * (1 - sa) + g * sa);
  px[i + 2] = Math.round(px[i + 2] * (1 - sa) + b * sa);
  px[i + 3] = Math.max(px[i + 3], a);
}

// Nền: hình vuông bo góc, gradient xanh ngọc.
const R = 56;
for (let y = 0; y < S; y++) {
  for (let x = 0; x < S; x++) {
    const cx = Math.min(Math.max(x, R), S - 1 - R);
    const cy = Math.min(Math.max(y, R), S - 1 - R);
    const d = Math.hypot(x - cx, y - cy);
    if (d > R) continue;
    const t = (x / S) * 0.45 + (y / S) * 0.55;
    const r = lerp(24, 8, t);
    const g = lerp(176, 116, t);
    const b = lerp(126, 82, t);
    blend(x, y, r, g, b, 255);
  }
}

// Mũi tên tải xuống màu trắng.
const white = [255, 255, 255];
const stemHalf = 17;
for (let y = 62; y <= 148; y++) {
  for (let x = 128 - stemHalf; x <= 128 + stemHalf; x++) blend(x, y, ...white, 255);
}
for (let y = 0; y <= 56; y++) {
  const half = Math.round(58 * (1 - y / 56));
  for (let x = 128 - half; x <= 128 + half; x++) blend(x, 128 + y, ...white, 255);
}
// Đường đáy.
for (let y = 186; y <= 198; y++) {
  for (let x = 62; x <= 194; x++) blend(x, y, ...white, y < 190 || y > 194 ? 190 : 255);
}

// --- PNG ---
const crcTable = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(S, 0);
ihdr.writeUInt32BE(S, 4);
ihdr[8] = 8;
ihdr[9] = 6;
const raw = Buffer.alloc((S * 4 + 1) * S);
for (let y = 0; y < S; y++) {
  raw[y * (S * 4 + 1)] = 0;
  px.copy(raw, y * (S * 4 + 1) + 1, y * S * 4, (y + 1) * S * 4);
}
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);

// --- ICO (một entry 256x256, dữ liệu PNG) ---
const ico = Buffer.alloc(22);
ico.writeUInt16LE(0, 0); // reserved
ico.writeUInt16LE(1, 2); // type = icon
ico.writeUInt16LE(1, 4); // count
ico[6] = 0; // width 256
ico[7] = 0; // height 256
ico[8] = 0; // palette
ico[9] = 0;
ico.writeUInt16LE(1, 10); // planes
ico.writeUInt16LE(32, 12); // bpp
ico.writeUInt32LE(png.length, 14);
ico.writeUInt32LE(22, 18);

mkdirSync('build', { recursive: true });
writeFileSync('build/icon.png', png);
writeFileSync('build/icon.ico', Buffer.concat([ico, png]));
console.log(`icon.png ${png.length} bytes, icon.ico ${22 + png.length} bytes`);
