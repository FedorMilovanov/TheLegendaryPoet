import assert from 'node:assert/strict';
import test from 'node:test';
import { deflateSync } from 'node:zlib';
import { decodePngRgba } from '../lib/png-rgba.mjs';

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  let crc = value;
  for (let bit = 0; bit < 8; bit++) crc = (crc & 1) ? (0xedb88320 ^ (crc >>> 1)) : (crc >>> 1);
  return crc >>> 0;
});

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const name = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([name, data])), 0);
  return Buffer.concat([length, name, data, checksum]);
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function makePng({ width, height, colorType, pixels, filters }) {
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const raw = Buffer.alloc(height * (stride + 1));
  let outputOffset = 0;

  for (let y = 0; y < height; y++) {
    const filter = filters[y % filters.length];
    raw[outputOffset++] = filter;
    const rowStart = y * stride;
    for (let x = 0; x < stride; x++) {
      const value = pixels[rowStart + x];
      const left = x >= bpp ? pixels[rowStart + x - bpp] : 0;
      const up = y > 0 ? pixels[rowStart - stride + x] : 0;
      const upperLeft = y > 0 && x >= bpp ? pixels[rowStart - stride + x - bpp] : 0;
      let predictor = 0;
      if (filter === 1) predictor = left;
      else if (filter === 2) predictor = up;
      else if (filter === 3) predictor = Math.floor((left + up) / 2);
      else if (filter === 4) predictor = paeth(left, up, upperLeft);
      raw[outputOffset++] = (value - predictor + 256) & 0xff;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = colorType;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

test('decodes RGB PNGs and reconstructs all five PNG row filters', () => {
  const width = 3;
  const height = 5;
  const pixels = Buffer.from(Array.from({ length: width * height * 3 }, (_, i) => (i * 37 + 19) & 0xff));
  const decoded = decodePngRgba(makePng({ width, height, colorType: 2, pixels, filters: [0, 1, 2, 3, 4] }));

  assert.equal(decoded.width, width);
  assert.equal(decoded.height, height);
  assert.equal(decoded.rgba.length, width * height * 4);
  for (let source = 0, target = 0; source < pixels.length; source += 3, target += 4) {
    assert.deepEqual([...decoded.rgba.subarray(target, target + 4)], [
      pixels[source], pixels[source + 1], pixels[source + 2], 255,
    ]);
  }
});

test('preserves alpha for RGBA PNGs', () => {
  const pixels = Buffer.from([
    10, 20, 30, 0, 40, 50, 60, 127,
    70, 80, 90, 255, 100, 110, 120, 64,
  ]);
  const decoded = decodePngRgba(makePng({ width: 2, height: 2, colorType: 6, pixels, filters: [4, 2] }));
  assert.equal(decoded.width, 2);
  assert.equal(decoded.height, 2);
  assert.deepEqual(decoded.rgba, pixels);
});

test('rejects invalid PNG input and unsupported color formats', () => {
  assert.throws(() => decodePngRgba(Buffer.from('not a png')), /Invalid PNG signature/);
  const indexed = makePng({ width: 1, height: 1, colorType: 2, pixels: Buffer.from([1, 2, 3]), filters: [0] });
  indexed[25] = 3;
  assert.throws(() => decodePngRgba(indexed), /Unsupported PNG format/);
});
