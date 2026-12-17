import assert from 'node:assert/strict';
import test from 'node:test';
import { deflateSync } from 'node:zlib';
import { analyzeWebkitNativeWindow } from '../lib/webkit-native-window-analysis.mjs';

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

function chunk(type, data) {
  const name = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([name, data])), 0);
  return Buffer.concat([length, name, data, checksum]);
}

function encodeRgbaPng(width, height, rgba) {
  const stride = width * 4;
  const scanlines = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    const target = y * (stride + 1);
    scanlines[target] = 0;
    rgba.copy(scanlines, target + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(scanlines)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function blankImage(width, height, alpha = 255) {
  const rgba = Buffer.alloc(width * height * 4);
  for (let i = 0; i < rgba.length; i += 4) rgba[i + 3] = alpha;
  return rgba;
}

function rect(rgba, width, x, y, w, h, color) {
  for (let py = y; py < y + h; py++) {
    for (let px = x; px < x + w; px++) {
      const i = (py * width + px) * 4;
      rgba[i] = color[0];
      rgba[i + 1] = color[1];
      rgba[i + 2] = color[2];
      rgba[i + 3] = color[3] ?? 255;
    }
  }
}

function nativeFrame(width, height, includePrefix = true) {
  const rgba = blankImage(width, height);
  if (includePrefix) rect(rgba, width, 10, 10, 20, 10, [255, 0, 0]);
  rect(rgba, width, 160, 10, 20, 10, [255, 0, 0]);
  return encodeRgbaPng(width, height, rgba);
}

function snapshotFrame(width, height) {
  const rgba = blankImage(width, height);
  rgba[3] = 0; // A transparent page-background pixel distinguishes the snapshot path.
  rect(rgba, width, 80, 5, 10, 5, [255, 0, 0]);
  return encodeRgbaPng(width, height, rgba);
}

test('analyses native-window captures after browser teardown using decoded PNG pixels', () => {
  const width = 200;
  const height = 100;
  const calibrationPixels = blankImage(width, height);
  const markers = [
    { x: 66, y: 20, size: 20, color: [253, 17, 173] },
    { x: 20, y: 16, size: 20, color: [13, 251, 73] },
    { x: 40, y: 15, size: 20, color: [17, 97, 253] },
  ];
  for (const marker of markers) {
    rect(calibrationPixels, width, marker.x * 2, marker.y * 2,
      marker.size * 2, marker.size * 2, [...marker.color, 255]);
  }

  const witness = {
    width: 100,
    height: 50,
    dpr: 1,
    ink: [255, 0, 0],
    prefix: { x: 5, y: 5, w: 10, h: 5 },
    suffix: { x: 80, y: 5, w: 10, h: 5 },
  };
  const temporalWitnesses = {
    realTemporalTop: { ...witness, scrollX: 0, scrollY: 0 },
    realTemporalScrolled: { ...witness, scrollX: 0, scrollY: 180 },
    realTemporalReturned: { ...witness, scrollX: 0, scrollY: 0 },
  };
  const images = {
    realBefore: nativeFrame(width, height),
    snapshot: snapshotFrame(100, 50),
    realAfter: nativeFrame(width, height),
    calibration: encodeRgbaPng(width, height, calibrationPixels),
    snapshotRestored: snapshotFrame(100, 50),
    realRestored: nativeFrame(width, height),
    realTemporalTop: nativeFrame(width, height),
    realTemporalScrolled: nativeFrame(width, height),
    realTemporalReturned: nativeFrame(width, height),
  };

  const result = analyzeWebkitNativeWindow({ images, markers, witness, temporalWitnesses });
  assert.equal(result.calibration.sx, 2);
  assert.equal(result.calibration.sy, 2);
  assert.equal(result.calibration.ox, 0);
  assert.equal(result.calibration.oy, 0);
  assert.ok(result.reports.realBefore.prefix > 0);
  assert.equal(result.reports.snapshot.prefix, 0);
  assert.ok(result.reports.snapshot.suffix > 0);
  assert.ok(result.reports.snapshot.nonopaque > 0);
  assert.equal(result.disposition, 'SNAPSHOT_PATH_ONLY_ON_HEADED_LINUX');
  assert.equal(result.temporalScrollValid, true);
});
