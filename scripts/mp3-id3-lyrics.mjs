/**
 * Strict readers for the ID3v2.4 metadata used by published MP3 masters.
 * They never rewrite, normalise, or decode the MPEG audio payload.
 */
function decodeSyncsafe(bytes) {
  if (!bytes || bytes.length !== 4 || bytes.some((value) => (value & 0x80) !== 0)) return null;
  return (bytes[0] << 21) | (bytes[1] << 14) | (bytes[2] << 7) | bytes[3];
}

function readTagBounds(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 10 || bytes.subarray(0, 3).toString('ascii') !== 'ID3') return null;
  if (bytes[3] !== 4 || bytes[4] !== 0 || bytes[5] !== 0) return null;
  const tagSize = decodeSyncsafe(bytes.subarray(6, 10));
  if (tagSize === null) return null;
  const tagEnd = 10 + tagSize;
  if (tagEnd > bytes.length) return null;
  return tagEnd;
}

export function readMp3Id3FrameIds(bytes) {
  const tagEnd = readTagBounds(bytes);
  if (tagEnd === null) return null;

  const frameIds = [];
  let offset = 10;
  while (offset < tagEnd) {
    if (offset + 4 > tagEnd) return null;
    if (bytes[offset] === 0 && bytes[offset + 1] === 0 && bytes[offset + 2] === 0 && bytes[offset + 3] === 0) {
      for (let index = offset; index < tagEnd; index += 1) {
        if (bytes[index] !== 0) return null;
      }
      break;
    }
    if (offset + 10 > tagEnd) return null;

    const frameId = bytes.subarray(offset, offset + 4).toString('ascii');
    if (!/^[A-Z0-9]{4}$/.test(frameId)) return null;
    const frameSize = decodeSyncsafe(bytes.subarray(offset + 4, offset + 8));
    if (frameSize === null) return null;
    const frameEnd = offset + 10 + frameSize;
    if (frameEnd > tagEnd) return null;

    frameIds.push(frameId);
    offset = frameEnd;
  }

  return frameIds;
}

export function readMp3UnsyncedLyrics(bytes) {
  const tagEnd = readTagBounds(bytes);
  if (tagEnd === null) return null;

  const lyricsFrames = [];
  let offset = 10;
  const decoder = new TextDecoder('utf-8', { fatal: true });

  while (offset < tagEnd) {
    if (offset + 4 > tagEnd) return null;
    if (bytes[offset] === 0 && bytes[offset + 1] === 0 && bytes[offset + 2] === 0 && bytes[offset + 3] === 0) {
      for (let index = offset; index < tagEnd; index += 1) {
        if (bytes[index] !== 0) return null;
      }
      break;
    }
    if (offset + 10 > tagEnd) return null;

    const frameId = bytes.subarray(offset, offset + 4).toString('ascii');
    if (!/^[A-Z0-9]{4}$/.test(frameId)) return null;
    const frameSize = decodeSyncsafe(bytes.subarray(offset + 4, offset + 8));
    if (frameSize === null) return null;
    const frameEnd = offset + 10 + frameSize;
    if (frameEnd > tagEnd) return null;

    if (frameId === 'USLT') {
      if (bytes[offset + 8] !== 0 || bytes[offset + 9] !== 0) return null;
      const payload = bytes.subarray(offset + 10, frameEnd);
      if (payload.length < 5 || payload[0] !== 3) return null;

      const language = payload.subarray(1, 4).toString('ascii');
      if (!/^[a-z]{3}$/.test(language)) return null;
      const descriptorEnd = payload.indexOf(0, 4);
      if (descriptorEnd < 0) return null;

      try {
        const description = decoder.decode(payload.subarray(4, descriptorEnd));
        const text = decoder.decode(payload.subarray(descriptorEnd + 1));
        lyricsFrames.push({ language, description, text, encoding: payload[0] });
      } catch {
        return null;
      }
    }

    offset = frameEnd;
  }

  return lyricsFrames;
}
