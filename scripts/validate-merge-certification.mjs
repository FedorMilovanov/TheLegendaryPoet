import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import * as ts from 'typescript';
import { execFileSync } from 'node:child_process';
import { classifyChangedFiles, globToRegExp } from './classify-merge-certification.mjs';
import { laneTimeoutFailures } from './merge-certification-timeouts.mjs';
import { readCertificationIdentity, latestMatchingRun, assertRequiredJobs } from './workflow-certification-evidence.mjs';

const root = process.cwd();
const failures = [];
const expect = (condition, message) => { if (!condition) failures.push(message); };
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), 'utf8').replace(/\r\n?/g, '\n');
const contract = JSON.parse(read('docs/merge-certification.json'));

const SCRIPT_SOURCE_EXTENSIONS = new Set(['.mjs', '.cjs', '.js', '.ts', '.tsx', '.jsx', '.mts', '.cts']);
const RELATIVE_IMPORT_EXTENSIONS = [...SCRIPT_SOURCE_EXTENSIONS, '.d.ts', '.json', '.css'];
const isScriptSource = (file) => SCRIPT_SOURCE_EXTENSIONS.has(path.posix.extname(file));
function regularFileExists(baseDirectory, file) {
  try {
    return fs.statSync(path.join(baseDirectory, file), { throwIfNoEntry: false })?.isFile() === true;
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return false;
    throw error;
  }
}
const repositoryPathExists = (file) => regularFileExists(root, file);

function staticRelativeImportSpecifiers(file, source) {
  const extension = path.posix.extname(file);
  const scriptKind = extension === '.tsx' ? ts.ScriptKind.TSX
    : extension === '.jsx' ? ts.ScriptKind.JSX
    : ['.mjs', '.cjs', '.js'].includes(extension) ? ts.ScriptKind.JS
    : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, scriptKind);
  const specifiers = new Set();
  const visit = (node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
        node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) {
      specifiers.add(node.moduleSpecifier.text);
    }
    if (ts.isCallExpression(node) && node.arguments.length === 1 && ts.isStringLiteralLike(node.arguments[0])) {
      const callee = node.expression;
      if (callee.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(callee) && callee.text === 'require')) {
        specifiers.add(node.arguments[0].text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return [...specifiers].filter((specifier) => specifier.startsWith('./') || specifier.startsWith('../'));
}

function resolveRelativeImport(importer, specifier, exists) {
  const cleanSpecifier = specifier.split(/[?#]/, 1)[0];
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(importer), cleanSpecifier));
  if (base === '..' || base.startsWith('../') || path.posix.isAbsolute(base)) return null;
  const rawExtension = path.posix.extname(base);
  // Dotted basenames such as essaySearchIndex.generated are still extensionless
  // module specifiers. Only treat a suffix as an extension when it is a known
  // source/asset extension; otherwise try the normal TypeScript/Node candidates.
  const extension = [...SCRIPT_SOURCE_EXTENSIONS, ...RELATIVE_IMPORT_EXTENSIONS].includes(rawExtension)
    ? rawExtension
    : '';
  const importerExtension = path.posix.extname(importer);
  const typeScriptImporter = ['.ts', '.tsx', '.mts', '.cts'].includes(importerExtension);
  const substitutions = typeScriptImporter ? {
    '.js': ['.js', '.ts', '.tsx', '.d.ts'],
    '.jsx': ['.jsx', '.tsx'],
    '.mjs': ['.mjs', '.mts'],
    '.cjs': ['.cjs', '.cts'],
  } : {};
  const candidates = extension
    ? (substitutions[extension] ?? [extension]).map((candidateExtension) =>
        base.slice(0, -extension.length) + candidateExtension)
    : [
        base,
        ...RELATIVE_IMPORT_EXTENSIONS.map((candidateExtension) => base + candidateExtension),
        ...RELATIVE_IMPORT_EXTENSIONS.map((candidateExtension) => path.posix.join(base, 'index' + candidateExtension)),
      ];
  return candidates.find(exists) ?? null;
}

function collectRelativeScriptImports(entries, readSource, exists) {
  const files = new Set();
  const unresolved = [];
  const visit = (file) => {
    if (files.has(file)) return;
    files.add(file);
    // src/** already has an explicit broad owner; do not expand the entire app graph.
    if (!isScriptSource(file) || file.startsWith('src/')) return;
    const source = readSource(file);
    for (const specifier of staticRelativeImportSpecifiers(file, source)) {
      const resolved = resolveRelativeImport(file, specifier, exists);
      if (!resolved) {
        unresolved.push({ file, specifier });
        continue;
      }
      visit(resolved);
    }
  };
  for (const entry of entries) if (isScriptSource(entry)) visit(entry);
  return { files, unresolved };
}

function addRelativeImports(inputs, owner) {
  const graph = collectRelativeScriptImports([...inputs], read, repositoryPathExists);
  for (const { file, specifier } of graph.unresolved) {
    expect(false, owner + ' relative import could not be resolved: ' + file + ' -> ' + specifier);
  }
  for (const file of graph.files) inputs.add(file);
}

expect(contract.version === 1, 'merge-certification contract version must remain 1');

function pullRequestPaths(workflowText) {
  const lines = workflowText.split(/\r?\n/);
  let inPullRequest = false;
  let inPaths = false;
  const found = [];
  for (const line of lines) {
    if (/^  pull_request:\s*$/.test(line)) {
      inPullRequest = true;
      inPaths = false;
      continue;
    }
    if (inPullRequest && /^  [a-zA-Z_][\w-]*:\s*$/.test(line)) break;
    if (inPullRequest && /^    paths:\s*$/.test(line)) {
      inPaths = true;
      continue;
    }
    if (inPaths) {
      const match = /^      - ['"](.+)['"]\s*$/.exec(line);
      if (match) {
        found.push(match[1]);
        continue;
      }
      if (line.trim() && !/^\s{6,}-/.test(line)) break;
    }
  }
  return found;
}

const mergeCertificationWorkflow = read('.github/workflows/merge-certification.yml');

const laneSpecs = [
  {
    id: 'hall-pushkin-offline-exhibit',
    workflowFile: '.github/workflows/hall-pushkin-offline-exhibit.yml',
    requiredPaths: [
      '.github/workflows/hall-pushkin-offline-exhibit.yml',
      'scripts/hall-pushkin/**',
      'package.json',
      'package-lock.json',
      '.github/actions/setup-node-deps/**',
    ],
  },
  {
    id: 'hall-pushkin-visual-remediation',
    workflowFile: '.github/workflows/hall-pushkin-visual-remediation.yml',
    requiredPaths: [
      '.github/workflows/hall-pushkin-visual-remediation.yml',
      'docs/hall-v3/pushkin-visual-remediation.json',
      'scripts/hall-lookdev/**',
      'scripts/hall-pushkin/**',
    ],
  },
  {
    id: 'site-browser-release',
    workflowFile: '.github/workflows/manual-browser-qa.yml',
    unrestrictedPullRequestTrigger: true,
    requiredPaths: ['.github/workflows/manual-browser-qa.yml', 'qa/**', 'src/**',
      'public/discovery-manifest.json', 'playwright.config.mjs',
      'scripts/lib/png-rgba.mjs',
      'scripts/lib/process-group-runner.mjs',
      'scripts/lib/webkit-native-window-analysis.mjs',
      'scripts/tests/png-rgba.test.mjs',
      'scripts/qa-github-failure-reporter.mjs',
      'scripts/tests/qa-github-failure-reporter.test.mjs',
      'scripts/tests/process-group-runner.test.mjs',
      'scripts/tests/webkit-native-window-analysis.test.mjs',
      'scripts/tests/webkit-base-contours.test.mjs',
    ],
  },
  {
    id: 'brand-painted-contrast',
    workflowFile: '.github/workflows/brand-deep-audit.yml',
    unrestrictedPullRequestTrigger: true,
    requiredPaths: ['.github/workflows/brand-deep-audit.yml', 'qa/painted-contrast*.mjs', 'src/**', 'public/sitemap.xml',
      'scripts/lib/png-rgba.mjs',
      'scripts/lib/process-group-runner.mjs',
      'scripts/lib/webkit-native-window-analysis.mjs',
      'scripts/tests/png-rgba.test.mjs',
      'scripts/qa-github-failure-reporter.mjs',
      'scripts/tests/qa-github-failure-reporter.test.mjs',
      'scripts/tests/process-group-runner.test.mjs',
      'scripts/tests/webkit-native-window-analysis.test.mjs',
      'scripts/tests/webkit-base-contours.test.mjs',
    ],
  },
  {
    id: 'hall-web-runtime-proof',
    workflowFile: '.github/workflows/hall-web-runtime-proof.yml',
    requiredPaths: [
      '.github/workflows/hall-web-runtime-proof.yml',
      'docs/hall-v3/web-runtime-proof.json',
      'qa/hall-web-runtime/**',
      'qa/hall-web-runtime.spec.mjs',
      'scripts/hall-web-runtime/**',
      'scripts/validate-hall-web-runtime-proof.mjs',
      'package.json',
      'package-lock.json',
      '.github/actions/setup-node-deps/action.yml',
      '.github/actions/install-playwright/action.yml',
    ],
  },
];

for (const spec of laneSpecs) {
  const lane = contract.lanes?.[spec.id];
  expect(Boolean(lane), `${spec.id} conditional lane is missing`);
  expect(lane?.workflowFile === spec.workflowFile, `${spec.id} workflow file drifted`);
  expect(lane?.event === 'pull_request', `${spec.id} must observe pull_request evidence`);
  // Timeout margin is derived from one ordered contract, not hand-tuned per lane.
  for (const failure of laneTimeoutFailures(lane, read(spec.workflowFile), mergeCertificationWorkflow)) {
    expect(false, failure);
  }
  expect(lane?.pollIntervalSeconds >= 10 && lane?.pollIntervalSeconds <= 60, `${spec.id} poll interval must remain bounded`);

  const paths = lane?.paths ?? [];
  expect(paths.length > 0, `${spec.id} path contract is empty`);
  expect(new Set(paths).size === paths.length, `${spec.id} path contract contains duplicates`);
  const workflowPaths = pullRequestPaths(read(spec.workflowFile));
  if (spec.unrestrictedPullRequestTrigger) {
    // The canonical brand workflow already runs on every PR. Its required
    // merge-certification waiter is scoped to affected owners, not a second run.
    expect(workflowPaths.length === 0, `${spec.id} must not restrict the canonical brand-audit PR trigger`);
    expect(read(spec.workflowFile).includes('  pull_request:\n    branches: [main]'), `${spec.id} must run for every main-targeted PR`);
  } else {
    expect(workflowPaths.length > 0, `${spec.id} pull_request path filter could not be parsed`);
    expect(JSON.stringify(workflowPaths) === JSON.stringify(paths), `${spec.id} pull_request paths drifted from docs/merge-certification.json; update the SSOT and workflow together`);
  }

  for (const requiredPath of spec.requiredPaths) {
    expect(paths.includes(requiredPath), `${spec.id} mapping lost required path: ${requiredPath}`);
  }
  for (const pattern of paths) {
    const representative = pattern.endsWith('/**') ? `${pattern.slice(0, -3)}/representative.file` : pattern;
    expect(globToRegExp(pattern).test(representative), `glob classifier cannot match ${spec.id} pattern: ${pattern}`);
  }
}

// Exercise the actual CLI and Git output, not just already-decoded path arrays.
// A temporary repository makes the rename and quoting cases independent of this checkout.
const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'tlp-cert-'));
try {
  const git = (...args) => execFileSync('git', args, { cwd: fixture, encoding: 'utf8' }).trim();
  git('init', '-q', '--object-format=sha1');
  git('config', 'user.name', 'Merge certification regression');
  git('config', 'user.email', 'qa@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'core.autocrlf', 'false');
  git('config', 'core.quotePath', 'true');
  git('config', 'diff.renames', 'true');
  fs.mkdirSync(path.join(fixture, 'src'));
  fs.mkdirSync(path.join(fixture, 'docs'));
  const scriptDir = path.join(fixture, 'script with space');
  fs.mkdirSync(scriptDir);
  const cli = path.join(scriptDir, 'classify-merge-certification.mjs');
  fs.copyFileSync(path.join(root, 'scripts/classify-merge-certification.mjs'), cli);
  fs.copyFileSync(path.join(root, 'docs/merge-certification.json'), path.join(fixture, 'docs/merge-certification.json'));
  const write = (name, value) => fs.writeFileSync(path.join(fixture, name), value);
  const commit = (message) => {
    git('add', '-f', '-A', '--', 'src', 'docs');
    git('commit', '-qm', message);
    return git('rev-parse', 'HEAD');
  };
  const run = (base, head) => {
    const reportFile = path.join(fixture, 'merge-certification-scope.json');
    const outputFile = path.join(fixture, 'github-output.txt');
    const summaryFile = path.join(fixture, 'github-summary.md');
    for (const file of [reportFile, outputFile, summaryFile]) fs.rmSync(file, { force: true });
    const stdout = execFileSync(process.execPath, [cli, '--base', base, '--head', head], {
      cwd: fixture, encoding: 'utf8',
      env: { ...process.env, GITHUB_OUTPUT: outputFile, GITHUB_STEP_SUMMARY: summaryFile },
    });
    const report = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
    expect(JSON.stringify(JSON.parse(stdout)) === JSON.stringify(report), 'CLI stdout and persisted scope must agree');
    expect(report.baseSha === base && report.headSha === head, 'CLI scope must preserve exact base/head identity');
    return { report, output: fs.readFileSync(outputFile, 'utf8'), summary: fs.readFileSync(summaryFile, 'utf8') };
  };
  const requireSite = (result, reason) => {
    expect(result.report.lanes['brand-painted-contrast']?.required === true, reason + ': painted contrast must be required');
    expect(result.report.lanes['site-browser-release']?.required === true, reason + ': browser QA must be required');
    expect(result.output.includes('brand_contrast_required=true\n') && result.output.includes('browser_qa_required=true\n'), reason + ': workflow outputs must require both lanes');
  };
  write('src/entry.ts', 'export const entry = 1;\n');
  write('src/keep.ts', 'export const keep = 1;\n');
  const base = commit('baseline');
  git('mv', 'src/entry.ts', 'docs/entry.ts');
  const renamed = commit('move runtime owner outside source');
  for (const setting of ['true', 'false']) {
    git('config', 'diff.renames', setting);
    const result = run(base, renamed);
    expect(JSON.stringify(result.report.changedFiles) === JSON.stringify(['docs/entry.ts', 'src/entry.ts']), 'rename must retain both endpoints with diff.renames=' + setting);
    requireSite(result, 'source rename with diff.renames=' + setting);
  }
  write('docs/notes.md', 'documentation only\n');
  const docsOnly = commit('documentation control');
  const docsResult = run(renamed, docsOnly);
  expect(JSON.stringify(docsResult.report.changedFiles) === JSON.stringify(['docs/notes.md']), 'docs-only path must remain exact');
  expect(Object.values(docsResult.report.lanes).every((lane) => !lane.required), 'docs-only negative control must not require conditional lanes');
  expect(docsResult.output.includes('brand_contrast_required=false\n') && docsResult.output.includes('browser_qa_required=false\n'), 'docs-only outputs must not require browser or brand');
  const specialPaths = ['src/тест.ts'];
  if (process.platform !== 'win32') specialPaths.push('src/line\nbreak.ts', 'src/trailing.ts ', 'src/literal\\\\pair.ts', 'src/a|b.ts');
  for (const name of specialPaths) write(name, 'fixture\n');
  const special = commit('literal filenames');
  const specialResult = run(docsOnly, special);
  expect(JSON.stringify(specialResult.report.changedFiles) === JSON.stringify([...specialPaths].sort()), 'CLI must preserve exact Unicode and literal Git paths');
  requireSite(specialResult, 'literal filenames');
  for (const lane of ['brand-painted-contrast', 'site-browser-release']) {
    expect(JSON.stringify(specialResult.report.lanes[lane]?.matches.map((match) => match.file)) === JSON.stringify([...specialPaths].sort()), lane + ' must match every literal source path');
  }
  if (process.platform !== 'win32') {
    expect(specialResult.summary.includes('line\\nbreak.ts') && specialResult.summary.includes('a&#124;b.ts'), 'summary must escape newline and table delimiters without changing report paths');
  }
  expect(globToRegExp('src/**').test('src/nested/line\nbreak.ts'), 'recursive glob must include literal newline');
  expect(!globToRegExp('src/*').test('src/nested/entry.ts'), 'single-star glob must not cross a slash');
} catch (error) {
  failures.push('merge certification CLI/Git regression: ' + (error instanceof Error ? error.message : String(error)));
} finally {
  fs.rmSync(fixture, { recursive: true, force: true });
}

const outside = classifyChangedFiles(['README.md', 'docs/research/example.md'], contract);
expect(outside.lanes['hall-pushkin-offline-exhibit']?.required === false, 'unrelated docs must not require offline Hall');
expect(outside.lanes['hall-pushkin-visual-remediation']?.required === false, 'unrelated docs must not require visual-remediation Hall');
expect(outside.lanes['hall-web-runtime-proof']?.required === false, 'unrelated docs must not require Hall web runtime proof');
expect(outside.lanes['brand-painted-contrast']?.required === false, 'unrelated docs must not require painted contrast waiter');
expect(outside.lanes['site-browser-release']?.required === false, 'unrelated docs must not require full browser QA waiter');

const packageScope = classifyChangedFiles(['package.json'], contract);
expect(packageScope.lanes['hall-pushkin-offline-exhibit']?.required === true, 'package.json must require offline Hall');
expect(packageScope.lanes['hall-pushkin-visual-remediation']?.required === false, 'package.json must not require visual-remediation Hall unless its workflow trigger changes');
expect(packageScope.lanes['hall-web-runtime-proof']?.required === true, 'package.json must require Hall web runtime proof');
expect(packageScope.lanes['brand-painted-contrast']?.required === true, 'package.json must require painted contrast waiter');
expect(packageScope.lanes['site-browser-release']?.required === true, 'package.json must require full browser QA waiter');

const lookdevScope = classifyChangedFiles(['scripts/hall-lookdev/example.mjs'], contract);
expect(lookdevScope.lanes['hall-pushkin-offline-exhibit']?.required === false, 'lookdev-only change must not require offline Hall');
expect(lookdevScope.lanes['hall-pushkin-visual-remediation']?.required === true, 'lookdev-only change must require visual-remediation Hall');
expect(lookdevScope.lanes['hall-web-runtime-proof']?.required === false, 'lookdev-only change must not require web runtime proof');

const sharedHallScope = classifyChangedFiles(['scripts/hall-pushkin/example.mjs'], contract);
expect(sharedHallScope.lanes['hall-pushkin-offline-exhibit']?.required === true, 'shared Hall Pushkin script must require offline Hall');
expect(sharedHallScope.lanes['hall-pushkin-visual-remediation']?.required === true, 'shared Hall Pushkin script must require visual-remediation Hall');
expect(sharedHallScope.lanes['hall-web-runtime-proof']?.required === false, 'offline Pushkin tooling alone must not require web runtime proof');

const webScope = classifyChangedFiles(['qa/hall-web-runtime/main.ts'], contract);
expect(webScope.lanes['hall-pushkin-offline-exhibit']?.required === false, 'web proof harness must not require offline Hall');
expect(webScope.lanes['hall-pushkin-visual-remediation']?.required === false, 'web proof harness must not require visual remediation');
expect(webScope.lanes['hall-web-runtime-proof']?.required === true, 'web proof harness must require web runtime exact-head certification');

const sharedAuthorityScope = classifyChangedFiles(['docs/hall-v3/greybox-layouts.json'], contract);
expect(sharedAuthorityScope.lanes['hall-pushkin-offline-exhibit']?.required === true, 'H3 layout authority must require offline Hall');
expect(sharedAuthorityScope.lanes['hall-pushkin-visual-remediation']?.required === true, 'H3 layout authority must require visual remediation');
expect(sharedAuthorityScope.lanes['hall-web-runtime-proof']?.required === true, 'H3 layout authority must require web runtime proof');

const paintedScope = classifyChangedFiles(['qa/painted-contrast-extended.spec.mjs'], contract);
expect(paintedScope.lanes['brand-painted-contrast']?.required === true, 'painted contrast test modifications must require exact-head painted audit');
const renderScope = classifyChangedFiles(['src/components/poet-detail/PoemCard.tsx'], contract);
expect(renderScope.lanes['brand-painted-contrast']?.required === true, 'visual owner modifications must require exact-head painted audit');

const fullBrowserScope = classifyChangedFiles(['qa/painted-contrast.spec.mjs'], contract);
expect(fullBrowserScope.lanes['site-browser-release']?.required === true, 'all canonical browser QA test changes must require full exact-head browser workflow');
const musicScope = classifyChangedFiles(['src/pages/MusicPage.tsx'], contract);
expect(musicScope.lanes['site-browser-release']?.required === true, 'visual app owner modifications must require full exact-head browser workflow');
const discoveryScope = classifyChangedFiles(['public/discovery-manifest.json'], contract);
expect(discoveryScope.lanes['site-browser-release']?.required === true, 'canonical route discovery changes must require full exact-head browser workflow');

// Transitive evidence owners: direct classifier controls for real workflow inputs
// that are not discoverable from the npm command text alone.
const homePolishConfigScope = classifyChangedFiles(['playwright.home-polish.config.mjs'], contract);
expect(homePolishConfigScope.lanes['site-browser-release']?.required === true,
  'premium homepage Playwright config must require exact-head browser QA');
expect(homePolishConfigScope.lanes['brand-painted-contrast']?.required === false,
  'homepage-only Playwright config must not require unrelated painted contrast');

for (const input of ['qa/brand-emblem.spec.mjs', 'qa/brand-reference-comparison.spec.mjs']) {
  const scope = classifyChangedFiles([input], contract);
  expect(scope.lanes['site-browser-release']?.required === true,
    input + ': browser test changes must require full exact-head browser QA');
  expect(scope.lanes['brand-painted-contrast']?.required === true,
    input + ': tests executed by Brand Deep Audit must require exact-head painted evidence');
}

const nestedMediaScope = classifyChangedFiles(['scripts/tests/qa-media-contract.test.mjs'], contract);
expect(nestedMediaScope.lanes['site-browser-release']?.required === true,
  'nested reduced-motion/media browser contract must require Browser QA');
expect(nestedMediaScope.lanes['brand-painted-contrast']?.required === true,
  'nested reduced-motion/media browser contract must require Brand Deep Audit');


const mergeWorkflow = read('.github/workflows/merge-certification.yml');
for (const token of [
  'name: Merge certification',
  'pull_request:',
  'branches: [main]',
  'cancel-in-progress: true',
  'actions: read',
  'ref: ${{ github.event.pull_request.head.sha }}',
  'fetch-depth: 0',
  'scripts/classify-merge-certification.mjs',
  'hall_offline_required:',
  'hall_visual_required:',
  'hall_web_runtime_required:',
  'brand_contrast_required:',
  'browser_qa_required:',
  "if: needs.scope.outputs.browser_qa_required == 'true'",
  '--lane site-browser-release',
  'needs: [scope, hall-pushkin-offline, hall-pushkin-visual, hall-web-runtime, brand-painted-contrast, site-browser-qa]',
  'test "$BROWSER_QA_RESULT" = "success"',
  'test "$BROWSER_QA_RESULT" = "skipped"',
  "if: needs.scope.outputs.brand_contrast_required == 'true'",
  '--lane brand-painted-contrast',
  'test "$BRAND_CONTRAST_RESULT" = "success"',
  'test "$BRAND_CONTRAST_RESULT" = "skipped"',
  "if: needs.scope.outputs.hall_offline_required == 'true'",
  "if: needs.scope.outputs.hall_visual_required == 'true'",
  "if: needs.scope.outputs.hall_web_runtime_required == 'true'",
  '--lane hall-pushkin-offline-exhibit',
  '--lane hall-pushkin-visual-remediation',
  '--lane hall-web-runtime-proof',
  'name: merge-certification',
  'test "$OFFLINE_RESULT" = "success"',
  'test "$OFFLINE_RESULT" = "skipped"',
  'test "$VISUAL_RESULT" = "success"',
  'test "$VISUAL_RESULT" = "skipped"',
  'test "$WEB_RUNTIME_RESULT" = "success"',
  'test "$WEB_RUNTIME_RESULT" = "skipped"',
]) {
  expect(mergeWorkflow.includes(token), `Merge certification workflow lost invariant: ${token}`);
}
expect(!mergeWorkflow.includes('if: always()'), 'final aggregate job must not use always(); stale concurrency cancellation must terminate instead of scheduling another job');
expect(!mergeWorkflow.includes('uses: ./.github/workflows/hall-pushkin-offline-exhibit.yml'), 'aggregate certification must observe offline Hall rather than start a duplicate render');
expect(!mergeWorkflow.includes('uses: ./.github/workflows/hall-pushkin-visual-remediation.yml'), 'aggregate certification must observe visual-remediation Hall rather than start a duplicate render');
expect(!mergeWorkflow.includes('uses: ./.github/workflows/hall-web-runtime-proof.yml'), 'aggregate certification must observe web runtime proof rather than start duplicate browser work');
expect(!mergeWorkflow.includes('uses: ./.github/workflows/brand-deep-audit.yml'), 'aggregate certification must observe painted audit rather than start duplicate browser work');
expect(!mergeWorkflow.includes('uses: ./.github/workflows/manual-browser-qa.yml'), 'aggregate certification must observe existing Manual Browser QA rather than start duplicate browsers');

// Follow the real npm command graph instead of trusting a static list of
// yesterday's build entrypoints. A new directly invoked script fails this
// validation until both canonical certification lanes cover it.
const packageScripts = JSON.parse(read('package.json')).scripts;
const buildScriptRoots = ["sitemap","prebuild","build","validate:build-output","validate:browser-runtime","validate:brand","prerender","validate:seo-output","validate:discovery-artifacts","seo:generate"];
const browserGateRoots = ["validate:app-shell","validate:interaction-runtime","validate:hover-stability","validate:route-audit","validate:reader-certification","validate:search-index"];
const visitedBuildScripts = new Set();
const buildScriptInputs = new Set([".github/workflows/ci.yml","scripts/lib/image-metrics.mjs","scripts/validate-project-contracts.mjs","scripts/gen-music-waveforms.mjs","scripts/data/music-waveforms.json"]);
function collectBuildScript(name) {
  if (visitedBuildScripts.has(name)) return;
  visitedBuildScripts.add(name);
  const command = packageScripts[name];
  expect(typeof command === 'string', 'canonical build script missing: ' + name);
  if (typeof command !== 'string') return;
  for (const [, dependency] of command.matchAll(/\bnpm run ([\w:-]+)/g)) collectBuildScript(dependency);
  for (const [file] of command.matchAll(/\bscripts\/[\w./-]+\.(?:mjs|cjs|js|ts|json)\b/g)) buildScriptInputs.add(file);
}
for (const name of buildScriptRoots) collectBuildScript(name);
addRelativeImports(buildScriptInputs, 'canonical build');
for (const input of buildScriptInputs) {
  const scope = classifyChangedFiles([input], contract);
  expect(scope.lanes['site-browser-release'].required, input + ': canonical build/gate script must require browser evidence');
  expect(scope.lanes['brand-painted-contrast'].required, input + ': canonical build/gate script must require painted evidence');
}

// Runtime acceptance validators are browser-evidence owners, but do not by
// themselves require a second painted-contrast matrix.
const visitedBrowserGateScripts = new Set();
const browserGateInputs = new Set();
function collectBrowserGateScript(name) {
  if (visitedBrowserGateScripts.has(name)) return;
  visitedBrowserGateScripts.add(name);
  const command = packageScripts[name];
  expect(typeof command === 'string', 'canonical browser gate script missing: ' + name);
  if (typeof command !== 'string') return;
  for (const [, dependency] of command.matchAll(/\bnpm run ([\w:-]+)/g)) collectBrowserGateScript(dependency);
  for (const [file] of command.matchAll(/\bscripts\/[\w./-]+\.(?:mjs|cjs|js|ts|json)\b/g)) browserGateInputs.add(file);
}
for (const name of browserGateRoots) collectBrowserGateScript(name);
addRelativeImports(browserGateInputs, 'canonical browser gate');
for (const input of browserGateInputs) {
  expect(classifyChangedFiles([input], contract).lanes['site-browser-release'].required,
    input + ': canonical browser acceptance script must require browser evidence');
}

// Follow executable repository script arguments and static imports, not every
// string that happens to look like a script path. This is a bounded static
// graph: literal arguments, lexical variable initializers, argument arrays
// and spreads, conditional branches and path.join/resolve expressions.
// Dynamic command construction is outside this grammar; source assertions
// and negative-control fixture data are not subprocess dependencies.
function executableScriptReferences(file, source) {
  const extension = path.posix.extname(file);
  const kind = extension === '.tsx' ? ts.ScriptKind.TSX
    : extension === '.jsx' ? ts.ScriptKind.JSX
    : ['.mjs', '.cjs', '.js'].includes(extension) ? ts.ScriptKind.JS
    : ts.ScriptKind.TS;
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, kind);
  const references = new Set();
  const childProcessNames = new Map();
  const childProcessNamespaces = new Set();
  const pathNames = new Set();
  const pathNamespaces = new Set();
  const urlNames = new Set();
  const urlNamespaces = new Set();
  const bindings = new Map();
  const commands = new Set(['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'fork']);
  const scriptToken = /^(?:\.\/)?(scripts\/[\w./-]+\.(?:mjs|cjs|js|ts|json))$/;
  function addToken(value) {
    const match = scriptToken.exec(value);
    if (match) references.add(path.posix.normalize(match[1]));
    if (value.startsWith('--reporter=')) {
      for (const reporter of value.slice('--reporter='.length).split(',')) addToken(reporter);
    }
  }
  function scope(node) {
    for (let parent = node.parent; parent; parent = parent.parent) {
      if (ts.isSourceFile(parent) || ts.isBlock(parent) ||
          ts.isFunctionLike(parent) || ts.isForStatement(parent) ||
          ts.isForOfStatement(parent) || ts.isForInStatement(parent) ||
          ts.isCaseBlock(parent)) return parent;
    }
    return ast;
  }
  function bind(node, name, initializer) {
    const owner = scope(node);
    if (!bindings.has(owner)) bindings.set(owner, new Map());
    const local = bindings.get(owner);
    // Ambiguous/reassigned declarations are not evaluated as constants.
    local.set(name, local.has(name) ? null : initializer ?? null);
  }
  function collectDeclarations(node) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      bind(node, node.name.text, node.initializer);
    }
    if (ts.isParameter(node) && ts.isIdentifier(node.name)) {
      bind(node, node.name.text, null);
    }
    if (ts.isImportDeclaration(node) && ts.isStringLiteralLike(node.moduleSpecifier)) {
      const module = node.moduleSpecifier.text;
      addToken(module);
      const clause = node.importClause;
      const child = module === 'node:child_process' || module === 'child_process';
      const paths = module === 'node:path' || module === 'path';
      const urls = module === 'node:url' || module === 'url';
      if (clause && (child || paths || urls)) {
        const namespaces = child ? childProcessNamespaces : paths ? pathNamespaces : urlNamespaces;
        if (clause.name) namespaces.add(clause.name.text);
        const named = clause.namedBindings;
        if (named && ts.isNamespaceImport(named)) namespaces.add(named.name.text);
        if (named && ts.isNamedImports(named)) {
          for (const element of named.elements) {
            const imported = (element.propertyName ?? element.name).text;
            if (child && commands.has(imported)) childProcessNames.set(element.name.text, imported);
            if (paths && ['join', 'resolve'].includes(imported)) pathNames.add(element.name.text);
            if (urls && imported === 'fileURLToPath') urlNames.add(element.name.text);
          }
        }
      }
    }
    if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) {
      addToken(node.moduleSpecifier.text);
    }
    ts.forEachChild(node, collectDeclarations);
  }
  collectDeclarations(ast);
  function initializer(node) {
    for (let parent = node.parent; parent; parent = parent.parent) {
      const local = bindings.get(parent);
      if (local?.has(node.text)) return local.get(node.text);
    }
    return null;
  }
  function commandName(callee) {
    if (ts.isIdentifier(callee)) return childProcessNames.get(callee.text);
    if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) &&
        childProcessNamespaces.has(callee.expression.text) && commands.has(callee.name.text)) return callee.name.text;
    return undefined;
  }
  function isPathCall(callee) {
    if (ts.isIdentifier(callee)) return pathNames.has(callee.text);
    return ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) &&
      pathNamespaces.has(callee.expression.text) && ['join', 'resolve'].includes(callee.name.text);
  }
  function isFileURLToPath(callee) {
    if (ts.isIdentifier(callee)) return urlNames.has(callee.text);
    return ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) &&
      urlNamespaces.has(callee.expression.text) && callee.name.text === 'fileURLToPath';
  }
  function relativeModuleURL(node) {
    // Resolve only the static module-relative URL form actually used by CI
    // subprocesses. Reading a URL as data elsewhere does not create an edge.
    if (!node || !ts.isNewExpression(node) || !ts.isIdentifier(node.expression) ||
        node.expression.text !== 'URL' || node.arguments?.length !== 2) return null;
    const [target, base] = node.arguments;
    if (!ts.isStringLiteralLike(target) || !/^\.\.?\//.test(target.text) || /[?#%\\]/.test(target.text) ||
        !ts.isPropertyAccessExpression(base) || base.name.text !== 'url' ||
        !ts.isMetaProperty(base.expression) || base.expression.keywordToken !== ts.SyntaxKind.ImportKeyword ||
        base.expression.name.text !== 'meta') return null;
    return path.posix.normalize(path.posix.join(path.posix.dirname(file), target.text));
  }
  function inspectArgument(node, add, visited = new Set()) {
    if (!node || visited.has(node)) return;
    visited.add(node);
    if (ts.isStringLiteralLike(node)) {
      add(node.text);
    } else if (ts.isIdentifier(node)) {
      inspectArgument(initializer(node), add, visited);
    } else if (ts.isArrayLiteralExpression(node)) {
      for (const element of node.elements) inspectArgument(element, add, visited);
    } else if (ts.isSpreadElement(node) || ts.isParenthesizedExpression(node) ||
               ts.isAsExpression(node) || ts.isNonNullExpression(node)) {
      inspectArgument(node.expression, add, visited);
    } else if (ts.isConditionalExpression(node)) {
      inspectArgument(node.whenTrue, add, visited);
      inspectArgument(node.whenFalse, add, visited);
    } else if (ts.isCallExpression(node) && isFileURLToPath(node.expression)) {
      const target = relativeModuleURL(node.arguments[0]);
      if (target) add(target);
    } else if (ts.isCallExpression(node) && isPathCall(node.expression)) {
      // Only treat an explicit repo-relative script argument as a candidate.
      // Do not scrape arbitrary strings from the enclosing function.
      for (const argument of node.arguments) inspectArgument(argument, add, visited);
    }
  }
  function visit(node) {
    if (ts.isCallExpression(node)) {
      const command = commandName(node.expression);
      if (command) {
        if (command === 'exec' || command === 'execSync') {
          inspectArgument(node.arguments[0], (shell) => {
            for (const [script] of shell.matchAll(/\bscripts\/[\w./-]+\.(?:mjs|cjs|js|ts|json)\b/g)) addToken(script);
          });
        } else {
          inspectArgument(node.arguments[0], addToken);
          inspectArgument(node.arguments[1], addToken);
        }
      }
      if (node.arguments.length === 1 && ts.isStringLiteralLike(node.arguments[0]) &&
          (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
            (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) addToken(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  return references;
}

function collectBrowserScriptReferences(entry, readSource, exists, visited = new Set(), unresolved = []) {
  if (visited.has(entry)) return { files: visited, unresolved };
  visited.add(entry);
  // src/** already has an explicit broad owner; do not expand application data.
  if (entry.startsWith('src/') || (!isScriptSource(entry) && !/\.ya?ml$/.test(entry))) return { files: visited, unresolved };
  const source = readSource(entry);
  const references = isScriptSource(entry)
    ? executableScriptReferences(entry, source)
    : new Set(extractWorkflowRunBlocks(source).flatMap((run) =>
      [...run.matchAll(/\bscripts\/[\w./-]+\.(?:mjs|cjs|js|ts|json)\b/g)].map(([file]) => file)));
  for (const file of references) {
    if (!exists(file)) unresolved.push({ file: entry, specifier: file });
    else collectBrowserScriptReferences(file, readSource, exists, visited, unresolved);
  }
  if (isScriptSource(entry)) {
    for (const specifier of staticRelativeImportSpecifiers(entry, source)) {
      const resolved = resolveRelativeImport(entry, specifier, exists);
      if (!resolved) unresolved.push({ file: entry, specifier });
      else collectBrowserScriptReferences(resolved, readSource, exists, visited, unresolved);
    }
  }
  return { files: visited, unresolved };
}
function uncoveredBrowserScriptReferences(entry, readSource, candidateContract, exists = repositoryPathExists) {
  const graph = collectBrowserScriptReferences(entry, readSource, exists);
  const uncovered = [...graph.files]
    .filter((input) => !classifyChangedFiles([input], candidateContract).lanes['site-browser-release']?.required);
  const unresolved = graph.unresolved.map(({ file, specifier }) => 'unresolved executable/import dependency: ' + file + ' -> ' + specifier);
  return [...uncovered, ...unresolved].sort();
}
// TypeScript's NodeNext-style .js specifiers can resolve to .ts source files.
const tsImportFixture = new Map([
  ['scripts/entry.ts', "import { value } from './typed-helper.js';"],
  ['scripts/typed-helper.ts', 'export const value = true;'],
]);
const tsFixtureExists = (input) => tsImportFixture.has(input);
const tsFixtureRead = (input) => tsImportFixture.get(input);
const tsImportGraph = collectRelativeScriptImports(['scripts/entry.ts'], tsFixtureRead, tsFixtureExists);
expect(tsImportGraph.files.has('scripts/typed-helper.ts') && tsImportGraph.unresolved.length === 0,
  'TypeScript .js import specifier must resolve to its .ts source dependency');
const dottedGeneratedFixture = new Map([
  ['scripts/validate.ts', "import { value } from '../src/data/essaySearchIndex.generated';"],
  ['src/data/essaySearchIndex.generated.ts', 'export const value = true;'],
]);
const dottedGeneratedGraph = collectRelativeScriptImports(
  ['scripts/validate.ts'],
  (input) => dottedGeneratedFixture.get(input),
  (input) => dottedGeneratedFixture.has(input),
);
expect(dottedGeneratedGraph.files.has('src/data/essaySearchIndex.generated.ts') &&
  dottedGeneratedGraph.unresolved.length === 0,
  'extensionless imports with dotted generated basenames must resolve to their TypeScript source');

// A real filesystem is necessary: Map.has does not model directories.
// The bare directory must never shadow its actual index module.
const directoryImportRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tlp-cert-directory-import-'));
try {
  fs.mkdirSync(path.join(directoryImportRoot, 'scripts', 'helper'), { recursive: true });
  for (const [file, source] of [
    ['scripts/entry.ts', "import { value } from './helper';"],
    ['scripts/helper/index.ts', "export { value } from './nested';"],
    ['scripts/helper/nested.ts', 'export const value = true;'],
  ]) fs.writeFileSync(path.join(directoryImportRoot, file), source);
  const exists = (file) => regularFileExists(directoryImportRoot, file);
  const readSource = (file) => fs.readFileSync(path.join(directoryImportRoot, file), 'utf8');
  expect(!exists('scripts/helper') && exists('scripts/helper/index.ts'),
    'relative import resolution must accept regular files, never directories');
  const graph = collectRelativeScriptImports(['scripts/entry.ts'], readSource, exists);
  expect(graph.unresolved.length === 0 &&
    graph.files.has('scripts/helper/index.ts') &&
    graph.files.has('scripts/helper/nested.ts') &&
    !graph.files.has('scripts/helper'),
  'directory-index import must traverse the actual index file and its nested dependency');
  const browserGraph = collectBrowserScriptReferences('scripts/entry.ts', readSource, exists);
  expect(browserGraph.unresolved.length === 0 &&
    browserGraph.files.has('scripts/helper/index.ts') &&
    browserGraph.files.has('scripts/helper/nested.ts'),
  'browser evidence graph must follow directory-index imports without reading a directory');
} finally {
  fs.rmSync(directoryImportRoot, { recursive: true, force: true });
}

const browserWorkflowEntry = '.github/workflows/manual-browser-qa.yml';
for (const input of uncoveredBrowserScriptReferences(browserWorkflowEntry, read, contract)) {
  expect(false, input + ': canonical browser subprocess or relative import lacks browser evidence ownership');
}
// Negative control: nested literal script references, relative imports and cycles
// must be discovered; explicit ownership must satisfy the mutation control.
const scriptReferenceFixture = new Map([
  [browserWorkflowEntry, 'jobs:\n  qa:\n    steps:\n      - run: node scripts/run-webkit-home-reveal-process-isolated.mjs'],
  ['scripts/run-webkit-home-reveal-process-isolated.mjs', "import { spawnSync } from 'node:child_process'; spawnSync(process.execPath, ['scripts/future-browser-evidence.mjs'])"],
  ['scripts/future-browser-evidence.mjs', "import './future-browser-helper'; import 'scripts/run-webkit-home-reveal-process-isolated.mjs'"],
  ['scripts/future-browser-helper.mjs', "export { future } from './future-browser-evidence.mjs'"],
]);
const fixtureRead = (input) => {
  if (!scriptReferenceFixture.has(input)) throw new Error('Unexpected fixture script: ' + input);
  return scriptReferenceFixture.get(input);
};
const fixtureExists = (input) => scriptReferenceFixture.has(input);
const fixtureUncovered = uncoveredBrowserScriptReferences(browserWorkflowEntry, fixtureRead, contract, fixtureExists);
expect(JSON.stringify(fixtureUncovered) === JSON.stringify([
  'scripts/future-browser-evidence.mjs',
  'scripts/future-browser-helper.mjs',
]), 'browser reference mutation must expose nested relative helper and literal subprocess without looping');
// Source-level negative controls must not be interpreted as executable paths.
// An actual missing subprocess path, including an alias or spread, must fail.
const executableFixture = new Map([
  ['scripts/entry.mjs', [
    "import { spawnSync as launch } from 'node:child_process';",
    "import { resolve } from 'node:path';",
    "import { fileURLToPath as toPath } from 'node:url';",
    "import * as url from 'node:url';",
    "const unusedURL = toPath(new URL('./fixture-only.mjs', import.meta.url));",
    "const fixture = ['scripts/nonexistent-fixture.mjs'];",
    "const obsolete = !existsSync('scripts/obsolete.mjs');",
    "// launch('node', ['scripts/comment-only.mjs']);",
    "const common = ['--reporter=line,./scripts/report.mjs'];",
    "const target = resolve(repoRoot, 'scripts/child.mjs');",
    "const args = [target, ...common];",
    "launch(process.execPath, args);",
    "launch(process.execPath, ['scripts/genuine-missing.mjs']);",
    "const urlTarget = toPath(new URL('./nested/url-child.mjs', import.meta.url));",
    "launch(process.execPath, [urlTarget]);",
    "launch(process.execPath, [url.fileURLToPath(new URL('./url-missing.mjs', import.meta.url))]);",
  ].join('\n')],
  ['scripts/child.mjs', "import './entry.mjs';"],
  ['scripts/nested/url-child.mjs', "import { spawnSync } from 'node:child_process'; import { fileURLToPath } from 'node:url'; spawnSync(process.execPath, [fileURLToPath(new URL('../url-parent.mjs', import.meta.url))]);"],
  ['scripts/url-parent.mjs', "import './entry.mjs';"],
  ['scripts/report.mjs', 'export default class Reporter {}'],
]);
const executableGraph = collectBrowserScriptReferences('scripts/entry.mjs',
  (file) => executableFixture.get(file), (file) => executableFixture.has(file));
expect(JSON.stringify([...executableGraph.files].sort()) === JSON.stringify([
  'scripts/child.mjs', 'scripts/entry.mjs', 'scripts/nested/url-child.mjs', 'scripts/report.mjs', 'scripts/url-parent.mjs',
]), 'executable graph must follow aliases, lexical arguments, module-relative executable URLs and reporters, not fixture data/comments');
expect(JSON.stringify(executableGraph.unresolved) === JSON.stringify([
  { file: 'scripts/entry.mjs', specifier: 'scripts/genuine-missing.mjs' },
  { file: 'scripts/entry.mjs', specifier: 'scripts/url-missing.mjs' },
]), 'a genuine missing subprocess path including a module-relative URL must be reported, not silently filtered');
const mappedFixtureContract = structuredClone(contract);
mappedFixtureContract.lanes['site-browser-release'].paths.push(
  'scripts/future-browser-evidence.mjs',
  'scripts/future-browser-helper.mjs',
);
expect(uncoveredBrowserScriptReferences(browserWorkflowEntry, fixtureRead, mappedFixtureContract, fixtureExists).length === 0,
  'explicitly mapped nested script and relative helper must satisfy the mutation control');


/**
 * Build the complete script ownership graph from the actual CI workflow:
 * direct npm roots, recursively reached package scripts, literal script paths
 * in shell commands, child-process script references, and static relative
 * imports. This is intentionally broader than the browser-only subprocess
 * graph above.
 */
function extractWorkflowRunBlocks(workflowText) {
  const lines = workflowText.split(/\r?\n/);
  const blocks = [];
  for (let index = 0; index < lines.length; index += 1) {
    const match = /^([ \t]*)(-\s+)?run:\s*(.*)$/.exec(lines[index]);
    if (!match) continue;
    const indent = match[1].length + (match[2]?.length ?? 0);
    const inline = match[3].trim();
    if (inline && !/^[|>](?:[1-9][-+]?|[-+][1-9]?|[-+])?(?:\s+#.*)?$/.test(inline)) {
      blocks.push(inline);
      continue;
    }
    const body = [];
    let next = index + 1;
    for (; next < lines.length; next += 1) {
      const line = lines[next];
      if (!line.trim()) {
        body.push('');
        continue;
      }
      const nextIndent = /^[ \t]*/.exec(line)[0].length;
      if (nextIndent <= indent) break;
      body.push(line.slice(indent + 1));
    }
    index = next - 1;
    blocks.push(body.join('\n'));
  }
  return blocks;
}

function collectCiCommandGraph(workflowText, scripts, readSource, exists) {
  const runBlocks = extractWorkflowRunBlocks(workflowText);
  const commandText = runBlocks.join('\n');
  const directNpmRoots = new Set(
    [...commandText.matchAll(/\bnpm\s+run\s+([\w:-]+)/g)].map(([, name]) => name),
  );
  const scriptPathPattern = /\b(scripts\/[\w./-]+\.(?:mjs|cjs|js|ts|json))\b/g;
  const directScriptReferences = [...commandText.matchAll(scriptPathPattern)].map(([, file]) => file);
  const directScriptRoots = new Set(directScriptReferences.filter((file) => exists(file)));
  const missingDirectScriptRoots = [
    ...new Set(directScriptReferences.filter((file) => !exists(file))),
  ];
  const packageScriptNames = new Set();
  const scriptRoots = new Set(directScriptRoots);
  const missingPackageScripts = [];
  function visitPackageScript(name) {
    if (packageScriptNames.has(name)) return;
    packageScriptNames.add(name);
    const command = scripts[name];
    if (typeof command !== 'string') {
      missingPackageScripts.push(name);
      return;
    }
    // npm automatically runs existing pre/post scripts around each npm run.
    for (const hook of ['pre' + name, 'post' + name]) {
      if (Object.hasOwn(scripts, hook)) visitPackageScript(hook);
    }
    for (const [, dependency] of command.matchAll(/\bnpm\s+run\s+([\w:-]+)/g)) {
      visitPackageScript(dependency);
    }
    for (const [file] of command.matchAll(scriptPathPattern)) {
      scriptRoots.add(file);
    }
  }
  for (const name of directNpmRoots) visitPackageScript(name);

  const files = new Set();
  const unresolved = [];
  const missingScriptRoots = [];
  for (const entry of scriptRoots) {
    if (!exists(entry)) {
      missingScriptRoots.push(entry);
      continue;
    }
    collectBrowserScriptReferences(entry, readSource, exists, files, unresolved);
  }
  return {
    runBlocks,
    directNpmRoots,
    directScriptRoots,
    packageScriptNames,
    scriptRoots,
    files,
    unresolved,
    missingDirectScriptRoots,
    missingPackageScripts,
    missingScriptRoots,
  };
}

function ciOwnershipIssues(workflowGraphs, candidateContract) {
  const files = new Set([...workflowGraphs.values()].flatMap((graph) => [...graph.files]));
  const records = Array.isArray(candidateContract.ciOnly) ? candidateContract.ciOnly : [];
  const ciOnlyByPath = new Map();
  const malformed = [];
  const duplicateRecords = [];
  for (const record of records) {
    if (!record || typeof record.path !== 'string' ||
      typeof record.workflow !== 'string' || !workflowGraphs.has(record.workflow) ||
      typeof record.rationale !== 'string' || record.rationale.trim().length < 40) {
      malformed.push(record?.path ?? '<missing path>');
      continue;
    }
    if (ciOnlyByPath.has(record.path)) duplicateRecords.push(record.path);
    ciOnlyByPath.set(record.path, record);
  }

  const unowned = [];
  const duplicateLaneOwnership = [];
  for (const input of files) {
    const scope = classifyChangedFiles([input], candidateContract);
    const owners = Object.entries(scope.lanes)
      .filter(([, lane]) => lane.required)
      .map(([id]) => id);
    if (owners.length === 0 && !ciOnlyByPath.has(input)) unowned.push(input);
    if (owners.length > 0 && ciOnlyByPath.has(input)) duplicateLaneOwnership.push(input);
  }
  // A record must be reachable from its stated owner, not merely from
  // another workflow in the union.
  const stale = [...ciOnlyByPath.values()]
    .filter((record) => !workflowGraphs.get(record.workflow).files.has(record.path))
    .map((record) => record.path);
  return {
    unowned: unowned.sort(),
    duplicateLaneOwnership: duplicateLaneOwnership.sort(),
    stale: stale.sort(),
    malformed: malformed.sort(),
    duplicateRecords: [...new Set(duplicateRecords)].sort(),
  };
}

// The required static gates run in two actual workflows. Preserve their
// provenance so a project-contract-only dependency cannot be assigned to CI.
const ciWorkflowPath = '.github/workflows/ci.yml';
const projectWorkflowPath = '.github/workflows/project-contracts.yml';
const ciWorkflowGraphs = new Map();
for (const workflow of [ciWorkflowPath, projectWorkflowPath]) {
  const graph = collectCiCommandGraph(read(workflow), packageScripts, read, repositoryPathExists);
  ciWorkflowGraphs.set(workflow, graph);
  // Counts are diagnostics, not fixed cardinalities.
  expect(graph.runBlocks.length > 0 && graph.scriptRoots.size > 0 && graph.files.size > 0,
    workflow + ': command graph extraction returned an empty required contour');
  console.log('CI command graph:', JSON.stringify({
    workflow, directNpmRoots: graph.directNpmRoots.size,
    packageScripts: graph.packageScriptNames.size, files: graph.files.size,
  }));
  expect(graph.missingDirectScriptRoots.length === 0,
    workflow + ': missing direct script paths: ' + graph.missingDirectScriptRoots.join(', '));
  expect(graph.missingPackageScripts.length === 0,
    workflow + ': unknown package scripts: ' + graph.missingPackageScripts.join(', '));
  expect(graph.missingScriptRoots.length === 0,
    workflow + ': missing package script roots: ' + graph.missingScriptRoots.join(', '));
  expect(graph.unresolved.length === 0,
    workflow + ': unresolved executable/import dependencies: ' + graph.unresolved.map(({ file, specifier }) => file + ' -> ' + specifier).join(', '));
}
const ciOwnership = ciOwnershipIssues(ciWorkflowGraphs, contract);
expect(ciOwnership.unowned.length === 0,
  'unowned CI executable script paths: ' + ciOwnership.unowned.join(', '));
expect(ciOwnership.duplicateLaneOwnership.length === 0,
  'CI paths cannot be both ciOnly and lane-owned: ' + ciOwnership.duplicateLaneOwnership.join(', '));
expect(ciOwnership.stale.length === 0,
  'stale ciOnly records are not invoked by their stated workflow: ' + ciOwnership.stale.join(', '));
expect(ciOwnership.malformed.length === 0,
  'ciOnly records require a tracked static-gate workflow and substantive rationale: ' + ciOwnership.malformed.join(', '));
expect(ciOwnership.duplicateRecords.length === 0,
  'ciOnly paths must be unique: ' + ciOwnership.duplicateRecords.join(', '));

// Mutation controls: direct node commands, nested npm run roots, child-process
// paths, and relative imports all enter the graph; unowned, stale, and duplicate
// ciOnly declarations must fail closed.
const ciFixtureWorkflow = [
  'jobs:',
  '  verify:',
  '    steps:',
  '      - run: node scripts/direct-ci.mjs',
  '      - run: |',
  '          npm run root',
].join('\n');
const workflowRunFixture = [
  'jobs:',
  '  verify:',
  '    steps:',
  '      - run: node scripts/direct-ci.mjs',
  '      - run: |',
  '          npm run root',
  '          run: shell text, not YAML',
  '        env:',
  '          FOO: bar',
  '      - name: folded',
  '        run: >- # comment',
  '          npm run next',
  '          && npm run last',
  '      - run: node scripts/final.mjs',
].join('\n');
const workflowRunBlocks = extractWorkflowRunBlocks(workflowRunFixture);
expect(workflowRunBlocks.length === 4 &&
  workflowRunBlocks[0] === 'node scripts/direct-ci.mjs' &&
  workflowRunBlocks[1].includes('npm run root') &&
  workflowRunBlocks[1].includes('run: shell text, not YAML') &&
  !workflowRunBlocks[1].includes('FOO') &&
  workflowRunBlocks[2].includes('npm run next') &&
  workflowRunBlocks[2].includes('npm run last') &&
  workflowRunBlocks[3] === 'node scripts/final.mjs',
  'workflow command extraction must support sequence/mapping run keys and literal/folded block boundaries');
const ciFixtureScripts = {
  root: 'npm run nested',
  nested: 'node scripts/nested-ci.mjs',
  preroot: 'node scripts/pre-root-ci.mjs',
  postnested: 'npm run cleanup',
  cleanup: 'node scripts/post-nested-ci.mjs',
};
const ciFixtureSources = new Map([
  ['scripts/direct-ci.mjs', "import './relative-ci.mjs'; import { spawnSync } from 'node:child_process'; spawnSync(process.execPath, ['scripts/child-ci.mjs']);"],
  ['scripts/relative-ci.mjs', 'export const ok = true;'],
  ['scripts/child-ci.mjs', 'export const ok = true;'],
  ['scripts/nested-ci.mjs', 'export const ok = true;'],
  ['scripts/pre-root-ci.mjs', 'export const ok = true;'],
  ['scripts/post-nested-ci.mjs', 'export const ok = true;'],
]);
const ciFixtureExists = (input) => ciFixtureSources.has(input);
const ciFixtureRead = (input) => ciFixtureSources.get(input);
const ciFixtureGraph = collectCiCommandGraph(
  ciFixtureWorkflow, ciFixtureScripts, ciFixtureRead, ciFixtureExists,
);
expect(ciFixtureGraph.directNpmRoots.has('root') &&
  ciFixtureGraph.packageScriptNames.has('root') &&
  ciFixtureGraph.packageScriptNames.has('nested') &&
  ['preroot', 'postnested', 'cleanup'].every((name) => ciFixtureGraph.packageScriptNames.has(name)) &&
  ['scripts/direct-ci.mjs', 'scripts/relative-ci.mjs', 'scripts/child-ci.mjs', 'scripts/nested-ci.mjs',
    'scripts/pre-root-ci.mjs', 'scripts/post-nested-ci.mjs']
    .every((input) => ciFixtureGraph.files.has(input)) &&
  ciFixtureGraph.unresolved.length === 0,
  'CI graph mutation must discover direct node, nested npm run, lifecycle hooks, child process, and relative import paths');
const missingLifecycleGraph = collectCiCommandGraph(ciFixtureWorkflow, {
  ...ciFixtureScripts, postroot: 'node scripts/missing-post-root-ci.mjs',
}, ciFixtureRead, ciFixtureExists);
expect(missingLifecycleGraph.missingScriptRoots.includes('scripts/missing-post-root-ci.mjs'),
  'an automatically invoked lifecycle hook must not conceal a missing script');
const ciFixtureGraphs = new Map([[ciWorkflowPath, ciFixtureGraph]]);
const ciFixtureContract = {
  lanes: {},
  ciOnly: [...ciFixtureGraph.files].map((path) => ({
    path,
    workflow: '.github/workflows/ci.yml',
    rationale: 'Deterministic fixture-only CI validator with no browser or painted runtime surface.',
  })),
};
const validCiFixtureIssues = ciOwnershipIssues(ciFixtureGraphs, ciFixtureContract);
expect(validCiFixtureIssues.unowned.length === 0 &&
  validCiFixtureIssues.stale.length === 0 &&
  validCiFixtureIssues.malformed.length === 0,
  'a fully and explicitly classified CI-only graph must pass');

const unownedCiFixtureIssues = ciOwnershipIssues(ciFixtureGraphs, { lanes: {}, ciOnly: [] });
expect(unownedCiFixtureIssues.unowned.length === ciFixtureGraph.files.size,
  'an unowned direct/nested CI script must fail the ownership contract');
const staleCiFixtureIssues = ciOwnershipIssues(ciFixtureGraphs, {
  lanes: {},
  ciOnly: [...ciFixtureContract.ciOnly, {
    path: 'scripts/stale-ci.mjs',
    workflow: '.github/workflows/ci.yml',
    rationale: 'A deliberately stale fixture record that is not invoked by CI.',
  }],
});
expect(staleCiFixtureIssues.stale.includes('scripts/stale-ci.mjs'),
  'a ciOnly record that is no longer invoked must fail');
const duplicateCiFixtureContract = structuredClone(contract);
duplicateCiFixtureContract.lanes['site-browser-release'].paths.push('scripts/direct-ci.mjs');
duplicateCiFixtureContract.ciOnly = [{
  path: 'scripts/direct-ci.mjs',
  workflow: '.github/workflows/ci.yml',
  rationale: 'A deliberately duplicated fixture path already owned by a browser lane.',
}];
expect(ciOwnershipIssues(ciFixtureGraphs, duplicateCiFixtureContract).duplicateLaneOwnership.includes('scripts/direct-ci.mjs'),
  'a CI path cannot be simultaneously ciOnly and owned by an execution lane');

// Cross-workflow mutation: an owner must actually execute its path.
// Shared dependencies need only one real evidence owner.
const projectFixtureSources = new Map(ciFixtureSources);
projectFixtureSources.set('scripts/project-only.mjs', "import './child-ci.mjs';");
const projectFixtureGraph = collectCiCommandGraph(
  'jobs:\n  contracts:\n    steps:\n      - run: node scripts/project-only.mjs',
  ciFixtureScripts, (file) => projectFixtureSources.get(file),
  (file) => projectFixtureSources.has(file),
);
const multiWorkflowFixtureGraphs = new Map([
  [ciWorkflowPath, ciFixtureGraph], [projectWorkflowPath, projectFixtureGraph],
]);
const projectOnlyRecord = {
  path: 'scripts/project-only.mjs', workflow: projectWorkflowPath,
  rationale: 'Deterministic project contract fixture with a distinct real workflow evidence owner.',
};
const multiWorkflowContract = {
  lanes: {}, ciOnly: [...ciFixtureContract.ciOnly, projectOnlyRecord],
};
const multiWorkflowIssues = ciOwnershipIssues(multiWorkflowFixtureGraphs, multiWorkflowContract);
expect(Object.values(multiWorkflowIssues).every((issues) => issues.length === 0),
  'shared paths and project-only paths must have one real owner across static workflows');
const wrongWorkflowIssues = ciOwnershipIssues(multiWorkflowFixtureGraphs, {
  ...multiWorkflowContract, ciOnly: [...ciFixtureContract.ciOnly, { ...projectOnlyRecord, workflow: ciWorkflowPath }],
});
expect(wrongWorkflowIssues.stale.includes(projectOnlyRecord.path),
  'a path discovered only by Project contracts cannot claim CI as its evidence owner');
expect(ciOwnershipIssues(multiWorkflowFixtureGraphs, ciFixtureContract).unowned.includes(projectOnlyRecord.path),
  'project-only unowned paths must fail rather than disappearing from the CI census');
const nonexistentWorkflowIssues = ciOwnershipIssues(multiWorkflowFixtureGraphs, {
  ...multiWorkflowContract,
  ciOnly: [...ciFixtureContract.ciOnly, { ...projectOnlyRecord, workflow: '.github/workflows/invented.yml' }],
});
expect(nonexistentWorkflowIssues.malformed.includes(projectOnlyRecord.path),
  'an invented evidence workflow must be rejected');

// Concrete relative-import owners independently reproduced by ASTRO W05.
const relativeImportOwners = [
  ['scripts/validate-app-shell.ts', 'scripts/lib/source-contract-ast.ts'],
  ['scripts/validate-app-shell.ts', 'scripts/validate-theme-contract.ts'],
  ['scripts/validate-scroll-runtime.ts', 'scripts/lib/source-contract-ast.ts'],
  ['scripts/validate-scroll-runtime.ts', 'docs/project-contract.json'],
  ['scripts/validate-project-contracts.mjs', 'scripts/lib/runtime-documentation.mjs'],
];
for (const [entry, dependency] of relativeImportOwners) {
  const graph = collectRelativeScriptImports([entry], read, repositoryPathExists);
  expect(graph.files.has(dependency), entry + ' must expose relative dependency ' + dependency);
  expect(graph.unresolved.length === 0, entry + ' relative import graph must resolve every static local dependency');
}

// Build/paint input coverage: exact production generators, root HTML and public assets.
for (const input of [
  "index.html",
  "public/images/music/new.webp",
  "public/audio/song.mp3",
  "public/data/essays/catalog.json",
  "public/favicon-32.png",
  "search-verification.json",
  "tsconfig.json",
  "scripts/materialize-brand-art.mjs",
  "scripts/gen-essay-browser-data.ts",
  "scripts/gen-community-targets.ts",
  "scripts/supplementary-poet-artifacts.ts",
  "scripts/memory-place-artifacts.ts",
  "scripts/merge-certification-timeouts.mjs",
  "qa/reference/approved-brand/reference.b64"
]) {
  const scope = classifyChangedFiles([input], contract);
  expect(scope.lanes['site-browser-release'].required, input + ': browser evidence is required');
  expect(scope.lanes['brand-painted-contrast'].required, input + ': painted evidence is required');
}
for (const input of ["scripts/run-webkit-home-reveal-process-isolated.mjs","scripts/qa-github-failure-reporter.mjs","scripts/validate-browser-runtime.ts"]) {
  expect(classifyChangedFiles([input], contract).lanes['site-browser-release'].required, input + ': browser evidence owner is required');
}
for (const input of ['README.md', 'docs/research/example.md', 'suno/clips/ANIMATION.md', 'suno/covers/AGENT.md']) {
  expect(Object.values(classifyChangedFiles([input], contract).lanes).every(lane => !lane.required), input + ': documentation control must not start conditional lanes');
}
const browserWorkflowText = read('.github/workflows/manual-browser-qa.yml');
const canonicalBrowserJobs = browserWorkflowText.slice(browserWorkflowText.indexOf('\njobs:\n')).split('\n')
  .filter(line => /^  [a-z0-9-]+:\s*$/.test(line)).map(line => line.trim().slice(0, -1));
expect(JSON.stringify(canonicalBrowserJobs) === JSON.stringify(contract.lanes['site-browser-release'].requiredJobs), 'required browser job inventory must match canonical workflow job IDs');

// A workflow-level success may contain skipped jobs or refer to another PR.
const expectedBrowserJobs = ["browser-qa","analytics-route-qa","webkit-home-reveal-qa","premium-home-qa","premium-iphone-critical-qa"];
expect(JSON.stringify(contract.lanes['site-browser-release'].requiredJobs) === JSON.stringify(expectedBrowserJobs), 'browser certification must require all five actual canonical jobs');
const fixtureHead = 'a'.repeat(40);
const fixtureBase = 'b'.repeat(40);
const fixturePR = { number: 42, head: { sha: fixtureHead, ref: 'fix/reader', repo: { id: 1 } }, base: { sha: fixtureBase, ref: 'main', repo: { id: 1 } } };
const fixtureIdentity = readCertificationIdentity({ pull_request: fixturePR }, fixtureHead);
const fixtureRun = { id: 100, head_sha: fixtureHead, head_branch: 'fix/reader', head_repository: { id: 1 }, event: 'pull_request', created_at: '2026-01-01T00:00:00Z', pull_requests: [fixturePR] };
const otherRun = { ...fixtureRun, id: 101, created_at: '2026-01-02T00:00:00Z', pull_requests: [{ ...fixturePR, number: 43 }] };
expect(latestMatchingRun({ workflow_runs: [otherRun, fixtureRun] }, fixtureIdentity, 'pull_request')?.id === 100, 'newer different PR sharing head must not shadow exact PR');
expect(latestMatchingRun({ workflow_runs: [otherRun] }, fixtureIdentity, 'pull_request') === null, 'different PR must not certify');
expect(latestMatchingRun({ workflow_runs: [{ ...fixtureRun, pull_requests: [{ ...fixturePR, base: { ...fixturePR.base, sha: 'c'.repeat(40) } }] }] }, fixtureIdentity, 'pull_request') === null, 'different base must not certify');
const fixtureJobs = expectedBrowserJobs.map(name => ({ name, run_id: 100, head_sha: fixtureHead, status: 'completed', conclusion: 'success' }));
try { assertRequiredJobs({ total_count: fixtureJobs.length, jobs: fixtureJobs }, fixtureRun, expectedBrowserJobs); }
catch (error) { failures.push('valid canonical job inventory rejected: ' + error.message); }
for (const [label, rows] of [
  ['skipped', fixtureJobs.map((job, i) => i ? job : { ...job, conclusion: 'skipped' })],
  ['missing', fixtureJobs.slice(1)],
  ['wrong run', fixtureJobs.map((job, i) => i ? job : { ...job, run_id: 101 })],
  ['wrong head', fixtureJobs.map((job, i) => i ? job : { ...job, head_sha: fixtureBase })],
  ['duplicate', [...fixtureJobs, fixtureJobs[0]]],
]) {
  let rejected = false;
  try { assertRequiredJobs({ total_count: rows.length, jobs: rows }, fixtureRun, expectedBrowserJobs); }
  catch { rejected = true; }
  expect(rejected, 'canonical job evidence must reject ' + label);
}

const waiter = read('scripts/wait-for-workflow-certification.mjs');
for (const token of [
  'path.posix.basename(workflowFile)',
  'head_sha',
  'event: lane.event',
  'run.head_sha !== headSha',
  "run.status === 'completed'",
  "run.conclusion !== 'success'",
  'GITHUB_TOKEN',
  'GITHUB_EVENT_PATH',
  'latestMatchingRun',
  'assertRequiredJobs',
]) {
  expect(waiter.includes(token), `workflow waiter lost exact-head/terminal invariant: ${token}`);
}

const packageJson = JSON.parse(read('package.json'));
expect(packageJson.scripts?.['validate:merge-certification'] === 'node scripts/validate-merge-certification.mjs', 'package.json must expose validate:merge-certification');
expect(packageJson.scripts?.check?.includes('npm run validate:merge-certification'), 'repository check must execute validate:merge-certification');
const ci = read('.github/workflows/ci.yml');
expect(ci.includes('Validate conditional exact-head merge certification contract'), 'CI / verify must expose merge-certification validation explicitly');
expect(ci.includes('run: npm run validate:merge-certification'), 'CI / verify must execute validate:merge-certification directly');

if (failures.length) {
  console.error('merge certification contract: FAILED');
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}
console.log(`merge certification contract: OK lanes=${Object.keys(contract.lanes ?? {}).length}`);
