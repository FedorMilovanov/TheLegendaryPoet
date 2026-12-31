// Behavioral regression for canonical community target authority: every
// PoemCard-rendered poem must be a valid Worker target, not just the truncated
// app-shell author projection.
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { getAllEssays } from '../src/data/essays/index';
import { poets as canonicalPoets } from '../src/data/library/index';
import { musicTracks, poets as appShellPoets } from '../src/data/poets';
import { canonicalPoemCount } from '../src/data/runtime/poetRuntimeIndex.generated';

execFileSync(process.execPath, ['--import', 'tsx', 'scripts/gen-community-targets.ts'], { stdio: 'pipe' });
const manifest = JSON.parse(readFileSync('public/community-targets.json', 'utf8')) as {
  version: number;
  targets: Record<string, string[]>;
};

const canonicalPoemIds = canonicalPoets.flatMap((poet) => poet.poems.map((poem) => poem.id));
const appShellPoemIds = appShellPoets.flatMap((poet) => poet.poems.map((poem) => poem.id));
const expected = {
  poet: canonicalPoets.map((poet) => poet.id),
  poem: canonicalPoemIds,
  track: musicTracks.map((track) => track.id),
  article: getAllEssays().map((essay) => essay.id),
};

assert.equal(manifest.version, 1, 'community target manifest schema must be version 1');
assert.deepEqual(Object.keys(manifest.targets).sort(), Object.keys(expected).sort(), 'manifest target kinds must match the canonical catalog');
for (const kind of Object.keys(expected) as Array<keyof typeof expected>) {
  const actual = manifest.targets[kind];
  assert.equal(new Set(actual).size, actual.length, `manifest ${kind} targets must not contain duplicates`);
  assert.deepEqual([...actual].sort(), [...expected[kind]].sort(), `manifest ${kind} targets must equal the canonical catalog`);
}
assert.equal(canonicalPoemIds.length, canonicalPoemCount, 'canonical poem corpus must agree with its generated count');
assert.equal(manifest.targets.poem.length, canonicalPoemCount, 'every canonical poem must be a community target');
assert.ok(canonicalPoemIds.length > appShellPoemIds.length, 'canonical corpus must be larger than the lightweight app-shell projection');

console.log(`Community target authority: ${Object.values(manifest.targets).reduce((sum, ids) => sum + ids.length, 0)} targets, ${manifest.targets.poem.length}/${canonicalPoemCount} canonical poems verified.`);
