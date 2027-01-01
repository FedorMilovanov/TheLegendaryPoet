import { test, expect } from '@playwright/test';
import { registerMediaContract } from './media-contract.mjs';
import fs from 'node:fs';
import path from 'node:path';

const BASE_URL = process.env.QA_BASE_URL || 'http://127.0.0.1:4173';
const BASE_ORIGIN = new URL(BASE_URL).origin;
const SITEMAP_PATH = path.resolve('public/sitemap.xml');
const ROUTE_CONTRACT_PATH = path.resolve('src/routes/route-contract.json');
const ARTIFACT_DIR = path.resolve('qa-artifacts/site-route-integrity');
const MIN_CANONICAL_ROUTES = 28;
const MIN_AUDITED_ROUTES = 35;

fs.mkdirSync(ARTIFACT_DIR, { recursive: true });

function decodeXml(value) {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function canonicalPublicPath(pathname) {
  if (pathname === '/') return '/';
  return pathname.endsWith('/') ? pathname : `${pathname}/`;
}

function readCanonicalRoutes() {
  if (!fs.existsSync(SITEMAP_PATH)) {
    throw new Error('public/sitemap.xml is missing; run npm run sitemap before the route audit');
  }
  const xml = fs.readFileSync(SITEMAP_PATH, 'utf8');
  const routes = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)]
    .map((match) => new URL(decodeXml(match[1])).pathname)
    .filter((pathname, index, all) => all.indexOf(pathname) === index)
    .sort();
  if (routes.length < MIN_CANONICAL_ROUTES) {
    throw new Error(`route audit expected at least ${MIN_CANONICAL_ROUTES} canonical sitemap URLs, received ${routes.length}`);
  }
  return routes;
}

const canonicalRoutes = readCanonicalRoutes();
const routeContract = JSON.parse(fs.readFileSync(ROUTE_CONTRACT_PATH, 'utf8'));
const utilityRoutes = routeContract.routes
  .filter((route) => route.audit === 'utility')
  .map((route) => route.path);
const redirects = routeContract.redirects.map(({ from, to }) => [from, to]);
const notFoundRoutes = routeContract.notFoundProbes;
const renderedRoutes = [...new Set([...canonicalRoutes, ...utilityRoutes])];
const knownInternalPaths = new Set([
  ...renderedRoutes,
  ...canonicalRoutes.map((route) => route === '/' ? route : route.replace(/\/$/, '')),
  ...routeContract.routes.map((route) => route.path).filter((routePath) => routePath !== '*'),
  ...redirects.flatMap(([source, target]) => [source, target, canonicalPublicPath(target)]),
]);
function matchesRoutePattern(pattern, pathname) {
  const expectedSegments = pattern.split('/').filter(Boolean);
  const actualSegments = pathname.split('/').filter(Boolean);
  return expectedSegments.length === actualSegments.length
    && expectedSegments.every((segment, index) => segment.startsWith(':')
      ? actualSegments[index].length > 0
      : segment === actualSegments[index]);
}

function isKnownInternalPath(pathname) {
  if (knownInternalPaths.has(pathname)) return true;
  return routeContract.routes.some((route) => route.path.includes(':')
    && matchesRoutePattern(route.path, pathname));
}

const auditedRouteCount = renderedRoutes.length + redirects.length + notFoundRoutes.length;

if (auditedRouteCount < MIN_AUDITED_ROUTES) {
  throw new Error(`route audit expected at least ${MIN_AUDITED_ROUTES} URLs, received ${auditedRouteCount}`);
}

function routeArtifactName(route) {
  return route === '/'
    ? 'home'
    : route.replace(/^\//, '').replace(/[^a-z0-9-]+/gi, '-').replace(/-+$/g, '') || 'route';
}

function attachRuntimeDiagnostics(page) {
  const pageErrors = [];
  const failedResponses = [];
  page.on('pageerror', (error) => pageErrors.push(String(error?.stack || error)));
  page.on('response', (response) => {
    const url = new URL(response.url());
    if (url.origin === BASE_ORIGIN && response.status() >= 400) {
      failedResponses.push({ status: response.status(), url: response.url() });
    }
  });
  return { pageErrors, failedResponses };
}

// A transition may retain the previous route's visible heading while lazy work
// is pending. SPA callers must identify the destination, not just any h1.
async function settleRoute(page, { heading } = {}) {
  const main = page.locator('#main-content');
  await main.waitFor({ state: 'visible', timeout: 20_000 });
  await expect(main.locator('[aria-busy="true"]:visible')).toHaveCount(0);
  const destinationHeading = heading
    ? main.getByRole('heading', { level: 1, name: heading, exact: true })
    : main.locator('h1, [role="heading"][aria-level="1"]').first();
  await expect(destinationHeading).toBeVisible();
  await page.evaluate(async () => {
    if (document.fonts?.ready) await document.fonts.ready;
  });
}

async function waitForViewportImages(page) {
  const viewportImages = page.locator('img').filter({ visible: true });
  await expect.poll(async () => viewportImages.evaluateAll((images) => images.every((image) => {
    const rect = image.getBoundingClientRect();
    const intersectsViewport = rect.width > 1 && rect.height > 1 && rect.bottom > 0 && rect.top < window.innerHeight;
    if (!intersectsViewport) return true;
    return image.complete && image.naturalWidth > 0 && image.naturalHeight > 0;
  })), {
    timeout: 10_000,
    message: 'all visible viewport images should decode',
  }).toBe(true);
}

async function inspectRenderedRoute(page, expectedPath, { requireCanonical = true } = {}) {
  const snapshot = await page.evaluate(({ expectedPath, requireCanonical }) => {
    const main = document.querySelector('#main-content');
    const heading = main?.querySelector('h1, [role="heading"][aria-level="1"]');
    const canonical = document.querySelector('link[rel="canonical"]')?.getAttribute('href') || null;
    const description = document.querySelector('meta[name="description"]')?.getAttribute('content')?.trim() || '';
    const bodyText = document.body.innerText;
    const internalLinks = [...document.querySelectorAll('a[href]')]
      .map((anchor) => anchor.getAttribute('href'))
      .filter(Boolean)
      .filter((href) => !href.startsWith('#') && !/^(?:mailto:|tel:|javascript:)/i.test(href))
      .map((href) => new URL(href, window.location.href))
      .filter((url) => url.origin === window.location.origin)
      .map((url) => url.pathname)
      .filter((pathname, index, all) => all.indexOf(pathname) === index)
      .sort();
    return {
      pathname: window.location.pathname,
      title: document.title.trim(),
      description,
      canonical,
      canonicalPath: canonical ? new URL(canonical, window.location.href).pathname : null,
      requireCanonical,
      mainTextLength: main?.textContent?.replace(/\s+/g, ' ').trim().length || 0,
      headingText: heading?.textContent?.replace(/\s+/g, ' ').trim() || '',
      headerPresent: Boolean(document.querySelector('header')),
      footerPresent: Boolean(document.querySelector('footer')),
      brandPresent: Boolean(document.querySelector('[data-brand-mark], [data-brand-emblem], svg[aria-label*="LEGENDARY" i]')),
      visibleBusyRegions: [...document.querySelectorAll('[aria-busy="true"]')].filter((node) => {
        const style = getComputedStyle(node);
        const rect = node.getBoundingClientRect();
        return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 1 && rect.height > 1;
      }).length,
      horizontalOverflow: Math.max(document.body.scrollWidth, document.documentElement.scrollWidth) - window.innerWidth,
      hasRuntimeFailureText: /ChunkLoadError|Failed to fetch dynamically imported module|Что-то пошло не так|Ошибка загрузки страницы/i.test(bodyText),
      internalLinks,
      expectedPath,
    };
  }, { expectedPath, requireCanonical });

  expect(snapshot.pathname).toBe(expectedPath);
  expect(snapshot.title.length).toBeGreaterThan(5);
  expect(snapshot.description.length).toBeGreaterThan(20);
  expect(snapshot.mainTextLength).toBeGreaterThan(35);
  expect(snapshot.headingText.length).toBeGreaterThan(1);
  expect(snapshot.headerPresent).toBe(true);
  expect(snapshot.footerPresent).toBe(true);
  expect(snapshot.brandPresent).toBe(true);
  expect(snapshot.visibleBusyRegions).toBe(0);
  expect(snapshot.horizontalOverflow).toBeLessThanOrEqual(2);
  expect(snapshot.hasRuntimeFailureText).toBe(false);
  if (requireCanonical) expect(snapshot.canonicalPath).toBe(expectedPath);

  const unknownInternalLinks = snapshot.internalLinks.filter((pathname) => {
    if (isKnownInternalPath(pathname)) return false;
    if (/\.[a-z0-9]{2,5}$/i.test(pathname)) return false;
    return true;
  });
  expect(unknownInternalLinks, `unknown internal route links rendered on ${expectedPath}`).toEqual([]);

  return snapshot;
}

async function writeEvidence(route, payload) {
  const filename = `${routeArtifactName(route)}.json`;
  fs.writeFileSync(path.join(ARTIFACT_DIR, filename), `${JSON.stringify(payload, null, 2)}\n`);
}

async function machineHeadSnapshot(page) {
  return page.evaluate(() => ({
    title: document.title,
    robots: document.querySelector('meta[name="robots"]')?.getAttribute('content') || null,
    canonical: document.querySelector('link[rel="canonical"]')?.getAttribute('href') || null,
    ogUrl: document.querySelector('meta[property="og:url"]')?.getAttribute('content') || null,
    routeJsonLd: Boolean(document.getElementById('route-jsonld')),
  }));
}

function expectNonCanonicalMachineState(snapshot, titlePattern) {
  expect(snapshot.title).toMatch(titlePattern);
  expect(snapshot.robots).toMatch(/^noindex/);
  expect(snapshot.canonical).toBeNull();
  expect(snapshot.ogUrl).toBeNull();
  expect(snapshot.routeJsonLd).toBe(false);
}

test('route inventory is generated from production sitemap and covers at least 35 URLs', async () => {
  expect(canonicalRoutes.length).toBeGreaterThanOrEqual(MIN_CANONICAL_ROUTES);
  expect(auditedRouteCount).toBeGreaterThanOrEqual(MIN_AUDITED_ROUTES);
  expect(renderedRoutes).toContain('/');
  expect(renderedRoutes).toContain('/hall');
  expect(renderedRoutes).toContain('/archive');
  for (const route of canonicalRoutes) {
    expect(route === '/' || route.endsWith('/'), `canonical sitemap route must already be terminal: ${route}`).toBe(true);
  }
});

test('Fet published release is indexable, playable and cites its existing video from the essay', async ({ page }) => {
  const response = await page.goto(`${BASE_URL}/music/fet-siyala-noch`, { waitUntil: 'domcontentloaded' });
  expect(response?.status() ?? 0).toBe(200);
  await settleRoute(page);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.locator('h2').first()).toBeVisible();
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /index,follow/);
  await expect(page.locator('video')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Воспроизвести трек' })).toBeEnabled();
  const audioState = await page.locator('audio').evaluate((audio) => ({ hasSource: audio.hasAttribute('src'), controls: audio.controls }));
  expect(audioState).toEqual({ hasSource: false, controls: false });
  await page.getByRole('button', { name: 'Воспроизвести трек' }).click();
  await expect.poll(() => page.locator('audio').evaluate((audio) => audio.src)).toContain('fet-siyala-noch.tlp-2026.mp3');
  const essayResponse = await page.goto(`${BASE_URL}/essays/fet-siyala-noch`, { waitUntil: 'domcontentloaded' });
  expect(essayResponse?.status() ?? 0).toBe(200);
  await settleRoute(page);
  await expect(page.locator('a[href="#source-tlp-video"]').first()).toBeVisible();
});

test('route audit recognizes concrete paths covered by dynamic route contracts', () => {
  expect(matchesRoutePattern('/music/:id', '/music/fet-siyala-noch')).toBe(true);
  expect(matchesRoutePattern('/essays/:slug', '/essays/fet-siyala-noch')).toBe(true);
  expect(matchesRoutePattern('/music/:id', '/music/fet-siyala-noch/extra')).toBe(false);
  expect(matchesRoutePattern('/music/:id', '/music/')).toBe(false);
});

for (const route of renderedRoutes) {
  test(`route integrity: ${route}`, async ({ page }) => {
    const runtime = attachRuntimeDiagnostics(page);
    const response = await page.goto(`${BASE_URL}${route}`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    expect(response?.status() ?? 0).toBeLessThan(400);
    await settleRoute(page);
    await waitForViewportImages(page);
    const snapshot = await inspectRenderedRoute(page, route, { requireCanonical: canonicalRoutes.includes(route) });
    await writeEvidence(route, { kind: canonicalRoutes.includes(route) ? 'canonical' : 'utility', route, snapshot, runtime });
    expect(runtime.pageErrors).toEqual([]);
    expect(runtime.failedResponses).toEqual([]);
  });
}

for (const [source, target] of redirects) {
  test(`legacy redirect: ${source} -> ${target}`, async ({ page }) => {
    const publicTarget = canonicalPublicPath(target);
    const staticResponse = await page.request.get(`${BASE_URL}${source}`, { maxRedirects: 0 });
    expect(staticResponse.status()).toBe(200);
    const aliasHtml = await staticResponse.text();
    expect(aliasHtml).toContain(`data-legacy-alias="${source}"`);
    expect(aliasHtml).toContain('<meta name="robots" content="noindex,follow" />');
    expect(aliasHtml).toContain(`<meta name="tlp-legacy-alias-target" content="${publicTarget}" />`);
    expect(aliasHtml).toContain(`<link rel="canonical" href="https://thelegendarypoet.ru${publicTarget}" />`);
    expect(aliasHtml).toContain(`<meta http-equiv="refresh" content="0;url=${publicTarget}" />`);

    const runtime = attachRuntimeDiagnostics(page);
    const response = await page.goto(`${BASE_URL}${source}`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    expect(response?.status() ?? 0).toBeLessThan(400);
    await page.waitForURL(
      (url) => url.origin === BASE_ORIGIN && url.pathname === publicTarget,
      { timeout: 12_000, waitUntil: 'domcontentloaded' },
    );
    await settleRoute(page);
    await waitForViewportImages(page);
    const snapshot = await inspectRenderedRoute(page, publicTarget, { requireCanonical: canonicalRoutes.includes(publicTarget) });
    await writeEvidence(source, { kind: 'redirect', source, target: publicTarget, snapshot, runtime });
    expect(runtime.pageErrors).toEqual([]);
    expect(runtime.failedResponses).toEqual([]);
  });
}

for (const notFoundRoute of notFoundRoutes) {
  test(`not-found route keeps static and hydrated machine metadata equivalent: ${notFoundRoute}`, async ({ page }) => {
    const staticResponse = await page.request.get(`${BASE_URL}${notFoundRoute}`, { maxRedirects: 0 });
    expect(staticResponse.status()).toBe(404);
    const staticHtml = await staticResponse.text();
    expect(staticHtml).toContain('<meta name="robots" content="noindex,follow" />');
    expect(staticHtml).not.toContain('rel="canonical"');
    expect(staticHtml).not.toContain('property="og:url"');
    expect(staticHtml).not.toContain('id="route-jsonld"');

    const runtime = attachRuntimeDiagnostics(page);
    const response = await page.goto(`${BASE_URL}${notFoundRoute}`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    expect(response?.status()).toBe(404);
    await settleRoute(page);

    const snapshot = await page.evaluate(() => ({
      pathname: window.location.pathname,
      title: document.title.trim(),
      mainText: document.querySelector('#main-content')?.textContent?.replace(/\s+/g, ' ').trim() || '',
      horizontalOverflow: Math.max(document.body.scrollWidth, document.documentElement.scrollWidth) - window.innerWidth,
      headerPresent: Boolean(document.querySelector('header')),
      footerPresent: Boolean(document.querySelector('footer')),
    }));
    const head = await machineHeadSnapshot(page);

    expect(snapshot.pathname).toBe(notFoundRoute);
    expect(snapshot.mainText).toMatch(/404|не найден|не существует/i);
    expect(snapshot.horizontalOverflow).toBeLessThanOrEqual(2);
    expect(snapshot.headerPresent).toBe(true);
    expect(snapshot.footerPresent).toBe(true);
    expectNonCanonicalMachineState(head, /Страница не найдена/i);

    await writeEvidence(notFoundRoute, { kind: 'not-found', route: notFoundRoute, snapshot, head, runtime });
    expect(runtime.pageErrors).toEqual([]);
    expect(runtime.failedResponses).toHaveLength(1);
    expect(runtime.failedResponses[0]?.status).toBe(404);
    expect(new URL(runtime.failedResponses[0]?.url || BASE_URL).pathname).toBe(notFoundRoute);
  });
}

test('SPA navigation to not-found removes previous canonical, og:url and route schema', async ({ page }) => {
  await page.goto(`${BASE_URL}/about`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await settleRoute(page);
  const before = await machineHeadSnapshot(page);
  expect(new URL(before.canonical).pathname).toBe('/about/');
  expect(before.routeJsonLd).toBe(true);

  const missing = '/discovery-spa-missing-route';
  await page.evaluate((pathname) => {
    window.history.pushState({}, '', pathname);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, missing);
  await expect(page.locator('#main-content')).toContainText(/404|не найден|не существует/i);
  const after = await machineHeadSnapshot(page);
  expect(page.url()).toBe(`${BASE_URL}${missing}`);
  expectNonCanonicalMachineState(after, /Страница не найдена/i);
});

test('direct canonical entry preserves prerendered indexable head while its module is pending', async ({ page }) => {
  // Loading a canonical sitemap URL must not turn its already-correct static
  // index/follow + canonical into noindex. A different SPA destination still
  // gets the neutral loading head in the adjacent test.
  let releaseChunk;
  const pendingChunk = new Promise((resolve) => { releaseChunk = resolve; });
  let interceptedArticlesModule = false;
  await page.route(/\/assets\/ArticlesPage-[^/]+\.js(?:\?.*)?$/, async (route) => {
    interceptedArticlesModule = true;
    await pendingChunk;
    await route.continue();
  });

  try {
    const response = await page.goto(`${BASE_URL}/articles/`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    expect(response?.status()).toBe(200);
    await expect.poll(() => interceptedArticlesModule, { timeout: 10_000 }).toBe(true);

    const duringLazyLoad = await machineHeadSnapshot(page);
    expect(duringLazyLoad.robots).toMatch(/^index,follow/);
    await expect(page.locator('meta[name="googlebot"]')).toHaveAttribute('content', /^index,follow/);
    expect(duringLazyLoad.canonical).toBe('https://thelegendarypoet.ru/articles/');
    expect(duringLazyLoad.title).toMatch(/Исследования.*большие статьи/i);
  } finally {
    releaseChunk();
  }

  await settleRoute(page, { heading: /Исследования.*Большие Статьи/i });
  const settled = await machineHeadSnapshot(page);
  expect(settled.robots).toMatch(/^index,follow/);
  expect(settled.canonical).toBe('https://thelegendarypoet.ru/articles/');
});

test('lazy loading owns a neutral machine head before the destination settles', async ({ page }) => {
  await page.goto(`${BASE_URL}/about`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await settleRoute(page);

  let delayNextAssetScript = true;
  await page.route('**/*.js', async (route) => {
    const url = new URL(route.request().url());
    if (delayNextAssetScript && url.origin === BASE_ORIGIN && url.pathname.startsWith('/assets/')) {
      delayNextAssetScript = false;
      await new Promise((resolve) => setTimeout(resolve, 1_500));
    }
    await route.continue();
  });

  await page.evaluate(() => {
    window.history.pushState({}, '', '/privacy');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });

  await expect.poll(async () => (await machineHeadSnapshot(page)).title, { timeout: 1_000 }).toMatch(/Загрузка страницы/i);
  expectNonCanonicalMachineState(await machineHeadSnapshot(page), /Загрузка страницы/i);

  await settleRoute(page, { heading: 'Политика конфиденциальности' });
  await expect.poll(async () => {
    const canonical = (await machineHeadSnapshot(page)).canonical;
    return canonical ? new URL(canonical, page.url()).pathname : null;
  }, {
    timeout: 5_000,
    message: 'ready discovery metadata should restore the terminal /privacy/ canonical after lazy loading',
  }).toBe('/privacy/');

  const ready = await machineHeadSnapshot(page);
  expect(new URL(ready.canonical, page.url()).pathname).toBe('/privacy/');
  expect(new URL(ready.ogUrl, page.url()).pathname).toBe('/privacy/');
  expect(ready.routeJsonLd).toBe(true);
});

test('lazy route error clears stale head and reload recovery restores canonical metadata', async ({ page, context }) => {
  await page.goto(`${BASE_URL}/about`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await settleRoute(page);
  const before = await machineHeadSnapshot(page);
  expect(new URL(before.canonical).pathname).toBe('/about/');

  await context.setOffline(true);
  await page.evaluate(() => {
    window.history.pushState({}, '', '/ratings');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await expect(page.locator('[role="alert"]')).toBeVisible({ timeout: 10_000 });
  expectNonCanonicalMachineState(await machineHeadSnapshot(page), /Ошибка загрузки страницы/i);

  await context.setOffline(false);
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 30_000 });
  await settleRoute(page);
  const recovered = await machineHeadSnapshot(page);
  expect(new URL(recovered.canonical).pathname).toBe('/ratings/');
  expect(new URL(recovered.ogUrl, page.url()).pathname).toBe('/ratings/');
  expect(recovered.routeJsonLd).toBe(true);
  expect(recovered.title).not.toMatch(/Ошибка загрузки страницы/i);
});

for (const { pathname, heading } of [
  { pathname: '/ratings', heading: 'Поэты в оценке читателей' },
  { pathname: '/net-takoy-stranicy', heading: 'Страница Не Найдена' },
]) test(`${pathname} failed offline and opens again after reconnect`, async ({ page, context }) => {
  await page.goto(`${BASE_URL}/about`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await settleRoute(page);
  const navigate = (next) => page.evaluate((path) => {
    window.history.pushState({}, '', path);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, next);

  await context.setOffline(true);
  await navigate(pathname);
  // An import retry loop would keep the loading fallback and never show this.
  await expect(page.locator('[role="alert"]')).toBeVisible({ timeout: 10_000 });

  await context.setOffline(false);
  await navigate('/about');
  await settleRoute(page);
  await navigate(pathname);
  // Engines that remember a failed import need the single automatic reload,
  // newer ones import the module again in place. The reader never reloads by hand.
  await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
  await expect(page.locator('[role="alert"]')).toHaveCount(0);
});

test('the custom cursor stays off on both forms of the hall address', async ({ page }) => {
  const body = page.locator('body');
  for (const pathname of ['/hall/', '/hall']) {
    await page.goto(`${BASE_URL}/about`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    // The cursor arms on idle, so an early pointer move may be ignored.
    await expect(async () => {
      await page.mouse.move(200, 200);
      await page.mouse.move(240, 240);
      await expect(body).toHaveClass(/custom-cursor-ready/, { timeout: 500 });
    }).toPass({ timeout: 15_000 });
    await page.evaluate((next) => {
      window.history.pushState({}, '', next);
      window.dispatchEvent(new PopStateEvent('popstate'));
    }, pathname);
    await settleRoute(page);
    await page.mouse.move(300, 300);
    await expect(body).not.toHaveClass(/custom-cursor-ready/);
  }
});

test.describe('reader route ownership', () => {
  const songChunk = '**/assets/MusicPage-*.js';
  const article = '/essays/sergei-yesenin-1921-1925';
  const marker = 'tlp-route-chunk-recovery:music';
  test.use({ contextOptions: { reducedMotion: 'reduce' } });
  registerMediaContract(test);

  for (const [pathname, title, catalog, answer] of [
    ['/poets/%75nknown-poet', /Поэт не найден/i, '/poets'],
    ['/music/unknown-release', /Трек не найден/i, '/music'],
    ['/essays/invalid!name', /Статья не найдена/i, '/articles'],
    ['/essays/missing-title', /Статья не найдена/i, '/articles', 404],
    ['/essays/host-fallback', /Статья не найдена/i, '/articles', 200],
  ]) {
    test('missing record has no public identity and a usable way back: ' + pathname, async ({ page }) => {
      await page.setViewportSize({ width: 360, height: 640 });
      let requests = 0;
      if (answer) {
        await page.route('**/data' + pathname + '.json', route => {
          requests++;
          return route.fulfill({ status: answer, contentType: 'text/html', body: '<!doctype html><title>Host</title>' });
        });
      }
      await page.goto(BASE_URL + pathname + '#absent', { waitUntil: 'domcontentloaded' });
      const heading = page.getByRole('heading', { level: 1, name: title });
      await expect(heading).toBeFocused();
      await expect(heading).toBeInViewport({ ratio: 0.99 });
      expectNonCanonicalMachineState(await machineHeadSnapshot(page), title);
      await expect(page.locator('meta[name="googlebot"]')).toHaveAttribute('content', 'noindex,follow');
      await expect(page.locator('meta[property^="article:"]')).toHaveCount(0);
      if (answer) expect(requests).toBe(1);
      const back = page.getByRole('link', { name: /Вернуться/ });
      await expect(back).toBeInViewport({ ratio: 0.99 });
      await expect(back).toHaveAttribute('href', catalog);
      await page.keyboard.press('Tab');
      await expect(back).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(BASE_URL + catalog);
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', 'https://thelegendarypoet.ru' + catalog + '/');
    });
  }

  test('a valid encoded address gets the canonical URL of its decoded route', async ({ page }) => {
    await page.goto(BASE_URL + '/priv%61cy/', { waitUntil: 'domcontentloaded' });
    await expect(page).toHaveTitle(/Политика конфиденциальности/i);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', 'https://thelegendarypoet.ru/privacy/');
    await expect(page).toHaveURL(BASE_URL + '/priv%61cy/');
  });

  for (const blocked of [false, true]) {
    test('an abandoned import cannot reload or relabel the restored article, retry blocked = ' + blocked, async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      if (blocked) await page.addInitScript(() => Object.defineProperty(window, 'navigation', { value: undefined }));
      const release = Promise.withResolvers();
      let attempts = 0;
      const documents = [];
      page.on('request', request => {
        if (request.resourceType() === 'document') documents.push(new URL(request.url()).pathname);
      });
      await page.route(songChunk, async route => {
        attempts++;
        await release.promise;
        await route.fulfill({ status: 503, contentType: 'text/javascript', body: '' });
      });
      await page.goto(BASE_URL + article, { waitUntil: 'domcontentloaded' });
      await expect(page.locator('main article')).toBeVisible();
      const original = await machineHeadSnapshot(page);
      expect(original.canonical).toBe('https://thelegendarypoet.ru' + article + '/');
      const started = await page.evaluate(() => performance.timeOrigin);
      if (blocked) await page.evaluate(key => sessionStorage.setItem(key, String(Date.now())), marker);
      const saved = await page.evaluate(key => sessionStorage.getItem(key), marker);
      try {
        await page.locator('header a[href="/music"]').first().click();
        await expect(page).toHaveURL(BASE_URL + '/music');
        await expect.poll(() => attempts).toBe(1);
        await expect(page).toHaveTitle(/Загрузка страницы/i);
        expectNonCanonicalMachineState(await machineHeadSnapshot(page), /Загрузка страницы/i);
        await page.goBack();
        await expect(page).toHaveURL(BASE_URL + article);
        await expect.poll(() => machineHeadSnapshot(page)).toEqual(original);
        await page.evaluate(() => {
          window.__abandonedMusicFailures = 0;
          window.addEventListener('vite:preloadError', event => {
            if (String(event.payload).includes('MusicPage-')) window.__abandonedMusicFailures++;
          });
        });
        const failed = page.waitForResponse(songChunk);
        release.resolve();
        expect((await failed).status()).toBe(503);
      } finally {
        release.resolve();
      }
      // A cached rejection can complete the retry without another HTTP
      // request. Observe both import failures and allow the next paint.
      await expect.poll(() => page.evaluate(() => window.__abandonedMusicFailures)).toBeGreaterThanOrEqual(2);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      expect(await machineHeadSnapshot(page)).toEqual(original);
      expect(await page.evaluate(() => performance.timeOrigin)).toBe(started);
      expect(documents).toEqual([article]);
      expect(await page.evaluate(key => sessionStorage.getItem(key), marker)).toBe(saved);
      await page.unroute(songChunk);
      if (blocked) await page.evaluate(key => sessionStorage.removeItem(key), marker);
      await page.goForward();
      await expect(page).toHaveURL(BASE_URL + '/music');
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', 'https://thelegendarypoet.ru/music/');
      await expect(page.locator('main h1').first()).toBeVisible();
      expect(documents.length).toBeLessThanOrEqual(2);
    });
  }

  test('failed primary data retries once in the same document without losing playback', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 768 });
    let requests = 0;
    await page.route('**/data' + article + '.json', route => {
      requests++;
      return requests === 1
        ? route.fulfill({ status: 503, contentType: 'application/json', body: '{}' })
        : route.continue();
    });
    await page.goto(BASE_URL + '/music/fet-siyala-noch', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /воспроизвести трек/i }).first().click();
    const audio = page.locator('audio');
    await expect.poll(() => audio.evaluate(el => !el.paused && el.currentTime > 0.25)).toBe(true);
    const started = await page.evaluate(() => performance.timeOrigin);
    const address = article + '?read=yes#absent';
    await page.evaluate(path => {
      window.history.pushState({ key: 'test-visit' }, '', path);
      window.dispatchEvent(new PopStateEvent('popstate'));
    }, address);
    const retry = page.getByRole('button', { name: 'Повторить попытку' });
    await expect(page.locator('main [role="alert"] h1')).toBeFocused();
    await expect(retry).toBeInViewport({ ratio: 0.99 });
    expectNonCanonicalMachineState(await machineHeadSnapshot(page), /Ошибка загрузки страницы/i);
    expect(requests).toBe(1);
    const count = await page.evaluate(() => history.length);
    const position = await audio.evaluate(el => el.currentTime);
    await retry.click();
    await expect(page.locator('main article')).toBeVisible();
    await expect(page).toHaveURL(BASE_URL + address);
    expect(await page.evaluate(() => [performance.timeOrigin, history.length])).toEqual([started, count]);
    expect(requests).toBe(2);
    await expect.poll(() => audio.evaluate(el => el.paused ? 0 : el.currentTime)).toBeGreaterThan(position);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', 'https://thelegendarypoet.ru' + article + '/');
  });
});
