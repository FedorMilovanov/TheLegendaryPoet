import assert from 'node:assert/strict';
import test from 'node:test';
import './clip-shot-controller.test.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { preflight, comparePayload } from '../check-suno-payload.mjs';
import { measureStyle } from '../check-suno-style.mjs';
import { documents, referenceAssets, readFences, validateKit } from '../validate-suno-kit.mjs';

for (const [label, text, valid, warning] of [
  ['empty', '', false, false],
  ['whitespace', ' \n\t', false, false],
  ['900 units', 'a'.repeat(900), true, false],
  ['901 units', 'a'.repeat(901), true, true],
  ['1000 units', 'a'.repeat(1000), true, true],
  ['1001 units', 'a'.repeat(1001), false, false],
  ['500 astral characters', '🎵'.repeat(500), true, true],
  ['501 astral characters', '🎵'.repeat(501), false, false],
]) {
  test(`Style budget: ${label}`, () => {
    const actual = measureStyle(text);
    assert.equal(actual.valid, valid);
    assert.equal(actual.warning, warning);
    const cli = spawnSync(process.execPath, ['scripts/check-suno-style.mjs'], {
      input: text, encoding: 'utf8', timeout: 5000,
    });
    assert.equal(cli.status, valid ? 0 : 1, cli.stderr);
    assert.equal(cli.stderr.includes('Style warning:'), warning);
    assert.match(cli.stdout, new RegExp(`Style: ${text.length}/1000`));
  });
}

test('CLI positional input agrees with stdin', () => {
  const cli = spawnSync(process.execPath, ['scripts/check-suno-style.mjs', 'free-time', 'phrasing'], {
    encoding: 'utf8', timeout: 5000,
  });
  assert.equal(cli.status, 0);
  assert.match(cli.stdout, /Style: 18\/1000/);
});

test('current kit passes its structural contract', () => validateKit());
test('current research register contains at least 50 unique source URLs', () => {
  const source = fs.readFileSync('suno/RESEARCH_2026-12-05.md', 'utf8');
  const urls = [...source.matchAll(/\]\((https?:\/\/[^)]+)\)/g)].map(match => match[1]);
  assert.ok(urls.length >= 50, `expected at least 50 sources, found ${urls.length}`);
  assert.equal(new Set(urls).size, urls.length, 'research register must not inflate the count with duplicate URLs');
});

function fixture(run) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'suno-kit-'));
  try {
    for (const file of [
      ...documents, ...referenceAssets, 'package.json', 'AGENTS.md',
      'docs/MUSIC_RELEASE_WORKFLOW.md', 'docs/BRAND_EMBLEM.md', 'scripts/audit_short.py',
    ]) {
      const target = path.join(directory, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(file, target);
    }
    // A fixture must be valid before a test deliberately breaks one specific thing.
    validateKit(directory);
    run(directory);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
}

for (const relative of [
  'suno/clips/references/new-pack/unapproved.jpg',
  'suno/clips/projects/intermediate.mp4',
  'suno/working-media.zip',
]) {
  test('new working media is forbidden: ' + relative, () => fixture(directory => {
    const file = path.join(directory, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'negative control, not a real media asset');
    assert.throws(() => validateKit(directory), error =>
      error.message.split('\n').includes('working media belongs in Google Drive, not Git: ' + relative));
  }));
}

test('legacy reference filename is not permission to replace its bytes', () => fixture(directory => {
  const relative = 'suno/clips/references/legendary-poet/mantle-full-body.jpg';
  fs.appendFileSync(path.join(directory, relative), 'changed');
  assert.throws(() => validateKit(directory), error =>
    error.message.split('\n').includes('historical reference bytes changed; preserve original and use Google Drive: ' + relative));
}));

test('missing document is a failure', () => fixture(directory => {
  fs.unlinkSync(path.join(directory, 'suno/CASES.md'));
  assert.throws(() => validateKit(directory), /missing suno\/CASES/);
}));
for (const file of ['WORKBENCH.md', 'EXPERIENCE.md', 'NEW_YEAR_SERIES.md', 'ADVANCED_WORKFLOW.md', 'RESEARCH_2026-12-05.md']) {
  test(`missing seasonal/workbench document fails: ${file}`, () => fixture(directory => {
    const relative = `suno/${file}`;
    fs.unlinkSync(path.join(directory, relative));
    assert.throws(() => validateKit(directory), error =>
      error.message.split('\n').includes(`missing ${relative}`));
  }));
}

for (const relative of ['suno/songs/README.md', 'suno/songs/borodino/README.md']) {
  test(`missing song dossier fails: ${relative}`, () => fixture(directory => {
    fs.unlinkSync(path.join(directory, relative));
    assert.throws(() => validateKit(directory), error =>
      error.message.split('\n').includes(`missing ${relative}`));
  }));
}

for (const relative of ['suno/NEW_UNREGISTERED.md', 'suno/clips/projects/NEW_UNREGISTERED.md']) {
  test(`unregistered document fails: ${relative}`, () => fixture(directory => {
    fs.writeFileSync(path.join(directory, relative), '# New document\n');
    assert.throws(() => validateKit(directory), error =>
      error.message.split('\n').includes(`unregistered Suno document: ${relative}`));
  }));
}

for (const relative of ['suno/PRONUNCIATION_AND_REPAIR.md', 'suno/WORKBENCH.md', 'suno/ADVANCED_WORKFLOW.md', 'suno/RESEARCH_2026-12-05.md', 'suno/NEW_YEAR_SERIES.md']) {
  test(`missing new agent routing fails: ${relative}`, () => fixture(directory => {
    const file = path.join(directory, 'AGENTS.md');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replaceAll(relative, ''));
    assert.throws(() => validateKit(directory), error =>
      error.message.split('\n').includes(`missing agent routing: ${relative}`));
  }));
}

test('missing clip document is a failure', () => fixture(directory => {
  fs.unlinkSync(path.join(directory, 'suno/clips/AGENT.md'));
  assert.throws(() => validateKit(directory), /missing suno\/clips\/AGENT\.md/);
}));
test('Borodino visual manifest is registered and required', () => fixture(directory => {
  const relative = 'suno/clips/projects/borodino.md';
  fs.unlinkSync(path.join(directory, relative));
  assert.throws(() => validateKit(directory), error =>
    error.message.split('\n').includes('missing ' + relative));
}));
test('Mayakovsky visual checkpoint is registered, required and discoverable', () => fixture(directory => {
  const relative = 'suno/clips/projects/mayakovsky-elka-budet.md';
  assert.ok(documents.includes(relative));
  const readme = fs.readFileSync(path.join(directory, 'suno/clips/README.md'), 'utf8');
  assert.ok(readme.includes('](./projects/mayakovsky-elka-budet.md)'));
  fs.unlinkSync(path.join(directory, relative));
  assert.throws(() => validateKit(directory), error =>
    error.message.split('\n').includes('missing ' + relative));
}));
test('Arena expansion and reconstruction examples respect the owner prompt budget', () => {
  const source = fs.readFileSync('suno/clips/ANIMATION.md', 'utf8');
  const blocks = readFences(source).blocks.filter(block => /^arena-motion(?:\s|$)/.test(block.language));
  for (const mode of ['expansion', 'reconstruction']) {
    assert.equal(blocks.filter(block => block.language === 'arena-motion ' + mode).length, 1);
  }
  for (const block of blocks) assert.ok(block.text.trim() && block.text.length <= 2400);
  const expansion = blocks.find(block => block.language === 'arena-motion expansion');
  assert.ok(expansion.text.length <= 2100,
    'universal EXPANSION master must remain within the 2100-unit budget');
  assert.ok((expansion.text + '\n\n' + 'x'.repeat(300)).length <= 2400,
    'universal EXPANSION master must leave 300 UTF-16 units including the two-newline separator');
  const windowsExpansion = readFences(source.replace(/\r?\n/g, '\r\n')).blocks
    .find(block => block.language === 'arena-motion expansion');
  assert.equal(windowsExpansion.text, expansion.text, 'CRLF must not consume the LF prompt budget');
});
test('Arena expansion adapts to the actual source and requires real development', () => {
  const source = fs.readFileSync('suno/clips/ANIMATION.md', 'utf8');
  const block = readFences(source).blocks.find(block => block.language === 'arena-motion expansion');
  assert.ok(block);
  for (const phrase of [
    'Identify the actual main subject(s);',
    'do not assume people, faces, dialogue or a conventional story are present.',
    'PRESERVE recognizable identity/design',
    'Preserve WHAT is shown, not the exact pose, gesture, action, composition or camera move.',
    'MAKE SOMETHING NEW HAPPEN.',
    'For an active subject, show a plausible new beat that changes its action, pose, state, interaction or position',
    'use a substantially different composition or viewpoint.',
    'A camera move around an unchanged subject is not enough',
    'For a static subject, reveal a new aspect, spatial relationship or meaningful environmental development.',
    'Groups: preserve meaningful participants and relationships',
    'Animals: same appearance/anatomy; plausible new behavior.',
    'Objects, vehicles, machines or processes: reveal a different operation, state, detail or stage.',
    'Landscapes, buildings, natural phenomena or abstract scenes: reveal a fresh perspective or meaningful development',
    'Use a new camera position, framing, trajectory or motivated cut.',
    'Preserve emotional energy and visual character;',
    'Carry over audio or exact lip-sync only when supported and appropriate.'
  ]) assert.ok(block.text.includes(phrase), 'missing adaptive development rule: ' + phrase);
});
test('Arena stochastic pairing caveat is explicit and bounded', () => {
  const source = fs.readFileSync('suno/clips/ANIMATION.md', 'utf8');
  assert.ok(source.includes('Arena random pairing / stochasticity'));
  assert.ok(source.includes('Один и тот же промпт способен дать разные результаты.'));
  assert.ok(source.includes('Единичная неудача не требует переписывать промпт; единичный успех не доказывает'));
  assert.ok(source.includes('Учитывай естественно встречающиеся результаты и повторяющиеся'));
  assert.ok(source.includes('Не запускай специальные серии, A/B-тесты, массовые повторы или проверки всех'));
  assert.ok(source.includes('Не расходуй генерации ради статистики без отдельного запроса.'));
  assert.ok(source.includes('Недоступность конкретного провайдера для конкретного исходника — ограничение'));
});
test('Arena motion budget accepts 2400 UTF-16 units and rejects 2402', () => fixture(directory => {
  const file = path.join(directory, 'suno/clips/ANIMATION.md');
  const original = fs.readFileSync(file, 'utf8');
  const example = text => '\n```arena-motion additional\n' + text + '\n```\n';
  const astral = String.fromCodePoint(0x1f3b5);
  fs.writeFileSync(file, original + example(astral.repeat(1200)));
  validateKit(directory);
  fs.writeFileSync(file, original + example(astral.repeat(1201)));
  assert.throws(() => validateKit(directory), /invalid example Arena motion/);
}));
test('empty Arena motion example fails', () => fixture(directory => {
  const file = path.join(directory, 'suno/clips/ANIMATION.md');
  fs.appendFileSync(file, '\n```arena-motion\n   \n```\n');
  assert.throws(() => validateKit(directory), /invalid example Arena motion/);
}));
for (const mode of ['expansion', 'reconstruction']) {
  test('missing or duplicate Arena ' + mode + ' example fails', () => fixture(directory => {
    const file = path.join(directory, 'suno/clips/ANIMATION.md');
    const source = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, source.replace('```arena-motion ' + mode, '```text'));
    assert.throws(() => validateKit(directory), new RegExp('missing or duplicate canonical Arena motion example: ' + mode));
    fs.writeFileSync(file, source + '\n```arena-motion ' + mode + '\nAnother example.\n```\n');
    assert.throws(() => validateKit(directory), new RegExp('missing or duplicate canonical Arena motion example: ' + mode));
  }));
}
test('missing clip reference is a failure', () => fixture(directory => {
  fs.unlinkSync(path.join(directory, 'suno/clips/references/yesenin-epic/identity-master.jpg'));
  assert.throws(() => validateKit(directory),
    /missing reference: suno\/clips\/references\/yesenin-epic\/identity-master\.jpg/);
}));
test('the promo guide must link to the video audit script in the kit', () => fixture(directory => {
  fs.unlinkSync(path.join(directory, 'scripts/audit_short.py'));
  assert.throws(() => validateKit(directory),
    /broken local link: suno\/clips\/PROMO\.md -> \.\.\/\.\.\/scripts\/audit_short\.py/);
}));
test('broken local link is a failure', () => fixture(directory => {
  fs.appendFileSync(path.join(directory, 'suno/README.md'), '\n[broken](./absent.md)');
  assert.throws(() => validateKit(directory),
    /broken local link: suno\/README\.md -> \.\/absent\.md/);
}));
test('missing clip agent routing is a failure', () => fixture(directory => {
  const file = path.join(directory, 'AGENTS.md');
  const text = fs.readFileSync(file, 'utf8').replace('suno/clips/AGENT.md', '');
  fs.writeFileSync(file, text);
  assert.throws(() => validateKit(directory), /missing agent routing: suno\/clips\/AGENT\.md/);
}));
test('unclosed fence is a failure', () => fixture(directory => {
  fs.appendFileSync(path.join(directory, 'suno/CASES.md'), '\n```text\nunfinished');
  assert.throws(() => validateKit(directory), /unclosed fence/);
}));
test('over-budget example is a failure', () => fixture(directory => {
  fs.appendFileSync(path.join(directory, 'suno/CASES.md'), '\n```style\n' + 'a'.repeat(1001) + '\n```');
  assert.throws(() => validateKit(directory), /invalid example Style/);
}));
test('removing the check hook is a failure', () => fixture(directory => {
  const file = path.join(directory, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(file, 'utf8'));
  pkg.scripts.check = pkg.scripts.check.replace('npm run validate:suno && ', '');
  fs.writeFileSync(file, JSON.stringify(pkg));
  assert.throws(() => validateKit(directory), /Suno gate missing/);
}));

for (const [label, example, expected] of [
  ['info string is not a closer', '\n```text\n```style', /unclosed fence/],
  ['tilde is not a backtick closer', '\n~~~text\n```', /unclosed fence/],
  ['shorter backticks cannot close', '\n````text\n```', /unclosed fence/],
  ['tilde Style budget', '\n~~~style\n' + 'a'.repeat(1001) + '\n~~~', /invalid example Style/],
  ['CRLF Style budget', '\n```style\r\n' + 'a'.repeat(1001) + '\r\n```', /invalid example Style/],
  ['indented Style budget', '\n  ```style\n' + 'a'.repeat(1001) + '\n  ```', /invalid example Style/],
]) {
  test(`fence regression: ${label}`, () => fixture(directory => {
    fs.appendFileSync(path.join(directory, 'suno/CASES.md'), example);
    assert.throws(() => validateKit(directory), expected);
  }));
}

test('longer matching fence closes; nested-looking fence stays content', () => {
  assert.deepEqual(readFences('~~~text\n```style\n~~~'), {
    blocks: [{ language: 'text', text: '```style' }], unclosed: false,
  });
  assert.deepEqual(readFences('  ```style\r\nsolo piano\r\n  ````'), {
    blocks: [{ language: 'style', text: 'solo piano' }], unclosed: false,
  });
});
test('literal Lyrics CLI wiring cannot disappear silently', () => fixture(directory => {
  const file = path.join(directory, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(file, 'utf8'));
  delete pkg.scripts['check:suno-lyrics'];
  fs.writeFileSync(file, JSON.stringify(pkg));
  assert.throws(() => validateKit(directory), /missing literal Lyrics CLI wiring/);
}));

for (const relative of ['suno/covers/AGENT.md', 'suno/covers/RESEARCH.md', 'suno/covers/projects/fet-new-year.md']) {
  test('missing cover document fails: ' + relative, () => fixture(directory => {
    fs.unlinkSync(path.join(directory, relative));
    assert.throws(() => validateKit(directory), error =>
      error.message.split('\n').includes('missing ' + relative));
  }));
}
test('unregistered cover project fails', () => fixture(directory => {
  const relative = 'suno/covers/projects/NEW_UNREGISTERED.md';
  fs.writeFileSync(path.join(directory, relative), '# New cover project\n');
  assert.throws(() => validateKit(directory), /unregistered Suno document: suno\/covers\/projects\/NEW_UNREGISTERED\.md/);
}));
test('missing cover agent routing fails', () => fixture(directory => {
  const file = path.join(directory, 'AGENTS.md');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replaceAll('suno/covers/AGENT.md', ''));
  assert.throws(() => validateKit(directory), /missing agent routing: suno\/covers\/AGENT\.md/);
}));
test('missing cover identity reference fails', () => fixture(directory => {
  fs.unlinkSync(path.join(directory, 'public/images/fet-480.jpg'));
  assert.throws(() => validateKit(directory), /missing reference: public\/images\/fet-480\.jpg/);
}));
test('poetry preflight measures UTF-16 and permits empty Exclude', () => {
  const payload = { lyrics: 'а'.repeat(5000), style: 'piano', exclude: '' };
  assert.equal(preflight(payload).valid, true);
  assert.equal(preflight({ ...payload, lyrics: 'а'.repeat(4999) + '🎵' }).valid, false);
  assert.equal(preflight({ ...payload, style: ' '.repeat(5) }).valid, false);
  assert.equal(preflight({ ...payload, exclude: 'а'.repeat(1000) }).valid, true);
  assert.deepEqual(preflight({ ...payload, exclude: 'а'.repeat(999) + '🎵' }).errors, ['exclude']);
  assert.equal(preflight({ lyrics: 'слово', style: 'piano' }).valid, false);
});
test('poetry preflight rejects malformed lyric delimiters before generation', () => {
  const payload = { lyrics: '[Verse 2]\nНад рекой (рекой...)\nСвет погас', style: 'piano', exclude: '' };
  assert.equal(preflight(payload).valid, true);
  for (const lyrics of [
    '[Verse 2]\nНад рекой (рекой...) (ре\nСвет погас',
    '[Verse 2\nНад рекой',
    'Над рекой)',
    '[Verse (2])',
  ]) {
    const result = preflight({ ...payload, lyrics });
    assert.equal(result.valid, false);
    assert.ok(result.errors.includes('lyrics_delimiters'));
  }
  const malformed = { ...payload, lyrics: payload.lyrics + ' (ре' };
  const readback = comparePayload(payload, payload, malformed);
  assert.equal(readback.valid, false);
  assert.deepEqual(readback.mismatches, [{ stage: 'returned', field: 'lyrics', reason: 'different' }]);
  assert.equal(comparePayload(malformed, malformed, malformed).valid, false);
  const extraEcho = { ...payload, lyrics: payload.lyrics.replace('(рекой...)', '(рекой... рекой...)') };
  assert.equal(preflight(extraEcho).valid, true); // Structurally valid is not owner authorization.
  assert.deepEqual(comparePayload(payload, payload, extraEcho).mismatches, [{ stage: 'returned', field: 'lyrics', reason: 'different' }]);
});
test('readback catches truncation, substitution and unknown fields; CRLF is transport only', () => {
  const payload = { lyrics: 'Все звёзды\nСвет', style: 'a'.repeat(900), exclude: '' };
  assert.equal(comparePayload(payload, payload, payload).valid, true);
  assert.equal(comparePayload(payload, payload, { ...payload, style: 'a'.repeat(800) }).valid, false);
  assert.equal(comparePayload(payload, { ...payload, lyrics: 'Всё звёзды\nСвет' }, payload).valid, false);
  const unknown = comparePayload(payload, payload, { lyrics: payload.lyrics, style: payload.style });
  assert.equal(unknown.valid, false);
  assert.deepEqual(unknown.mismatches, [{ stage: 'returned', field: 'exclude', reason: 'missing' }]);
  assert.equal(comparePayload(payload, null, payload).valid, false);
  const transport = comparePayload(payload, payload, { ...payload, lyrics: 'Все звёзды\r\nСвет' });
  assert.equal(transport.valid, true);
  assert.deepEqual(transport.transportDifferences, [{ stage: 'returned', field: 'lyrics', reason: 'CRLF' }]);
  assert.equal(comparePayload(payload, payload, { ...payload, lyrics: payload.lyrics + '\n' }).valid, false);
});

test('PROMO guide is registered and required', () => fixture(directory => {
  const relative = 'suno/clips/PROMO.md';
  fs.unlinkSync(path.join(directory, relative));
  assert.throws(() => validateKit(directory), error =>
    error.message.split('\n').includes('missing ' + relative));
}));
test('PROMO root route is required', () => fixture(directory => {
  const file = path.join(directory, 'AGENTS.md');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replaceAll('suno/clips/PROMO.md', ''));
  assert.throws(() => validateKit(directory), /missing agent routing: suno\/clips\/PROMO\.md/);
}));
for (const relative of ['suno/clips/AGENT.md', 'suno/clips/README.md']) {
  test(`PROMO local route required: ${relative}`, () => fixture(directory => {
    const file = path.join(directory, relative);
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replaceAll('](./PROMO.md)', ''));
    assert.throws(() => validateKit(directory), error =>
      error.message.split('\n').includes('missing promo routing: ' + relative));
  }));
}
