import path from 'node:path';
import fs from 'node:fs';
import { stripVTControlCharacters } from 'node:util';

const escapeData = (value) => stripVTControlCharacters(String(value))
  .replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
const escapeProperty = (value) => escapeData(value).replaceAll(':', '%3A').replaceAll(',', '%2C');

// Diagnostic-only Linux scheduler evidence. These are aggregate host/cgroup
// counters, not a claim that CPU contention caused a particular product failure.
// Unavailable files are null; never change the test outcome or read arbitrary paths.
export function hostSchedulingSnapshot({ platform = process.platform, read = fs.readFileSync,
  now = Date.now, monotonic = () => performance.now() } = {}) {
  if (platform !== 'linux') return null;
  const safeRead = file => {
    try { return String(read(file, 'utf8')).trim(); } catch { return null; }
  };
  const group = safeRead('/proc/self/cgroup')?.split('\n').find(line => line.startsWith('0::'))?.slice(3);
  const root = '/sys/fs/cgroup';
  const candidate = group?.startsWith('/') ? path.posix.resolve(root, '.' + group) : null;
  const cgroup = candidate === root || candidate?.startsWith(root + '/') ? candidate : null;
  return {
    at: now(), monotonicMs: Math.round(monotonic()),
    hostCpu: safeRead('/proc/stat')?.split('\n').find(line => /^cpu\s/.test(line)) ?? null,
    hostCpuPressure: safeRead('/proc/pressure/cpu'),
    cgroupCpuStat: cgroup ? safeRead(cgroup + '/cpu.stat') : null,
    cgroupCpuMax: cgroup ? safeRead(cgroup + '/cpu.max') : null,
    cgroupCpuPressure: cgroup ? safeRead(cgroup + '/cpu.pressure') : null,
  };
}

// Keep the line reporter and exit policy authoritative. Expose final failures
// through check annotations too, when signed log/artifact delivery is unavailable.
export default class GithubFailureReporter {
  hostSnapshots = new WeakMap();
  captureHostSnapshot = hostSchedulingSnapshot;

  onTestBegin(_test, result) {
    this.hostSnapshots.set(result, this.captureHostSnapshot());
  }

  onTestEnd(test, result) {
    const before = this.hostSnapshots.get(result);
    this.hostSnapshots.delete(result);
    if (!before || result.status === test.expectedStatus || result.status === 'skipped') return;
    const after = this.captureHostSnapshot();
    // Keep each failed attempt even if its retry later passes. Do not retry
    // on pressure or treat a missing diagnostic as a failure.
    console.log('WEBKIT_TEST_HOST_SCHEDULING ' + JSON.stringify({
      test: test.titlePath().join(' > '), retry: result.retry, status: result.status,
      durationMs: result.duration, before, after,
    }));
  }

  onBegin(_config, suite) {
    this.suite = suite;
  }

  onEnd() {
    for (const test of this.suite.allTests()) {
      const outcome = test.outcome();
      if (outcome !== 'unexpected' && outcome !== 'flaky') continue;
      const errors = test.results.flatMap((result) => result.errors ?? []);
      const detail = errors.map((error) => error.message ?? error.value ?? '').join('\n');
      const title = `${outcome}: ${test.titlePath().join(' › ')}`;
      const file = path.relative(process.cwd(), test.location.file).replaceAll('\\', '/');
      const message = (detail || `Final test outcome: ${outcome}`).slice(0, 8000);
      console.error(`::error file=${escapeProperty(file)},line=${test.location.line},title=${escapeProperty(title)}::${escapeData(message)}`);
    }
  }
}
