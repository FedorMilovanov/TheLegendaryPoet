import assert from 'node:assert/strict';
import test from 'node:test';
import { computeIndexNowDelta, assertLiveDiscoverySnapshot, resolveNotificationCheckpoint } from '../indexnow-delta.mjs';

const site = 'https://thelegendarypoet.ru';
const record = (url, f = 'a') => ({ url, state: 'ready', fingerprint: f.repeat(64) });
const manifest = (...canonicalUrls) => ({ schemaVersion: 1, site, canonicalUrls });
const good = manifest(record(site + '/'), record(site + '/poets/alexander-pushkin/'));
const bad = [
  ['fragment', site + '/poets/#poem'],
  ['query', site + '/poets/?utm_source=x'],
  ['nonterminal', site + '/poets'],
  ['credentials', 'https://x:y@thelegendarypoet.ru/poets/'],
  ['dot alias', site + '/x/../poets/'],
  ['empty query', site + '/poets/?'],
  ['empty fragment', site + '/poets/#'],
  ['default port', 'https://thelegendarypoet.ru:443/'],
  ['uppercase host', 'https://THELEGENDARYPOET.RU/'],
  ['double slash', site + '/poets//'],
  ['encoded slash', site + '/poets%2F/'],
];
for (const [label, url] of bad) {
  test(`reject noncanonical ${label} in current and prior manifests`, () => {
    assert.throws(() => computeIndexNowDelta(manifest(record(url)), good), /noncanonical current URL/);
    assert.throws(() => computeIndexNowDelta(good, manifest(record(url))), /noncanonical previous URL/);
  });
}

test('valid inventory: unchanged, changed, added, deleted, explicit force', () => {
  assert.deepEqual(computeIndexNowDelta(good, structuredClone(good)).urls, []);
  const root = site + '/';
  const poet = site + '/poets/alexander-pushkin/';
  const essay = site + '/essays/new/';
  const delta = computeIndexNowDelta(manifest(record(root, 'b'), record(essay)), good);
  assert.deepEqual(delta.changed, [root]);
  assert.deepEqual(delta.added, [essay]);
  assert.deepEqual(delta.deleted, [poet]);
  assert.equal(computeIndexNowDelta(good, manifest(record(site + '/bad/#x')), { forceFull: true }).mode, 'forced-full');
});

test('foreign origin, duplicate, HTTP rejected', () => {
  assert.throws(() => computeIndexNowDelta(manifest(record('https://example.org/'))), /outside manifest site/);
  assert.throws(() => computeIndexNowDelta(manifest(record(site + '/'), record(site + '/'))), /duplicate/);
  assert.throws(() => computeIndexNowDelta({ ...manifest(record('http://thelegendarypoet.ru/')), site: 'http://thelegendarypoet.ru' }), /noncanonical/);
});

const response = (body, status = 200) => async () => ({ ok: status === 200, status, json: async () => body });
test('live snapshot rejects stale, missing and malformed data before notification', async () => {
  await assertLiveDiscoverySnapshot(good, site, { fetchImpl: response(structuredClone(good)) });
  await assert.rejects(assertLiveDiscoverySnapshot(good, site, { fetchImpl: response(manifest(record(site + '/', 'b'))) }), /does not match/);
  await assert.rejects(assertLiveDiscoverySnapshot(good, site, { fetchImpl: response({}, 404) }), /HTTP 404/);
  await assert.rejects(assertLiveDiscoverySnapshot(good, site, { fetchImpl: response(manifest(record(site + '/poets/#x'))) }), /noncanonical live URL/);
});

const seed = { runNumber: 10, runId: 10, sourceSha: 'a', blobSha: 'b' };
const run = (n, conclusion = 'success') => ({ id: n, run_number: n, run_attempt: 1, event: 'workflow_run', head_branch: 'main', head_sha: 'a', conclusion });
const checkpoint = (runs, jobs = {}, artifacts = {}) => resolveNotificationCheckpoint({
  currentRunNumber: 12, seed, listRuns: async () => runs,
  listJobs: async r => jobs[r.id] ?? [], listArtifacts: async r => artifacts[r.id] ?? [],
});
test('checkpoint seed, skipped job and successful artifact', async () => {
  assert.equal((await checkpoint([run(10)])).kind, 'seed');
  assert.equal((await checkpoint([run(11), run(10)], {11: [{name:'submit', conclusion:'skipped'}]})).kind, 'seed');
  assert.equal((await checkpoint([run(11), run(10)], {11: [{name:'submit', conclusion:'success'}]}, {11: [{name:'indexnow-discovery-1', id:101, expired:false}]})).artifactId, 101);
});
test('checkpoint expired, missing, duplicate and newer successful run fail closed', async () => {
  const jobs = {11: [{name:'submit', conclusion:'success'}]};
  const a = {name:'indexnow-discovery-1', id:101, expired:false};
  for (const artifacts of [[], [{...a, expired:true}], [a, {...a, id:102}]]) {
    await assert.rejects(checkpoint([run(11), run(10)], jobs, {11: artifacts}), /checkpoint unavailable/);
  }
  await assert.rejects(checkpoint([run(13), run(10)]), /newer notification run/);
});
