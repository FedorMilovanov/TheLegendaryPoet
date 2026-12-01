import { lazy, type ComponentType, type LazyExoticComponent } from 'react';
import { matchPath, type To } from 'react-router';
import routeContractData from './route-contract.json';
import { applyTransientDiscoveryHead, type DiscoveryStateName } from './discoveryHead';
import { canonicalRouteUrl } from './publicUrl';
import { siteConfig } from '../config/site';

import type { DirectPoemSnapshot } from '../data/runtime/poemPagePayload';
import type { PoetStaticSnapshot } from '../data/runtime/preparedPoetRoute';
import { setPreparedPoetRoute } from '../data/runtime/preparedPoetRoute';
import { poets } from '../data/poets';
import { loadSupplementaryPoet, supplementaryPoetIds } from '../data/runtime/supplementaryPoets.generated';
import { loadMemoryPlaces } from '../data/runtime/memoryPlaces';
import { memoryPlaceRevisions } from '../data/runtime/memoryPlaces.generated';

type PageModule = { default: ComponentType; prepareDirectEntry?: (snapshot: DirectPoemSnapshot, signal: AbortSignal) => Promise<void> };
type PageImporter = () => Promise<PageModule>;
type RouteAuditKind = 'canonical' | 'utility' | 'dynamic' | 'not-found';

type RouteContractRecord = {
  id: string;
  path: string;
  page: string;
  prefetch: boolean;
  audit: RouteAuditKind;
  discoveryState: Extract<DiscoveryStateName, 'ready' | 'noindex' | 'not-found'>;
};

type RedirectContractRecord = { from: string; to: string };

type RouteModuleRecord = RouteContractRecord & {
  load: PageImporter;
  Component: LazyExoticComponent<ComponentType> | ComponentType;
};

const CHUNK_RECOVERY_PREFIX = 'tlp-route-chunk-recovery:';
const CHUNK_RECOVERY_WINDOW_MS = 45_000;
const PREFETCH_DELAY_MS = 80;

const pageImporters = {
  HomePage: () => import('../pages/HomePage'),
  HallPage: () => import('../pages/HallPage'),
  PoetsPage: () => import('../pages/PoetsPage'),
  PoetDetailPage: () => import('../pages/PoetDetailPage'),
  PoemDetailPage: () => import('../pages/PoemDetailPage'),
  RatingsPage: () => import('../pages/RatingsPage'),
  ArticlesPage: () => import('../pages/ArticlesPage'),
  EssayPage: () => import('../pages/EssayPage'),
  MusicPage: () => import('../pages/MusicPage'),
  TrackDetailPage: () => import('../pages/TrackDetailPage'),
  AboutPage: () => import('../pages/AboutPage'),
  EditorialPolicyPage: () => import('../pages/EditorialPolicyPage'),
  PrivacyPage: () => import('../pages/PrivacyPage'),
  MyArchivePage: () => import('../pages/MyArchivePage'),
  NotFoundPage: () => import('../pages/NotFoundPage'),
} satisfies Record<string, PageImporter>;

type PageName = keyof typeof pageImporters;

function isPageName(value: string): value is PageName {
  return Object.prototype.hasOwnProperty.call(pageImporters, value);
}

function createCachedImporter(importer: PageImporter): PageImporter {
  let pending: Promise<PageModule> | null = null;
  return () => {
    if (!pending) {
      pending = importer().catch((error: unknown) => {
        pending = null;
        throw error;
      });
    }
    return pending;
  };
}

function isChunkLoadFailure(error: unknown) {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return /ChunkLoadError|Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS/i.test(message);
}

function canAttemptRecovery(routeId: string) {
  if (typeof window === 'undefined' || typeof navigator === 'undefined' || navigator.onLine === false) return false;
  try {
    const key = `${CHUNK_RECOVERY_PREFIX}${routeId}`;
    const previous = Number(window.sessionStorage.getItem(key));
    if (Number.isFinite(previous) && Date.now() - previous < CHUNK_RECOVERY_WINDOW_MS) return false;
    window.sessionStorage.setItem(key, String(Date.now()));
    return true;
  } catch {
    return false;
  }
}

function clearRecoveryMarker(routeId: string) {
  if (typeof window === 'undefined') return;
  try { window.sessionStorage.removeItem(`${CHUNK_RECOVERY_PREFIX}${routeId}`); } catch { /* session storage unavailable */ }
}

// Direct entry to a prerendered canonical page already has correct indexable SEO
// metadata. Do not replace it with transient noindex while its lazy module or
// content payload loads: a crawler may snapshot that intermediate document.
// SPA navigation keeps the neutral loading head because its old canonical
// belongs to a different URL. Genuine errors still switch to noindex.
function hasMatchingPrerenderedReadyHead(record: Pick<RouteModuleRecord, 'discoveryState'>) {
  if (typeof window === 'undefined' || record.discoveryState !== 'ready') return false;
  const canonical = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.href;
  const robots = document.head.querySelector<HTMLMetaElement>('meta[name="robots"]')?.content;
  const expected = canonicalRouteUrl(siteConfig.url, window.location.pathname);
  return canonical === expected && robots?.startsWith('index,') === true;
}

async function loadForRender(record: Pick<RouteModuleRecord, 'id' | 'load' | 'discoveryState'>) {
  if (typeof window !== 'undefined' && !hasMatchingPrerenderedReadyHead(record)) {
    applyTransientDiscoveryHead('loading', window.location.pathname);
  }

  try {
    const module = await record.load();
    clearRecoveryMarker(record.id);
    return module;
  } catch (firstError) {
    if (!isChunkLoadFailure(firstError)) {
      if (typeof window !== 'undefined') applyTransientDiscoveryHead('error', window.location.pathname);
      throw firstError;
    }

    await new Promise((resolve) => globalThis.setTimeout(resolve, 240));
    try {
      const module = await record.load();
      clearRecoveryMarker(record.id);
      return module;
    } catch (secondError) {
      if (!isChunkLoadFailure(secondError) || !canAttemptRecovery(record.id) || typeof window === 'undefined') {
        if (typeof window !== 'undefined') applyTransientDiscoveryHead('error', window.location.pathname);
        throw secondError;
      }
      window.location.reload();
      return new Promise<PageModule>(() => undefined);
    }
  }
}

function defineRoute(contract: RouteContractRecord): RouteModuleRecord {
  if (!isPageName(contract.page)) throw new Error(`Unknown route page importer: ${contract.page}`);
  const load = createCachedImporter(pageImporters[contract.page]);
  const record = { ...contract, load } as RouteModuleRecord;
  record.Component = lazy(() => loadForRender(record));
  return record;
}

const routeContracts = routeContractData.routes as RouteContractRecord[];
const routeIds = new Set<string>();
const routePaths = new Set<string>();
for (const route of routeContracts) {
  if (routeIds.has(route.id)) throw new Error(`Duplicate route id: ${route.id}`);
  if (routePaths.has(route.path)) throw new Error(`Duplicate route path: ${route.path}`);
  routeIds.add(route.id);
  routePaths.add(route.path);
}

const routeRecords = routeContracts.map(defineRoute);
const notFoundRecord = routeRecords.find((route) => route.audit === 'not-found');
if (!notFoundRecord || notFoundRecord.path !== '*') throw new Error('Route contract must define exactly one wildcard not-found route');

export const applicationRoutes = routeRecords.filter((route) => route !== notFoundRecord);
export const NotFoundPage = notFoundRecord.Component;
export const legacyRedirects = routeContractData.redirects as RedirectContractRecord[];

// Direct entry keeps the server DOM untouched until the existing lazy importer
// and exact payload are both ready. Promote only this already-loaded module;
// all other routes retain their normal lazy behavior.
export async function prepareInitialPoemRoute(snapshot: DirectPoemSnapshot, signal: AbortSignal): Promise<void> {
  const route = applicationRoutes.find(candidate => candidate.id === 'poem-detail');
  if (!route || !matchPath({ path: route.path, end: true }, snapshot.path)) throw new Error('Invalid initial poem route');
  const module = await route.load();
  if (!module.prepareDirectEntry || signal.aborted) throw new Error('Initial poem module unavailable');
  await module.prepareDirectEntry(snapshot, signal);
  if (signal.aborted) throw new Error('Initial poem preparation cancelled');
  route.Component = module.default;
}

function normalizedText(value: string) {
  return value.replace(/\\s+/g, ' ').trim();
}

function assertPoetStaticParity(snapshot: PoetStaticSnapshot, poet: import('../types/poet').Poet, memoryPlaces: Awaited<ReturnType<typeof loadMemoryPlaces>>) {
  if (snapshot.poetId !== poet.id || normalizedText(snapshot.name) !== normalizedText(poet.name)) {
    throw new Error('Static author identity does not match canonical runtime data');
  }
  if (normalizedText(snapshot.shortBio) !== normalizedText(poet.shortBio)) {
    throw new Error('Static author short biography does not match canonical runtime data');
  }
  if (normalizedText(snapshot.fullBio) !== normalizedText(poet.fullBio)) {
    throw new Error('Static author biography does not match canonical runtime data');
  }
  const staticWorks = snapshot.famousWorks.map(normalizedText);
  const runtimeWorks = poet.famousWorks.map(normalizedText);
  if (JSON.stringify(staticWorks) !== JSON.stringify(runtimeWorks)) {
    throw new Error('Static author famous works do not match canonical runtime data');
  }
  const staticPoems = snapshot.poems.map(item => item.id + '\\u0000' + normalizedText(item.title));
  const runtimePoems = poet.poems.map(item => item.id + '\\u0000' + normalizedText(item.title));
  if (JSON.stringify(staticPoems) !== JSON.stringify(runtimePoems)) {
    throw new Error('Static author poem-title inventory does not match canonical runtime data');
  }
  if (snapshot.memoryPlaces.length !== memoryPlaces.length) {
    throw new Error('Static author Memory Places exhibit count does not match runtime data');
  }
  for (let placeIndex = 0; placeIndex < memoryPlaces.length; placeIndex += 1) {
    const expected = memoryPlaces[placeIndex];
    const actual = snapshot.memoryPlaces[placeIndex];
    if (actual.id !== expected.id || normalizedText(actual.title) !== normalizedText(expected.title) || normalizedText(actual.intro) !== normalizedText(expected.intro)) {
      throw new Error('Static author Memory Places exhibit does not match runtime data: ' + expected.id);
    }
    if (actual.photos.length !== expected.photos.length) {
      throw new Error('Static author Memory Places photo count does not match runtime data: ' + expected.id);
    }
    for (let photoIndex = 0; photoIndex < expected.photos.length; photoIndex += 1) {
      const expectedPhoto = expected.photos[photoIndex];
      const actualPhoto = actual.photos[photoIndex];
      for (const key of ['src', 'alt', 'caption', 'credit', 'source', 'sourceLabel', 'license', 'licenseUrl'] as const) {
        if (normalizedText(actualPhoto[key]) !== normalizedText(expectedPhoto[key])) {
          throw new Error('Static author photo provenance mismatch: ' + expected.id + ' ' + expectedPhoto.src + ' (' + key + ')');
        }
      }
    }
  }
}

export async function prepareInitialPoetRoute(snapshot: PoetStaticSnapshot, signal: AbortSignal): Promise<void> {
  const poetId = snapshot.poetId;
  const path = snapshot.path.replace(/\\/+$/, '');
  const route = applicationRoutes.find(candidate => candidate.id === 'poet-detail');
  if (!route || path !== '/poets/' + poetId || !matchPath({ path: route.path, end: true }, path)) {
    throw new Error('Invalid initial author route');
  }
  const module = await route.load();
  if (signal.aborted) throw new Error('Initial author module load cancelled');

  const revision = memoryPlaceRevisions[poetId];
  if (!revision) throw new Error('Missing Memory Places revision for author: ' + poetId);
  const poetPromise = supplementaryPoetIds.includes(poetId)
    ? loadSupplementaryPoet(poetId, signal)
    : Promise.resolve(poets.find(poet => poet.id === poetId) ?? null);
  const [poet, memoryPlaces] = await Promise.all([
    poetPromise,
    loadMemoryPlaces(poetId, revision, signal),
  ]);
  if (signal.aborted) throw new Error('Initial author payload load cancelled');
  if (!poet) throw new Error('Missing canonical runtime author: ' + poetId);
  assertPoetStaticParity(snapshot, poet, memoryPlaces);
  setPreparedPoetRoute(poetId, { poet, memoryPlaces, revision });
  route.Component = module.default;
}

const prefetchableRoutes = applicationRoutes.filter((route) => route.prefetch);

function pathnameFromTo(to: To) {
  const raw = typeof to === 'string' ? to : to.pathname;
  if (!raw || raw.startsWith('#') || /^[a-z][a-z\d+.-]*:/i.test(raw)) return null;
  const pathname = raw.split(/[?#]/, 1)[0] || '/';
  return pathname.startsWith('/') ? pathname : `/${pathname}`;
}

function permitsPrefetch() {
  if (typeof navigator === 'undefined' || navigator.onLine === false) return false;
  const connection = (navigator as Navigator & {
    connection?: { saveData?: boolean; effectiveType?: string };
  }).connection;
  return !connection?.saveData && connection?.effectiveType !== 'slow-2g' && connection?.effectiveType !== '2g';
}

export function preloadRoute(to: To) {
  if (!permitsPrefetch()) return;
  const pathname = pathnameFromTo(to);
  if (!pathname) return;
  const route = prefetchableRoutes.find((candidate) => matchPath({ path: candidate.path, end: true }, pathname));
  if (route) void route.load().catch(() => undefined);
}

export function scheduleRoutePreload(to: To) {
  if (typeof window === 'undefined') return;
  const run = () => preloadRoute(to);
  const browser = window as Window & {
    requestIdleCallback?: (callback: IdleRequestCallback, options?: IdleRequestOptions) => number;
  };
  if (browser.requestIdleCallback) browser.requestIdleCallback(run, { timeout: 500 });
  else window.setTimeout(run, PREFETCH_DELAY_MS);
}
