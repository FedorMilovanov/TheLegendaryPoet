import { test } from 'node:test';
import assert from 'node:assert/strict';
import Reporter, { hostSchedulingSnapshot } from '../qa-github-failure-reporter.mjs';

function report(outcome, errors = []) {
  const reporter = new Reporter();
  reporter.onBegin({}, { allTests: () => [{
    outcome: () => outcome,
    titlePath: () => ['Safari', 'name, with: punctuation'],
    location: { file: `${process.cwd()}/qa/example.spec.mjs`, line: 12 },
    results: [{ errors }],
  }] });
  const output = [];
  const original = console.error;
  console.error = (message) => output.push(message);
  try { reporter.onEnd(); } finally { console.error = original; }
  return output;
}

for (const outcome of ['expected', 'skipped']) {
  test(`${outcome} tests produce no failure annotations`, () => assert.deepEqual(report(outcome), []));
}
test('unexpected failure includes location and escaped diagnostic, without ANSI', () => {
  const [message] = report('unexpected', [{ message: '\u001b[31mExpected 4.5\nReceived 4.08%\r\n::error::not a new command\u001b[0m' }]);
  assert.match(message, /^::error file=qa\/example.spec.mjs,line=12,title=unexpected/);
  assert.match(message, /name%2C with%3A punctuation/);
  assert.match(message, /Expected 4.5%0AReceived 4.08%25%0D%0A::error::/);
  assert.ok(!message.includes('\n') && !message.includes('\u001b'));
});
test('flaky outcomes remain visible under strict CI fail-on-flaky policy', () => {
  assert.match(report('flaky', [{ message: 'First attempt failed' }])[0], /title=flaky/);
});
test('diagnostic size is bounded and empty failures still report', () => {
  assert.ok(report('unexpected', [{ message: 'x'.repeat(9000) }])[0].length < 8300);
  assert.match(report('unexpected')[0], /Final test outcome: unexpected/);
});

test('host scheduling snapshot retains aggregate Linux pressure and current cgroup counters', () => {
  const fixtures = new Map([
    ['/proc/self/cgroup', '0::/runner.slice\n'],
    ['/proc/stat', 'cpu 10 20 30 40 50 60 70 80 90 100\ncpu0 1 2 3\n'],
    ['/proc/pressure/cpu', 'some avg10=1.00 total=40\n'],
    ['/sys/fs/cgroup/runner.slice/cpu.stat', 'usage_usec 120\nnr_throttled 2\nthrottled_usec 30\n'],
    ['/sys/fs/cgroup/runner.slice/cpu.max', '200000 100000\n'],
    ['/sys/fs/cgroup/runner.slice/cpu.pressure', 'some avg10=2.00 total=60\n'],
  ]);
  const snapshot = hostSchedulingSnapshot({ platform: 'linux',
    read: file => { assert.ok(fixtures.has(file)); return fixtures.get(file); },
    now: () => 123, monotonic: () => 456.4 });
  assert.deepEqual(snapshot, { at: 123, monotonicMs: 456,
    hostCpu: 'cpu 10 20 30 40 50 60 70 80 90 100',
    hostCpuPressure: 'some avg10=1.00 total=40',
    cgroupCpuStat: 'usage_usec 120\nnr_throttled 2\nthrottled_usec 30',
    cgroupCpuMax: '200000 100000', cgroupCpuPressure: 'some avg10=2.00 total=60' });
});

test('missing counters and unsafe cgroup paths remain diagnostic-only', () => {
  const seen = [];
  const snapshot = hostSchedulingSnapshot({ platform: 'linux', read: file => {
    seen.push(file);
    if (file === '/proc/self/cgroup') return '0::/../../outside';
    throw new Error('unavailable');
  } });
  assert.deepEqual(seen, ['/proc/self/cgroup', '/proc/stat', '/proc/pressure/cpu']);
  for (const key of ['hostCpu', 'hostCpuPressure', 'cgroupCpuStat', 'cgroupCpuMax', 'cgroupCpuPressure']) {
    assert.equal(snapshot[key], null);
  }
  assert.equal(hostSchedulingSnapshot({ platform: 'win32', read: () => assert.fail('unexpected read') }), null);
});

test('reporter records failed original attempt, not successful retry or expected failure', t => {
  const reporter = new Reporter();
  let sample = 0;
  reporter.captureHostSnapshot = () => ({ at: ++sample });
  const logs = [];
  t.mock.method(console, 'log', line => logs.push(line));
  const testCase = { expectedStatus: 'passed', titlePath: () => ['iphone-safari', 'fixture'] };
  const failed = { status: 'timedOut', retry: 0, duration: 45000 };
  reporter.onTestBegin(testCase, failed);
  reporter.onTestEnd(testCase, failed);
  const passed = { status: 'passed', retry: 1, duration: 100 };
  reporter.onTestBegin(testCase, passed);
  reporter.onTestEnd(testCase, passed);
  const expected = { ...testCase, expectedStatus: 'failed' };
  const known = { status: 'failed', retry: 0, duration: 100 };
  reporter.onTestBegin(expected, known);
  reporter.onTestEnd(expected, known);
  assert.equal(logs.length, 1);
  assert.deepEqual(JSON.parse(logs[0].slice('WEBKIT_TEST_HOST_SCHEDULING '.length)), {
    test: 'iphone-safari > fixture', retry: 0, status: 'timedOut', durationMs: 45000,
    before: { at: 1 }, after: { at: 2 },
  });
});
