import { readdirSync, readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function processGroupHasLiveMembers(processGroupId) {
  for (const entry of readdirSync('/proc')) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const stat = readFileSync('/proc/' + entry + '/stat', 'utf8');
      const closeParen = stat.lastIndexOf(')');
      if (closeParen < 0) continue;
      const fields = stat.slice(closeParen + 2).trim().split(/\s+/);
      const state = fields[0];
      const groupId = Number(fields[2]);
      // Zombies have released their resources and cannot be reaped by this
      // process after the original parent exits; only live descendants count.
      if (groupId === processGroupId && state !== 'Z' && state !== 'X') return true;
    } catch {
      // The process may exit between readdir and reading /proc/<pid>/stat.
    }
  }
  return false;
}

function signalProcessGroup(pid, signal) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(-pid, signal);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    throw error;
  }
}

async function waitForProcessGroupExit(pid, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!processGroupHasLiveMembers(pid)) return true;
    await sleep(50);
  }
  return !processGroupHasLiveMembers(pid);
}

async function terminateProcessGroup(pid, graceMs, cleanup) {
  if (!processGroupHasLiveMembers(pid)) return true;
  cleanup.attempted = true;
  cleanup.signal = 'SIGTERM';
  signalProcessGroup(pid, 'SIGTERM');
  if (await waitForProcessGroupExit(pid, graceMs)) return true;
  cleanup.escalated = true;
  cleanup.signal = 'SIGKILL';
  signalProcessGroup(pid, 'SIGKILL');
  return waitForProcessGroupExit(pid, 1000);
}

/**
 * Run one Linux CI command in a dedicated process group. On timeout, output
 * overflow, or leaked descendants, terminate the entire group and report
 * whether any live member remains. Xvfb and Playwright descendants inherit
 * this group; exited zombies are not treated as live leaked processes.
 */
export async function runProcessGroup(command, args, {
  cwd = process.cwd(),
  env = process.env,
  timeoutMs = 120_000,
  killGraceMs = 5_000,
  maxBuffer = 10 * 1024 * 1024,
  forwardOutput = true,
  captureOutput = false,
} = {}) {
  if (process.platform !== 'linux') {
    throw new Error('runProcessGroup is only supported on Linux CI');
  }

  const startedAt = Date.now();
  const stdoutChunks = [];
  const stderrChunks = [];
  let stdoutBytes = 0;
  let stderrBytes = 0;
  let overflow = false;
  let timedOut = false;
  let spawnError = null;
  let timeoutTimer;
  let killTimer;
  let terminationStarted = false;
  let childClosed = false;
  const cleanup = { attempted: false, signal: null, escalated: false };

  const child = spawn(command, args, {
    cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });

  const stopGroup = () => {
    if (terminationStarted || !child.pid || childClosed) return;
    terminationStarted = true;
    cleanup.attempted = true;
    cleanup.signal = 'SIGTERM';
    signalProcessGroup(child.pid, 'SIGTERM');
    killTimer = setTimeout(() => {
      cleanup.escalated = true;
      cleanup.signal = 'SIGKILL';
      signalProcessGroup(child.pid, 'SIGKILL');
    }, killGraceMs);
  };

  const capture = (chunks, chunk, stream) => {
    if (forwardOutput) {
      (stream === 'stdout' ? process.stdout : process.stderr).write(chunk);
    }
    if (!captureOutput || overflow) return;
    if (stdoutBytes + stderrBytes + chunk.length > maxBuffer) {
      overflow = true;
      stopGroup();
      return;
    }
    chunks.push(chunk);
    if (stream === 'stdout') stdoutBytes += chunk.length;
    else stderrBytes += chunk.length;
  };

  child.stdout.on('data', chunk => capture(stdoutChunks, chunk, 'stdout'));
  child.stderr.on('data', chunk => capture(stderrChunks, chunk, 'stderr'));

  const closed = await new Promise(resolve => {
    child.once('error', error => { spawnError = error; });
    child.once('close', (code, signal) => {
      childClosed = true;
      clearTimeout(timeoutTimer);
      if (killTimer) clearTimeout(killTimer);
      resolve({ code, signal });
    });
    timeoutTimer = setTimeout(() => {
      timedOut = true;
      stopGroup();
    }, timeoutMs);
  });

  let processGroupCleaned = !child.pid || await waitForProcessGroupExit(child.pid, 250);
  if (!processGroupCleaned) {
    processGroupCleaned = await terminateProcessGroup(child.pid, killGraceMs, cleanup);
  }

  const stdout = captureOutput ? Buffer.concat(stdoutChunks).toString('utf8') : '';
  const stderr = captureOutput ? Buffer.concat(stderrChunks).toString('utf8') : '';
  let error = spawnError
    ? { code: spawnError.code ?? 'SPAWN_ERROR', message: spawnError.message }
    : null;

  if (overflow) {
    error = { code: 'ENOBUFS', message: `Output exceeded ${maxBuffer} bytes; process group termination attempted` };
  } else if (timedOut) {
    error = { code: 'ETIMEDOUT', message: `${command} exceeded ${timeoutMs}ms; process group termination attempted` };
  } else if (!processGroupCleaned) {
    error = { code: 'EPROCESSGROUPLEAK', message: 'Live child process group members remained after SIGTERM/SIGKILL' };
  }

  return {
    status: error ? null : closed.code,
    signal: closed.signal,
    stdout,
    stderr,
    error,
    durationMs: Date.now() - startedAt,
    timedOut,
    overflow,
    processGroupCleaned,
    cleanupAttempted: cleanup.attempted,
    cleanupSignal: cleanup.signal,
    cleanupEscalated: cleanup.escalated,
    pid: child.pid,
  };
}
