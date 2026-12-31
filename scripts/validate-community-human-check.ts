// Behavioral regression for Turnstile script recovery: a single failed or
// stalled script load must not poison every later human-proof attempt.
import assert from 'node:assert/strict';

type ScriptElement = {
  id: string;
  src: string;
  defer: boolean;
  async: boolean;
  addEventListener: (type: string, listener: () => void) => void;
  removeEventListener: (type: string, listener: () => void) => void;
  dispatch: (type: string) => void;
  remove: () => void;
  removed: boolean;
};
type Element = {
  remove: () => void;
  setAttribute: (name: string, value: string) => void;
  style: Record<string, string>;
  removed: boolean;
};

const listeners = new Map<number, { callback: () => void; at: number }>();
let now = 0;
let nextTimer = 0;
const clock = {
  setTimeout(callback: () => void, delay: number) {
    listeners.set(++nextTimer, { callback, at: now + delay });
    return nextTimer;
  },
  clearTimeout(id: number) {
    listeners.delete(id);
  },
  advance(ms: number) {
    now += ms;
    for (const [id, task] of [...listeners]) {
      if (task.at <= now) {
        listeners.delete(id);
        task.callback();
      }
    }
  },
};

const headChildren: ScriptElement[] = [];
const bodyChildren: Element[] = [];
let turnstileRenderCount = 0;

function makeScript(): ScriptElement {
  const handlers = new Map<string, () => void>();
  const script: ScriptElement = {
    id: '',
    src: '',
    defer: false,
    async: false,
    addEventListener(type, listener) { handlers.set(type, listener); },
    removeEventListener(type, listener) {
      if (handlers.get(type) === listener) handlers.delete(type);
    },
    dispatch(type) { handlers.get(type)?.(); },
    removed: false,
    remove() {
      script.removed = true;
      const index = headChildren.indexOf(script);
      if (index >= 0) headChildren.splice(index, 1);
    },
  };
  return script;
}

Object.assign(globalThis, {
  window: {
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    location: { hostname: '127.0.0.1' },
    turnstile: undefined as
      | { render: () => string; execute: (widget: string) => void; remove: (widget: string) => void }
      | undefined,
  },
  __TLP_COMMUNITY_TEST_CONFIG__: {
    url: 'https://community.example.workers.dev',
    siteKey: 'loopback-test-site-key',
  },
});
Object.assign(globalThis, {
  document: {
    head: {
      appendChild(element: ScriptElement) {
        headChildren.push(element);
      },
    },
    body: {
      appendChild(element: Element) {
        bodyChildren.push(element);
      },
    },
    getElementById(id: string) {
      return headChildren.find((element) => element.id === id) ?? null;
    },
    createElement(tag: string) {
      if (tag === 'script') return makeScript();
      const element: Element = {
        style: {},
        removed: false,
        setAttribute() {},
        remove() {
          element.removed = true;
          const index = bodyChildren.indexOf(element);
          if (index >= 0) bodyChildren.splice(index, 1);
        },
      };
      return element;
    },
  },
});

async function importHumanCheck(caseId: string) {
  return import(`../src/utils/communityHumanCheck.ts?case=${caseId}`);
}

function installTurnstile() {
  const win = globalThis.window as typeof globalThis.window & {
    turnstile?: {
      render: (container: unknown, options: { callback: (token: string) => void }) => string;
      execute: (widget: string) => void;
      remove: (widget: string) => void;
    };
  };
  win.turnstile = {
    render(_container, options) {
      turnstileRenderCount += 1;
      activeTokenCallback = options.callback;
      return `widget-${turnstileRenderCount}`;
    },
    execute() {
      // Turnstile invokes the render option callback asynchronously.
      clock.setTimeout(() => activeTokenCallback?.('proof-ok'), 0);
    },
    remove() {},
  };
}
let activeTokenCallback: ((token: string) => void) | undefined;

function assertFreshScript(previous: ScriptElement | undefined) {
  assert.equal(headChildren.length, 1, 'a single Turnstile script must be mounted');
  const script = headChildren[0];
  assert.notEqual(script, previous, 'a failed or stalled script must be replaced, not reused');
  assert.match(script.src, /challenges\.cloudflare\.com\/turnstile\/v0\/api\.js/);
  return script;
}

// Case 1: explicit script load failure must remove the poisoned element.
{
  const { requestCommunityHumanProof } = await importHumanCheck('error');
  const pending = requestCommunityHumanProof();
  const broken = assertFreshScript(undefined);
  broken.dispatch('error');
  assert.equal(await pending, null);
  assert.equal(headChildren.length, 0, 'failed Turnstile script must be removed from head');

  const win = globalThis.window as typeof globalThis.window & { turnstile?: unknown };
  win.turnstile = undefined;
  const retry = requestCommunityHumanProof();
  const fresh = assertFreshScript(broken);
  installTurnstile();
  fresh.dispatch('load');
  await new Promise((resolve) => setImmediate(resolve));
  clock.advance(0);
  assert.equal(await retry, 'proof-ok', 'retry after a failed script load must obtain a fresh proof');
  assert.equal(bodyChildren.length, 0, 'Turnstile widget container must be removed after completion');
}

// Cover both paths separately. A previously loaded script left in the fake
// head must not accidentally turn a cold-start timeout into a warm-start test.
for (const cold of [true, false]) {
  if (cold) headChildren.splice(0);
  assert.equal(headChildren.length, cold ? 0 : 1);
  const { requestCommunityHumanProof } = await importHumanCheck(cold ? 'cold-timeout' : 'warm-timeout');
  const win = globalThis.window as typeof globalThis.window & { turnstile?: unknown };
  win.turnstile = undefined;
  const stalled = requestCommunityHumanProof();
  const original = assertFreshScript(undefined);
  assert.equal(requestCommunityHumanProof(), stalled, 'concurrent callers must share the load');
  clock.advance(4999);
  assert.equal(headChildren[0], original, 'the loader must allow the full deadline');
  clock.advance(1);
  assert.equal(headChildren.length, 0, 'timeout must remove the script before any retry');
  assert.equal(await stalled, null);
  assert.equal(headChildren.length, 0, 'stalled Turnstile script must be removed at its bounded timeout');

  const retry = requestCommunityHumanProof();
  const fresh = assertFreshScript(original);
  original.dispatch('error');
  original.dispatch('load');
  assert.equal(headChildren[0], fresh, 'late events must not discard the new script');
  installTurnstile();
  fresh.dispatch('load');
  await new Promise((resolve) => setImmediate(resolve));
  clock.advance(0);
  assert.equal(await retry, 'proof-ok', 'retry after a stalled script must obtain a fresh proof');
  assert.equal(bodyChildren.length, 0, 'Turnstile widget container must be removed after completion');
}

assert.equal(listeners.size, 0, 'no loader or widget timer may leak');
assert.equal(turnstileRenderCount, 3, 'each successful retry must render one widget');
console.log('Community human-check recovery: 0 error(s), onerror and stalled-script eviction verified.');
