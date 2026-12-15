import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Poet } from '../src/types/poet';
import { poets as canonicalPoets } from '../src/data/library/index';

/**
 * One canonical author record, two delivery shapes:
 *   - small synchronous card/search payload for the existing app shell;
 *   - full static JSON fetched only when visiting an extended author page.
 * Never duplicate authored biographies, editing is done only in src/data/library.
 */
/**
 * Materialize/check canonical poet data projections without mutating build
 * artifacts on validation. Used by Vite and the existing authoring validator.
 */
export function materializeSupplementaryPoets(check: boolean): Poet[] {
const ids = [
  'marina-tsvetaeva',
  'osip-mandelstam',
  'valery-bryusov',
  'nikolay-nekrasov',
  'konstantin-simonov',
  'aleksey-konstantinovich-tolstoy',
  'alexander-blok',
  'alexander-pushkin',
  'mikhail-lermontov',
  'fyodor-tyutchev',
  'sergei-yesenin',
] as const;
const root = process.cwd();

const selected = ids.map((id) => {
  const matches = canonicalPoets.filter((poet) => poet.id === id);
  if (matches.length !== 1) throw new Error('Author authority not unique: ' + id);
  return matches[0];
});
function sha(bytes: string) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}
function assertOrWrite(filename: string, content: string) {
  const target = path.join(root, filename);
  if (check) {
    if (!fs.existsSync(target) || fs.readFileSync(target, 'utf8').replace(/\r\n?/g, '\n') !== content) {
      throw new Error('Supplementary author generated artifact is stale: ' + filename);
    }
  } else {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, 'utf8');
  }
}
const fallbackPoemCounts: Record<string, number> = {
  'alexander-blok': 4,
  'alexander-pushkin': 3,
  'mikhail-lermontov': 4,
  'fyodor-tyutchev': 5,
  'sergei-yesenin': 3,
};
const stubs: Poet[] = selected.map((poet) => ({
  ...poet,
  fullBio: poet.shortBio,
  // Keep the full source text, rights/excerpt labels, dates and provenance usable offline.
  // Literary and biblical commentaries belong in the full, versioned per-poet JSON;
  // bundling their duplicates into every visitor's shared JS corpus wastes payload.
  // When JSON cannot load, the page explicitly marks the partial offline fallback.
  poems: (fallbackPoemCounts[poet.id] === undefined
    ? poet.poems
    : poet.poems.slice(0, fallbackPoemCounts[poet.id])).map((poem) => ({
    ...poem,
    analysis: undefined,
    biblicalPerspective: undefined,
  })),
  historicalNote: undefined,
  spiritualSearch: undefined,
  moralPortrait: undefined,
  authorCommentary: undefined,
  sources: undefined,
  testimonies: undefined,
}));
const stubBios = stubs.map((poet) => poet.shortBio);
if (!stubs.every((poet) => poet.fullBio === poet.shortBio)) {
  throw new Error('Supplementary stub biography invariant changed');
}
// Pool repeated literal fragments in the generated projection, not in authored data.
// Select only substitutions that reduce estimated minified UTF-8 bytes.
// Every occurrence is an ordinary string concatenation; no runtime decoder,
// extra request, loss of provenance, or assumptions about Unicode delimiters.
const directStrings = (record: object) => Object.values(record).filter((value): value is string => typeof value === 'string');
const texts = stubs.flatMap(poet => [
  ...directStrings({ ...poet, fullBio: undefined }),
  ...poet.poems.flatMap(directStrings),
]);
const bytes = (value: string) => Buffer.byteLength(value, 'utf8');
const candidateCounts = new Map<string, number>();
const addCandidate = (value: string) => {
  if (value.length < 5 || value.length > 100 || bytes(value) < 13) return;
  candidateCounts.set(value, (candidateCounts.get(value) ?? 0) + 1);
};
for (const text of texts) {
  const words = [...text.matchAll(/[\p{L}\p{N}]+/gu)];
  for (let i = 0; i < words.length; i++) {
    for (let n = 1; n <= 4 && i + n <= words.length; n++) {
      const last = words[i + n - 1];
      addCandidate(text.slice(words[i].index, last.index + last[0].length));
    }
  }
  if (/^https?:/.test(text)) {
    for (let i = 8; i < text.length; i++) {
      if (text[i] === '/' || text[i] === '?') addCandidate(text.slice(0, i + 1));
    }
  }
}
const ranked = [...candidateCounts]
  .filter(([, count]) => count > 1)
  .map(([value, count]) => ({ value, score: count * (bytes(value) - 8) - bytes(JSON.stringify(value)) - 1 }))
  .filter(item => item.score > 8)
  .sort((a, b) => b.score - a.score || (a.value < b.value ? -1 : a.value > b.value ? 1 : 0));
type TextPart = string | number;
const phrasePool: string[] = [];
let textParts: TextPart[][] = texts.map(text => [text]);
// Cost model: a minified one-letter pool reference, quotes and plus separators.
const partCost = (parts: TextPart[]) => parts.reduce<number>((sum, part) =>
  sum + (typeof part === 'number' ? 3 + String(part).length : bytes(JSON.stringify(part))),
  Math.max(0, parts.length - 1));
const totalCost = (rows: TextPart[][]) => rows.reduce((sum, parts) => sum + partCost(parts), 0);
for (const { value } of ranked) {
  const next = textParts.map(parts => parts.flatMap(part =>
    typeof part === 'number' || !part.includes(value) ? [part]
      : part.split(value).flatMap((fragment, i): TextPart[] => [
        ...(i ? [phrasePool.length] : []), ...(fragment ? [fragment] : []),
      ])));
  if (totalCost(textParts) - totalCost(next) - bytes(JSON.stringify(value)) - 1 < 8) continue;
  textParts = next;
  phrasePool.push(value);
  if (phrasePool.length === 64) break;
}
const pooledText = new Map(texts.map((text, i) => [text, textParts[i]]));
const encodeText = (text: string): string => {
  const parts = pooledText.get(text);
  if (!parts) return JSON.stringify(text);
  const restored = parts.map(part => typeof part === 'number' ? phrasePool[part] : part).join('');
  if (restored !== text) throw new Error('Supplementary literal pool changed canonical text');
  return parts.map(part => typeof part === 'number' ? 'phrasePool[' + part + ']' : JSON.stringify(part)).join(' + ');
};
// Deduplicate record key layouts in this generated delivery projection only.
// Keep the canonical field order, optional-field presence and all values.
const recordShapes: string[] = [];
const encodeRecord = (value: object, encodeField: (key: string, value: unknown) => string | undefined = (_, value) => typeof value === 'string' ? encodeText(value) : JSON.stringify(value)): string => {
  const fields = Object.entries(value).flatMap(([key, field]) => {
    const encoded = encodeField(key, field);
    return encoded === undefined ? [] : [{ key, encoded }];
  });
  const layout = fields.map(({ key }) => key).join(' ');
  let shape = recordShapes.indexOf(layout);
  if (shape === -1) { shape = recordShapes.length; recordShapes.push(layout); }
  return 'decodeRecord(' + shape + ', [' + fields.map(({ encoded }) => encoded).join(', ') + '])';
};
const stubSource = '[\n' + stubs.map((poet, index) => '  ' + encodeRecord(poet, (key, value) => {
  if (key === 'shortBio' || key === 'fullBio') return 'stubBios[' + index + ']';
  if (key === 'poems') return '[\n    ' + poet.poems.map(poem => encodeRecord(poem)).join(',\n    ') + '\n  ]';
  return typeof value === 'string' ? encodeText(value) : JSON.stringify(value, null, 2);
})).join(',\n') + '\n]';
// Group repeated author identity once per author; keep the public search row
// shape and canonical ordering unchanged when decoding in the app shell.
const supplementarySearchGroups = selected.flatMap((poet, index) => {
  const poems = poet.poems.slice(stubs[index].poems.length);
  const prefix = poet.id.slice(poet.id.lastIndexOf('-') + 1) + '-';
  const compactId = (id: string): string | number => {
    const suffix = id.startsWith(prefix) ? id.slice(prefix.length) : '';
    const n = Number(suffix);
    return suffix && Number.isSafeInteger(n) && n >= 0 && String(n) === suffix ? n : id;
  };
  return poems.length ? [[poet.id, poet.name, poems.map((poem) => [compactId(poem.id), poem.title, poem.year ?? null, poem.rating])]] : [];
});
const searchTs = [
  '/* Auto-generated by scripts/supplementary-poet-artifacts.ts from canonical poet modules. Do not edit manually. */',
  'export interface SupplementaryPoemSearchEntry {',
  '  poetId: string;',
  '  poetName: string;',
  '  id: string;',
  '  title: string;',
  '  year?: number;',
  '  rating: number;',
  '}',
  'type SearchGroup = readonly [poetId: string, poetName: string, poems: readonly (readonly [id: string | number, title: string, year: number | null, rating: number])[]];',
  'const groups: readonly SearchGroup[] = ' + JSON.stringify(supplementarySearchGroups, null, 2) + ';',
  "export const supplementaryPoemSearchIndex: readonly SupplementaryPoemSearchEntry[] = groups.flatMap(([poetId, poetName, poems]) => {",
  "  const prefix = poetId.slice(poetId.lastIndexOf('-') + 1) + '-';",
  "  return poems.map(([id, title, year, rating]) => ({ poetId, poetName, id: typeof id === 'number' ? prefix + id : id, title, year: year ?? undefined, rating }));",
  "});",
  '',
].join('\n');
assertOrWrite('src/data/runtime/supplementaryPoemSearch.generated.ts', searchTs);

const materialized = selected.map((poet) => [poet.id, JSON.stringify(poet) + '\n'] as const);
const revision = sha(materialized.map((item) => item[1]).join('')).slice(0, 16);
const ts = [
  "import type { Poet } from '../../types/poet';",
  '/** Auto-generated from selected canonical author modules. Do not edit this file manually. */',
  'export const supplementaryCatalogRevision = ' + JSON.stringify(revision) + ';',
  'export const supplementaryPoetIds: readonly string[] = ' + JSON.stringify([...ids]) + ';',
  'const phrasePool: readonly string[] = ' + JSON.stringify(phrasePool, null, 2) + ';',
  'const stubBios: readonly string[] = [\n  ' + stubBios.map(encodeText).join(',\n  ') + '\n];',
  'const recordShapes = ' + JSON.stringify(recordShapes) + ';',
  'function decodeRecord<T>(shape: number, values: readonly unknown[]): T {',
  "  return Object.fromEntries(recordShapes[shape].split(' ').map((key, index) => [key, values[index]])) as T;",
  '}',
  'export const supplementaryPoets: Poet[] = ' + stubSource + ';',
  'export async function loadSupplementaryPoet(id: string, signal: AbortSignal): Promise<Poet> {',
  '  if (!supplementaryPoetIds.includes(id)) throw new Error("Unknown supplemental author");',
  '  const uri = (import.meta.env.BASE_URL || "/") + "data/poets/" + id + ".json?v=" + supplementaryCatalogRevision;',
  '  const response = await fetch(uri, { signal, credentials: "same-origin" });',
  '  if (!response.ok) throw new Error("Author data unavailable: " + response.status);',
  '  const value = await response.json() as Poet;',
  '  if (value.id !== id || typeof value.fullBio !== "string" || value.fullBio.length < 200 || !Array.isArray(value.poems)) throw new Error("Invalid author data");',
  '  return value;',
  '}',

  '',
].join('\n');
assertOrWrite('src/data/runtime/supplementaryPoets.generated.ts', ts);
for (const [id, json] of materialized) {
  assertOrWrite('public/data/poets/' + id + '.json', json);
}
// Derive the small runtime registry from the canonical source ordering.
// The duplicated manual index would drift when an author is edited or added.
const registrySource = fs.readFileSync(path.join(root, 'src/data/library/index.ts'), 'utf8');
const registrySourceImports = new Map(
  [...registrySource.matchAll(/^import \{ (\w+) \} from '\.\/(\w+)';$/gm)]
    .map((match) => [match[1], match[2]] as const),
);
const canonicalArrayMatch = registrySource.match(/export const poets: Poet\[\] = \[([\s\S]*?)\];/);
if (!canonicalArrayMatch) throw new Error('Canonical author array could not be parsed');
const canonicalBindings = canonicalArrayMatch[1].split(',').map((value) => value.trim()).filter(Boolean);
if (canonicalBindings.length !== canonicalPoets.length
    || new Set(canonicalBindings).size !== canonicalBindings.length
    || new Set(canonicalPoets.map((poet) => poet.id)).size !== canonicalPoets.length) {
  throw new Error('Canonical author registry bindings are not one-to-one');
}
const selectedIds = new Set<string>(ids);
const imports: string[] = [];
const bindings: string[] = [];
for (let index = 0; index < canonicalBindings.length; index += 1) {
  const variable = canonicalBindings[index];
  const author = canonicalPoets[index];
  const moduleName = registrySourceImports.get(variable);
  if (!moduleName) throw new Error('Missing canonical import for author: ' + variable);
  if (selectedIds.has(author.id)) {
    const supplementIndex = ids.indexOf(author.id as (typeof ids)[number]);
    if (supplementIndex < 0) throw new Error('Unknown supplemental author: ' + author.id);
    bindings.push('supplementaryPoets[' + supplementIndex + ']');
  } else {
    imports.push("import { " + variable + " } from '../library/" + moduleName + "';");
    bindings.push(variable);
  }
}
const runtimeTs = [
  "import type { Poet } from '../../types/poet';",
  '/** Generated from library/index.ts: canonical author order, light data for the web app. */',
  ...imports,
  "import { supplementaryPoets } from './supplementaryPoets.generated';",
  '',
  'export const canonicalPoemCount = ' + canonicalPoets.reduce((count, poet) => count + poet.poems.length, 0) + ';',
  '',
  'export const poets: Poet[] = [',
  ...bindings.map((binding) => '  ' + binding + ','),
  '];',
  '',
].join('\n');
assertOrWrite('src/data/runtime/poetRuntimeIndex.generated.ts', runtimeTs);

console.log('Supplementary poet data ' + (check ? 'verified' : 'materialized') + ': ' + selected.length + ' poets; revision=' + revision);
return stubs;
}
