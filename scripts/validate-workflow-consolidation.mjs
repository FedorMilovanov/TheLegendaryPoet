import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';

const root = process.cwd();
const failures = [];
const expect = (condition, message) => { if (!condition) failures.push(message); };
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), 'utf8');
const exists = (relativePath) => fs.existsSync(path.join(root, relativePath));

const actionPaths = [
  '.github/actions/setup-node-deps/action.yml',
  '.github/actions/install-build-tools/action.yml',
  '.github/actions/install-playwright/action.yml',
  '.github/actions/start-preview/action.yml',
];
for (const actionPath of actionPaths) expect(exists(actionPath), `missing reusable workflow primitive: ${actionPath}`);

const packageJson = JSON.parse(read('package.json'));
expect(packageJson.devDependencies?.['@playwright/test'] === '1.61.1', 'Playwright test runtime must remain exactly locked to 1.61.1');
expect(!exists('.github/workflows/community-scaling-browser.yml'), 'standalone community browser workflow must remain retired after consolidation');

const manual = read('.github/workflows/manual-browser-qa.yml');
const productionBuildStepStart = manual.indexOf('      - name: Build production site');
const productionBuildRunStart = manual.indexOf('        run: |\n', productionBuildStepStart);
const productionBuildRunEnd = manual.indexOf('\n      - name:', productionBuildRunStart);
expect(productionBuildStepStart >= 0 && productionBuildRunStart > productionBuildStepStart && productionBuildRunEnd > productionBuildRunStart,
  'Manual Browser QA production build step must expose its actual shell body');
if (productionBuildStepStart >= 0 && productionBuildRunStart > productionBuildStepStart && productionBuildRunEnd > productionBuildRunStart) {
  const rawRunBody = manual.slice(productionBuildRunStart + '        run: |\n'.length, productionBuildRunEnd);
  const productionBuildCommands = rawRunBody.split('\n').map((line) => line.startsWith('          ') ? line.slice(10) : line).join('\n');
  const probeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tlp-manual-browser-build-failfast-'));
  const fakeBin = path.join(probeRoot, 'bin');
  fs.mkdirSync(fakeBin);
  const callsPath = path.join(probeRoot, 'calls.log');
  const npmStub = path.join(fakeBin, 'npm');
  fs.writeFileSync(npmStub, [
    '#!/bin/sh',
    'printf "%s\\n" "$*" >> "$TLP_NPM_CALLS"',
    'if [ "$*" = "run sitemap" ]; then echo injected sitemap failure >&2; exit 41; fi',
    'exit 0',
    '',
  ].join('\n'), { mode: 0o755 });
  const failFastProbe = spawnSync('bash', ['-c', productionBuildCommands], {
    cwd: probeRoot,
    encoding: 'utf8',
    env: { ...process.env, PATH: `${fakeBin}${path.delimiter}${process.env.PATH}`, TLP_NPM_CALLS: callsPath },
  });
  const invokedCommands = fs.existsSync(callsPath) ? fs.readFileSync(callsPath, 'utf8').trim().split('\n') : [];
  expect(failFastProbe.status === 41, `an injected early sitemap failure must fail the actual production build shell step with status 41 (got ${failFastProbe.status}; stderr=${failFastProbe.stderr})`);
  expect(invokedCommands.length === 1 && invokedCommands[0] === 'run sitemap', `build and output validation must not run after sitemap failure (invoked ${JSON.stringify(invokedCommands)})`);
  fs.rmSync(probeRoot, { recursive: true, force: true });
}
const webkitRunner = read('scripts/run-webkit-process-isolated.mjs');
const playwrightConfig = read('playwright.config.mjs');
const archiveStore = read('src/utils/myArchiveStore.ts');
const poemCard = read('src/components/poet-detail/PoemCard.tsx');
const readerJourneys = read('qa/reader-journeys.spec.mjs');
const ci = read('.github/workflows/ci.yml');
const buildValidator = read('scripts/validate-build-output.ts');
const routeContract = JSON.parse(read('src/routes/route-contract.json'));

for (const primitive of [
  './.github/actions/setup-node-deps',
  './.github/actions/install-build-tools',
  './.github/actions/install-playwright',
  './.github/actions/start-preview',
]) {
  expect(manual.includes(primitive), `Manual Browser QA must use ${primitive}`);
}
expect((manual.match(/\.\/\.github\/actions\/setup-node-deps/g) ?? []).length === 5, 'all five Manual Browser jobs must share exact Node dependency setup');
expect((manual.match(/\.\/\.github\/actions\/install-build-tools/g) ?? []).length === 5, 'all five Manual Browser jobs must share deterministic build tools setup');
expect((manual.match(/\.\/\.github\/actions\/install-playwright/g) ?? []).length === 5, 'all five Manual Browser jobs must share locked Playwright installation');
expect((manual.match(/\.\/\.github\/actions\/start-preview/g) ?? []).length === 5, 'all five Manual Browser jobs must share preview readiness');

for (const forbidden of [
  'actions/setup-node@v4',
  'npm install --no-save',
  '@playwright/test@1.54.1',
  'sudo apt-get update',
  'npx playwright install --with-deps',
  'npm run preview -- --host',
]) {
  expect(!manual.includes(forbidden), `Manual Browser QA reintroduced duplicated primitive: ${forbidden}`);
}

const preservedSuites = [
  'qa/manual-e2e.spec.mjs',
  'qa/focused-interactions.spec.mjs',
  'qa/deep-routes.spec.mjs',
  'qa/floating-chrome.spec.mjs',
  'qa/mobile-platforms.spec.mjs',
  'qa/community-request-topology.spec.mjs',
  'qa/reader-journeys.spec.mjs',
  'qa/reader-interaction-ownership.spec.mjs',
  'qa/reader-sticky-viewport.spec.mjs',
  'qa/yesenin-part-one.spec.mjs',
  'qa/brand-emblem.spec.mjs',
  'qa/brand-reference-comparison.spec.mjs',
  'qa/hover-stability.spec.mjs',
  'qa/essay-lightbox-overlay.spec.mjs',
  'qa/analytics-route.spec.mjs',
  'scripts/run-webkit-process-isolated.mjs',
  'scripts/run-webkit-home-reveal-process-isolated.mjs',
  'scripts/run-home-polish-process-isolated.mjs',
  'scripts/run-home-polish-iphone-critical-process-isolated.mjs',
];
for (const suite of preservedSuites) expect(manual.includes(suite), `Manual Browser QA lost acceptance contour: ${suite}`);
expect(webkitRunner.includes("id: 'community-request-topology'"), 'base iPhone Safari suite must retain community request topology');
expect(webkitRunner.includes("file: 'qa/community-request-topology.spec.mjs'"), 'base iPhone Safari suite must execute the shared community topology file');
expect(webkitRunner.includes("id: 'secondary-data-failure', file: 'qa/secondary-data-failure.spec.mjs'"), 'base iPhone Safari must execute optional-data containment outcomes in a fresh process');
expect(webkitRunner.includes("id: 'reader-journeys'"), 'base iPhone Safari suite must retain reader outcome journeys');
expect(webkitRunner.includes("const animatedLifetime = 'animated modal exit lifetime'") &&
  webkitRunner.includes("id: 'animated-modal-exit-lifetime', file: 'qa/reader-journeys.spec.mjs', grep: animatedLifetime") &&
  webkitRunner.includes("const newReaderFocus = 'new reader focus survives dialog cleanup'") &&
  webkitRunner.includes("id: 'new-reader-focus-cleanup', file: 'qa/reader-journeys.spec.mjs', grep: newReaderFocus") &&
  webkitRunner.includes("id: 'interrupted-touch-exit', file: 'qa/reader-journeys.spec.mjs', grep: touchExit") &&
  webkitRunner.includes("id: 'mini-player-invoker', file: 'qa/reader-journeys.spec.mjs', grep: miniInvoker") &&
  webkitRunner.includes("id: 'reader-journeys', file: 'qa/reader-journeys.spec.mjs', grep: `^(?!.*(?:${animatedLifetime}|${newReaderFocus}|${touchExit}|${miniInvoker}))`"),
  'natural animated lifetime, focus cleanup, interrupted touch, mini invoker and remaining journeys must run as complementary fresh-process Safari groups');
expect(webkitRunner.includes("id: 'route-chrome', file: 'qa/mobile-platforms.spec.mjs', grep: routeChrome") &&
  webkitRunner.includes("id: 'mobile-platforms', file: 'qa/mobile-platforms.spec.mjs', grep: `^(?!.*${routeChrome})`"),
  'route chrome and remaining mobile tests must run in complementary Safari processes');
expect(packageJson.scripts?.['validate:browser-runtime']?.includes('scripts/tests/webkit-base-contours.test.mjs'),
  'Safari group partition and manifest tests must run in CI');
expect(readerJourneys.includes("expect(frames.length, 'exit must have connected frames with a live lease').toBeGreaterThan(2)") &&
  readerJourneys.includes("'no frame may expose focus or unlock a still-painted modal'"),
  'natural exit frame count and ownership assertions must not be weakened');
expect(readerJourneys.includes('NATURAL_ENTRANCE_READY') &&
  readerJourneys.includes('Natural exit entrance never became paint-ready') &&
  readerJourneys.includes('opacity >= 0.99 && runningOpacity.length === 0 ? stable + 1 : 0') &&
  readerJourneys.includes('if (stable >= 3)'),
  'natural exit must establish bounded painted entrance readiness without replacing interrupted-entrance coverage');
expect(webkitRunner.includes("file: 'qa/reader-journeys.spec.mjs'"), 'base iPhone Safari suite must execute the shared reader journey file');
expect(playwrightConfig.includes('reader-journeys'), 'Android and iPhone project matching must include reader journeys');

for (const token of [
  "ArchiveMutationStatus = 'added' | 'removed' | 'unchanged' | 'failed' | 'invalid'",
  "status: 'failed'",
  'favorite: existing',
]) {
  expect(archiveStore.includes(token), `archive mutation contract is missing: ${token}`);
}
expect(poemCard.includes('Не удалось изменить архив'), 'poem favorite UI must report blocked archive storage honestly');
for (const outcome of [
  'saved poem travels through archive search and returns to the exact poem',
  'blocked archive storage reports failure without dishonest success state',
  'citation focus reveals its source and keeps the longform readable',
]) {
  expect(readerJourneys.includes(outcome), `reader outcome suite is missing: ${outcome}`);
}

expect(ci.includes('./.github/actions/setup-node-deps'), 'CI must use the shared Node dependency setup');
expect(ci.includes('./.github/actions/install-build-tools'), 'CI must use the shared deterministic build tools setup');
expect(ci.includes('dist/build-budget-report.json'), 'CI must retain the machine-readable build budget report');
expect(ci.includes('node scripts/validate-hall-web-runtime-proof.mjs'), 'required CI verify must execute Hall web runtime proof contract validation');

const canonicalRequiredValidators = [
  'validate:suno',
  'validate:reader-certification',
  'validate:browser-runtime',
];
for (const validator of canonicalRequiredValidators) {
  expect(packageJson.scripts?.check?.includes(validator), `repository-wide check must retain ${validator}`);
  expect(ci.includes(`npm run ${validator}`), `required verify must execute canonical validator ${validator} before merge`);
  expect((ci.match(new RegExp(`npm run ${validator.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'g')) ?? []).length === 1, `required verify must execute ${validator} exactly once`);
}

for (const token of [
  'ENTRY_BUDGET_BYTES = 665_000',
  'SINGLE_JS_BUDGET_BYTES = 665_000',
  'TOTAL_JS_BUDGET_BYTES = 1_800_000',
  'TOTAL_CSS_BUDGET_BYTES = 300_000',
  'src/routes/route-contract.json',
  'build-budget-report.json',
]) {
  expect(buildValidator.includes(token), `build budget contract is missing: ${token}`);
}

const expectedRouteBudgets = new Map([
  ['src/pages/HomePage.tsx', 32_000],
  ['src/pages/EssayPage.tsx', 58_000],
  ['src/pages/PoetDetailPage.tsx', 52_000],
  ['src/pages/RatingsPage.tsx', 34_000],
]);
for (const [modulePath, budgetBytes] of expectedRouteBudgets) {
  const route = routeContract.routes?.find((candidate) => candidate.module === modulePath);
  expect(Boolean(route), `route contract is missing budget owner: ${modulePath}`);
  expect(route?.budgetBytes === budgetBytes, `route contract budget drifted for ${modulePath}: expected ${budgetBytes}, found ${route?.budgetBytes}`);
}

function collectYamlFiles(relativeDir, predicate = () => true) {
  const absoluteDir = path.join(root, relativeDir);
  const files = [];
  for (const entry of fs.readdirSync(absoluteDir, { withFileTypes: true })) {
    const relativePath = path.posix.join(relativeDir, entry.name);
    if (entry.isDirectory()) files.push(...collectYamlFiles(relativePath, predicate));
    else if (predicate(entry.name)) files.push(relativePath);
  }
  return files;
}

const workflowPaths = collectYamlFiles('.github/workflows', (name) => /\.ya?ml$/i.test(name));
const compositeActionPaths = collectYamlFiles('.github/actions', (name) => /^action\.ya?ml$/i.test(name));
const actionSourcePaths = [...workflowPaths, ...compositeActionPaths].sort();
const externalActionUses = [];
const mutableExternalActionUses = [];
const unsupportedExternalActionUses = [];
const externalUsePattern = /^\s*uses:\s*([^\s#]+)(?:\s+#.*)?$/gm;
const immutableExternalUsePattern = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*@[0-9a-f]{40}$/i;

for (const sourcePath of actionSourcePaths) {
  const source = read(sourcePath);
  for (const match of source.matchAll(externalUsePattern)) {
    const use = match[1];
    if (use.startsWith('./')) continue;
    externalActionUses.push({ sourcePath, use });
    if (!use.includes('@') || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*@/.test(use)) {
      unsupportedExternalActionUses.push({ sourcePath, use });
      continue;
    }
    if (!immutableExternalUsePattern.test(use)) mutableExternalActionUses.push({ sourcePath, use });
  }
}

for (const { sourcePath, use } of unsupportedExternalActionUses) {
  failures.push(`${sourcePath}: unsupported external uses reference must be reviewed and immutable: ${use}`);
}
for (const { sourcePath, use } of mutableExternalActionUses) {
  failures.push(`${sourcePath}: external action must be pinned to a full 40-hex commit SHA: ${use}`);
}
expect(workflowPaths.length === 24, `workflow inventory drifted: expected 24 workflow YAML files, found ${workflowPaths.length}`);
expect(compositeActionPaths.length === 4, `composite action inventory drifted: expected 4 action YAML files, found ${compositeActionPaths.length}`);

const secretScanPath = '.github/workflows/secret-scan.yml';
const secretScan = read(secretScanPath);
expect(secretScan.includes('fetch-depth: 0'), 'secret scanning must fetch the full Git history');
expect(secretScan.includes('persist-credentials: false'), 'secret scanning checkout must not persist its token');
expect(secretScan.includes('GITLEAKS_ENABLE_COMMENTS: "false"'), 'secret scanning must not request PR-comment write permissions');
expect(secretScan.includes('GITLEAKS_ENABLE_UPLOAD_ARTIFACT: "false"'), 'secret scanning must not create an unnecessary SARIF artifact');
expect(secretScan.includes('pull-requests: read'), 'secret scanning must use read-only pull request metadata permission');
expect(exists('.github/dependabot.yml'), 'Dependabot configuration is required');
const dependabot = read('.github/dependabot.yml');
expect(dependabot.includes('package-ecosystem: "npm"'), 'Dependabot must monitor npm dependencies');
expect(dependabot.includes('package-ecosystem: "github-actions"'), 'Dependabot must monitor GitHub Actions');
expect(exists('SECURITY.md'), 'repository security reporting policy is required');
expect(externalActionUses.length > 0, 'external action inventory unexpectedly empty');

const workflowTexts = workflowPaths.map((relativePath) => [path.basename(relativePath), read(relativePath)]);
const inventory = {
  workflows: workflowTexts.length,
  compositeActions: compositeActionPaths.length,
  externalActionUses: externalActionUses.length,
  mutableExternalActionUses: mutableExternalActionUses.length + unsupportedExternalActionUses.length,
  setupNode: workflowTexts.reduce((sum, [, text]) => sum + (text.match(/actions\/setup-node@[^\s#]+/g) ?? []).length, 0),
  npmCi: workflowTexts.reduce((sum, [, text]) => sum + (text.match(/\bnpm ci\b/g) ?? []).length, 0),
  aptInstall: workflowTexts.reduce((sum, [, text]) => sum + (text.match(/apt-get install/g) ?? []).length, 0),
  previewLoops: workflowTexts.reduce((sum, [, text]) => sum + (text.match(/npm run preview -- --host/g) ?? []).length, 0),
  playwrightInstalls: workflowTexts.reduce((sum, [, text]) => sum + (text.match(/npx playwright install/g) ?? []).length, 0),
  localActionUses: workflowTexts.reduce((sum, [, text]) => sum + (text.match(/uses: \.\/\.github\/actions\//g) ?? []).length, 0),
};

// FFmpeg-only setup has one owner; mixed Hall toolchains retain their
// separately governed setup and are not silently migrated by this transaction.
for (const workflow of ['articles-catalog.yml', 'brand-deep-audit.yml', 'brand-qa.yml', 'deploy.yml', 'site-route-integrity-audit.yml', 'yesenin-part-one-browser.yml', 'yesenin-part-one-safe-publication.yml', 'yesenin-part-two-safe-publication.yml', 'yesenin-duncan-safe-publication.yml']) {
  const text = read(`.github/workflows/${workflow}`);
  expect(text.includes('./.github/actions/install-build-tools'), `${workflow}: missing shared build-tool setup`);
  expect(!/apt-get install[^\n]*ffmpeg/.test(text), `${workflow}: duplicated FFmpeg installer`);
}
const buildToolsTests = spawnSync(process.execPath, ['--test', 'scripts/tests/build-tools-setup.test.mjs'], { stdio: 'inherit' });
expect(buildToolsTests.status === 0, 'shared build-tools behavior regressions must pass (including failure paths)');

if (failures.length) {
  console.error('workflow consolidation contract: FAILED');
  for (const failure of failures) console.error(`- ${failure}`);
  console.error(`inventory=${JSON.stringify(inventory)}`);
  process.exit(1);
}

console.log(`workflow consolidation contract: OK ${JSON.stringify(inventory)}; canonical Suno/reader/browser validators are merge-blocking; external GitHub Actions are immutable-SHA pinned`);
