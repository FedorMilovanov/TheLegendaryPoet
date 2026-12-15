import assert from 'node:assert/strict';
import test from 'node:test';
import { readMp3Id3FrameIds, readMp3UnsyncedLyrics } from '../mp3-id3-lyrics.mjs';

function syncsafe(value) {
  return Buffer.from([
    (value >> 21) & 0x7f,
    (value >> 14) & 0x7f,
    (value >> 7) & 0x7f,
    value & 0x7f,
  ]);
}

function frame(id, payload, flags = Buffer.alloc(2)) {
  return Buffer.concat([Buffer.from(id, 'ascii'), syncsafe(payload.length), flags, payload]);
}

function uslt(text, { language = 'rus', description = '', encoding = 3 } = {}) {
  return Buffer.concat([
    Buffer.from([encoding]),
    Buffer.from(language, 'ascii'),
    Buffer.from(description, 'utf8'),
    Buffer.from([0]),
    Buffer.from(text, 'utf8'),
  ]);
}

function tag(frames, { version = 4, revision = 0, flags = 0, padding = 8 } = {}) {
  const body = Buffer.concat([...frames, Buffer.alloc(padding)]);
  return Buffer.concat([
    Buffer.from([0x49, 0x44, 0x33, version, revision, flags]),
    syncsafe(body.length),
    body,
  ]);
}

test('reads the exact Russian UTF-8 USLT lyric and ignores unrelated frames', () => {
  const expected = 'Как и сердца у нас\nза песнею твоей.';
  const bytes = tag([
    frame('TIT2', Buffer.from([3, ...Buffer.from('Сияла ночь', 'utf8')])),
    frame('USLT', uslt(expected)),
  ]);

  assert.deepEqual(readMp3UnsyncedLyrics(bytes), [{
    language: 'rus',
    description: '',
    text: expected,
    encoding: 3,
  }]);
});

test('returns an empty list for a valid ID3v2.4 tag without USLT', () => {
  const bytes = tag([frame('TIT2', Buffer.from([3, ...Buffer.from('Title', 'utf8')]))]);
  assert.deepEqual(readMp3UnsyncedLyrics(bytes), []);
});

test('reads multiple USLT languages without conflating them', () => {
  const bytes = tag([
    frame('USLT', uslt('Русский текст', { language: 'rus' })),
    frame('USLT', uslt('English text', { language: 'eng' })),
  ]);

  assert.deepEqual(readMp3UnsyncedLyrics(bytes)?.map((item) => [item.language, item.text]), [
    ['rus', 'Русский текст'],
    ['eng', 'English text'],
  ]);
});

test('reports all ID3 frame IDs so release validation can reject stale C2PA GEOB', () => {
  const bytes = tag([
    frame('APIC', Buffer.from([3, 0x69, 0x6d, 0x61, 0x67, 0x65, 0x2f, 0x6a, 0x70, 0x65, 0x67, 0, 3, 0, 0xff, 0xd8])),
    frame('USLT', uslt('за песнею твоей.')),
    frame('GEOB', Buffer.from('invalidated manifest')),
  ]);

  assert.deepEqual(readMp3Id3FrameIds(bytes), ['APIC', 'USLT', 'GEOB']);
});

test('returns an empty list for a valid tag with no frames', () => {
  assert.deepEqual(readMp3Id3FrameIds(tag([])), []);
});

test('fails closed on unsupported ID3 versions and header flags', () => {
  assert.equal(readMp3UnsyncedLyrics(Buffer.from('not an mp3')), null);
  assert.equal(readMp3UnsyncedLyrics(tag([], { version: 3 })), null);
  assert.equal(readMp3UnsyncedLyrics(tag([], { flags: 0x40 })), null);
  assert.equal(readMp3Id3FrameIds(tag([], { version: 3 })), null);
  assert.equal(readMp3Id3FrameIds(tag([], { flags: 0x40 })), null);
});

test('fails closed on unsupported USLT encoding, frame flags and malformed frame sizes', () => {
  assert.equal(readMp3UnsyncedLyrics(tag([frame('USLT', uslt('text', { encoding: 0 }))])), null);
  assert.equal(readMp3UnsyncedLyrics(tag([frame('USLT', uslt('text'), Buffer.from([0, 1]))])), null);

  const malformed = tag([frame('USLT', uslt('text'))]);
  malformed[14] = 0x7f;
  malformed[15] = 0x7f;
  malformed[16] = 0x7f;
  malformed[17] = 0x7f;
  assert.equal(readMp3UnsyncedLyrics(malformed), null);
  assert.equal(readMp3Id3FrameIds(malformed), null);
});

test('fails closed on invalid UTF-8 in the USLT description or text', () => {
  const invalidUtf8 = Buffer.concat([
    Buffer.from([3, 0x72, 0x75, 0x73, 0]),
    Buffer.from([0xc3, 0x28]),
  ]);
  assert.equal(readMp3UnsyncedLyrics(tag([frame('USLT', invalidUtf8)])), null);
});
