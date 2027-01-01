import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { suites } from '../run-webkit-process-isolated.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));

test('every selected reader and mobile iPhone test belongs to exactly one process', () => {
  const files = ['qa/reader-journeys.spec.mjs', 'qa/mobile-platforms.spec.mjs'];
  const list = spawnSync(process.execPath, [
    'node_modules/@playwright/test/cli.js', 'test', ...files,
    '--project=iphone-safari', '--list', '--reporter=json',
  ], { cwd: root, encoding: 'utf8', timeout: 30_000, maxBuffer: 8 * 1024 * 1024 });
  assert.equal(list.status, 0, String(list.error || list.stderr || list.stdout));
  const report = JSON.parse(list.stdout);
  assert.deepEqual(report.errors, []);
  const owners = new Map();
  function visit(block, parents) {
    const titles = [...parents, block.title];
    for (const spec of block.specs) {
      const file = 'qa/' + spec.file.replaceAll('\\', '/');
      const name = ['iphone-safari', ...titles, spec.title].join(' ');
      const matches = suites.filter(s => s.file === file && new RegExp(s.grep ?? '', 'i').test(name));
      assert.equal(matches.length, 1, name);
      const id = matches[0].id;
      owners.set(id, (owners.get(id) ?? 0) + 1);
    }
    for (const child of block.suites ?? []) visit(child, titles);
  }
  for (const block of report.suites) visit(block, []);
  for (const [id, count] of Object.entries({
    'animated-modal-exit-lifetime': 4, 'new-reader-focus-cleanup': 1,
    'interrupted-touch-exit': 2, 'mini-player-invoker': 1, 'route-chrome': 1,
  })) assert.equal(owners.get(id), count, id);
  assert.ok(owners.get('reader-journeys') >= 20);
  assert.ok(owners.get('mobile-platforms') >= 12);
});

test('manifest validator checks identities in execution order and never destroys evidence', t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tlp-webkit-proof-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const file = path.join(tmp, 'qa-artifacts', 'webkit-base-contours.jsonl');
  fs.mkdirSync(path.dirname(file));
  const sha = 'a'.repeat(40);
  const rows = suites.flatMap(({ id }, index) => {
    const identity = { tested_sha: sha, contour_id: id, contour_index: index + 1,
      contour_count: suites.length, process_id: 123 };
    const time = '2026-12-31T12:00:00Z';
    return [{ ...identity, phase: 'START', started_at: time },
      { ...identity, phase: 'PASS', completed_at: time, elapsed_ms: 0, exit_status: 0, signal: null }];
  });
  const check = (entries, failure) => {
    const original = entries.map(row => JSON.stringify(row)).join('\n') + '\n';
    fs.writeFileSync(file, original);
    const result = spawnSync(process.execPath, [path.join(root, 'scripts/validate-webkit-contour-manifest.mjs')], {
      cwd: tmp, env: { ...process.env, TESTED_SHA: sha }, encoding: 'utf8', timeout: 10_000,
    });
    assert.equal(fs.readFileSync(file, 'utf8'), original);
    if (!failure) return assert.equal(result.status, 0, result.stderr);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, failure);
  };
  check(rows);
  check(rows.slice(2), /Expected .* pairs/);
  check(rows.map(r => r.contour_id === 'route-chrome' ? { ...r, contour_id: 'invented' } : r), /must be route-chrome/);
  check(rows.map((r, i) => i === 1 ? { ...r, tested_sha: 'b'.repeat(40) } : r), /SHA does not match/);
  check(rows.map((r, i) => i === 1 ? { ...r, phase: 'FAIL' } : r), /START\/PASS/);
});
