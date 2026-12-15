import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { measureStyle } from './check-suno-style.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const clipDocuments = [
  'suno/clips/README.md', 'suno/clips/AGENT.md', 'suno/clips/ANIMATION.md',
  'suno/clips/ARENA_BATTLES.md', 'suno/clips/AUDIT.md',
  'suno/clips/CASE_LEGENDARY_POET.md', 'suno/clips/CASE_YESENIN_HUNTER.md',
  'suno/clips/PROJECT_TEMPLATE.md', 'suno/clips/RECITATION.md', 'suno/clips/PROMO.md',
  'suno/clips/STORAGE.md', 'suno/clips/VISUALS.md',
  'suno/clips/references/legendary-poet/README.md',
  'suno/clips/references/yesenin-epic/README.md',
  'suno/clips/projects/yesenin-chto-eto-takoe.md', 'suno/clips/projects/borodino.md',
  'suno/clips/projects/mayakovsky-elka-budet.md',
];
export const coverDocuments = [
  'suno/covers/AGENT.md', 'suno/covers/RESEARCH.md', 'suno/covers/projects/fet-new-year.md',
];
export const coverReferenceAssets = [
  'public/images/fet-480.jpg', 'public/images/music/blok-night-loop-cover.webp',
  'public/images/music/yesenin-ya-ustalym-cover.webp', 'public/images/music/lermontov-niva-cover.webp',
];
export const documents = ['suno/README.md', 'suno/AGENT.md', 'suno/CASES.md',
  'suno/PRONUNCIATION_AND_REPAIR.md', 'suno/RESEARCH_2026-10-25.md',
  'suno/RESEARCH_2026-12-05.md', 'suno/ADVANCED_WORKFLOW.md',
  'suno/WORKBENCH.md', 'suno/EXPERIENCE.md', 'suno/NEW_YEAR_SERIES.md', 'suno/songs/README.md', 'suno/songs/borodino/README.md', ...clipDocuments, ...coverDocuments];
// Frozen historical bytes pending verified Drive migration. Do not refresh
// these digests to permit a new creative asset under an existing filename.
const legacyReferenceHashes = Object.freeze({
  'suno/clips/references/legendary-poet/mantle-aura-raven.jpg': 'f6d272dc8a702338933aad0b6c85e4bed24cfe62b27dcdd3dbb09976adcf9310',
  'suno/clips/references/legendary-poet/mantle-back-raven.jpg': 'ebdf7dfa7321d5abe6777a4662b20163aef152bace9690a747f102e0b2976435',
  'suno/clips/references/legendary-poet/mantle-full-body.jpg': '7be81b99ba43f8419a9acfb02130b9bc110b2ac5c599bb55216c47e46a766025',
  'suno/clips/references/yesenin-epic/action-two-guns.jpg': '0f3bbd901f1ebca3095c70e1c9bb4d2a0eb3dd9528411f2fea5eb887270c68ae',
  'suno/clips/references/yesenin-epic/creature-root-giant.jpg': 'c2ed06cff934ad3d58a9fd6be9e6929c71584b0a20f956d7f081f9667d41aa99',
  'suno/clips/references/yesenin-epic/expression-calm-alert-daylight.jpg': '93b6bafdcf4d06f0ed18c373bc1a9fab1cb11efa5a0c1a0af79f63b1e6ee92f2',
  'suno/clips/references/yesenin-epic/expression-full-shout-night.jpg': 'b533f7e56e484b037586e49a39656a47fff13a9e8f24dd7e9b4674c20cc62f40',
  'suno/clips/references/yesenin-epic/expression-startled-night.jpg': '3381c926d42fc293207ccfb967cacb7301980d4a42ba0defbb0dcd8742bdd197',
  'suno/clips/references/yesenin-epic/expression-tense-call-night.jpg': '6d297f5b2245fd663078a3a26fc09f21599c61eb47300f30d0a657eaeae9638c',
  'suno/clips/references/yesenin-epic/identity-face-close.jpg': 'cdea8bddc93591636dbfa9ca6accbd393faf623e04b8a942bc02f438577c4c2c',
  'suno/clips/references/yesenin-epic/identity-master.jpg': 'bd11d51120ff24baa02be9097943f7bb913edd7bd9c66d01f9f9b6b8f598beee',
  'suno/clips/references/yesenin-epic/tree-origin.jpg': '92c4f5b520e86b88fdb1a20867439aedb89bea08e51da92e3cbd123d47621553',
});
export const referenceAssets = [
  ...coverReferenceAssets,
  ...Object.keys(legacyReferenceHashes),
];

// A bounded fence reader, not a full Markdown parser. Match delimiter and length;
// an info string opens a fence but cannot close one. Preserve CRLF semantics.
export function readFences(text) {
  const blocks = [];
  let open;
  for (const line of text.split(/\r?\n/)) {
    const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (!open) {
      if (match && !(match[1][0] === '`' && match[2].includes('`'))) {
        open = { delimiter: match[1], language: match[2].trim(), lines: [] };
      }
    } else if (match && match[1][0] === open.delimiter[0] &&
        match[1].length >= open.delimiter.length && !match[2].trim()) {
      blocks.push({ language: open.language, text: open.lines.join('\n') });
      open = undefined;
    } else { open.lines.push(line); }
  }
  return { blocks, unclosed: Boolean(open) };
}

// Keep the existing inventory explicit, and inspect the whole kit so new
// documents or working media cannot silently bypass its structural checks.
function findKitFiles(directory, relative = 'suno') {
  const absolute = path.join(directory, relative);
  if (!fs.existsSync(absolute)) return [];
  return fs.readdirSync(absolute, { withFileTypes: true }).flatMap(entry => {
    const file = path.posix.join(relative, entry.name);
    if (entry.isDirectory()) return findKitFiles(directory, file);
    return [file];
  });
}

// Structural checks only. This cannot certify a model response or a song.
export function validateKit(directory = root) {
  const errors = [];
  const registered = new Set(documents);
  // The legacy, already tracked reference inventory is not permission to
  // add new media. Production public/ assets have a separate release contract.
  const legacyReferences = new Set(Object.keys(legacyReferenceHashes));
  const mediaExtension = /\.(?:avif|bmp|gif|heic|heif|jpe?g|jxl|png|svg|tiff?|webp|mp3|wav|flac|aac|m4a|ogg|opus|mp4|mov|mkv|avi|webm|m4v|zip|7z|rar|b64|base64)$/i;
  for (const file of findKitFiles(directory)) {
    if (/\.md$/i.test(file)) {
      if (!registered.has(file)) errors.push('unregistered Suno document: ' + file);
    } else if ((file.startsWith('suno/clips/references/') || mediaExtension.test(file)) &&
        !legacyReferences.has(file)) {
      errors.push('working media belongs in Google Drive, not Git: ' + file);
    }
  }
  for (const file of documents) {
    const absolute = path.join(directory, file);
    if (!fs.existsSync(absolute)) { errors.push(`missing ${file}`); continue; }
    const text = fs.readFileSync(absolute, 'utf8');
    const fences = readFences(text);
    if (fences.unclosed) errors.push(`unclosed fence: ${file}`);
    for (const [, target] of text.matchAll(/\]\(([^)]+)\)/g)) {
      if (/^(?:https?:|#)/.test(target)) continue;
      const linked = path.resolve(path.dirname(absolute), target.split('#')[0]);
      if (!fs.existsSync(linked)) errors.push(`broken local link: ${file} -> ${target}`);
    }
    for (const block of fences.blocks.filter(block => block.language === 'style')) {
      if (!measureStyle(block.text).valid) errors.push(`invalid example Style: ${file}`);
    }
    // Every Arena motion example uses the same owner UTF-16 budget. Named
    // modes preserve distinct examples without a brittle total fence count.
    const motion = fences.blocks.filter(block => /^arena-motion(?:\s|$)/.test(block.language));
    for (const block of motion) {
      if (!block.text.trim() || block.text.length > 2400) {
        errors.push('invalid example Arena motion: ' + file + ' [' + block.language + ']');
      }
    }
    if (file === 'suno/clips/ANIMATION.md') {
      for (const mode of ['expansion', 'reconstruction']) {
        if (motion.filter(block => block.language === 'arena-motion ' + mode).length !== 1) {
          errors.push('missing or duplicate canonical Arena motion example: ' + mode);
        }
      }
    }
  }
  for (const file of referenceAssets) {
    const absolute = path.join(directory, file);
    if (!fs.existsSync(absolute)) {
      errors.push(`missing reference: ${file}`);
      continue;
    }
    const expectedHash = legacyReferenceHashes[file];
    if (expectedHash && (!fs.lstatSync(absolute).isFile() ||
        createHash('sha256').update(fs.readFileSync(absolute)).digest('hex') !== expectedHash)) {
      errors.push('historical reference bytes changed; preserve original and use Google Drive: ' + file);
    }
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'));
  if (pkg.scripts['check:suno-style'] !== 'node scripts/check-suno-style.mjs') {
    errors.push('missing Style CLI wiring');
  }
  if (pkg.scripts['check:suno-lyrics'] !== 'node scripts/check-suno-lyrics.mjs') {
    errors.push('missing literal Lyrics CLI wiring');
  }
  if (!pkg.scripts.check.split(' && ').includes('npm run validate:suno')) {
    errors.push('Suno gate missing from check');
  }
  if (!pkg.scripts['validate:suno']?.includes('scripts/tests/suno-lyrics.test.mjs')) {
    errors.push('literal Lyrics regressions missing from Suno gate');
  }
  const agents = fs.readFileSync(path.join(directory, 'AGENTS.md'), 'utf8');
  for (const file of ['suno/AGENT.md', 'suno/CASES.md', 'suno/PRONUNCIATION_AND_REPAIR.md',
    'suno/WORKBENCH.md', 'suno/ADVANCED_WORKFLOW.md', 'suno/RESEARCH_2026-12-05.md',
    'suno/NEW_YEAR_SERIES.md', 'suno/clips/AGENT.md', 'suno/clips/README.md', 'suno/clips/PROMO.md', 'suno/covers/AGENT.md']) {
    if (!agents.includes(file)) errors.push(`missing agent routing: ${file}`);
  }
  for (const file of ['suno/clips/AGENT.md', 'suno/clips/README.md']) {
    const absolute = path.join(directory, file);
    if (fs.existsSync(absolute) && !fs.readFileSync(absolute, 'utf8').includes('](./PROMO.md)')) {
      errors.push(`missing promo routing: ${file}`);
    }
  }
  if (errors.length) throw new Error(errors.join('\n'));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    validateKit();
    console.log('Suno kit: structural checks PASS (not a Lyrics/audio quality certificate)');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
