import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { runtimeDocumentationFacts, validateFactTable } from './lib/runtime-documentation.mjs';

const root = process.cwd();
const failures = [];
const contractPath = path.join(root, 'docs', 'project-contract.json');
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), 'utf8');
const exists = (relativePath) => fs.existsSync(path.join(root, relativePath));
const fail = (message) => failures.push(message);
const assert = (condition, message) => { if (!condition) fail(message); };

if (!fs.existsSync(contractPath)) {
  throw new Error('project contracts: docs/project-contract.json is missing');
}

const contract = JSON.parse(fs.readFileSync(contractPath, 'utf8'));
assert(contract.schemaVersion === 1, 'project contract schemaVersion must be 1');
assert(read('.nvmrc').trim() === String(contract.runtime.recommendedNodeMajor), '.nvmrc must match the recommended Node major');

const governance = contract.governance ?? {};
const packageManifest = JSON.parse(read('package.json'));
const packageLock = JSON.parse(read('package-lock.json'));
const lockRoot = packageLock.packages?.[''] ?? {};

assert(typeof governance.packageName === 'string' && governance.packageName.length > 0, 'governance.packageName must be registered');
assert(typeof governance.packageVersion === 'string' && governance.packageVersion.length > 0, 'governance.packageVersion must be registered');
assert(governance.private === true, 'governance.private must remain true');
assert(governance.license === 'UNLICENSED', 'governance.license must remain UNLICENSED unless an owner-approved licence change updates the contract');
assert(typeof governance.nodeEngine === 'string' && governance.nodeEngine.length > 0, 'governance.nodeEngine must be registered');
assert(typeof governance.releasePolicy === 'string' && governance.releasePolicy.length > 0, 'governance.releasePolicy must be registered');
assert(governance.productionAuthority === 'exact verified source main SHA', 'production authority must remain the exact verified source main SHA');

assert(packageManifest.name === governance.packageName, 'package.json name must match governance.packageName');
assert(packageManifest.version === governance.packageVersion, 'package.json version must match governance.packageVersion');
assert(packageManifest.private === governance.private, 'package.json private flag must match governance.private');
assert(packageManifest.license === governance.license, 'package.json license must match governance.license');
assert(packageManifest.engines?.node === governance.nodeEngine, 'package.json Node engine must match governance.nodeEngine');
assert(packageManifest.homepage === contract.canonicalUrl, 'package.json homepage must match the canonical URL');
assert(packageManifest.repository?.url === 'git+https://github.com/FedorMilovanov/TheLegendaryPoet.git', 'package.json repository must identify the governed source repository');
assert(packageLock.name === governance.packageName, 'package-lock.json top-level name must match governance.packageName');
assert(packageLock.version === governance.packageVersion, 'package-lock.json top-level version must match governance.packageVersion');
assert(lockRoot.name === governance.packageName, 'package-lock root name must match governance.packageName');
assert(lockRoot.version === governance.packageVersion, 'package-lock root version must match governance.packageVersion');
assert(lockRoot.license === governance.license, 'package-lock root license must match governance.license');
assert(lockRoot.engines?.node === governance.nodeEngine, 'package-lock root Node engine must match governance.nodeEngine');

// Node declarations describe the minimum supported runtime, not the newest available runtime.
const minimumNodeMajor = /^([0-9]+)\./.exec(contract.runtime.minimumNode)?.[1];
const nodeTypesPin = packageManifest.devDependencies?.['@types/node'];
const nodeTypesMajor = /^([0-9]+)\.[0-9]+\.[0-9]+$/.exec(nodeTypesPin ?? '')?.[1];
assert(Boolean(minimumNodeMajor) && nodeTypesMajor === minimumNodeMajor, '@types/node must be an exact pin on the minimum supported Node major');
assert(lockRoot.devDependencies?.['@types/node'] === nodeTypesPin, 'package-lock root @types/node pin must match package.json');
assert(packageLock.packages?.['node_modules/@types/node']?.version === nodeTypesPin, 'locked @types/node version must match the exact declaration pin');
assert(exists(governance.releasePolicy), `release policy does not exist: ${governance.releasePolicy}`);

if (exists(governance.releasePolicy)) {
  const releasePolicy = read(governance.releasePolicy);
  for (const requiredText of [
    '`the-legendary-poet`',
    '`0.0.0-private`',
    '`UNLICENSED`',
    'exact commit SHA on source `main`',
    'expected-head-protected squash merge',
    'must not be published to npm',
  ]) {
    assert(releasePolicy.includes(requiredText), `${governance.releasePolicy} is missing required governance text: ${requiredText}`);
  }
}

const runtimePaths = Object.entries(contract.runtime)
  .filter(([, value]) => typeof value === 'string' && value.includes('/'));
for (const [key, relativePath] of runtimePaths) {
  assert(exists(relativePath), `runtime contract path ${key} does not exist: ${relativePath}`);
}


const routeContractPath = contract.runtime.routeRegistry;
const routeRuntimePath = contract.runtime.routeRuntime;
assert(routeContractPath === 'src/routes/route-contract.json', 'runtime.routeRegistry must identify the machine route contract');
assert(routeRuntimePath === 'src/routes/routeModules.ts', 'runtime.routeRuntime must identify the lazy route runtime');
if (exists(routeContractPath) && exists(routeRuntimePath)) {
  const routeContract = JSON.parse(read(routeContractPath));
  const routeRuntime = read(routeRuntimePath);
  const routes = Array.isArray(routeContract.routes) ? routeContract.routes : [];
  const redirects = Array.isArray(routeContract.redirects) ? routeContract.redirects : [];
  const notFoundProbes = Array.isArray(routeContract.notFoundProbes) ? routeContract.notFoundProbes : [];
  assert(routeContract.schemaVersion === 1, 'route contract schemaVersion must be 1');
  assert(routes.length === 14, `route contract must register 14 lazy pages, found ${routes.length}`);
  assert(new Set(routes.map((route) => route.id)).size === routes.length, 'route contract ids must be unique');
  assert(new Set(routes.map((route) => route.path)).size === routes.length, 'route contract paths must be unique');
  assert(routes.filter((route) => route.path === '*' && route.audit === 'not-found').length === 1, 'route contract must define one wildcard NotFound route');
  for (const route of routes) {
    assert(typeof route.id === 'string' && /^[a-z0-9-]+$/.test(route.id), `invalid route id: ${route.id}`);
    assert(typeof route.path === 'string' && (route.path === '*' || route.path.startsWith('/')), `invalid route path: ${route.path}`);
    assert(typeof route.module === 'string' && exists(route.module), `route module does not exist: ${route.module}`);
    assert(Number.isInteger(route.budgetBytes) && route.budgetBytes > 0, `route budget must be a positive integer: ${route.id}`);
  }
  assert(new Set(redirects.map((redirect) => redirect.from)).size === redirects.length, 'redirect sources must be unique');
  assert(!redirects.some((redirect) => redirect.from === '/articles/:id'), 'broad unknown-article redirects are forbidden');
  assert(notFoundProbes.includes('/articles/route-audit-legacy'), 'route contract must preserve an unknown article NotFound probe');
  assert(routeRuntime.includes("import routeContractData from './route-contract.json'"), 'route runtime must import the machine route contract');
  assert(read('scripts/gen-sitemap.mjs').includes('src/routes/route-contract.json'), 'sitemap generator must consume the route contract');
  assert(read('scripts/validate-build-output.ts').includes('src/routes/route-contract.json'), 'build budgets must consume the route contract');
  assert(read('qa/site-route-integrity.spec.mjs').includes('src/routes/route-contract.json'), 'route QA must consume the route contract');
}

const authoritative = contract.documentation.authoritative ?? [];
const editorialAuthority = contract.documentation.editorialAuthority ?? [];
const historical = contract.documentation.historical ?? [];
const supersededTechnical = contract.documentation.supersededTechnicalDocuments ?? [];
for (const relativePath of [...authoritative, ...editorialAuthority, ...historical, ...supersededTechnical]) {
  assert(exists(relativePath), `document registry path does not exist: ${relativePath}`);
}
const overlap = authoritative.filter((entry) => historical.includes(entry));
assert(overlap.length === 0, `documents cannot be both runtime-authoritative and historical: ${overlap.join(', ')}`);
for (const entry of supersededTechnical) {
  assert(exists(entry), `superseded technical document does not exist: ${entry}`);
}
assert(authoritative.includes(contract.documentation.currentState), 'currentState must be authoritative');
assert(authoritative.includes(governance.releasePolicy), 'releasePolicy must be authoritative');

const architecture = contract.architecture ?? {};
const auditAuthority = architecture.auditAuthority;
const openLaneIdsConfigured = Array.isArray(architecture.openLaneIds);
const openLaneIds = openLaneIdsConfigured ? architecture.openLaneIds : [];
const openLaneStart = architecture.currentStateOpenLaneStart;
const openLaneEnd = architecture.currentStateOpenLaneEnd;
const forbiddenClaimsConfigured = Array.isArray(architecture.forbiddenCurrentStateClaims);
const forbiddenCurrentStateClaims = forbiddenClaimsConfigured ? architecture.forbiddenCurrentStateClaims : [];

assert(
  typeof auditAuthority === 'string' && auditAuthority.startsWith('FedorMilovanov/AuditRepo/'),
  'architecture.auditAuthority must point to the governed AuditRepo project path',
);
assert(openLaneIdsConfigured, 'architecture.openLaneIds must be an array');
assert(
  openLaneIds.every((id) => typeof id === 'string' && /^TLP-[A-Z]+-\d{3}$/.test(id)),
  'architecture.openLaneIds must contain canonical TLP IDs',
);
assert(new Set(openLaneIds).size === openLaneIds.length, 'architecture.openLaneIds must not contain duplicates');
assert(
  typeof openLaneStart === 'string' && typeof openLaneEnd === 'string' && openLaneStart !== openLaneEnd,
  'architecture must define distinct current-state open-lane markers',
);
assert(forbiddenClaimsConfigured, 'architecture.forbiddenCurrentStateClaims must be an array');

const currentStatePath = contract.documentation.currentState;
const currentStateText = read(currentStatePath);
assert(currentStateText.includes(auditAuthority), `${currentStatePath} must name the AuditRepo authority path`);

const openLaneStartIndex = typeof openLaneStart === 'string' ? currentStateText.indexOf(openLaneStart) : -1;
const openLaneEndIndex = typeof openLaneEnd === 'string' ? currentStateText.indexOf(openLaneEnd) : -1;
assert(openLaneStartIndex >= 0, `${currentStatePath} is missing the open-lane start marker`);
assert(openLaneEndIndex > openLaneStartIndex, `${currentStatePath} is missing or misorders the open-lane end marker`);

if (openLaneStartIndex >= 0 && openLaneEndIndex > openLaneStartIndex) {
  const openLaneSection = currentStateText.slice(openLaneStartIndex + openLaneStart.length, openLaneEndIndex);
  const laneLines = openLaneSection
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^(?:\d+\.|[-*])\s+/.test(line));
  const backtickedLaneIds = [...openLaneSection.matchAll(/`(TLP-[A-Z]+-\d{3})`/g)].map((match) => match[1]);
  const everyLaneMention = [...openLaneSection.matchAll(/TLP-[A-Z]+-\d{3}/g)].map((match) => match[0]);

  assert(laneLines.length === openLaneIds.length, `open-lane section must contain exactly ${openLaneIds.length} registered entries`);
  for (const line of laneLines) {
    const ids = [...line.matchAll(/`(TLP-[A-Z]+-\d{3})`/g)].map((match) => match[1]);
    assert(ids.length === 1, `every open-lane entry must contain exactly one backticked canonical ID: ${line}`);
  }
  assert(
    JSON.stringify(backtickedLaneIds) === JSON.stringify(openLaneIds),
    `current-state open lanes must exactly match project-contract order: expected ${openLaneIds.join(', ')}, found ${backtickedLaneIds.join(', ')}`,
  );
  assert(
    everyLaneMention.length === backtickedLaneIds.length,
    'every TLP ID in the open-lane section must be represented as the canonical backticked entry ID',
  );
}

for (const claim of forbiddenCurrentStateClaims) {
  assert(typeof claim === 'string' && claim.length > 0, 'forbidden current-state claims must be non-empty strings');
  if (typeof claim === 'string' && claim.length > 0) {
    assert(!currentStateText.includes(claim), `${currentStatePath} reintroduced a closed architecture claim: ${claim}`);
  }
}

function literalWorkflowPaths(workflowText) {
  const values = [];
  const lines = workflowText.split(/\r?\n/);
  let pathsIndent = null;
  for (const line of lines) {
    const pathsMatch = line.match(/^(\s*)paths:\s*$/);
    if (pathsMatch) {
      pathsIndent = pathsMatch[1].length;
      continue;
    }
    if (pathsIndent === null) continue;
    const trimmed = line.trim();
    const indent = line.length - line.trimStart().length;
    if (trimmed && indent <= pathsIndent) {
      pathsIndent = null;
      continue;
    }
    const item = line.match(/^\s*-\s*['"]?([^'"#]+?)['"]?\s*$/);
    if (item) values.push(item[1].trim());
  }
  return values.filter((value) => !/[*!?\[\]{}]/.test(value));
}

const exceptions = contract.workflowPathExceptions ?? [];
const usedExceptions = new Set();
const workflowsDir = path.join(root, '.github', 'workflows');
for (const name of fs.readdirSync(workflowsDir).filter((entry) => /\.ya?ml$/i.test(entry))) {
  const relativePath = path.posix.join('.github/workflows', name);
  for (const watchedPath of literalWorkflowPaths(read(relativePath))) {
    if (exists(watchedPath)) continue;
    const exceptionIndex = exceptions.findIndex((entry) => entry.workflow === relativePath && entry.path === watchedPath);
    if (exceptionIndex >= 0) {
      usedExceptions.add(exceptionIndex);
      continue;
    }
    fail(`${relativePath} watches a path that does not exist: ${watchedPath}`);
  }
}
for (const [index, exception] of exceptions.entries()) {
  assert(usedExceptions.has(index), `workflow exception is no longer needed and must be removed: ${exception.workflow} -> ${exception.path}`);
  assert(/^\d{4}-\d{2}-\d{2}$/.test(exception.expiresOn ?? ''), `workflow exception needs an ISO expiry: ${exception.workflow}`);
}

const brandWorkflow = read('.github/workflows/brand-progress.yml');
for (const currentPath of [
  'src/components/SpectralBrandMark.tsx',
  'scripts/materialize-brand-art.mjs',
  'qa/reference/approved-brand/**',
]) {
  assert(brandWorkflow.includes(currentPath), `brand progress workflow must watch ${currentPath}`);
}
for (const retiredPath of ['src/components/BrandMark.tsx', 'public/brand-emblem.svg', 'public/brand-mark-micro.svg']) {
  assert(!brandWorkflow.includes(retiredPath), `brand progress workflow still watches retired ${retiredPath}`);
}

const forbiddenByFile = {
  'README.md': [
    'сейчас Google Fonts',
    'base` = `/TheLegendaryPoet/',
    'src/routes/routeModules.tsx',
    '`src/routes/routeModules.ts` — единственный lazy route registry.',
  ],
  'docs/CURRENT_STATE.md': ['src/routes/routeModules.tsx'],
};
for (const [relativePath, tokens] of Object.entries(forbiddenByFile)) {
  const text = read(relativePath);
  for (const token of tokens) {
    assert(!text.includes(token), `${relativePath} contains retired contract text: ${token}`);
  }
}

// Facts are compared to their owning contracts, not frozen prose fragments.
const hallContract = JSON.parse(read(contract.runtime.hallContract));
for (const fact of runtimeDocumentationFacts(contract, hallContract)) {
  for (const failure of validateFactTable(read(fact.path), fact)) fail(`${fact.path}: ${failure}`);
}
const restorePath = 'PROJECT_RESTORE_MASTER.md';
assert(historical.includes(restorePath) && supersededTechnical.includes(restorePath), 'restore snapshot must be registered as historical and technically superseded');
const restoreNotice = read(restorePath).split('## Restore Goal')[0];
assert(restoreNotice.includes('Historical snapshot') && restoreNotice.includes('docs/project-contract.json'), 'restore snapshot must direct readers to current authority before historical instructions');
const fixtureResult = spawnSync(process.execPath, ['--test', 'scripts/tests/runtime-documentation.test.mjs'], { encoding: 'utf8' });
assert(fixtureResult.status === 0, `runtime documentation regression fixtures failed: ${fixtureResult.error ?? ''}\n${fixtureResult.stdout ?? ''}\n${fixtureResult.stderr ?? ''}`);

if (failures.length) {
  console.error('project contracts: FAILED');
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}

console.log(`project contracts: OK (${authoritative.length} runtime docs, ${editorialAuthority.length} editorial docs, ${historical.length} historical docs, ${openLaneIds.length} open architecture lanes)`);
