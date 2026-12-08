import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const CONTRACT_PATH = 'docs/merge-certification.json';
const OFFLINE_LANE = 'hall-pushkin-offline-exhibit';
const VISUAL_LANE = 'hall-pushkin-visual-remediation';
const WEB_RUNTIME_LANE = 'hall-web-runtime-proof';
const BRAND_CONTRAST_LANE = 'brand-painted-contrast';
const SITE_BROWSER_LANE = 'site-browser-release';

function escapeRegexChar(char) {
  return /[\\^$.*+?()[\]{}|]/.test(char) ? `\\${char}` : char;
}

export function globToRegExp(pattern) {
  let source = '^';
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];
    if (char === '*') {
      if (pattern[index + 1] === '*') {
        source += '.*';
        index += 1;
      } else {
        source += '[^/]*';
      }
      continue;
    }
    if (char === '?') {
      source += '[^/]';
      continue;
    }
    source += escapeRegexChar(char);
  }
  source += '$';
  return new RegExp(source, 's');
}

export function loadMergeCertificationContract(root = process.cwd()) {
  return JSON.parse(fs.readFileSync(path.join(root, CONTRACT_PATH), 'utf8'));
}

export function classifyChangedFiles(changedFiles, contract) {
  // Git supplies repository-relative, slash-separated paths. Preserve their identity.
  const normalizedFiles = [...new Set(changedFiles)].sort();
  const lanes = {};
  for (const [laneId, lane] of Object.entries(contract.lanes ?? {})) {
    const regexes = (lane.paths ?? []).map((pattern) => [pattern, globToRegExp(pattern)]);
    const matches = [];
    for (const file of normalizedFiles) {
      const matchedPattern = regexes.find(([, regex]) => regex.test(file))?.[0];
      if (matchedPattern) matches.push({ file, pattern: matchedPattern });
    }
    lanes[laneId] = { required: matches.length > 0, matches, workflowFile: lane.workflowFile, event: lane.event };
  }
  return { changedFiles: normalizedFiles, lanes };
}

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith('--')) throw new Error(`Unexpected argument: ${token}`);
    const key = token.slice(2);
    const value = argv[index + 1];
    if (!value || value.startsWith('--')) throw new Error(`Missing value for --${key}`);
    args[key] = value;
    index += 1;
  }
  return args;
}

function requireExactSha(value, label) {
  if (!/^[0-9a-f]{40}$/.test(value ?? '')) throw new Error(`${label} must be an exact 40-character lowercase commit SHA`);
  return value;
}

function changedFilesFromGit(baseSha, headSha) {
  return execFileSync('git', ['diff', '--no-renames', '--name-only', '-z', `${baseSha}...${headSha}`], { encoding: 'utf8' })
    .split('\0').filter(Boolean);
}

function appendOutput(file, key, value) {
  if (file) fs.appendFileSync(file, `${key}=${value}\n`);
}

function appendSummary(file, report) {
  if (!file) return;
  const lines = [
    '### Merge certification scope', '',
    `Exact head: \`${report.headSha}\``,
    `Base: \`${report.baseSha}\``, '',
    '| Conditional lane | Required | Matching files |',
    '| --- | --- | --- |',
  ];
  for (const [laneId, lane] of Object.entries(report.lanes)) {
    const matched = lane.matches.map((match) => `<code>${JSON.stringify(match.file).slice(1, -1).replace(/[&<>|]/g, (char) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '|': '&#124;'}[char]))}</code>`).join('<br>') || '—';
    lines.push(`| ${laneId} | ${lane.required ? 'yes' : 'no'} | ${matched} |`);
  }
  fs.appendFileSync(file, `${lines.join('\n')}\n`);
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const baseSha = requireExactSha(args.base, '--base');
  const headSha = requireExactSha(args.head, '--head');
  const contract = loadMergeCertificationContract();
  const report = { baseSha, headSha, ...classifyChangedFiles(changedFilesFromGit(baseSha, headSha), contract) };
  const offline = report.lanes[OFFLINE_LANE];
  const visual = report.lanes[VISUAL_LANE];
  const webRuntime = report.lanes[WEB_RUNTIME_LANE];
  const contrast = report.lanes[BRAND_CONTRAST_LANE];
  const siteBrowser = report.lanes[SITE_BROWSER_LANE];
  if (!offline) throw new Error(`merge certification contract is missing ${OFFLINE_LANE}`);
  if (!visual) throw new Error(`merge certification contract is missing ${VISUAL_LANE}`);
  if (!webRuntime) throw new Error(`merge certification contract is missing ${WEB_RUNTIME_LANE}`);
  if (!contrast) throw new Error(`merge certification contract is missing ${BRAND_CONTRAST_LANE}`);
  if (!siteBrowser) throw new Error(`merge certification contract is missing ${SITE_BROWSER_LANE}`);

  fs.writeFileSync('merge-certification-scope.json', `${JSON.stringify(report, null, 2)}\n`);
  appendOutput(process.env.GITHUB_OUTPUT, 'tested_sha', headSha);
  appendOutput(process.env.GITHUB_OUTPUT, 'hall_offline_required', offline.required ? 'true' : 'false');
  appendOutput(process.env.GITHUB_OUTPUT, 'hall_visual_required', visual.required ? 'true' : 'false');
  appendOutput(process.env.GITHUB_OUTPUT, 'hall_web_runtime_required', webRuntime.required ? 'true' : 'false');
  appendOutput(process.env.GITHUB_OUTPUT, 'brand_contrast_required', contrast.required ? 'true' : 'false');
  appendOutput(process.env.GITHUB_OUTPUT, 'browser_qa_required', siteBrowser.required ? 'true' : 'false');
  appendSummary(process.env.GITHUB_STEP_SUMMARY, report);
  console.log(JSON.stringify(report, null, 2));
}

const invokedAsScript = process.argv[1]
  && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedAsScript) {
  try { main(); } catch (error) {
    console.error(error instanceof Error ? error.stack : error);
    process.exit(1);
  }
}
