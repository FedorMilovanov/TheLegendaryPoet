import { API_URL, createCommunityBackend } from './community-worker-harness';

type Store = typeof import('../../src/utils/communityStore');
type Targets = typeof import('../../src/utils/communityTargetStore');
type Listener = EventListenerOrEventListenerObject;

const STORE_KEY = 'tlp-community-feedback:v3';
const VOTER = '11111111-1111-4111-8111-111111111111';
const POET = 'anna-akhmatova';
const RATING = `rating:poet:${POET}`;
const COMMENT_SCOPE = 'comment:global';
const low = { language: 1, depth: 1, legacy: 1, truth: 1 };
const high = { language: 5, depth: 5, legacy: 5, truth: 5 };

let instance = 0;
let activeTab = '';
const listeners = new Map<string, Array<{ tab: string; type: string; listener: Listener }>>();
const values = new Map<string, string>();

function emit(type: string, matches: (tab: string) => boolean, detail: Record<string, unknown> = {}) {
  for (const entry of [...(listeners.get(type) ?? [])]) {
    if (!matches(entry.tab)) continue;
    const event = Object.assign(new Event(type), detail);
    if (typeof entry.listener === 'function') entry.listener(event); else entry.listener.handleEvent(event);
  }
}

/** Storage events reach every tab except the writer, exactly as in a browser. */
let storageEvents = true;
let writeCount = 0;
const storage = {
  get length() { return values.size; },
  clear() { values.clear(); },
  key: (index: number) => [...values.keys()][index] ?? null,
  getItem: (key: string) => values.get(key) ?? null,
  removeItem(key: string) { values.delete(key); },
  setItem(key: string, value: string) {
    if (values.get(key) === value) return;
    values.set(key, String(value));
    writeCount += 1;
    const writer = activeTab;
    if (storageEvents) queueMicrotask(() => {
      const previous = activeTab;
      emit('storage', (tab) => {
        if (tab === writer) return false;
        activeTab = tab;
        return true;
      }, { key });
      activeTab = previous;
    });
  },
};

/** One tab holds the lock at a time; waiting requests honour their abort signal. */
function createLocks() {
  const tails = new Map<string, Promise<unknown>>();
  return {
    request(name: string, second: unknown, third?: unknown) {
      const task = (third ?? second) as () => Promise<unknown>;
      const signal = third ? (second as { signal?: AbortSignal }).signal : undefined;
      const previous = tails.get(name) ?? Promise.resolve();
      const run = new Promise((resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        void previous.then(() => { if (!signal?.aborted) Promise.resolve(task()).then(resolve, reject); });
      });
      tails.set(name, run.catch(() => undefined));
      return run;
    },
  };
}

function install(withLocks: boolean) {
  const testWindow = {
    localStorage: storage,
    location: { hostname: '127.0.0.1' },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    addEventListener(type: string, listener: Listener) {
      const bucket = listeners.get(type) ?? [];
      bucket.push({ tab: activeTab, type, listener });
      listeners.set(type, bucket);
    },
    removeEventListener(type: string, listener: Listener) {
      listeners.set(type, (listeners.get(type) ?? []).filter((entry) => entry.listener !== listener));
    },
  };
  Object.defineProperty(globalThis, 'window', { configurable: true, value: testWindow });
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: withLocks ? { onLine: true, locks: createLocks() } : { onLine: true },
  });
  Object.assign(globalThis, {
    __TLP_COMMUNITY_TEST_CONFIG__: { url: API_URL, humanProof: 'turnstile-lifecycle-proof' },
  });
}

/** A fresh module instance is a tab opened (or reopened) on the shared browser storage. */
async function openTab(name: string) {
  activeTab = name;
  instance += 1;
  const store = await import(`../../src/utils/communityStore?tab=${instance}`) as Store;
  store.subscribeCommunitySync(() => undefined);
  return store;
}

let clock = 0;
const RealDate = Date;
class ShiftedDate extends RealDate {
  constructor(...args: unknown[]) {
    super(...(args.length ? args : [RealDate.now() + clock]) as [number]);
  }
  static now() { return RealDate.now() + clock; }
}

const sleep = (ms: number) => new Promise((resolve) => { setTimeout(resolve, ms); });
const rating = (store: Store, scores: Record<string, number>, targetId = POET) => store.commitRatingFeedback({
  id: store.getOwnRating(`rating:poet:${targetId}`)?.id ?? store.makeFeedbackId('rating'),
  targetType: 'poet',
  targetId,
  scores,
  createdAt: new Date().toISOString(),
}, `rating:poet:${targetId}`, VOTER);
const comment = (store: Store, text = 'Достаточно длинный комментарий читателя.') => store.commitCommentFeedback({
  id: store.makeFeedbackId('comment'),
  targetType: 'article',
  targetId: 'sergei-yesenin-1921-1925',
  author: 'Читатель',
  text,
  kind: 'literary',
  helpful: 0,
  createdAt: new Date().toISOString(),
}, COMMENT_SCOPE, VOTER);
const pending = (store: Store) => store.getCommunitySyncSnapshot().pendingCount;

export async function validateDeliveryLifecycle() {
  const failures: string[] = [];
  const nativeFetch = globalThis.fetch;
  Object.assign(globalThis, { Date: ShiftedDate });

  async function scenario(
    name: string,
    run: (context: {
      backend: ReturnType<typeof createCommunityBackend>;
      expect: (condition: unknown, message: string) => void;
    }) => Promise<void>,
    options: { locks?: boolean } = {},
  ) {
    values.clear();
    listeners.clear();
    storageEvents = true;
    clock = 0;
    const backend = createCommunityBackend();
    globalThis.fetch = backend.fetch as typeof fetch;
    install(options.locks !== false);
    const expect = (condition: unknown, message: string) => { if (!condition) failures.push(`${name}: ${message}`); };
    try {
      await run({ backend, expect });
    } catch (error) {
      failures.push(`${name}: threw ${error instanceof Error ? error.stack : String(error)}`);
    }
  }

  await scenario('work added during a flush', async ({ backend, expect }) => {
    const tab = await openTab('A');
    rating(tab, high);
    let added = false;
    backend.before = async (path) => {
      if (path !== '/v1/rating' || added) return;
      added = true;
      rating(tab, high, 'alexander-pushkin');
      rating(tab, low, 'boris-pasternak');
      void tab.flushCommunityOutbox({ interactive: true });
    };
    await tab.flushCommunityOutbox({ interactive: true });
    expect(backend.count('tlp_ratings') === 3, `ratings given in quick succession must all reach the server, stored ${backend.count('tlp_ratings')}`);
    expect(pending(tab) === 0, 'the queue must not strand work that arrived mid-flush');
  });

  await scenario('work added as a flush ends', async ({ backend, expect }) => {
    const tab = await openTab('A');
    rating(tab, high);
    let added = false;
    tab.subscribeCommunitySync(() => {
      if (added || tab.getCommunitySyncSnapshot().phase !== 'online') return;
      added = true;
      rating(tab, high, 'alexander-pushkin');
      void tab.flushCommunityOutbox({ interactive: true });
    });
    await tab.flushCommunityOutbox({ interactive: true });
    await sleep(50);
    expect(added && backend.count('tlp_ratings') === 2, 'an action in the closing moment of a flush must start its own delivery');
  });

  await scenario('reader acts during a background flush', async ({ backend, expect }) => {
    const tab = await openTab('A');
    rating(tab, high);
    const background = tab.flushCommunityOutbox({ interactive: false });
    rating(tab, high, 'alexander-pushkin');
    await Promise.all([background, tab.flushCommunityOutbox({ interactive: true })]);
    expect(backend.sent('/v1/session').length === 1, 'the reader action must be allowed to open a session');
    expect(backend.count('tlp_ratings') === 2 && pending(tab) === 0, 'joining a background flush must not discard the reader action');
  });

  await scenario('rating edited while its first version is in flight', async ({ backend, expect }) => {
    const tab = await openTab('A');
    rating(tab, high);
    let edited = false;
    let overlayAfterAck: unknown = 'unseen';
    backend.before = async (path) => {
      if (path !== '/v1/rating') return;
      if (!edited) { edited = true; rating(tab, low); return; }
      overlayAfterAck = tab.getPendingTargetOverlay('poet', POET).ratings[0]?.previousScores;
    };
    await tab.flushCommunityOutbox({ interactive: true });
    expect(JSON.stringify(overlayAfterAck) === JSON.stringify(high), 'after the first ACK the edit must replace that vote instead of counting as a second one');
    expect(JSON.stringify(backend.scores(POET)) === JSON.stringify(low), 'the latest scores must be the ones stored');
    expect(backend.count('tlp_ratings') === 1 && pending(tab) === 0, 'one reader keeps one vote');
  });

  await scenario('response lost after a committed write', async ({ backend, expect }) => {
    const tab = await openTab('A');
    comment(tab);
    rating(tab, high);
    backend.fault = (path) => (path === '/v1/comment' || path === '/v1/rating' ? 'lost-response' : null);
    await tab.flushCommunityOutbox({ interactive: true });
    expect(pending(tab) === 2, 'an unconfirmed write must stay queued');
    backend.fault = () => null;
    await tab.flushCommunityOutbox();
    expect(pending(tab) === 0, 'the retry must be acknowledged');
    expect(backend.count('tlp_comments') === 1 && backend.count('tlp_ratings') === 1, 'a retry after a lost response must not duplicate the write');
  });

  await scenario('browser restarted with queued work', async ({ backend, expect }) => {
    const before = await openTab('A');
    rating(before, low, 'boris-pasternak');
    await before.flushCommunityOutbox({ interactive: true });
    backend.fault = () => 'offline';
    rating(before, high);
    await before.flushCommunityOutbox({ interactive: true });
    backend.fault = () => null;
    listeners.clear();
    const after = await openTab('B');
    expect(pending(after) === 1, 'queued work must survive a restart');
    await sleep(1100);
    expect(backend.scores(POET) && pending(after) === 0, 'a restart must resume delivery without another reader action');
  });

  await scenario('two tabs deliver one queue', async ({ backend, expect }) => {
    const first = await openTab('A');
    const second = await openTab('B');
    activeTab = 'A';
    rating(first, high);
    rating(first, high, 'alexander-pushkin');
    await sleep(0);
    expect(pending(second) === 2, 'the other tab must see the queue');
    await Promise.all([
      first.flushCommunityOutbox({ interactive: true }),
      second.flushCommunityOutbox({ interactive: true }),
    ]);
    expect(backend.sent('/v1/rating').length === 2, `each write must be sent by one tab only, sent ${backend.sent('/v1/rating').length}`);
    expect(pending(first) === 0 && pending(second) === 0, 'both tabs must agree that the queue is empty');
    expect(second.getCommunitySyncSnapshot().phase !== 'offline', 'a tab must not stay offline after the other one delivered');
  });

  await scenario('older vote resurrected by a sleeping tab', async ({ backend, expect }) => {
    const sleeping = await openTab('A');
    rating(sleeping, low);
    const active = await openTab('B');
    storageEvents = false;
    activeTab = 'B';
    rating(active, high);
    await active.flushCommunityOutbox({ interactive: true });
    activeTab = 'A';
    await sleeping.flushCommunityOutbox({ interactive: true });
    expect(JSON.stringify(backend.scores(POET)) === JSON.stringify(high), 'a tab that slept through the edit must not restore the replaced vote');
    expect(pending(sleeping) === 0, 'the replaced vote must leave the queue');
  });

  await scenario('delivery confirmed in the other tab', async ({ backend, expect }) => {
    const first = await openTab('A');
    const second = await openTab('B');
    const seen: string[] = [];
    second.subscribeCommunityRemoteMutations((mutation) => { seen.push(`${mutation.kind}:${mutation.targetId}`); });
    activeTab = 'A';
    rating(first, high);
    await sleep(0);
    await first.flushCommunityOutbox({ interactive: true });
    await sleep(0);
    expect(backend.count('tlp_ratings') === 1 && seen.length === 1, `the other tab must refresh its counters once after the ACK, saw ${seen.length}`);
  });

  await scenario('comment limit does not hold back ratings', async ({ backend, expect }) => {
    const tab = await openTab('A');
    comment(tab, 'Первый комментарий, написанный без сети.');
    await tab.flushCommunityOutbox({ interactive: true });
    comment(tab, 'Второй комментарий сразу после первого.');
    await sleep(2);
    rating(tab, high);
    await tab.flushCommunityOutbox({ interactive: true });
    expect(backend.count('tlp_ratings') === 1, 'a comment waiting for its cooldown must not block an unrelated rating');
    expect(pending(tab) === 1 && backend.count('tlp_comments') === 1, 'the throttled comment must stay queued');
  });

  await scenario('device clock corrected backwards', async ({ backend, expect }) => {
    clock = 365 * 24 * 60 * 60_000;
    let tab = await openTab('A');
    rating(tab, low);
    comment(tab);
    clock = 0;
    const cooldown = tab.checkCooldown(COMMENT_SCOPE);
    expect(cooldown.remainingMs <= 20_000, `the comment cooldown must never exceed its own length, got ${Math.round(cooldown.remainingMs / 1000)} s`);
    await tab.flushCommunityOutbox({ interactive: true });
    expect(pending(tab) === 0, 'work queued under a wrong clock must still be delivered');
    rating(tab, high);
    expect(tab.getOwnRating(RATING)?.scores.language === 5, 'the newest vote must win over one dated in the future');
    await tab.flushCommunityOutbox({ interactive: true });
    expect(JSON.stringify(backend.scores(POET)) === JSON.stringify(high), 'a vote edited after the correction must reach the server');
    listeners.clear();
    tab = await openTab('B');
    expect(tab.checkCooldown(COMMENT_SCOPE).remainingMs <= 20_000, 'a restart must not restore a distant cooldown');
  });

  await scenario('future dates do not bounce between tabs', async ({ expect }) => {
    clock = 365 * 24 * 60 * 60_000;
    const first = await openTab('A');
    comment(first);
    const second = await openTab('B');
    clock = 0;
    activeTab = 'A';
    first.rememberHelpful('helpful:article:sergei-yesenin-1921-1925:comment-00000001');
    await sleep(60);
    writeCount = 0;
    await sleep(120);
    expect(writeCount === 0 && pending(second) === 1, `idle tabs must stop rewriting storage, wrote ${writeCount} times`);
  });

  await scenario('vote stored before the shared base was connected', async ({ backend, expect }) => {
    const id = 'rating-22222222-2222-4222-8222-222222222222';
    const at = new Date().toISOString();
    values.set(STORE_KEY, JSON.stringify({
      version: 3,
      localSnapshot: { ratings: [{ id, targetType: 'poet', targetId: POET, scores: low, createdAt: at }], comments: [] },
      outbox: [], cooldowns: {}, helpfulVotes: {}, settledOperations: {},
      ownRatings: { [RATING]: { id, scores: low, updatedAt: at } },
      updatedAt: at, lastSyncedAt: null,
    }));
    const tab = await openTab('A');
    rating(tab, high);
    expect(tab.getPendingTargetOverlay('poet', POET).ratings[0]?.previousScores === undefined, 'a vote the server never received must count as new');
    await tab.flushCommunityOutbox({ interactive: true });
    expect(backend.count('tlp_ratings') === 1, 'the vote must be stored');
  });

  await scenario('browser without Web Locks', async ({ backend, expect }) => {
    const tab = await openTab('A');
    rating(tab, high);
    await tab.flushCommunityOutbox({ interactive: true });
    rating(tab, low);
    await tab.flushCommunityOutbox({ interactive: true });
    expect(JSON.stringify(backend.scores(POET)) === JSON.stringify(low) && pending(tab) === 0, 'delivery must not depend on the lock manager');
  }, { locks: false });

  await scenario('tab frozen while it holds the delivery lock', async ({ backend, expect }) => {
    const locks = (navigator as unknown as { locks: ReturnType<typeof createLocks> }).locks;
    void locks.request('tlp-community-outbox', () => new Promise(() => undefined));
    const nativeSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = ((handler: () => void, delay?: number) => nativeSetTimeout(handler, Math.min(delay ?? 0, 30))) as typeof setTimeout;
    const tab = await openTab('A');
    rating(tab, high);
    await Promise.race([tab.flushCommunityOutbox({ interactive: true }), new Promise((resolve) => { nativeSetTimeout(resolve, 1500); })]);
    globalThis.setTimeout = nativeSetTimeout;
    expect(backend.count('tlp_ratings') === 1, 'a frozen tab must not stop delivery everywhere else');
  });

  await scenario('counters keep a confirmed vote when the refresh fails', async ({ backend, expect }) => {
    activeTab = 'A';
    const store = await import('../../src/utils/communityStore') as Store;
    const targets = await import('../../src/utils/communityTargetStore') as Targets;
    const article = 'sergei-yesenin-1921-1925';
    const stopPoet = targets.subscribeFeedbackTarget('poet', POET, () => undefined);
    const stopArticle = targets.subscribeFeedbackTarget('article', article, () => undefined);
    await sleep(30);
    const counts: number[] = [];
    const stopCounts = targets.subscribeFeedbackTarget('poet', POET, () => {
      counts.push(targets.getFeedbackTargetSnapshot('poet', POET).aggregate.ratingCount);
    });
    backend.fault = (path) => (/^\/v1\/(summary|comments)$/.test(path) ? 'offline' : null);
    rating(store, high);
    comment(store);
    await store.flushCommunityOutbox({ interactive: true });
    await sleep(30);
    const poet = targets.getFeedbackTargetSnapshot('poet', POET);
    const essay = targets.getFeedbackTargetSnapshot('article', article);
    expect(poet.aggregate.ratingCount === 1 && poet.aggregate.overall === 5, `a confirmed vote must stay visible, shown ${poet.aggregate.ratingCount}`);
    expect(!counts.includes(0), 'the counter must not drop between the ACK and the refresh');
    expect(essay.comments.length === 1 && essay.aggregate.commentCount === 1, 'a confirmed comment must stay visible');
    stopCounts(); stopPoet(); stopArticle();
  });

  await scenario('counters after a lost response', async ({ backend, expect }) => {
    activeTab = 'A';
    const store = await import('../../src/utils/communityStore') as Store;
    const targets = await import('../../src/utils/communityTargetStore') as Targets;
    const board = await import('../../src/utils/communityLeaderboardStore');
    const counts: number[] = [];
    const visit = async (targetId: string) => {
      const show = () => {
        const { aggregate, summaryPhase } = targets.getFeedbackTargetSnapshot('poet', targetId);
        if (summaryPhase === 'ready') counts.push(aggregate.ratingCount);
      };
      const stop = targets.subscribeFeedbackTarget('poet', targetId, show, 'summary');
      await sleep(40);
      show();
      stop();
    };
    backend.fault = (path) => (path === '/v1/rating' ? 'lost-response' : null);
    rating(store, high, 'marina-tsvetaeva');
    await store.flushCommunityOutbox({ interactive: true });
    backend.fault = () => null;
    await visit('marina-tsvetaeva');
    expect(counts.length > 0 && counts.every((count) => count === 1), `one stored vote must be shown as one, shown ${counts}`);
    await store.flushCommunityOutbox({ interactive: true });

    counts.length = 0;
    backend.fault = (path) => (path === '/v1/rating' ? 'lost-response' : null);
    rating(store, high, 'boris-pasternak');
    await store.flushCommunityOutbox({ interactive: true });
    backend.fault = () => null;
    rating(store, low, 'boris-pasternak');
    await visit('boris-pasternak');
    expect(counts.length > 0 && counts.every((count) => count === 1), `an edit after a lost response must stay one vote, shown ${counts}`);
    await store.flushCommunityOutbox({ interactive: true });

    backend.fault = (path) => (path === '/v1/rating' ? 'lost-response' : null);
    rating(store, high, 'alexander-pushkin');
    await store.flushCommunityOutbox({ interactive: true });
    backend.fault = () => null;
    const ids = ['alexander-pushkin'];
    const rows: number[] = [];
    const read = () => {
      const { aggregates, phase } = board.getCommunityLeaderboardSnapshot(ids);
      if (phase === 'ready') rows.push(aggregates[0].ratingCount);
    };
    const stopBoard = board.subscribeCommunityLeaderboard(ids, read);
    await sleep(40);
    read();
    stopBoard();
    expect(rows.length > 0 && rows.every((count) => count === 1), `the ratings page must count the stored vote once, shown ${rows}`);
  });

  globalThis.fetch = nativeFetch;
  Object.assign(globalThis, { Date: RealDate });
  return failures;
}
