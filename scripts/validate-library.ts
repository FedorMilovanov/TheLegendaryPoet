/**
 * Data-integrity validator for THE LEGENDARY POET.
 *
 * WHY THIS EXISTS — anti-regression for an editorial project.
 * The site is built from hand-curated `src/data/library/*.ts` modules: poet
 * biographies, canonical poem texts, sourced testimonies, biblical commentary.
 * A regression here is not a crash — it is a *wrong date*, a *garbled line of
 * verse*, a *duplicate id* that breaks routing, or a `biblicalPerspective` that
 * quotes a line the poem no longer contains. Those slip past `tsc` and `vite
 * build` silently. This script catches them before they ship.
 *
 * Run it:   npx tsx scripts/validate-library.ts
 * (No package.json edit is required, per the Arena package rule.)
 *
 * Exit code is non-zero if any ERROR is found; WARNINGs are reported but do
 * not fail the build. Keep this list honest: every rule maps to a real bug we
 * have seen or could realistically introduce.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { poets } from '../src/data/library/index';
import { allMusicTracks, musicTracks } from '../src/data/library/musicTracks';
import { essays } from '../src/data/essays/index';
import { poetConnections } from '../src/data/poetConnections';
import { poetryCollections } from '../src/data/poetryCollections';
import { collectionReleaseIssues, collectionAnchorIssues, readerSourceIssues, runCollectionContractSelfTest } from './lib/validate-poetry-collections.mjs';
import type { Poet } from '../src/types/poet';

type Level = 'ERROR' | 'WARN';
const problems: { level: Level; where: string; msg: string }[] = [];
const YEAR_MIN = 1700;
const YEAR_MAX = new Date().getFullYear() + 1;

const err = (where: string, msg: string) => problems.push({ level: 'ERROR', where, msg });
const warn = (where: string, msg: string) => problems.push({ level: 'WARN', where, msg });

// Text that should never survive into published data.
const PLACEHOLDER = /\b(TODO|FIXME|XXX|lorem\s+ipsum|TBD|<заполнить>|<placeholder>)\b/i;

function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0;
}

/* ---- Poets ------------------------------------------------------------- */

const poetIds = new Set<string>();
const poemIds = new Set<string>();
const poemIdOwners = new Map<string, string>();

poets.forEach((poet: Poet, i) => {
  const where = `poets[${i}] (${poet.id || '?'})`;

  // Required identity fields.
  if (!isNonEmptyString(poet.id)) err(where, 'missing id');
  if (!isNonEmptyString(poet.fullName)) err(where, 'missing fullName');
  if (!isNonEmptyString(poet.name)) err(where, 'missing name');
  if (!isNonEmptyString(poet.shortBio)) err(where, 'missing shortBio');
  if (!isNonEmptyString(poet.fullBio)) err(where, 'missing fullBio');
  if (!Array.isArray(poet.poems) || poet.poems.length === 0) err(where, 'has no poems');
  if (!Array.isArray(poet.famousWorks) || poet.famousWorks.length === 0)
    err(where, 'has no famousWorks');

  // Unique poet id.
  if (poet.id) {
    if (poetIds.has(poet.id)) err(where, `duplicate poet id "${poet.id}"`);
    poetIds.add(poet.id);
  }

  // Chronology.
  if (typeof poet.birthYear !== 'number') err(where, 'birthYear is not a number');
  if (typeof poet.deathYear !== 'number' && poet.deathYear !== undefined)
    err(where, 'deathYear is not a number/undefined');
  if (
    typeof poet.birthYear === 'number' &&
    (poet.birthYear < YEAR_MIN || poet.birthYear > YEAR_MAX)
  )
    err(where, `birthYear ${poet.birthYear} outside ${YEAR_MIN}–${YEAR_MAX}`);
  if (
    typeof poet.deathYear === 'number' &&
    (poet.deathYear < YEAR_MIN || poet.deathYear > YEAR_MAX)
  )
    err(where, `deathYear ${poet.deathYear} outside ${YEAR_MIN}–${YEAR_MAX}`);
  if (
    typeof poet.birthYear === 'number' &&
    typeof poet.deathYear === 'number' &&
    poet.deathYear <= poet.birthYear
  )
    err(where, `deathYear (${poet.deathYear}) <= birthYear (${poet.birthYear})`);

  // Rating range (project convention: 0–10).
  if (typeof poet.rating !== 'number' || poet.rating < 0 || poet.rating > 10)
    err(where, `rating ${poet.rating} outside 0–10`);

  // shortBio is the card/SEO blurb — keep it epigrammatic. Over-long blurbs
  // break the 3-line card clamp and bloat meta description.
  if (isNonEmptyString(poet.shortBio) && poet.shortBio.length > 520)
    warn(where, `shortBio is ${poet.shortBio.length} chars — keep the card blurb under ~480–520`);

  // Placeholder scan on prose.
  [poet.shortBio, poet.fullBio, poet.historicalNote, poet.spiritualSearch, poet.authorCommentary, poet.moralPortrait]
    .filter(isNonEmptyString)
    .forEach((t) => {
      if (PLACEHOLDER.test(t)) err(where, `placeholder text in prose: "${PLACEHOLDER.exec(t)?.[0]}"`);
    });

  // Poems.
  const seenPoemTitles = new Set<string>();
  poet.poems.forEach((poem, j) => {
    const pwhere = `${where}.poems[${j}] (${poem.id || '?'})`;
    if (!isNonEmptyString(poem.id)) err(pwhere, 'missing id');
    if (!isNonEmptyString(poem.title)) err(pwhere, 'missing title');
    if (!isNonEmptyString(poem.sourceUrl)) err(pwhere, 'missing primary textual sourceUrl');
    else if (!/^https?:\/\/[^\s/]+\.[^\s/]+/.test(poem.sourceUrl)) err(pwhere, `malformed primary textual sourceUrl: "${poem.sourceUrl}"`);
    if (Boolean(poem.textualNote) !== Boolean(poem.textualSourceUrl)) warn(pwhere, 'textualNote and textualSourceUrl should be recorded together');
    // Analysis makes a poem a *study* entry, not just a quoted text.
    if (!isNonEmptyString(poem.analysis)) warn(pwhere, `"${poem.title}" has no analysis`);
    // Duplicate title within one poet confuses the reader / PoemQuickNav.
    if (poem.title) {
      if (seenPoemTitles.has(poem.title)) warn(pwhere, `duplicate poem title "${poem.title}" within this poet`);
      seenPoemTitles.add(poem.title);
    }
    if (!isNonEmptyString(poem.text)) {
      err(pwhere, 'empty poem text');
    } else if (poem.text.trim().length < 40) {
      err(pwhere, `poem text suspiciously short (${poem.text.trim().length} chars)`);
    }
    if (typeof poem.rating === 'number' && (poem.rating < 0 || poem.rating > 10))
      err(pwhere, `rating ${poem.rating} outside 0–10`);

    // Epigraphs have distinct attribution and must not leak into the author's
    // canonical verse text, otherwise copy/selection falsely credits the quote.
    if (poem.epigraph) {
      if (!isNonEmptyString(poem.epigraph.text) || !isNonEmptyString(poem.epigraph.attribution)) {
        err(pwhere, 'epigraph must contain separately attributed non-empty text');
      } else if (poem.text.includes(poem.epigraph.text.split('\n')[0])) {
        err(pwhere, 'epigraph quotation is duplicated inside canonical poem text');
      }
    }

    // Explicit poem-to-music references may target published or upcoming public entries.
    // Upcoming cards are linkable, but remain excluded from the playable musicTracks export.
    // Do not derive links from titles: musical "parts" and "versions" have different meanings.
    if (poem.relatedMusicTrackIds) {
      const seenTracks = new Set<string>();
      for (const trackId of poem.relatedMusicTrackIds) {
        if (seenTracks.has(trackId)) err(pwhere, 'duplicate related music track: ' + trackId);
        seenTracks.add(trackId);
        const track = allMusicTracks.find((item) => item.id === trackId);
        if (!track) err(pwhere, 'related music track does not exist: ' + trackId);
        else if (track.availability !== 'published' && track.availability !== 'coming-soon')
          err(pwhere, 'related music track is not publicly linkable: ' + trackId);
        else if (track.poetId !== poet.id) err(pwhere, 'related music track belongs to a different poet: ' + trackId);
      }
    }

    // Canonical-text hygiene: a poem is verse; collapse-only whitespace check.
    if (isNonEmptyString(poem.text) && poem.text.trim() === poem.text.replace(/\s+/g, ' ').trim())
      warn(pwhere, 'poem text has no line breaks — verify it is real verse, not flattened prose');

    // Poem year should plausibly fall within the poet's life (+ small tolerance).
    if (
      typeof poem.year === 'number' &&
      typeof poet.birthYear === 'number' &&
      typeof poet.deathYear === 'number'
    ) {
      if (poem.year < poet.birthYear - 1 || poem.year > poet.deathYear + 1)
        warn(pwhere, `poem year ${poem.year} outside ${poet.fullName}'s lifespan`);
    }

    // Unique poem id across the whole library (used as react key / route param).
    if (poem.id) {
      if (poemIds.has(poem.id)) {
        const owner = poemIdOwners.get(poem.id);
        err(pwhere, `duplicate poem id "${poem.id}" (also in ${owner})`);
      } else {
        poemIds.add(poem.id);
        poemIdOwners.set(poem.id, poet.id || '?');
      }
    }

    // NOTE: a verbatim "comment quotes the poem" cross-check was tried and
    // removed — this project's biblicalPerspective legitimately quotes BOTH the
    // poem AND the scripture it derives from, so an automated "is this quote in
    // the text?" test cries wolf on every real scripture citation. That class
    // of error (e.g. a paraphrased poem line that drifts from the stored text)
    // is covered by the manual checklist in AGENT_ANTI_REGRESSION_PROTOCOL.md.
  });

  // Testimonies must be sourced.
  (poet.testimonies || []).forEach((t, k) => {
    const twhere = `${where}.testimonies[${k}]`;
    if (!isNonEmptyString(t.author)) err(twhere, 'missing author');
    if (!isNonEmptyString(t.role)) err(twhere, 'missing role');
    if (!isNonEmptyString(t.quote)) err(twhere, 'missing quote');
    if (!isNonEmptyString(t.source)) err(twhere, 'missing source');
    if (!t.kind || !['contemporary', 'historian'].includes(t.kind))
      err(twhere, `invalid kind "${t.kind}"`);
    if (!t.sourceUrl) warn(twhere, `testimony "${t.author}" has no sourceUrl`);
    // Structural URL check (a live fetch is blocked by the sandbox proxy, but
    // malformed sourceUrls — spaces, missing host, double slashes in path —
    // are a real regression class and trivially caught here).
    if (t.sourceUrl && !/^https?:\/\/[^\s/]+\.[^\s/]+/.test(t.sourceUrl))
      err(twhere, `malformed sourceUrl: "${t.sourceUrl}"`);
  });
  // Sourcing standard: a serious portrait cites several voices, not one.
  if ((poet.testimonies || []).length < 2)
    warn(where, `only ${(poet.testimonies || []).length} testimony — POET_AUTHORING_GUIDE targets 5–9`);
});

// The manual research ledger must account for every canonical work by stable ID.
// This prevents new library entries from silently bypassing the source ledger.
const REGISTRY_BEGIN = '<!-- BEGIN CANONICAL POEM INVENTORY -->';
const REGISTRY_END = '<!-- END CANONICAL POEM INVENTORY -->';
let registryText = '';
try {
  registryText = readFileSync(resolve(process.cwd(), 'docs/CANONICAL_POEM_REGISTRY.md'), 'utf8');
} catch (error) {
  err('poem-registry', 'cannot read docs/CANONICAL_POEM_REGISTRY.md: ' + String(error));
}
if (registryText) {
  const begin = registryText.indexOf(REGISTRY_BEGIN);
  const end = registryText.indexOf(REGISTRY_END, begin + REGISTRY_BEGIN.length);
  if (begin < 0 || end < 0) {
    err('poem-registry', 'missing or malformed canonical inventory markers');
  } else {
    const inventory = registryText.slice(begin + REGISTRY_BEGIN.length, end);
    const rows = inventory.split(/\r?\n/).filter(line => line.startsWith('|') && line.includes('`'));
    const byId = new Map<string, string>();
    for (const row of rows) {
      const match = row.match(/^\|\s*`([a-z0-9-]+)`\s*\|/);
      if (!match) continue;
      if (byId.has(match[1])) err('poem-registry:' + match[1], 'duplicate stable ID in inventory');
      byId.set(match[1], row);
    }
    for (const poet of poets) {
      for (const poem of poet.poems) {
        const row = byId.get(poem.id);
        const where = 'poem-registry:' + poet.id + '/' + poem.id;
        if (!row) {
          err(where, 'canonical poem ID is missing from W10 inventory');
          continue;
        }
        if (poem.sourceUrl && !row.includes(poem.sourceUrl)) err(where, 'inventory row does not contain the canonical sourceUrl');
        if (poem.textualSourceUrl && !row.includes(poem.textualSourceUrl)) err(where, 'inventory row does not contain textualSourceUrl');
        if (Boolean(poem.textualNote) !== row.includes('note: yes')) err(where, 'inventory textualNote flag differs from canonical record');
        if (Boolean(poem.textualSourceUrl) !== row.includes('material: yes')) err(where, 'inventory textualSourceUrl flag differs from canonical record');
      }
    }
    for (const id of byId.keys()) {
      if (!poemIds.has(id)) err('poem-registry:' + id, 'inventory contains an orphan poem ID');
    }
    if (byId.size !== poemIds.size) err('poem-registry', `inventory has ${byId.size} IDs; canonical library has ${poemIds.size}`);
  }
}

/* ---- Music ------------------------------------------------------------- */

const trackIds = new Set<string>();
musicTracks.forEach((m, i) => {
  const where = `musicTracks[${i}] (${m.id || '?'})`;
  if (!isNonEmptyString(m.id)) err(where, 'missing id');
  if (trackIds.has(m.id)) err(where, `duplicate track id "${m.id}"`);
  if (m.id) trackIds.add(m.id);
  if (!isNonEmptyString(m.title)) err(where, 'missing title');
  if (!m.audioUrl && !m.externalUrl && !m.videoUrl)
    warn(where, 'track has no audioUrl/externalUrl/videoUrl');
});

/* ---- Essays ------------------------------------------------------------ */

const essaySlugs = new Set<string>();
essays.forEach((e, i) => {
  const where = `essays[${i}] (${e.slug || '?'})`;
  if (!isNonEmptyString(e.id)) err(where, 'missing id');
  if (!isNonEmptyString(e.slug)) err(where, 'missing slug');
  if (e.slug && essaySlugs.has(e.slug)) err(where, `duplicate essay slug "${e.slug}"`);
  if (e.slug) essaySlugs.add(e.slug);
  if (!Array.isArray(e.blocks) || e.blocks.length === 0) err(where, 'has no blocks');
  // Every essay should point to a real poet if poetId is set.
  if (e.poetId && !poetIds.has(e.poetId))
    err(where, `poetId "${e.poetId}" does not match any poet`);
  // Sources sanity: a real title, and a real link when a link exists at all.
  //
  // A URL is NOT required. Archival case files and print-only scholarly editions
  // have no public address; demanding one is what previously pushed ten of
  // Part II's documents to point at this repository's own markdown instead.
  // Such a source must instead say in prose where it can be consulted.
  (e.sources || []).forEach((s, k) => {
    const sw = `${where}.sources[${k}]`;
    if (!isNonEmptyString(s.title)) err(sw, 'source missing title');
    if (s.url === undefined) {
      if (!isNonEmptyString(s.note) && !isNonEmptyString(s.institution)) {
        err(sw, 'source without a URL must name where the document can be consulted');
      }
      return;
    }
    if (!isNonEmptyString(s.url) || !/^https:\/\//.test(s.url)) {
      err(sw, `source url must be a public https:// address: "${s.url}"`);
    }
  });
  if (!e.sources || e.sources.length < 5)
    warn(where, `essay has only ${e.sources?.length || 0} sources — deep essays should cite primary sources`);
});

/* ---- Poet connections (Kindred Spirits graph) ------------------------- */

poetConnections.forEach((c, i) => {
  const where = `poetConnections[${i}] (${c.source} → ${c.target})`;
  if (!poetIds.has(c.source)) err(where, `source "${c.source}" is not a poet id — dangling link`);
  if (!poetIds.has(c.target)) err(where, `target "${c.target}" is not a poet id — dangling link`);
  if (c.source === c.target) err(where, 'self-connection');
  if (!isNonEmptyString(c.label) || !isNonEmptyString(c.note))
    err(where, 'missing label or note');
});

/* ---- Literary collections ---------------------------------------------- */

// Check the existing source map against the same canonical objects as the
// reader/library; never compare a generated link only to its own input.
const normalizedFragment = (text: string) => text.normalize('NFC')
  .toLocaleLowerCase('ru-RU').replace(/\u0301/gu, '').replace(/ё/gu, 'е')
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

console.log(`Collection contract fixtures: ${runCollectionContractSelfTest()} passed`);
for (const issue of collectionAnchorIssues(poetryCollections)) {
  err('collection-anchor:' + issue.anchor, issue.owner + ' conflicts with ' + issue.existing);
}
const collectionIds = new Set<string>();
for (const collection of poetryCollections) {
  const where = `collection:${collection.id}`;
  if (!/^[a-z0-9-]+$/.test(collection.id) || collectionIds.has(collection.id))
    err(where, 'invalid or duplicate collection anchor');
  collectionIds.add(collection.id);
  for (const issue of collectionReleaseIssues(collection)) {
    err(issue.entry ? where + '/' + issue.entry : where, issue.message);
  }
  if (!Array.isArray(collection.entries)) continue;
  const entryIds = new Set<string>();
  for (const entry of collection.entries) {
    const location = `${where}/${entry.id}`;
    if (!/^[a-z0-9-]+$/.test(entry.id) || entryIds.has(entry.id))
      err(location, 'invalid or duplicate entry id');
    entryIds.add(entry.id);
    const poet = poets.find(p => p.id === entry.poetId);
    const essay = essays.find(e => e.slug === entry.essaySlug);
    if (!poet || poet.name !== entry.poetName) err(location, 'poet identity mismatch');
    if (!essay || essay.poetId !== entry.poetId) err(location, 'essay identity mismatch');
    if (!Array.isArray(entry.sources)) continue;
    const sourceIds = new Set<string>();
    for (const source of entry.sources) {
      const at = `${location}/${source.id}`;
      if (!/^[a-z0-9-]+$/.test(source.id) || sourceIds.has(source.id))
        err(at, 'invalid or duplicate source id');
      sourceIds.add(source.id);
      for (const message of readerSourceIssues(essay, source)) err(at, message);
      if (!essay?.sources?.some(s => s.id === source.id && s.url === source.url))
        err(at, 'source bibliography mismatch');
      if (source.prose && source.poemId) err(at, 'prose cannot be linked as a poem');
      if (!source.poemId) continue;
      const poem = poet?.poems.find(p => p.id === source.poemId);
      if (!poem) { err(at, 'poem link does not belong to this poet'); continue; }
      if (poem.sourceUrl !== source.url) err(at, 'linked poem edition differs from source map');
      const fragment = normalizedFragment(source.fragment);
      if (!fragment || !(` ${normalizedFragment(poem.text)} `).includes(` ${fragment} `))
        err(at, 'fragment not found in the linked canonical poem');
    }
  }
}

/* ---- Report ------------------------------------------------------------ */

const errors = problems.filter((p) => p.level === 'ERROR');
const warns = problems.filter((p) => p.level === 'WARN');

const tag = (l: Level) => (l === 'ERROR' ? '\x1b[31m✗ ERROR\x1b[0m' : '\x1b[33m! WARN \x1b[0m');
problems.forEach((p) => console.log(`${tag(p.level)}  ${p.where}\n        ${p.msg}`));

console.log(
  `\n${poets.length} poets · ${poemIds.size} poems · ${essays.length} essays · ${musicTracks.length} tracks`,
);
console.log(`${errors.length} error(s), ${warns.length} warning(s)`);

if (errors.length) {
  console.log('\n\x1b[31mLibrary validation FAILED — fix the errors above before shipping.\x1b[0m');
  process.exit(1);
}
console.log('\n\x1b[32mLibrary validation passed.\x1b[0m');
