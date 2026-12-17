import assert from 'node:assert/strict';
import test from 'node:test';
import { runProcessGroup } from '../lib/process-group-runner.mjs';

const linuxOnly = { skip: process.platform !== 'linux' };

test('captures successful child output without needing group cleanup', linuxOnly, async () => {
  const result = await runProcessGroup(process.execPath, ['-e', 'process.stdout.write("ok")'], {
    timeoutMs: 2000,
    forwardOutput: false,
    captureOutput: true,
  });
  assert.equal(result.status, 0);
  assert.equal(result.stdout, 'ok');
  assert.equal(result.timedOut, false);
  assert.equal(result.processGroupCleaned, true);
  assert.equal(result.cleanupAttempted, false);
  assert.equal(result.cleanupSignal, null);
});

test('timeout terminates the child and its inherited process-group descendants', linuxOnly, async () => {
  const childCode = [
    "const { spawn } = require('node:child_process');",
    "spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
    "setInterval(() => {}, 1000);",
  ].join(' ');
  const result = await runProcessGroup(process.execPath, ['-e', childCode], {
    timeoutMs: 200,
    killGraceMs: 200,
    forwardOutput: false,
    captureOutput: true,
  });
  assert.equal(result.status, null);
  assert.equal(result.timedOut, true);
  assert.equal(result.error?.code, 'ETIMEDOUT');
  assert.equal(result.processGroupCleaned, true);
  assert.equal(result.cleanupAttempted, true);
  assert.equal(result.cleanupSignal, 'SIGTERM');
});

test('normal parent exit cannot leave a descendant behind', linuxOnly, async () => {
  const childCode = [
    "const { spawn } = require('node:child_process');",
    "const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
    "child.unref();",
    "process.stdout.write('parent-done');",
  ].join(' ');
  const result = await runProcessGroup(process.execPath, ['-e', childCode], {
    timeoutMs: 2000,
    killGraceMs: 200,
    forwardOutput: false,
    captureOutput: true,
  });
  assert.equal(result.status, 0);
  assert.equal(result.stdout, 'parent-done');
  assert.equal(result.processGroupCleaned, true);
  assert.equal(result.cleanupAttempted, true);
  assert.equal(result.cleanupSignal, 'SIGTERM');
});
