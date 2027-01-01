import fs from 'node:fs';
import { suites } from './run-webkit-process-isolated.mjs';
import path from 'node:path';

const testedSha = process.env.TESTED_SHA;
if (!testedSha || !/^[0-9a-f]{40}$/i.test(testedSha)) {
  throw new Error('TESTED_SHA must be the exact 40-character tested commit');
}

const manifestPath = path.resolve('qa-artifacts/webkit-base-contours.jsonl');
const rows = fs.readFileSync(manifestPath, 'utf8')
  .split(/\r?\n/)
  .filter(Boolean)
  .map((line, index) => {
    try {
      return JSON.parse(line);
    } catch (error) {
      throw new Error(`Invalid JSONL record at line ${index + 1}: ${error.message}`);
    }
  });

const expectedCount = suites.length;
if (expectedCount !== 33) throw new Error('Review the exact Safari suite inventory before changing its count');
if (rows.length !== expectedCount * 2) {
  throw new Error(`Expected ${expectedCount} START/terminal pairs (${expectedCount * 2} records), found ${rows.length}`);
}

const contourIds = new Set();
for (let index = 0; index < expectedCount; index += 1) {
  const start = rows[index * 2];
  const terminal = rows[index * 2 + 1];
  const expectedIndex = index + 1;
  if (start.phase !== 'START' || terminal.phase !== 'PASS') {
    throw new Error(`Contour ${expectedIndex} must have adjacent START/PASS records; got ${start.phase}/${terminal.phase}`);
  }
  if (start.tested_sha !== testedSha || terminal.tested_sha !== testedSha) {
    throw new Error(`Contour ${expectedIndex} manifest SHA does not match TESTED_SHA`);
  }
  if (start.contour_index !== expectedIndex || terminal.contour_index !== expectedIndex ||
      start.contour_count !== expectedCount || terminal.contour_count !== expectedCount ||
      start.contour_id !== terminal.contour_id) {
    throw new Error(`Contour ${expectedIndex} identity/index/count mismatch`);
  }
  if (start.contour_id !== suites[index].id) {
    throw new Error(`Contour ${expectedIndex} must be ${suites[index].id}, got ${start.contour_id}`);
  }
  if (!start.contour_id || contourIds.has(start.contour_id)) {
    throw new Error(`Contour ${expectedIndex} has a missing or duplicate ID`);
  }
  contourIds.add(start.contour_id);
  if (!Number.isInteger(start.process_id) || start.process_id <= 0 ||
      !Number.isInteger(terminal.process_id) || terminal.process_id !== start.process_id) {
    throw new Error(`Contour ${expectedIndex} process ID is missing or inconsistent`);
  }
  if (!Number.isFinite(terminal.elapsed_ms) || terminal.elapsed_ms < 0 ||
      terminal.exit_status !== 0 || terminal.signal !== null) {
    throw new Error(`Contour ${expectedIndex} terminal process result is not a clean PASS`);
  }
  if (!Number.isFinite(Date.parse(start.started_at)) || !Number.isFinite(Date.parse(terminal.completed_at))) {
    throw new Error(`Contour ${expectedIndex} timestamps are invalid`);
  }
}

console.log(`Validated ${expectedCount} exact-SHA WebKit contour START/PASS pairs in ${manifestPath}`);
