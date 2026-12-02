import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const BASE_URL = process.env.QA_BASE_URL || 'http://127.0.0.1:4173';
const COMMUNITY_ORIGIN = 'https://community.test.invalid';
const ARTICLE_ID = 'essay-yesenin-biography-part-two';
const ACTOR_TOKEN = 'v1.reader-certification-signed-actor-token-that-is-long-enough.signature';
const ARTIFACT_DIR = path.resolve('qa-artifacts', 'premium-reader-certification');
fs.mkdirSync(ARTIFACT_DIR, { recursive: true });

function attachDiagnostics(page) {
  const result = { pageErrors: [], consoleErrors: [], localFailures: [] };
  page.on('pageerror', (error) => result.pageErrors.push(String(error?.stack || error)));
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const text = message.text();
    if (/Failed to load resource/i.test(text)) return;
    result.consoleErrors.push(text);
  });
  page.on('requestfailed', (request) => {
    if (!request.url().startsWith(BASE_URL)) return;
    const failure = request.failure()?.errorText || 'unknown';
    if (/ERR_ABORTED/i.test(failure)) return;
    // WebKit can cancel an in-flight font fetch when the test immediately
    // navigates to the next certified route. This is a harmless document-lifetime
    // cancellation, not a missing asset or application/network failure. Keep
    // scripts, stylesheets, documents and API requests strict.
    if (request.resourceType() === 'font' && /Load request cancelled/i.test(failure)) return;
    result.localFailures.push(`${request.method()} ${request.url()}: ${failure}`);
  });
  return result;
}

async function waitForMain(page) {
  await page.locator('#main-content').waitFor({ state: 'visible', timeout: 20_000 });
}

function assertDiagnostics(result) {
  expect(result.pageErrors, 'uncaught page errors').toEqual([]);
  expect(result.consoleErrors, 'console errors').toEqual([]);
  expect(result.localFailures, 'failed same-origin requests').toEqual([]);
}

function corsHeaders() {
  return {
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'authorization, content-type',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'content-type': 'application/json',
  };
}

function parseBody(request) {
  const raw = request.postData();
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

async function installFailingCommunityBackend(page) {
  await page.addInitScript(() => {
    globalThis.__TLP_COMMUNITY_TEST_CONFIG__ = {
      url: 'https://community.test.invalid',
      humanProof: 'turnstile-reader-certification-proof',
    };
  });

  const writes = [];
  await page.route(`${COMMUNITY_ORIGIN}/**`, async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: corsHeaders() });
      return;
    }

    const url = new URL(request.url());
    if (request.method() !== 'GET') {
      writes.push({
        method: request.method(),
        pathname: url.pathname,
        body: parseBody(request),
        authorization: request.headers()['authorization'] ?? null,
      });
    }

    if (url.pathname === '/v1/summary' && request.method() === 'GET') {
      await route.fulfill({
        status: 200,
        headers: corsHeaders(),
        body: JSON.stringify({
          targetType: 'article',
          targetId: ARTICLE_ID,
          ratingCount: 7,
          commentCount: 0,
          overall: 4.6,
          dimensions: { clarity: 4.7, depth: 4.6, fairness: 4.5 },
          distribution: { 4: 3, 5: 4 },
          deviation: 0.24,
        }),
      });
      return;
    }

    if (url.pathname === '/v1/comments' && request.method() === 'GET') {
      await route.fulfill({
        status: 200,
        headers: corsHeaders(),
        body: JSON.stringify({ comments: [], nextCursor: null }),
      });
      return;
    }

    if (url.pathname === '/v1/session' && request.method() === 'POST') {
      await route.fulfill({
        status: 200,
        headers: corsHeaders(),
        body: JSON.stringify({
          actorToken: ACTOR_TOKEN,
          expiresAt: Date.now() + 30 * 24 * 60 * 60_000,
        }),
      });
      return;
    }

    if (url.pathname === '/v1/comment' && request.method() === 'POST') {
      await route.fulfill({
        status: 503,
        headers: corsHeaders(),
        body: JSON.stringify({ ok: false, code: 'reader_certification_offline_write' }),
      });
      return;
    }

    await route.fulfill({
      status: 404,
      headers: corsHeaders(),
      body: JSON.stringify({ ok: false, code: 'not_found' }),
    });
  });

  return writes;
}

test.describe('W5 premium reader certification', () => {
  test('longform reader journey remains readable and returns through real navigation', async ({ page }, testInfo) => {
    const diagnostics = attachDiagnostics(page);
    const response = await page.goto(`${BASE_URL}/essays/yesenin-duncan-first-meeting-documents`, {
      waitUntil: 'domcontentloaded',
      timeout: 30_000,
    });
    expect(response?.status()).toBeLessThan(400);
    await waitForMain(page);

    const article = page.locator('#main-content article').first();
    await expect(article).toBeVisible();
    const metrics = await article.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const paragraph = element.querySelector('p');
      const style = paragraph ? getComputedStyle(paragraph) : null;
      return {
        textLength: element.innerText.trim().length,
        paragraphCount: element.querySelectorAll('p').length,
        width: rect.width,
        viewportWidth: window.innerWidth,
        fontSize: style ? Number.parseFloat(style.fontSize) : 0,
        lineHeight: style ? Number.parseFloat(style.lineHeight) : 0,
        horizontalOverflow: Math.max(document.body.scrollWidth, document.documentElement.scrollWidth) - document.documentElement.clientWidth,
      };
    });
    expect(metrics.textLength).toBeGreaterThan(2_500);
    expect(metrics.paragraphCount).toBeGreaterThan(6);
    expect(metrics.width).toBeLessThanOrEqual(metrics.viewportWidth + 1);
    expect(metrics.fontSize).toBeGreaterThanOrEqual(14);
    expect(metrics.lineHeight).toBeGreaterThan(metrics.fontSize * 1.25);
    expect(metrics.horizontalOverflow).toBeLessThanOrEqual(2);

    const back = page.getByRole('link', { name: /Все статьи/i }).first();
    await back.focus();
    await expect(back).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/articles$/);
    // The persistent #main-content is already visible while the previous Essay
    // route is still painted during a view transition. Await the real catalog
    // heading before choosing its essay link; otherwise Enter can target an
    // outgoing article link that is unmounted before navigation is dispatched.
    await expect(page.getByRole('heading', { level: 1, name: /Исследования и большие статьи/i })).toBeVisible();
    // App.RouteContent intentionally focuses the shared main on the route's
    // settled callback. Handing focus to a card before that callback races
    // its focus restoration; await that actual ownership event first.
    await expect(page.locator('#main-content')).toBeFocused();

    const nextEssay = page.locator('#main-content a[href^="/essays/"]').filter({ visible: true }).first();
    await expect(nextEssay).toBeVisible();
    await nextEssay.focus();
    await expect(nextEssay).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/essays\//);
    await waitForMain(page);
    await expect(page.locator('#main-content article').first()).toBeVisible();

    fs.writeFileSync(
      path.join(ARTIFACT_DIR, `${testInfo.project.name}-longform.json`),
      JSON.stringify(metrics, null, 2),
    );
    assertDiagnostics(diagnostics);
  });

  test('reduced-motion keyboard search keeps focus ownership and navigation continuity', async ({ page }) => {
    const diagnostics = attachDiagnostics(page);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
    await waitForMain(page);
    expect(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(true);

    const opener = page.getByRole('button', { name: /открыть поиск|поиск/i }).first();
    await opener.focus();
    await page.keyboard.press('Control+K');
    const dialog = page.getByRole('dialog', { name: 'Поиск по сайту' });
    const query = page.getByRole('combobox', { name: 'Поисковый запрос' });
    await expect(dialog).toBeVisible();
    await expect(query).toBeFocused();
    await query.fill('музыка');
    await expect(page.getByRole('listbox', { name: 'Результаты поиска' })).toContainText(/музык/i);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(opener).toBeFocused();

    await page.keyboard.press('Control+K');
    await query.fill('музыка');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/music$/);
    await expect(page.locator('#main-content')).toBeFocused();
    assertDiagnostics(diagnostics);
  });

  test('blocked browser storage leaves the shell honest and usable', async ({ page }) => {
    const diagnostics = attachDiagnostics(page);
    await page.addInitScript(() => {
      const blocked = () => { throw new DOMException('Storage blocked by reader policy', 'SecurityError'); };
      for (const key of ['localStorage', 'sessionStorage']) {
        try {
          Object.defineProperty(window, key, { configurable: true, get: blocked });
        } catch {
          // The browser may expose a non-configurable accessor; method-level blocking
          // still exercises the same application contract.
        }
      }
      for (const method of ['getItem', 'setItem', 'removeItem', 'clear']) {
        try { Object.defineProperty(Storage.prototype, method, { configurable: true, value: blocked }); } catch {}
      }
    });

    await page.goto(`${BASE_URL}/archive`, { waitUntil: 'domcontentloaded' });
    await waitForMain(page);
    await expect(page.getByRole('heading').first()).toBeVisible();
    await expect(page.getByText(/что-то пошло не так|не удалось загрузить страницу|application error/i)).toHaveCount(0);

    await page.goto(`${BASE_URL}/essays/yesenin-duncan-first-meeting-documents`, { waitUntil: 'domcontentloaded' });
    await waitForMain(page);
    await expect(page.locator('#main-content article').first()).toBeVisible();
    const overflow = await page.evaluate(() => Math.max(document.body.scrollWidth, document.documentElement.scrollWidth) - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(2);
    assertDiagnostics(diagnostics);
  });

  test('failed community write reports a durable queue instead of false success', async ({ page }) => {
    const diagnostics = attachDiagnostics(page);
    const writes = await installFailingCommunityBackend(page);
    await page.goto(`${BASE_URL}/essays/sergei-yesenin-1921-1925`, { waitUntil: 'domcontentloaded' });
    await waitForMain(page);
    await expect(page.getByText('7 оценок', { exact: false }).filter({ visible: true }).first()).toBeVisible({ timeout: 15_000 });

    const panel = page
      .getByText('Комментарии', { exact: true })
      .filter({ visible: true })
      .first()
      .locator('xpath=ancestor::section[1]');
    const commentText = `W5 отказ сети ${Date.now()}`;
    await panel.getByPlaceholder('Ваше имя или псевдоним — необязательно').fill('Reader QA');
    await panel.getByPlaceholder('Что особенно точно, спорно, сильно или слабо?').fill(commentText);
    await panel.getByRole('button', { name: 'Добавить комментарий' }).click();
    const optimisticCommentSurfaces = panel.getByText(commentText);
    expect(await optimisticCommentSurfaces.count()).toBeGreaterThanOrEqual(1);
    await expect(optimisticCommentSurfaces.first()).toBeVisible();
    await expect.poll(() => writes.filter((entry) => entry.pathname === '/v1/comment').length).toBe(1);
    expect(writes.filter((entry) => entry.pathname === '/v1/session')).toHaveLength(1);
    const sessionWrite = writes.find((entry) => entry.pathname === '/v1/session');
    expect(sessionWrite?.body).toEqual({ turnstileToken: 'turnstile-reader-certification-proof' });
    const commentWrite = writes.find((entry) => entry.pathname === '/v1/comment');
    expect(commentWrite?.authorization).toBe(`Bearer ${ACTOR_TOKEN}`);
    expect(commentWrite?.body?.text).toBe(commentText);
    expect(JSON.stringify(commentWrite?.body ?? {})).not.toMatch(/voter|actorId|network/i);
    await expect(panel.locator('p[aria-live="polite"]')).toContainText(/Сервер недоступен|В очереди|ничего не потеряно/i, { timeout: 15_000 });

    const persisted = await page.evaluate(() => {
      const raw = localStorage.getItem('tlp-community-feedback:v3');
      return raw ? JSON.parse(raw) : null;
    });
    expect(persisted?.outbox?.some((operation) => operation.kind === 'comment' && operation.entry?.text === commentText)).toBe(true);
    const actorSession = await page.evaluate(() => JSON.parse(localStorage.getItem('tlp-community-actor:v1') ?? '{}'));
    expect(actorSession.actorToken).toBe(ACTOR_TOKEN);
    expect(JSON.stringify(persisted)).not.toContain(ACTOR_TOKEN);
    assertDiagnostics(diagnostics);
  });

  test('forced-colors keeps critical navigation and dialog controls available', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium-core', 'forced-colors certification is Chromium-only');
    const diagnostics = attachDiagnostics(page);
    await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
    await waitForMain(page);
    expect(await page.evaluate(() => matchMedia('(forced-colors: active)').matches)).toBe(true);

    const opener = page.getByRole('button', { name: /открыть поиск/i }).first();
    await expect(opener).toBeVisible();
    await opener.focus();
    const computed = await opener.evaluate((element) => {
      const style = getComputedStyle(element);
      return { color: style.color, display: style.display, visibility: style.visibility };
    });
    expect(computed.display).not.toBe('none');
    expect(computed.visibility).not.toBe('hidden');
    expect(computed.color).not.toBe('rgba(0, 0, 0, 0)');

    await page.keyboard.press('Control+K');
    const dialog = page.getByRole('dialog', { name: 'Поиск по сайту' });
    await expect(dialog).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Поисковый запрос' })).toBeFocused();
    await expect(page.getByRole('button', { name: 'Закрыть поиск' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(opener).toBeFocused();
    assertDiagnostics(diagnostics);
  });

  // Owner issue #666: one current-section authority shared by desktop and mobile.
  for (const profile of [
    { slug: 'simonov-syn-artillerista-realnaya-istoriya', light: false },
    { slug: 'yesenin-duncan-first-meeting-documents', light: true },
  ]) {
    test('essay TOC tracks the active section and stays inside the article: ' + profile.slug, async ({ page }, testInfo) => {
      test.skip(!['chromium-core', 'webkit-reader-desktop'].includes(testInfo.project.name), 'desktop sticky TOC');
      const diagnostics = attachDiagnostics(page);
      await page.setViewportSize({ width: 1440, height: 900 });
      const response = await page.goto(`${BASE_URL}/essays/${profile.slug}`, { waitUntil: 'domcontentloaded' });
      expect(response?.status()).toBeLessThan(400);
      const article = page.locator('#main-content article').first();
      await expect(article).toBeVisible();
      await page.evaluate(async (light) => {
        document.documentElement.classList.toggle('theme-light', light);
        await document.fonts.ready;
      }, profile.light);

      const rail = page.locator('#main-content aside .reader-sticky-panel');
      const nav = rail.getByRole('navigation', { name: 'Разделы статьи' });
      await expect(nav).toBeVisible();
      const links = nav.getByRole('link');
      const count = await links.count();
      expect(count).toBeGreaterThan(2);

      for (const sample of [
        { index: 0, label: 'start' },
        { index: Math.floor(count / 2), label: 'middle' },
        { index: count - 1, label: 'end' },
      ]) {
        const link = links.nth(sample.index);
        const hash = await link.getAttribute('href');
        expect(hash).toBeTruthy();
        await page.evaluate((targetHash) => {
          const target = document.getElementById(decodeURIComponent(targetHash.slice(1)));
          if (!target) throw new Error('Missing TOC target ' + targetHash);
          window.scrollTo({ top: target.getBoundingClientRect().top + scrollY - innerHeight * 0.2, behavior: 'instant' });
        }, hash);
        await expect(link).toHaveAttribute('aria-current', 'location');
        await expect(nav.locator('[aria-current="location"]')).toHaveCount(1);
        await expect.poll(() => rail.evaluate((node) => {
          const active = node.querySelector('[aria-current="location"]');
          if (!active) return false;
          const box = node.getBoundingClientRect();
          const row = active.getBoundingClientRect();
          return row.top >= box.top - 1 && row.bottom <= box.bottom + 1;
        })).toBe(true);

        const geometry = await rail.evaluate((node) => {
          const box = node.getBoundingClientRect();
          const active = node.querySelector('[aria-current="location"]').getBoundingClientRect();
          const grid = node.closest('.grid.max-w-6xl');
          return {
            top: box.top,
            bottom: box.bottom,
            activeTop: active.top,
            activeBottom: active.bottom,
            viewport: innerHeight,
            gridBottom: grid?.getBoundingClientRect().bottom ?? null,
            scrollTop: node.scrollTop,
          };
        });
        expect(geometry.top).toBeGreaterThanOrEqual(-1);
        expect(geometry.bottom).toBeLessThanOrEqual(geometry.viewport + 1);
        expect(geometry.activeTop).toBeGreaterThanOrEqual(geometry.top - 1);
        expect(geometry.activeBottom).toBeLessThanOrEqual(geometry.bottom + 1);
        await page.screenshot({
          path: path.join(ARTIFACT_DIR, `${testInfo.project.name}-essay-toc-${profile.slug}-${sample.label}.png`),
          fullPage: false,
        });
        fs.writeFileSync(
          path.join(ARTIFACT_DIR, `${testInfo.project.name}-essay-toc-${profile.slug}-${sample.label}.json`),
          JSON.stringify({ profile, sample, hash, geometry }, null, 2),
        );
      }

      await page.evaluate(() => {
        const grid = document.querySelector('#main-content .grid.max-w-6xl');
        if (!grid) throw new Error('Missing essay TOC grid boundary');
        window.scrollTo({ top: grid.getBoundingClientRect().bottom + scrollY - innerHeight + 40, behavior: 'instant' });
      });
      const boundary = await rail.evaluate((node) => ({
        railBottom: node.getBoundingClientRect().bottom,
        gridBottom: node.closest('.grid.max-w-6xl')?.getBoundingClientRect().bottom ?? null,
      }));
      expect(boundary.gridBottom).not.toBeNull();
      expect(boundary.railBottom).toBeLessThanOrEqual(boundary.gridBottom + 1);
      assertDiagnostics(diagnostics);
    });
  }

  test('mobile essay TOC remains reachable through reading-chrome transitions', async ({ page }, testInfo) => {
    test.skip(!['iphone-safari', 'android-pixel7'].includes(testInfo.project.name), 'mobile TOC reachability');
    const diagnostics = attachDiagnostics(page);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const response = await page.goto(`${BASE_URL}/essays/simonov-syn-artillerista-realnaya-istoriya`, { waitUntil: 'domcontentloaded' });
    expect(response?.status()).toBeLessThan(400);
    await waitForMain(page);
    await page.evaluate(async (light) => {
      document.documentElement.classList.toggle('theme-light', light);
      await document.fonts.ready;
    }, testInfo.project.name === 'android-pixel7');

    const chip = page.locator('#main-content article .section-chip');
    const sourceLinks = page.locator('#main-content aside .reader-sticky-panel nav a');
    await expect(chip).toBeAttached();
    const count = await sourceLinks.count();
    expect(count).toBe(11);
    const activeHash = await sourceLinks.nth(5).getAttribute('href');
    expect(activeHash).toBeTruthy();
    await page.evaluate((targetHash) => {
      const target = document.getElementById(decodeURIComponent(targetHash.slice(1)));
      if (!target) throw new Error('Missing mobile TOC target ' + targetHash);
      window.scrollTo({ top: target.getBoundingClientRect().top + scrollY - innerHeight * 0.2, behavior: 'instant' });
    }, activeHash);

    await expect.poll(() => page.evaluate(() => document.documentElement.classList.contains('chrome-hidden'))).toBe(true);
    await expect(chip).toBeVisible();
    const hiddenTop = await chip.evaluate((node) => node.getBoundingClientRect().top);
    expect(hiddenTop).toBeLessThan(80);

    await page.evaluate(() => window.scrollBy({ top: -400, behavior: 'instant' }));
    await expect.poll(() => page.evaluate(() => document.documentElement.classList.contains('chrome-hidden'))).toBe(false);
    await expect(chip).toBeVisible();
    const visibleGeometry = await page.evaluate(() => ({
      chipTop: document.querySelector('.section-chip').getBoundingClientRect().top,
      headerBottom: document.querySelector('.site-header').getBoundingClientRect().bottom,
    }));
    expect(visibleGeometry.chipTop).toBeGreaterThanOrEqual(visibleGeometry.headerBottom + 4);
    expect(visibleGeometry.chipTop).toBeLessThanOrEqual(visibleGeometry.headerBottom + 24);

    await chip.locator('.section-chip-btn').click();
    const popover = page.locator('#essay-toc-popover');
    await expect(popover).toBeVisible();
    const rows = popover.getByRole('button');
    await expect(rows).toHaveCount(11);
    await expect(popover.locator('[aria-current="location"]')).toHaveCount(1);
    const menuGeometry = await popover.evaluate((node) => {
      const box = node.getBoundingClientRect();
      return {
        top: box.top,
        bottom: box.bottom,
        viewport: innerHeight,
        scrollHeight: node.scrollHeight,
        clientHeight: node.clientHeight,
        overflowY: getComputedStyle(node).overflowY,
      };
    });
    expect(menuGeometry.top).toBeGreaterThanOrEqual(0);
    expect(menuGeometry.bottom).toBeLessThanOrEqual(menuGeometry.viewport);
    expect(menuGeometry.overflowY).toBe('auto');
    expect(menuGeometry.scrollHeight).toBeGreaterThan(menuGeometry.clientHeight);
    await popover.evaluate((node) => { node.scrollTop = node.scrollHeight; });
    await expect(rows.last()).toBeInViewport();
    await page.screenshot({
      path: path.join(ARTIFACT_DIR, `${testInfo.project.name}-essay-toc-mobile-open.png`),
      fullPage: false,
    });

    await page.keyboard.press('Escape');
    await expect(popover).not.toBeVisible();
    await expect(chip.locator('.section-chip-btn')).toBeFocused();

    const expectedHash = await sourceLinks.nth(1).getAttribute('href');
    expect(expectedHash).toBeTruthy();
    await chip.locator('.section-chip-btn').click();
    await rows.nth(1).click();
    await expect.poll(() => page.evaluate(() => window.location.hash)).toBe(expectedHash);
    await expect(popover).not.toBeVisible();
    await expect(chip).toBeVisible();
    await expect.poll(() => chip.locator('[aria-current="location"]').count()).toBe(1);
    assertDiagnostics(diagnostics);
  });

  test('essay TOC active row survives mobile-to-desktop handoff without a section change', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium-core', 'responsive rail handoff');
    const diagnostics = attachDiagnostics(page);
    await page.setViewportSize({ width: 390, height: 844 });
    const response = await page.goto(`${BASE_URL}/essays/simonov-syn-artillerista-realnaya-istoriya`, { waitUntil: 'domcontentloaded' });
    expect(response?.status()).toBeLessThan(400);
    await waitForMain(page);

    const mobileChip = page.locator('#main-content article .section-chip');
    const sourceLinks = page.locator('#main-content aside .reader-sticky-panel nav a');
    const count = await sourceLinks.count();
    expect(count).toBe(11);
    const lastHash = await sourceLinks.nth(count - 1).getAttribute('href');
    expect(lastHash).toBeTruthy();
    await page.evaluate((targetHash) => {
      const target = document.getElementById(decodeURIComponent(targetHash.slice(1)));
      if (!target) throw new Error('Missing breakpoint TOC target ' + targetHash);
      window.scrollTo({ top: target.getBoundingClientRect().top + scrollY - innerHeight * 0.2, behavior: 'instant' });
    }, lastHash);
    await expect.poll(() => mobileChip.locator('[aria-current="location"]').count()).toBe(1);
    const mobileActiveText = (await mobileChip.locator('[aria-current="location"]').innerText()).replace(/\s+/g, ' ').trim();

    await page.setViewportSize({ width: 1440, height: 900 });
    const rail = page.locator('#main-content aside .reader-sticky-panel');
    const nav = rail.getByRole('navigation', { name: 'Разделы статьи' });
    await expect(nav).toBeVisible();
    await expect(nav.locator('[aria-current="location"]')).toHaveCount(1);
    await expect.poll(() => rail.evaluate((node) => {
      const active = node.querySelector('[aria-current="location"]');
      if (!active) return false;
      const box = node.getBoundingClientRect();
      const row = active.getBoundingClientRect();
      return row.top >= box.top - 1 && row.bottom <= box.bottom + 1;
    })).toBe(true);
    const desktopActiveText = (await nav.locator('[aria-current="location"]').innerText()).replace(/\s+/g, ' ').trim();
    expect(desktopActiveText).toBe(mobileActiveText);
    const railScrollTop = await rail.evaluate((node) => node.scrollTop);
    expect(railScrollTop).toBeGreaterThan(0);
    assertDiagnostics(diagnostics);
  });

});