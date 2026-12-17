import { inflateSync } from 'node:zlib';

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function readPngChunks(buffer) {
  if (!Buffer.isBuffer(buffer)) buffer = Buffer.from(buffer);
  if (buffer.length < PNG_SIGNATURE.length || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('Invalid PNG signature');
  }

  let offset = 8;
  let header;
  const imageData = [];

  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buffer.length) throw new Error('Truncated PNG chunk: ' + type);
    const data = buffer.subarray(dataStart, dataEnd);

    if (type === 'IHDR') {
      if (length !== 13) throw new Error('Invalid PNG IHDR length');
      header = {
        width: data.readUInt32BE(0),
        height: data.readUInt32BE(4),
        bitDepth: data[8],
        colorType: data[9],
        compression: data[10],
        filter: data[11],
        interlace: data[12],
      };
    } else if (type === 'IDAT') {
      imageData.push(data);
    } else if (type === 'IEND') {
      break;
    }

    offset = dataEnd + 4;
  }

  if (!header || imageData.length === 0) throw new Error('PNG is missing IHDR or IDAT');
  return { header, compressed: Buffer.concat(imageData) };
}

/**
 * Decode the non-interlaced, 8-bit RGB/RGBA PNGs emitted by the WebKit
 * native-window capture into a tightly packed RGBA buffer.
 */
export function decodePngRgba(buffer) {
  const { header, compressed } = readPngChunks(buffer);
  const { width, height, bitDepth, colorType, compression, filter, interlace } = header;

  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new Error('Invalid PNG dimensions');
  }
  if (bitDepth !== 8 || ![2, 6].includes(colorType) || compression !== 0 || filter !== 0 || interlace !== 0) {
    throw new Error('Unsupported PNG format: ' + JSON.stringify(header));
  }

  const bytesPerPixel = colorType === 6 ? 4 : 3;
  const stride = width * bytesPerPixel;
  const decoded = inflateSync(compressed);
  const expectedLength = height * (stride + 1);
  if (decoded.length !== expectedLength) {
    throw new Error(`Unexpected PNG image-data length: ${decoded.length}; expected ${expectedLength}`);
  }

  const pixels = Buffer.alloc(height * stride);
  let inputOffset = 0;

  for (let y = 0; y < height; y++) {
    const rowStart = y * stride;
    const filterType = decoded[inputOffset++];
    if (filterType > 4) throw new Error('Unsupported PNG row filter: ' + filterType);

    for (let x = 0; x < stride; x++) {
      const raw = decoded[inputOffset++];
      const left = x >= bytesPerPixel ? pixels[rowStart + x - bytesPerPixel] : 0;
      const up = y > 0 ? pixels[rowStart - stride + x] : 0;
      const upperLeft = y > 0 && x >= bytesPerPixel
        ? pixels[rowStart - stride + x - bytesPerPixel]
        : 0;

      let predictor = 0;
      if (filterType === 1) predictor = left;
      else if (filterType === 2) predictor = up;
      else if (filterType === 3) predictor = Math.floor((left + up) / 2);
      else if (filterType === 4) predictor = paethPredictor(left, up, upperLeft);

      pixels[rowStart + x] = (raw + predictor) & 0xff;
    }
  }

  if (colorType === 6) return { width, height, rgba: pixels };

  const rgba = Buffer.alloc(width * height * 4);
  for (let source = 0, target = 0; source < pixels.length; source += 3, target += 4) {
    rgba[target] = pixels[source];
    rgba[target + 1] = pixels[source + 1];
    rgba[target + 2] = pixels[source + 2];
    rgba[target + 3] = 255;
  }
  return { width, height, rgba };
}
