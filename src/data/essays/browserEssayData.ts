import type { Essay, EssaySummary } from '../../types/essay';

const baseUrl = import.meta.env.BASE_URL.replace(/\/?$/, '/');
const payloadRoot = `${baseUrl}data/essays/`;
const validSlugPattern = /^[a-z0-9-]+$/;
const requestOptions: RequestInit = { credentials: 'same-origin', cache: 'no-store' };

type RequestStatus = 'pending' | 'fulfilled' | 'rejected';

interface VisitScopedRequest<T> {
  promise: Promise<T>;
  visitKeys: Set<string>;
  status: RequestStatus;
}

interface OptionalCatalogRequest {
  source: Promise<readonly EssaySummary[]>;
  promise: Promise<readonly EssaySummary[]>;
}

let catalogRequest: VisitScopedRequest<readonly EssaySummary[]> | undefined;
let optionalCatalogRequest: OptionalCatalogRequest | undefined;
const essayRequests = new Map<string, VisitScopedRequest<Essay | undefined>>();

function summaryOf(essay: Essay): EssaySummary {
  const { blocks: _blocks, sources: _sources, ...summary } = essay;
  return summary;
}

function assertSummary(value: unknown, label: string): EssaySummary {
  if (!value || typeof value !== 'object') throw new Error(`${label} is not an object`);
  const summary = value as Partial<EssaySummary>;
  if (
    (['id', 'slug', 'title', 'excerpt', 'author', 'date', 'cover'] as const).some(key => typeof summary[key] !== 'string')
    || typeof summary.readTime !== 'number'
    || !Array.isArray(summary.tags)
  ) {
    throw new Error(`${label} is missing required Essay summary fields`);
  }
  return summary as EssaySummary;
}

function assertResponseOk(response: Response, label: string) {
  if (!response.ok) throw new Error(`Essay payload request failed (${response.status}) for ${label}`);
}

async function fetchJson(url: string): Promise<unknown> {
  const response = await fetch(url, requestOptions);
  assertResponseOk(response, url);
  return response.json();
}

async function getDevCatalog(): Promise<readonly EssaySummary[]> {
  const { getAllEssays } = await import('./index');
  return getAllEssays().map(summaryOf);
}

async function getDevEssayBySlug(slug: string): Promise<Essay | undefined> {
  const { getEssayBySlug } = await import('./index');
  return getEssayBySlug(slug);
}

function reusableForVisit<T>(entry: VisitScopedRequest<T> | undefined, visitKey: string): entry is VisitScopedRequest<T> {
  if (!entry) return false;
  // Concurrent visits share the pending request and retain its failure for that visit.
  if (entry.status === 'pending') entry.visitKeys.add(visitKey);
  return entry.status === 'fulfilled' || entry.visitKeys.has(visitKey);
}

/** The entry, not the cache key, owns the request state. A detached entry
 * settling later cannot mutate the replacement entry. */
function trackVisitRequest<T>(request: Promise<T>, visitKey: string): VisitScopedRequest<T> {
  const entry: VisitScopedRequest<T> = {
    visitKeys: new Set([visitKey]),
    status: 'pending',
    promise: request.then(
      value => { entry.status = 'fulfilled'; return value; },
      error => { entry.status = 'rejected'; throw error; },
    ),
  };
  return entry;
}

export function getBrowserEssayCatalog(visitKey: string): Promise<readonly EssaySummary[]> {
  if (reusableForVisit(catalogRequest, visitKey)) return catalogRequest.promise;

  const request = import.meta.env.DEV
    ? getDevCatalog()
    : fetchJson(`${payloadRoot}catalog.json`).then((value) => {
        if (!Array.isArray(value)) throw new Error('Essay catalog payload is not an array');
        const summaries = value.map((entry, index) => assertSummary(entry, `Essay catalog entry ${index + 1}`));
        for (const key of ['id', 'slug'] as const) {
          const seen = new Set<string>();
          for (const summary of summaries) {
            const value = summary[key];
            if (seen.has(value)) throw new Error(`Duplicate browser essay ${key}: ${value}`);
            seen.add(value);
          }
        }
        return summaries;
      });

  catalogRequest = trackVisitRequest(request, visitKey);
  return catalogRequest.promise;
}

export function getOptionalBrowserEssayCatalog(visitKey: string): Promise<readonly EssaySummary[]> {
  const source = getBrowserEssayCatalog(visitKey);
  if (optionalCatalogRequest?.source === source) return optionalCatalogRequest.promise;

  const promise = source.catch(() => [] as readonly EssaySummary[]);
  optionalCatalogRequest = { source, promise };
  return promise;
}

export function getBrowserEssayBySlug(slug: string, visitKey: string): Promise<Essay | undefined> {
  if (!validSlugPattern.test(slug)) return Promise.resolve(undefined);

  const cached = essayRequests.get(slug);
  if (reusableForVisit(cached, visitKey)) return cached.promise;

  const request = import.meta.env.DEV
    ? getDevEssayBySlug(slug)
    : fetch(`${payloadRoot}${encodeURIComponent(slug)}.json`, requestOptions).then(async (response) => {
        if (response.status === 404) return undefined;
        assertResponseOk(response, slug);

        const contentType = response.headers.get('content-type')?.toLowerCase() ?? '';
        if (contentType.includes('text/html')) {
          // Static SPA hosts and Vite preview may answer a missing JSON asset
          // with index.html + 200. Treat that host fallback as route-not-found,
          // while real JSON errors and malformed JSON remain fail-closed.
          return undefined;
        }

        const value = await response.json() as unknown;
        const summary = assertSummary(value, `Essay payload ${slug}`);
        const essay = value as Partial<Essay>;
        if (summary.slug !== slug) throw new Error(`Essay payload slug mismatch: requested ${slug}, received ${summary.slug}`);
        if (!Array.isArray(essay.blocks)) throw new Error(`Essay payload ${slug} has no block array`);
        if (essay.sources !== undefined && !Array.isArray(essay.sources)) {
          throw new Error(`Essay payload ${slug} has an invalid source list`);
        }
        return value as Essay;
      });

  const entry = trackVisitRequest(request, visitKey);
  essayRequests.set(slug, entry);
  return entry.promise;
}
