import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import communityWorker from '../../workers/community-api/src/index';

export const API_URL = 'https://community.test.invalid';
const ORIGIN = 'https://thelegendarypoet.ru';
const MANIFEST_URL = `${ORIGIN}/community-targets.json`;
export const TARGETS = {
  poet: ['anna-akhmatova', 'alexander-pushkin', 'boris-pasternak', 'marina-tsvetaeva'],
  poem: ['yesenin-1'],
  track: ['blok-oh-i-want-to-live'],
  article: ['sergei-yesenin-1921-1925'],
};

/** Runs the production D1 schema and SQL on SQLite, so constraints and bindings are real. */
function openDatabase() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(readFileSync('workers/community-api/schema.sql', 'utf8'));
  const prepare = (query: string) => {
    let values: never[] = [];
    const statement = {
      bind(...next: unknown[]) {
        if (next.length > 100) throw new Error('D1_ERROR: too many SQL variables');
        values = next as never[];
        return statement;
      },
      async first<T>() { return (sqlite.prepare(query).get(...values) ?? null) as T | null; },
      async all<T>() { return { results: sqlite.prepare(query).all(...values) as T[], success: true }; },
      async run() { sqlite.prepare(query).run(...values); return { success: true }; },
    };
    return statement;
  };
  return { sqlite, prepare };
}

type Fault =
  /** The request never reaches the Worker. */
  | 'offline'
  /** The Worker commits the write, but its response never reaches the reader. */
  | 'lost-response'
  | null;

export function createCommunityBackend() {
  const db = openDatabase();
  const env = {
    DB: db,
    COMMUNITY_SESSION_SECRET: 'session-secret-for-local-tests-0123456789',
    COMMUNITY_NETWORK_SECRET: 'network-secret-for-local-tests-0123456789',
    TURNSTILE_SECRET: 'turnstile-secret',
    TURNSTILE_HOSTNAMES: 'thelegendarypoet.ru',
    ALLOWED_ORIGINS: ORIGIN,
    COMMUNITY_TARGET_MANIFEST_URL: MANIFEST_URL,
  };
  const calls: Array<{ path: string; body: Record<string, unknown> | null; status: number | 'failed' }> = [];
  const backend = {
    sqlite: db.sqlite,
    calls,
    fault: (_path: string): Fault => null,
    /** Lets a scenario act while a request is in flight. */
    before: async (_path: string): Promise<void> => undefined,
    after: async (_path: string): Promise<void> => undefined,
    sent: (path: string) => calls.filter((call) => call.path === path),
    request(path: string, init: RequestInit = {}) {
      const headers = new Headers(init.headers);
      headers.set('Origin', ORIGIN);
      headers.set('CF-Connecting-IP', '203.0.113.7');
      return communityWorker.fetch(new Request(`${API_URL}${path}`, { ...init, headers }), env);
    },
    count(table: 'tlp_ratings' | 'tlp_comments' | 'tlp_helpful_votes') {
      return Number((db.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n);
    },
    scores(targetId: string) {
      const row = db.sqlite.prepare('SELECT scores_json FROM tlp_ratings WHERE target_id = ?').get(targetId) as { scores_json: string } | undefined;
      return row ? JSON.parse(row.scores_json) as Record<string, number> : null;
    },
    async fetch(input: RequestInfo | URL, init: RequestInit = {}) {
      const url = new URL(String(input));
      if (url.href === MANIFEST_URL) return Response.json({ version: 1, targets: TARGETS });
      if (url.hostname === 'challenges.cloudflare.com') {
        return Response.json({ success: true, action: 'community_session', hostname: 'thelegendarypoet.ru' });
      }
      if (url.origin !== API_URL) throw new Error(`unexpected external fetch: ${url.href}`);
      const call = {
        path: url.pathname,
        body: typeof init.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : null,
        status: 'failed' as number | 'failed',
      };
      calls.push(call);
      const fault = backend.fault(url.pathname);
      await backend.before(url.pathname);
      if (fault === 'offline') throw new TypeError('Failed to fetch');
      const response = await backend.request(`${url.pathname}${url.search}`, { method: init.method, headers: init.headers, body: init.body });
      await backend.after(url.pathname);
      if (fault === 'lost-response') throw new TypeError('Failed to fetch');
      call.status = response.status;
      return response;
    },
  };
  return backend;
}
