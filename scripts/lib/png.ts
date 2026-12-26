// Encoder PNG mínimo (RGBA 8 bits) usando zlib do Node.
import { deflateSync } from 'node:zlib';

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Uint8Array): Buffer {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), Buffer.from(data)]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
/** Linha y filtrada em `out` (byte do filtro na frente): 0 nenhum, 1 esquerda, 2 cima, 3 média, 4 Paeth. */
function filterRow(data: Uint8Array, y: number, stride: number, bpp: number, type: number, out: Uint8Array): number {
  const o = y * stride;
  let sum = 0;
  out[0] = type;
  for (let i = 0; i < stride; i++) {
    const v = data[o + i], a = i >= bpp ? data[o + i - bpp] : 0, b = y ? data[o + i - stride] : 0, c = y && i >= bpp ? data[o + i - stride - bpp] : 0;
    let p = 0;
    if (type === 1) p = a;
    else if (type === 2) p = b;
    else if (type === 3) p = (a + b) >> 1;
    else if (type === 4) { const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c); p = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
    const f = (v - p) & 255;
    out[i + 1] = f;
    sum += f < 128 ? f : 256 - f;
  }
  return sum;
}

/** channels: 1 (cinza), 3 (RGB) ou 4 (RGBA). Fica com o menor entre sem filtro e o melhor filtro de cada linha. */
export function encodePNG(width: number, height: number, data: Uint8Array, channels: 1 | 3 | 4 = 4): Buffer {
  const colorType = channels === 1 ? 0 : channels === 3 ? 2 : 6;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = colorType; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const stride = width * channels;
  const plain = Buffer.alloc((stride + 1) * height), adaptive = Buffer.alloc((stride + 1) * height);
  const row = new Uint8Array(stride + 1), best = new Uint8Array(stride + 1);
  for (let y = 0; y < height; y++) {
    plain.set(data.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
    let lo = Infinity;
    for (let t = 0; t < 5; t++) { const s = filterRow(data, y, stride, channels, t, row); if (s < lo) { lo = s; best.set(row); } }
    adaptive.set(best, y * (stride + 1));
  }
  const a = deflateSync(plain, { level: 9 }), b = deflateSync(adaptive, { level: 9 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', a.length <= b.length ? a : b), chunk('IEND', new Uint8Array(0)),
  ]);
}
