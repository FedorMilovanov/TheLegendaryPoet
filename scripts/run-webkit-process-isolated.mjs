import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const common = [
  '--config=playwright.config.mjs',
  '--project=iphone-safari',
  '--workers=1',
  // Keep the original failing attempt even when its retry passes.
  '--trace=retain-on-first-failure',
  '--reporter=line,./scripts/qa-github-failure-reporter.mjs',
];

const hoverRoutes = ['home', 'articles', 'essay', 'poets', 'music', 'archive', 'ratings'];

const artifactDir = path.resolve('qa-artifacts');
const contourManifestPath = path.join(artifactDir, 'webkit-base-contours.jsonl');
fs.mkdirSync(artifactDir, { recursive: true });
fs.writeFileSync(contourManifestPath, '');

const recordContour = (record) => {
  fs.appendFileSync(contourManifestPath, `${JSON.stringify(record)}\n`, 'utf8');
};

const animatedLifetime = 'animated modal exit lifetime';
const newReaderFocus = 'new reader focus survives dialog cleanup';
const suites = [
  { id: 'animated-modal-exit-lifetime', file: 'qa/reader-journeys.spec.mjs', grep: animatedLifetime },
  { id: 'new-reader-focus-cleanup', file: 'qa/reader-journeys.spec.mjs', grep: newReaderFocus },
  { id: 'reader-journeys', file: 'qa/reader-journeys.spec.mjs', grep: `^(?!.*(?:${animatedLifetime}|${newReaderFocus}))` },
  { id: 'memory-places', file: 'qa/memory-places.spec.mjs' },
  { id: 'mobile-platforms', file: 'qa/mobile-platforms.spec.mjs' },
  { id: 'poets-status', file: 'qa/poets-status.spec.mjs' },
  { id: 'poem-source-coverage-w83', file: 'qa/poem-source-coverage-w83.spec.mjs' },
  { id: 'poetry-first-editions-w84', file: 'qa/poetry-first-editions-w84.spec.mjs' },
  { id: 'poetry-first-edition-w85', file: 'qa/poetry-first-edition-w85.spec.mjs' },
  { id: 'poetry-stub-budget-w86', file: 'qa/poetry-stub-budget-w86.spec.mjs' },
  { id: 'poet-hash-layout-w88', file: 'qa/poet-hash-layout-w88.spec.mjs' },
  { id: 'ak-tolstoy-fulltexts', file: 'qa/ak-tolstoy-fulltexts.spec.mjs' },
  { id: 'mandelstam-fulltext-rights', file: 'qa/mandelstam-fulltext-rights.spec.mjs' },
  { id: 'simonov-excerpts-rights', file: 'qa/simonov-excerpts-rights.spec.mjs' },
  { id: 'rating-urlstate', file: 'qa/rating-urlstate.spec.mjs' },
  { id: 'audio-completion', file: 'qa/audio-completion.spec.mjs' },
  { id: 'community-request-topology', file: 'qa/community-request-topology.spec.mjs' },
  { id: 'secondary-data-failure', file: 'qa/secondary-data-failure.spec.mjs' },

  { id: 'fragment-navigation', file: 'qa/fragment-navigation.spec.mjs' },
  { id: 'premium-reader-certification', file: 'qa/premium-reader-certification.spec.mjs' },
  { id: 'yesenin-part-one', file: 'qa/yesenin-part-one.spec.mjs' },
  { id: 'brand-reference-raster', file: 'qa/brand-emblem.spec.mjs' },
  { id: 'brand-reference-comparison', file: 'qa/brand-reference-comparison.spec.mjs' },
  ...hoverRoutes.map((route) => ({
    id: `hover-${route}`,
    file: 'qa/hover-stability.spec.mjs',
    grep: `${route} interactive artwork uses the universal stable-hover contract`,
  })),
];

// Each contour has its own process and artifact directory. A test failure
// remains fatal to certification but must not erase later independent evidence.
const failedSuites = [];
for (const [index, suite] of suites.entries()) {
  const args = ['playwright', 'test', suite.file, ...common, `--output=qa-artifacts/webkit-test-results/${suite.id}`];
  if (suite.grep) args.push('--grep', suite.grep);

  console.log(`\n[webkit-base-process ${index + 1}/${suites.length}] ${suite.id}`);
  const startedAt = new Date();
  const startedAtMs = Date.now();
  const identity = {
    tested_sha: process.env.TESTED_SHA || process.env.GITHUB_SHA || 'unknown',
    contour_id: suite.id,
    contour_index: index + 1,
    contour_count: suites.length,
    process_id: process.pid,
  };
  recordContour({ ...identity, phase: 'START', started_at: startedAt.toISOString() });
  const result = spawnSync(npx, args, {
    stdio: 'inherit',
    env: {
      ...process.env,
      TLP_WEBKIT_PROCESS_ID: suite.id,
    },
  });
  const completedAt = new Date();
  const elapsedMs = Date.now() - startedAtMs;
  const terminal = {
    ...identity,
    completed_at: completedAt.toISOString(),
    elapsed_ms: elapsedMs,
    exit_status: result.status,
    signal: result.signal,
  };

  if (result.error) {
    recordContour({ ...terminal, phase: 'ERROR', error: result.error.message });
    throw result.error;
  }
  if (result.signal) {
    recordContour({ ...terminal, phase: 'SIGNAL' });
    console.error(`[webkit-base-process] ${suite.id} terminated by ${result.signal}`);
    process.exit(1);
  }
  if (result.status !== 0) {
    recordContour({ ...terminal, phase: 'FAIL' });
    console.error(`[webkit-base-process] ${suite.id} failed with status ${result.status}`);
    failedSuites.push({ id: suite.id, status: result.status ?? 1 });
  } else {
    recordContour({ ...terminal, phase: 'PASS' });
  }
}

if (failedSuites.length) {
  console.error(`[webkit-base-process] ${failedSuites.length}/${suites.length} contours failed: ${failedSuites.map(({ id, status }) => `${id} (${status})`).join(', ')}`);
  process.exit(failedSuites[0].status);
}
console.log(`\n[webkit-base-process] ${suites.length} fresh-process base Safari contours passed`);
