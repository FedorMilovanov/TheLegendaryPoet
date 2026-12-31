import { readFileSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import communityWorker from '../workers/community-api/src/index';

const failures: string[] = [];
const expect = (condition: unknown, message: string) => { if (!condition) failures.push(message); };

const MANIFEST_URL = 'https://manifest.test.invalid/community-targets.json';
const ORIGIN = 'https://thelegendarypoet.ru';
const KNOWN_TARGET = 'alexander-pushkin';
const RETIRED_TARGET = 'retired-poet';
const workerSource = readFileSync('workers/community-api/src/index.ts', 'utf8');

expect(workerSource.includes('request.body.getReader()'), 'Worker must enforce body limits while consuming the request stream');
expect(workerSource.includes('value.byteLength') && workerSource.includes('MAX_BODY_BYTES'), 'Worker body limit must count bytes, not decoded JS characters');
expect(!workerSource.includes('await request.text()'), 'Worker must not fully buffer an unbounded request before checking its size');

let manifestAvailable = false;
let dbTouches = 0;
let maxBoundParameters = 0;
/** Cloudflare D1 rejects any statement with more bound parameters than this. */
const D1_MAX_BOUND_PARAMETERS = 100;
const BATCH_TARGETS = Array.from({ length: 100 }, (_, index) => `batch-poet-${index}`);

const statement = {
  bind(...values: unknown[]) {
    maxBoundParameters = Math.max(maxBoundParameters, values.length);
    return this;
  },
  async first<T>() {
    return { count: 0, rating_count: 0 } as T;
  },
  async all<T>() {
    return { results: [] as T[], success: true };
  },
  async run() {
    return { success: true };
  },
};

const db = {
  prepare(_query: string) {
    dbTouches += 1;
    return statement;
  },
};

const env = {
  DB: db,
  ALLOWED_ORIGINS: ORIGIN,
  COMMUNITY_TARGET_MANIFEST_URL: MANIFEST_URL,
};

function request(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set('Origin', ORIGIN);
  if (init.body) headers.set('Content-Type', 'application/json');
  return new Request(`https://community.test.invalid${path}`, { ...init, headers });
}

async function code(response: Response) {
  const body = await response.json() as { code?: unknown };
  return typeof body.code === 'string' ? body.code : null;
}

const originalFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL) => {
  if (String(input) === 'https://challenges.cloudflare.com/turnstile/v0/siteverify') {
    return Response.json({ success: true, action: 'community_session', hostname: 'thelegendarypoet.ru' });
  }
  if (String(input) !== MANIFEST_URL) throw new Error(`unexpected external fetch: ${String(input)}`);
  if (!manifestAvailable) return new Response(null, { status: 503 });
  return Response.json({
    version: 1,
    targets: {
      poet: [KNOWN_TARGET, ...BATCH_TARGETS],
      poem: [],
      track: [],
      article: [],
    },
  });
}) as typeof fetch;

try {
  dbTouches = 0;
  let response = await communityWorker.fetch(request(`/v1/summary?targetType=poet&targetId=${RETIRED_TARGET}`), env);
  expect(response.status === 503 && await code(response) === 'target_manifest_unavailable', 'public summary must fail closed when target manifest is unavailable');
  expect(dbTouches === 0, 'manifest-unavailable summary must not query D1');

  manifestAvailable = true;

  dbTouches = 0;
  response = await communityWorker.fetch(request('/v1/summary/batch', {
    method: 'POST',
    body: JSON.stringify({ targetType: 'poet', targetIds: [], padding: 'x'.repeat(13_000) }),
  }), env);
  expect(response.status === 413 && await code(response) === 'payload_too_large', 'oversized public POST bodies must fail with 413 before parsing or authority lookup');
  expect(dbTouches === 0, 'oversized public POST bodies must be rejected before D1 access');

  dbTouches = 0;
  response = await communityWorker.fetch(request(`/v1/summary?targetType=poet&targetId=${RETIRED_TARGET}`), env);
  expect(response.status === 404 && await code(response) === 'unknown_target', 'public summary must reject a syntactically valid retired target');
  expect(dbTouches === 0, 'retired-target summary must be rejected before querying D1');

  dbTouches = 0;
  response = await communityWorker.fetch(request(`/v1/comments?targetType=poet&targetId=${RETIRED_TARGET}&limit=10`), env);
  expect(response.status === 404 && await code(response) === 'unknown_target', 'public comments must reject a syntactically valid retired target');
  expect(dbTouches === 0, 'retired-target comments must be rejected before querying D1');

  dbTouches = 0;
  response = await communityWorker.fetch(request('/v1/summary/batch', {
    method: 'POST',
    body: JSON.stringify({ targetType: 'poet', targetIds: [KNOWN_TARGET, RETIRED_TARGET] }),
  }), env);
  expect(response.status === 404 && await code(response) === 'unknown_target', 'aggregate batch must reject the whole request when any target is non-canonical');
  expect(dbTouches === 0, 'mixed canonical/non-canonical aggregate batch must be rejected before querying D1');

  dbTouches = 0;
  response = await communityWorker.fetch(request(`/v1/summary?targetType=poet&targetId=${KNOWN_TARGET}`), env);
  expect(response.status === 200, 'canonical public summary must proceed to D1');
  expect(dbTouches === 2, 'canonical public summary must execute only its bounded rating/comment aggregate queries');

  maxBoundParameters = 0;
  response = await communityWorker.fetch(request('/v1/summary/batch', {
    method: 'POST',
    body: JSON.stringify({ targetType: 'poet', targetIds: BATCH_TARGETS }),
  }), env);
  const batch = await response.json() as { aggregates?: unknown[] };
  expect(response.status === 200 && batch.aggregates?.length === BATCH_TARGETS.length, 'the largest accepted batch must return every requested target');
  expect(maxBoundParameters > 0 && maxBoundParameters <= D1_MAX_BOUND_PARAMETERS, `the largest accepted batch must fit D1's ${D1_MAX_BOUND_PARAMETERS} bound parameters, got ${maxBoundParameters}`);

  // From here the Worker runs its real SQL against the shipped schema.
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(readFileSync('workers/community-api/schema.sql', 'utf8'));
  const prepare = (query: string) => {
    let values: SQLInputValue[] = [];
    const bound = {
      bind(...next: SQLInputValue[]) { values = next; return bound; },
      async first<T>() { return (sqlite.prepare(query).get(...values) ?? null) as T | null; },
      async all<T>() { return { results: sqlite.prepare(query).all(...values) as T[], success: true }; },
      async run() { sqlite.prepare(query).run(...values); return { success: true }; },
    };
    return bound;
  };
  const liveEnv = {
    ...env,
    DB: { prepare },
    COMMUNITY_SESSION_SECRET: 's'.repeat(32),
    COMMUNITY_NETWORK_SECRET: 'n'.repeat(32),
    TURNSTILE_SECRET: 'turnstile',
    TURNSTILE_HOSTNAMES: 'thelegendarypoet.ru',
  };
  const post = (path: string, ip: string, body: unknown, token = '') => communityWorker.fetch(request(path, {
    method: 'POST',
    headers: { 'CF-Connecting-IP': ip, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  }), liveEnv);
  const session = async (ip: string) => {
    const issued = await (await post('/v1/session', ip, { turnstileToken: 'human' })).json() as { actorToken?: string };
    return issued.actorToken ?? '';
  };
  const comment = (ip: string, token: string, serial: number) => post('/v1/comment', ip, {
    commentId: `comment-fixture-${String(serial).padStart(8, '0')}`,
    targetType: 'poet',
    targetId: KNOWN_TARGET,
    author: 'Читатель',
    text: 'Проверочный комментарий к странице поэта.',
    commentKind: 'literary',
  }, token);
  const retryAfter = (value: Response) => Number(value.headers.get('Retry-After') ?? Number.NaN);
  const budgetRows = () => sqlite.prepare("SELECT hits FROM tlp_rate_buckets WHERE action = 'comment' ORDER BY scope").all().map((row) => Number(row.hits));

  const reader = await session('203.0.113.5');
  expect((await comment('203.0.113.5', reader, 1)).status === 200, 'first comment must be accepted');
  const spent = JSON.stringify(budgetRows());
  response = await comment('203.0.113.5', reader, 2);
  expect(response.status === 429 && retryAfter(response) >= 1 && retryAfter(response) <= 20, `comment cooldown must state its remaining time, got ${response.headers.get('Retry-After')}`);
  expect(response.headers.get('Access-Control-Expose-Headers') === 'Retry-After', 'browsers may only read Retry-After when it is CORS-exposed');
  expect(await code(response) === 'comment_cooldown', 'cooldown must keep its public code');
  expect(JSON.stringify(budgetRows()) === spent, 'a comment refused by the cooldown must not consume the hourly budget');

  // Seven different readers in one IPv6 /64: the target budget is six an hour.
  const statuses: number[] = [];
  for (let host = 1; host <= 7; host += 1) {
    const ip = host % 2 ? `2001:db8:0:7::${host}` : `2001:0db8:0:0007:aaaa:bbbb:cccc:${host}`;
    response = await comment(ip, await session(ip), 100 + host);
    statuses.push(response.status);
  }
  expect(statuses.join() === '200,200,200,200,200,200,429', `rotating addresses inside one IPv6 /64 must share a budget, got ${statuses.join()}`);
  expect(retryAfter(response) >= 1 && retryAfter(response) <= 3600, 'an exhausted hourly budget must state when its window resets');
  const neighbour = '2001:db8:0:8::1';
  expect((await comment(neighbour, await session(neighbour), 200)).status === 200, 'a different /64 must keep an independent budget');

  response = await communityWorker.fetch(request('/v1/summary/batch', {
    method: 'POST', body: JSON.stringify({ targetType: 'poet', targetIds: [BATCH_TARGETS[0], KNOWN_TARGET] }),
  }), liveEnv);
  const counted = await response.json() as { aggregates?: { commentCount: number }[] };
  expect(counted.aggregates?.map((item) => item.commentCount).join() === '0,8', 'the batch query must count rows per requested target on the real schema');
} finally {
  globalThis.fetch = originalFetch;
}

for (const failure of failures) console.error(`ERROR community-worker-target-authority: ${failure}`);
console.log(`Community Worker target authority: ${failures.length} error(s); request bodies are byte-bounded while streaming, unavailable manifest and retired-target reads fail before D1, canonical read proceeds.`);
if (failures.length) process.exit(1);
