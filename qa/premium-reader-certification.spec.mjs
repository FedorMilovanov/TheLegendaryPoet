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

  test('late essay search preserves the chosen release and appends articles until the next edit', async ({ page }, testInfo) => {
    const mobile = ['android-pixel7', 'iphone-safari'].includes(testInfo.project.name);
    await page.setViewportSize({ width: mobile ? 390 : 1200, height: 844 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    let requests = 0, release;
    const gate = new Promise(resolve => { release = resolve; });
    await page.context().route('**/data/essay-search-index.json*', async route => {
      requests++;
      await gate;
      await route.continue();
    });
    try {
      await page.goto(BASE_URL + '/privacy');
      await expect(page.locator('main h1').first()).toBeVisible();
      const opener = page.getByRole('button', { name: mobile ? 'Открыть поиск и все разделы' : 'Открыть поиск — Ctrl K' });
      await opener.click();
      const input = page.getByRole('combobox');
      const rows = page.getByRole('listbox').locator('[role="option"][id]');
      const ids = () => rows.evaluateAll(nodes => nodes.map(n => n.id));
      const track = 'command-option-track-yesenin-ya-ustalym-takim-eshche-ne-byl';
      await expect.poll(() => requests).toBeGreaterThan(0);
      await input.fill('ещё');
      await expect(page.locator('#' + track)).toBeAttached();
      const before = await ids();
      for (let i = 0; i < before.indexOf(track); i++) await input.press('ArrowDown');
      await expect(input).toHaveAttribute('aria-activedescendant', track);
      release();
      await expect(page.getByText('Загрузка поиска по статьям…')).toBeHidden();
      await expect.poll(async () => (await ids()).length).toBeGreaterThan(before.length);
      const after = await ids();
      expect(after.slice(0, before.length)).toEqual(before);
      expect(new Set(after).size).toBe(after.length);
      await expect(input).toHaveAttribute('aria-activedescendant', track);
      await expect(page.getByRole('option', { selected: true })).toHaveAttribute('id', track);
      await input.press('Enter');
      await expect(page).toHaveURL(/\/music\/yesenin-ya-ustalym-takim-eshche-ne-byl\/?$/);
      await expect(page.locator('main h1')).toHaveText('Я усталым таким ещё не был');
      // Do not reopen the persistent palette while route focus ownership from
      // the prior dialog is still settling; that can make the old dialog
      // teardown race a new activation on slower Chromium/Android runners.
      await expect(page.locator('#main-content')).toBeFocused();
      const article = after.find(id => id.startsWith('command-option-essay-'));
      expect(article).toBeTruthy();
      await opener.click();
      await expect(input).toBeVisible();
      await input.fill('ещё');
      await expect.poll(async () => ids()).toContain(article);
      const fresh = await ids();
      expect(fresh.indexOf(article)).toBeLessThan(fresh.indexOf(track));
    } finally { release(); }
  });

  test('keyboard shortcut closes the search session and reopens its default results', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(BASE_URL + '/privacy');
    await waitForMain(page);
    await page.keyboard.press('Control+K');
    const input = page.getByRole('combobox', { name: 'Поисковый запрос' });
    const rows = page.getByRole('listbox').locator('[role="option"][id]');
    await expect(input).toBeFocused();
    await input.fill('а');
    await expect(rows.nth(1)).toBeAttached();
    await input.press('ArrowDown');
    await expect(rows.nth(1)).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Control+K');
    await expect(input).toBeHidden();
    await page.keyboard.press('Control+K');
    await expect(input).toBeFocused();
    await expect(input).toHaveValue('');
    await expect(rows).toHaveCount(8);
    await expect(rows.first()).toHaveAttribute('aria-selected', 'true');
    await expect(input).toHaveAttribute('aria-activedescendant', await rows.first().getAttribute('id'));
    await input.press('Escape');
    await expect(input).toBeHidden();
  });

  test('keyboard search keeps the active option inside its own short scrollport', async ({ page }, testInfo) => {
    const mobile = ['android-pixel7', 'iphone-safari'].includes(testInfo.project.name);
    await page.setViewportSize({ width: mobile ? 390 : 1024, height: 600 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
    await waitForMain(page);
    await page.keyboard.press('Control+K');
    const query = page.getByRole('combobox', { name: 'Поисковый запрос' });
    const list = page.getByRole('listbox', { name: 'Результаты поиска' });
    const options = list.getByRole('option');
    await expect(query).toBeFocused();
    await expect(options).toHaveCount(8);
    await expect.poll(() => list.evaluate(node => node.scrollHeight > node.clientHeight)).toBe(true);
    const readerY = await page.evaluate(() => scrollY);
    const assertActive = async (index) => {
      const row = options.nth(index);
      await expect(row).toHaveAttribute('aria-selected', 'true');
      await expect(query).toHaveAttribute('aria-activedescendant', await row.getAttribute('id'));
      await expect(query).toBeFocused();
      await expect.poll(() => row.evaluate(node => {
        const port = node.closest('[role="listbox"]');
        const rect = node.getBoundingClientRect();
        const top = port.getBoundingClientRect().top + port.clientTop;
        return rect.top >= top - 1 && rect.bottom <= top + port.clientHeight + 1;
      })).toBe(true);
      expect(await page.evaluate(() => scrollY)).toBe(readerY);
    };
    await assertActive(0);
    for (let index = 1; index < 8; index++) {
      await query.press('ArrowDown');
      await assertActive(index);
    }
    expect(await list.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
    for (let index = 6; index >= 0; index--) {
      await query.press('ArrowUp');
      await assertActive(index);
    }
    await query.fill('музыка');
    await expect(options.first()).toHaveAttribute('aria-selected', 'true');
    await expect(query).toBeFocused();
    await query.press('Escape');
    await expect(list).toHaveCount(0);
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
});

// Issue #666: real long-form geometry and shared semantic current section.
// Do not replace native sticky/scroll with a second route-navigation owner.
for (const profile of [
  { slug: 'simonov-syn-artillerista-realnaya-istoriya', light: false },
  { slug: 'yesenin-duncan-first-meeting-documents', light: true },
]) {
  test('essay TOC tracks the reading line and stays within the article: ' + profile.slug, async ({ page }, testInfo) => {
    test.skip(!['chromium-core', 'webkit-reader-desktop'].includes(testInfo.project.name), 'desktop sticky geometry');
    await page.setViewportSize({ width: 1440, height: 900 });
    const response = await page.goto(BASE_URL + '/essays/' + profile.slug, { waitUntil: 'domcontentloaded' });
    expect(response?.status()).toBeLessThan(400);
    const rail = page.locator('aside .reader-sticky-panel');
    const nav = rail.getByRole('navigation', { name: 'Разделы статьи' });
    await expect(nav).toBeVisible();
    await page.evaluate(async light => {
      document.documentElement.classList.toggle('theme-light', light);
      await document.fonts.ready;
    }, profile.light);
    const links = nav.getByRole('link');
    const count = await links.count();
    expect(count).toBeGreaterThan(2);
    const link = links.nth(Math.floor(count * 0.7));
    const hash = await link.getAttribute('href');
    expect(hash).toBeTruthy();
    await page.evaluate(hash => {
      const target = document.getElementById(decodeURIComponent(hash.slice(1)));
      if (!target) throw new Error('Missing TOC target ' + hash);
      window.scrollTo({ top: target.getBoundingClientRect().top + scrollY - innerHeight * 0.2, behavior: 'instant' });
    }, hash);
    await expect(link).toHaveAttribute('aria-current', 'location');
    await expect(nav.locator('[aria-current="location"]')).toHaveCount(1);
    // aria-current is committed before the passive rail-scroll effect settles.
    // Wait for the active row's actual geometry rather than sampling mid-frame.
    await expect.poll(() => rail.evaluate(node => {
      const box = node.getBoundingClientRect();
      const active = node.querySelector('[aria-current="location"]');
      if (!active) return 'missing-active';
      const rect = active.getBoundingClientRect();
      return rect.top >= box.top - 1 && rect.bottom <= box.bottom + 1
        ? 'visible'
        : JSON.stringify({ top: rect.top, bottom: rect.bottom, railTop: box.top, railBottom: box.bottom,
          scrollTop: node.scrollTop, hovered: node.matches(':hover'), focused: node.contains(document.activeElement),
          hasOffsetParent: Boolean(node.offsetParent) });
    })).toBe('visible');
    const geometry = await rail.evaluate(node => {
      const box = node.getBoundingClientRect();
      const active = node.querySelector('[aria-current="location"]').getBoundingClientRect();
      const article = document.querySelector('article').getBoundingClientRect();
      return { top: box.top, bottom: box.bottom, activeTop: active.top, activeBottom: active.bottom,
        articleBottom: article.bottom, viewport: innerHeight, scrollY, internalScroll: node.scrollTop };
    });
    expect(geometry.top).toBeGreaterThanOrEqual(-1);
    expect(geometry.bottom).toBeLessThanOrEqual(geometry.viewport + 1);
    expect(geometry.bottom).toBeLessThanOrEqual(geometry.articleBottom + 1);
    expect(geometry.activeTop).toBeGreaterThanOrEqual(geometry.top - 1);
    expect(geometry.activeBottom).toBeLessThanOrEqual(geometry.bottom + 1);
    const name = testInfo.project.name + '-essay-toc-' + profile.slug;
    await page.screenshot({path: path.join(ARTIFACT_DIR, name + '.png'), fullPage: false});
    fs.writeFileSync(path.join(ARTIFACT_DIR, name + '.json'), JSON.stringify({profile, hash, geometry}, null, 2));

    // A user can scroll the article while the pointer rests on its TOC.
    // Preserve manual ownership until pointer exit, then reveal without
    // changing the document's reading position.
    await page.setViewportSize({ width: 1280, height: 600 });
    const jump = async link => {
      const href = await link.getAttribute('href');
      await page.evaluate(href => {
        const heading = document.getElementById(decodeURIComponent(href.slice(1)));
        window.scrollTo({ top: heading.getBoundingClientRect().top + scrollY - 180, behavior: 'instant' });
      }, href);
      await expect(link).toHaveAttribute('aria-current', 'location');
    };
    await jump(links.first());
    await rail.evaluate(node => { node.scrollTop = 0; });
    await rail.hover({ position: { x: 50, y: 45 } });
    await jump(links.last());
    const held = await rail.evaluate(node => ({
      hovered: node.matches(':hover'), innerScroll: node.scrollTop, documentY: scrollY,
    }));
    expect(held.hovered).toBe(true);
    expect(held.innerScroll).toBe(0);
    await page.mouse.move(1100, 300);
    await expect.poll(() => rail.evaluate(node => {
      const row = node.querySelector('[aria-current="location"]').getBoundingClientRect();
      const bounds = node.getBoundingClientRect();
      return row.top >= bounds.top - 1 && row.bottom <= bounds.bottom + 1;
    })).toBe(true);
    expect(await page.evaluate(() => scrollY)).toBe(held.documentY);

    // Keyboard ownership follows the same contract, including focus changes
    // inside the rail. Only leaving the rail may reveal the current chapter.
    await jump(links.first());
    await links.first().focus();
    await rail.evaluate(node => { node.scrollTop = 0; });
    await jump(links.last());
    const keyboardY = await page.evaluate(() => scrollY);
    await links.nth(1).focus();
    expect(await rail.evaluate(node => node.scrollTop)).toBe(0);
    await page.locator('#main-content article h2[id]').last().evaluate(node => node.focus({ preventScroll: true }));
    await expect.poll(() => rail.evaluate(node => {
      const row = node.querySelector('[aria-current="location"]').getBoundingClientRect();
      const bounds = node.getBoundingClientRect();
      return row.top >= bounds.top - 1 && row.bottom <= bounds.bottom + 1;
    })).toBe(true);
    expect(await page.evaluate(() => scrollY)).toBe(keyboardY);
  });
}


test('essay TOC keeps a measured desktop gutter without narrowing the reading column', async ({ page }, testInfo) => {
  test.skip(!['chromium-core', 'webkit-reader-desktop'].includes(testInfo.project.name), 'desktop TOC geometry');
  await page.goto(BASE_URL + '/essays/simonov-syn-artillerista-realnaya-istoriya', { waitUntil: 'domcontentloaded' });
  const nav = page.locator('aside .reader-sticky-panel nav[aria-label="Разделы статьи"]');
  await expect(nav).toBeVisible();
  await expect(nav.getByRole('link').first()).toBeVisible();
  await expect(page.locator('#main-content article p').first()).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const measurements = [];
  for (const width of [1024, 1280, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    const geometry = await page.evaluate(() => {
      const grid = document.querySelector('[data-essay-toc-grid]');
      const nav = document.querySelector('aside .reader-sticky-panel nav[aria-label="Разделы статьи"]');
      const article = document.querySelector('#main-content article');
      if (!grid || !nav || !article) throw new Error('Missing desktop TOC geometry owner');
      const gridBox = grid.getBoundingClientRect();
      const navBox = nav.getBoundingClientRect();
      const articleBox = article.getBoundingClientRect();
      return {
        viewport: innerWidth,
        columnGap: getComputedStyle(grid).columnGap,
        actualGap: articleBox.left - navBox.right,
        tocWidth: navBox.width,
        articleWidth: articleBox.width,
        articleTextWidth: article.querySelector('p')?.getBoundingClientRect().width ?? 0,
        tocRight: navBox.right,
        articleLeft: articleBox.left,
        articleRight: articleBox.right,
        gridRight: gridBox.right,
        horizontalOverflow: Math.max(document.body.scrollWidth, document.documentElement.scrollWidth) - document.documentElement.clientWidth,
      };
    });
    expect(geometry.actualGap).toBeGreaterThanOrEqual(width >= 1280 ? 80 : 64);
    expect(geometry.articleWidth).toBeGreaterThanOrEqual(660);
    expect(geometry.articleTextWidth).toBeGreaterThanOrEqual(420);
    expect(geometry.tocWidth).toBeGreaterThanOrEqual(width >= 1280 ? 224 : 200);
    expect(geometry.tocRight).toBeLessThan(geometry.articleLeft);
    expect(geometry.articleRight).toBeLessThanOrEqual(geometry.gridRight + 1);
    expect(geometry.horizontalOverflow).toBeLessThanOrEqual(2);
    measurements.push(geometry);
    if (width === 1440) {
      await page.evaluate(() => {
        const grid = document.querySelector('[data-essay-toc-grid]');
        if (grid) window.scrollTo({ top: grid.getBoundingClientRect().top + scrollY - 112, behavior: 'instant' });
      });
      await expect.poll(() => page.locator('#main-content article p').first().evaluate(element => {
        const article = element.closest('article');
        let opacity = 1;
        for (let node = element; node && node !== article; node = node.parentElement) {
          opacity = Math.min(opacity, Number.parseFloat(getComputedStyle(node).opacity));
        }
        return opacity;
      })).toBeGreaterThan(0.98);
      await page.screenshot({ path: path.join(ARTIFACT_DIR, 'desktop-toc-gutter-1440.png'), fullPage: false });
    }
  }
  fs.writeFileSync(path.join(ARTIFACT_DIR, 'desktop-toc-gutter.json'), JSON.stringify(measurements, null, 2));
});

test('essay TOC stays reachable with both mobile chrome states, keyboard and hash landing', async ({ page }, testInfo) => {
  test.skip(!['android-pixel7', 'iphone-safari'].includes(testInfo.project.name), 'mobile chapter disclosure');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 390, height: 659 });
  await page.goto(BASE_URL + '/essays/simonov-syn-artillerista-realnaya-istoriya', { waitUntil: 'domcontentloaded' });
  const button = page.getByRole('button', { name: 'Оглавление статьи' });
  const chip = page.locator('.section-chip');
  const panel = page.locator('#essay-toc-popover');
  await expect(button).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const article = page.locator('[data-essay-toc-grid] article');
  const stickyScrollPositions = await article.evaluate(node => {
    const rect = node.getBoundingClientRect();
    const top = rect.top + scrollY, bottom = rect.bottom + scrollY;
    return [top + (bottom - top) * 0.35, bottom - innerHeight - 100];
  });
  for (const position of stickyScrollPositions) {
    await page.evaluate(y => window.scrollTo({ top: y, behavior: 'instant' }), position);
    await expect.poll(() => chip.evaluate(node => {
      const rect = node.getBoundingClientRect();
      const stickyTop = Number.parseFloat(getComputedStyle(node).top);
      return Math.abs(rect.top - stickyTop) < 3 && rect.top >= 0 && rect.bottom < innerHeight;
    })).toBe(true);
  }
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  const activeTarget = await page.locator('aside .reader-sticky-panel nav a').last().getAttribute('href');
  await page.evaluate(hash => {
    const target = document.getElementById(decodeURIComponent(hash.slice(1)));
    if (!target) throw new Error('Missing mobile TOC target ' + hash);
    window.scrollTo({top:target.getBoundingClientRect().top+scrollY-180,behavior:'instant'});
  }, activeTarget);
  await expect(page.locator('html')).toHaveClass(/chrome-hidden/);
  await expect.poll(() => chip.locator('.section-chip-btn .section-chip-num').textContent()).toBe('11');
  const witness = () => chip.evaluate(node => {
    const rect = node.getBoundingClientRect(), header = document.querySelector('.site-header').getBoundingClientRect();
    const owner = document.elementFromPoint((rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2);
    return { top:rect.top,bottom:rect.bottom,headerBottom:header.bottom,viewport:innerHeight,
      hit: !!owner && node.contains(owner) };
  });
  await expect.poll(async () => (await witness()).hit).toBe(true);
  await page.evaluate(() => window.scrollTo({top:scrollY-180,behavior:'instant'}));
  await expect(page.locator('html')).not.toHaveClass(/chrome-hidden/);
  await expect.poll(async () => {
    const g = await witness();
    return g.hit && g.top >= g.headerBottom - 1 && g.bottom < g.viewport;
  }).toBe(true);
  const chapterName = await button.evaluate(node => {
    const number = node.querySelector('.section-chip-num')?.textContent;
    const heading = node.querySelector('.truncate')?.textContent;
    return `${number} ${heading} — Оглавление статьи`;
  });
  await expect(button).toHaveAccessibleName(chapterName);
  // A short chapter title must not shrink or misalign the disclosure.
  await expect.poll(() => button.evaluate(node => {
    const box = node.getBoundingClientRect(), owner = node.parentElement.getBoundingClientRect();
    const number = node.querySelector('.section-chip-num');
    return Math.abs(box.width - owner.width) <= 1
      && Math.abs(box.left - owner.left) <= 1
      && box.height >= 44 && node.scrollWidth <= node.clientWidth + 1
      && parseFloat(getComputedStyle(node).fontSize) >= 12
      && !!number && parseFloat(getComputedStyle(number).fontSize) >= 12;
  })).toBe(true);
  const name = testInfo.project.name + '-essay-toc-mobile';
  await page.screenshot({path: path.join(ARTIFACT_DIR, name + '-chrome-shown.png'), fullPage:false});
  const pageYBeforeOpen = await page.evaluate(() => scrollY);
  await button.focus();
  await page.keyboard.press('Enter');
  await expect(panel).toBeVisible();
  await expect(panel.locator('nav[aria-label="Разделы статьи"] [aria-current="location"]')).toHaveCount(1);
  await expect.poll(() => panel.evaluate(node => {
    const nav = node.querySelector('nav'), active = nav?.querySelector('[aria-current="location"]');
    const heading = node.firstElementChild;
    if (!nav || !active || !heading) return false;
    const box = nav.getBoundingClientRect(), row = active.getBoundingClientRect();
    const title = heading.getBoundingClientRect(), surface = node.getBoundingClientRect();
    return row.top >= box.top - 1 && row.bottom <= box.bottom + 1
      && title.top >= surface.top && title.bottom <= box.top;
  })).toBe(true);
  expect(await page.evaluate(() => scrollY)).toBe(pageYBeforeOpen);
  expect(await panel.locator('nav').evaluate(node => node.scrollTop)).toBeGreaterThan(0);
  await page.screenshot({path: path.join(ARTIFACT_DIR, name + '-popover-open.png'), fullPage:false});

  // Rotation and a low viewport must retain the active chapter inside the open list.
  for (const viewport of [{ width: 659, height: 390 }, { width: 320, height: 256 }]) {
    await page.setViewportSize(viewport);
    await expect.poll(() => panel.evaluate(node => {
      const nav = node.querySelector('nav'), box = node.getBoundingClientRect();
      const bounds = nav.getBoundingClientRect();
      const active = nav.querySelector('[aria-current="location"]')?.getBoundingClientRect();
      const tallest = Math.max(...Array.from(nav.querySelectorAll('a'), row => row.getBoundingClientRect().height));
      return !!active && active.top >= bounds.top - 1 && active.bottom <= bounds.bottom + 1
        && nav.clientHeight >= tallest && box.top >= 0 && box.bottom <= innerHeight;
    })).toBe(true);
  }
  const closeContents = panel.getByRole('button', { name: /Закрыть/ });
  await expect(closeContents).toBeVisible();
  const firstChapter = panel.locator('nav a').first();
  const readingY = await page.evaluate(() => scrollY);
  await closeContents.focus();
  await page.keyboard.press('Tab');
  await expect(firstChapter).toBeFocused();
  const focusVisible = () => firstChapter.evaluate(node => {
    const row = node.getBoundingClientRect(), bounds = node.closest('nav').getBoundingClientRect();
    return row.top >= bounds.top - 1 && row.bottom <= bounds.bottom + 1;
  });
  await expect.poll(focusVisible).toBe(true);
  expect(await page.evaluate(() => scrollY)).toBe(readingY);
  await page.setViewportSize({ width: 659, height: 390 });
  await expect(firstChapter).toBeFocused();
  await expect.poll(focusVisible).toBe(true);
  await page.setViewportSize({ width: 320, height: 256 });
  await expect.poll(focusVisible).toBe(true);
  expect(await closeContents.evaluate(node => node.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
  await closeContents.click();
  await expect(panel).toBeHidden();
  await expect(button).toBeFocused();
  await page.setViewportSize({ width: 390, height: 659 });
  await button.click();
  await expect(panel).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(button).toBeFocused();

  await button.click();
  await expect(panel).toBeVisible();
  const row = panel.getByRole('link').nth(3);
  const text = (await row.textContent())?.trim() ?? '';
  const targetHref = await row.getAttribute('href');
  const targetId = targetHref ? decodeURIComponent(targetHref.slice(1)) : '';
  expect(targetId).toBeTruthy();
  await row.click();
  await expect(panel).toBeHidden();
  await expect(page.locator(`[id="${targetId}"]`)).toBeFocused();
  await expect(page.locator('html')).not.toHaveClass(/chrome-hidden/);
  await expect.poll(() => page.evaluate(() => {
    const id = decodeURIComponent(location.hash.slice(1)), target = document.getElementById(id);
    const chip = document.querySelector('.section-chip').getBoundingClientRect();
    const header = document.querySelector('.site-header').getBoundingClientRect();
    const top = target?.getBoundingClientRect().top ?? Number.NaN;
    const clearance = top - Math.max(chip.bottom, header.bottom);
    return !!target && clearance >= 6 && clearance <= 16 && top < innerHeight;
  })).toBe(true);
  const final = await witness();
  await page.screenshot({path: path.join(ARTIFACT_DIR, name + '-hash.png'), fullPage:false});
  // The sticky companion must stop at the article grid boundary, not float
  // over the following review panel or the global footer.
  await page.evaluate(() => {
    const grid = document.querySelector('[data-essay-toc-grid]');
    window.scrollTo({top:grid.getBoundingClientRect().bottom+scrollY-40,behavior:'instant'});
  });
  await expect.poll(() => chip.evaluate(node => {
    const r=node.getBoundingClientRect(), grid=node.closest('[data-essay-toc-grid]');
    const gridRect=grid?.getBoundingClientRect();
    const next=grid?.parentElement?.querySelector(':scope > section.mt-16')?.getBoundingClientRect();
    return Boolean(gridRect) && r.bottom <= gridRect.bottom+1 && (!next || r.bottom <= next.top+1);
  })).toBe(true);
  fs.writeFileSync(path.join(ARTIFACT_DIR,name + '.json'),JSON.stringify({text,final,footerBoundary:'pass'},null,2));
});

test('essay TOC reflows tablet to desktop without losing active chapter or inner scroll visibility', async ({ page }, testInfo) => {
  test.skip(!['chromium-core','webkit-reader-desktop'].includes(testInfo.project.name), 'responsive desktop reader');
  await page.setViewportSize({width:900,height:800});
  await page.goto(BASE_URL + '/essays/simonov-syn-artillerista-realnaya-istoriya',{waitUntil:'domcontentloaded'});
  const chip = page.locator('.section-chip');
  const button = page.getByRole('button',{name:'Оглавление статьи'});
  await expect(button).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const anchor = await page.locator('aside .reader-sticky-panel nav a').nth(8).getAttribute('href');
  await page.evaluate(hash => {
    const el = document.getElementById(decodeURIComponent(hash.slice(1)));
    window.scrollTo({top:el.getBoundingClientRect().top+scrollY-180,behavior:'instant'});
  },anchor);
  await expect(chip.locator('.section-chip-btn .section-chip-num')).toHaveText('09');
  await page.setViewportSize({width:1440,height:900});
  const rail = page.locator('aside .reader-sticky-panel');
  await expect(rail).toBeVisible();
  await expect(chip).toBeHidden();
  await expect.poll(() => rail.evaluate(node => {
    const row = node.querySelector('[aria-current="location"]');
    if (!row) return false;
    const a=row.getBoundingClientRect(), b=node.getBoundingClientRect();
    return a.top>=b.top-1 && a.bottom<=b.bottom+1 && b.top>=0 && b.bottom<=innerHeight+1;
  })).toBe(true);
});

test('essay TOC anchor clearance follows visible and hidden reading chrome', async ({ page }, testInfo) => {
  test.skip(!['android-pixel7', 'iphone-safari'].includes(testInfo.project.name), 'mobile anchor clearance');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 390, height: 659 });
  await page.goto(BASE_URL + '/essays/simonov-syn-artillerista-realnaya-istoriya', { waitUntil: 'domcontentloaded' });
  const button = page.getByRole('button', { name: 'Оглавление статьи' });
  const panel = page.locator('#essay-toc-popover');
  await expect(button).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const links = page.locator('aside .reader-sticky-panel nav a');
  const firstHref = await links.first().getAttribute('href');
  const lastHref = await links.last().getAttribute('href');
  expect(firstHref).toBeTruthy();
  expect(lastHref).toBeTruthy();
  await page.evaluate(hash => {
    const target = document.getElementById(decodeURIComponent(hash.slice(1)));
    if (!target) throw new Error('Missing first TOC target ' + hash);
    window.scrollTo({ top: target.getBoundingClientRect().top + scrollY - 180, behavior: 'instant' });
  }, firstHref);
  await expect(page.locator('html')).toHaveClass(/chrome-hidden/);

  const measure = () => page.evaluate(() => {
    const id = decodeURIComponent(location.hash.slice(1));
    const target = document.getElementById(id);
    const chip = document.querySelector('.section-chip').getBoundingClientRect();
    const header = document.querySelector('.site-header').getBoundingClientRect();
    const targetTop = target?.getBoundingClientRect().top ?? Number.NaN;
    return {
      hidden: document.documentElement.classList.contains('chrome-hidden'),
      targetTop,
      chipBottom: chip.bottom,
      headerBottom: header.bottom,
      clearance: targetTop - Math.max(chip.bottom, header.bottom),
    };
  });
  const assertTightClearance = async (hidden) => {
    await expect.poll(async () => (await measure()).hidden).toBe(hidden);
    await expect.poll(async () => (await measure()).clearance).toBeGreaterThanOrEqual(6);
    await expect.poll(async () => (await measure()).clearance).toBeLessThanOrEqual(16);
  };

  // A chapter selection is deliberate navigation: reveal the chrome and keep
  // it visible throughout the programmatic anchor scroll, regardless of direction.
  await button.click();
  await expect(panel).toBeVisible();
  await panel.getByRole('link').last().click();
  await expect.poll(() => page.evaluate(() => location.hash)).toBe(lastHref);
  await assertTightClearance(false);

  await button.click();
  await expect(panel).toBeVisible();
  await panel.getByRole('link').first().click();
  await expect.poll(() => page.evaluate(() => location.hash)).toBe(firstHref);
  await assertTightClearance(false);
  // Android's touch profile provides a scroll-capable gesture here. The iPhone
  // WebKit profile still certifies both anchor paths and exact clearance below;
  // its emulated touch/keyboard scroll is not a reliable native swipe witness.
  if (testInfo.project.name === 'android-pixel7') {
    await page.touchscreen.tap(350, 300);
    await page.evaluate(() => window.scrollBy({ top: 360, behavior: 'instant' }));
    await expect(page.locator('html')).toHaveClass(/chrome-hidden/);
  }

  // Direct hash entry uses a fresh document, so BrowserRouter and SmoothScroll
  // exercise their real initial-location path rather than a same-document hashchange.
  const directPage = await page.context().newPage();
  await directPage.setViewportSize({ width: 390, height: 659 });
  await directPage.emulateMedia({ reducedMotion: 'reduce' });
  await directPage.goto(BASE_URL + '/essays/simonov-syn-artillerista-realnaya-istoriya' + lastHref, { waitUntil: 'domcontentloaded' });
  await expect(directPage.locator('.section-chip-btn')).toBeVisible();
  await expect.poll(() => directPage.evaluate(() => Boolean(document.getElementById(decodeURIComponent(location.hash.slice(1)))))).toBe(true);
  await expect(directPage.locator('html')).not.toHaveClass(/chrome-hidden/);
  const directClearance = () => directPage.evaluate(() => {
    const target = document.getElementById(decodeURIComponent(location.hash.slice(1)));
    const chip = document.querySelector('.section-chip').getBoundingClientRect();
    const header = document.querySelector('.site-header').getBoundingClientRect();
    return (target?.getBoundingClientRect().top ?? Number.NaN) - Math.max(chip.bottom, header.bottom);
  });
  await expect.poll(directClearance).toBeGreaterThanOrEqual(6);
  await expect.poll(directClearance).toBeLessThanOrEqual(16);
  await directPage.close();
});


test('short-height TOC popover deliberately owns top-layer overlap with visible chrome', async ({ page }, testInfo) => {
  test.skip(!['android-pixel7', 'iphone-safari'].includes(testInfo.project.name), 'short-height mobile popover');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 390, height: 659 });
  await page.goto(BASE_URL + '/essays/simonov-syn-artillerista-realnaya-istoriya', { waitUntil: 'domcontentloaded' });

  const button = page.getByRole('button', { name: 'Оглавление статьи' });
  const chip = page.locator('.section-chip');
  const panel = page.locator('#essay-toc-popover');
  await expect(button).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const lastHref = await page.locator('aside .reader-sticky-panel nav a').last().getAttribute('href');
  expect(lastHref).toBeTruthy();
  await page.evaluate(hash => {
    const target = document.getElementById(decodeURIComponent(hash.slice(1)));
    if (!target) throw new Error('Missing short-height TOC target ' + hash);
    window.scrollTo({ top: target.getBoundingClientRect().top + scrollY - 180, behavior: 'instant' });
  }, lastHref);
  await expect(page.locator('html')).toHaveClass(/chrome-hidden/);
  await page.evaluate(() => window.scrollTo({ top: Math.max(0, scrollY - 180), behavior: 'instant' }));
  await expect(page.locator('html')).not.toHaveClass(/chrome-hidden/);

  // Design decision: at very short heights the native top-layer disclosure
  // intentionally takes ownership of the small header/chip overlap. It must
  // win hit-testing, stay inside the visual viewport, and retain an accessible
  // close control; the underlying chrome is not expected to remain clickable.
  for (const viewport of [
    { width: 320, height: 256, headerOverlap: true },
    { width: 390, height: 500, headerOverlap: false },
  ]) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await expect(page.locator('html')).not.toHaveClass(/chrome-hidden/);
    await expect(chip).toBeVisible();
    await expect(button).toBeVisible();
    const scrollBefore = await page.evaluate(() => scrollY);
    await button.click();
    await expect(panel).toBeVisible();

    const geometry = await page.evaluate(() => {
      const panel = document.getElementById('essay-toc-popover');
      const chip = document.querySelector('.section-chip');
      const header = document.querySelector('.site-header');
      const close = panel?.querySelector('button[aria-label*="Закрыть"]');
      if (!panel || !chip || !header || !close) return null;
      const p = panel.getBoundingClientRect();
      const c = chip.getBoundingClientRect();
      const h = header.getBoundingClientRect();
      const closeRect = close.getBoundingClientRect();
      const x = (p.left + p.right) / 2;
      const chipOverlap = p.top < c.bottom && p.bottom > c.top;
      const chipY = (Math.max(p.top, c.top) + Math.min(p.bottom, c.bottom)) / 2;
      const chipHit = chipOverlap && panel.contains(document.elementFromPoint(x, chipY));
      const headerOverlap = p.top < h.bottom && p.bottom > h.top;
      const headerY = (Math.max(p.top, h.top) + Math.min(p.bottom, h.bottom)) / 2;
      const headerHit = headerOverlap && panel.contains(document.elementFromPoint(x, headerY));
      const closeHit = panel.contains(document.elementFromPoint(
        (closeRect.left + closeRect.right) / 2,
        (closeRect.top + closeRect.bottom) / 2,
      )) && closeRect.height >= 44;
      return {
        top: p.top,
        bottom: p.bottom,
        viewportHeight: innerHeight,
        headerBottom: h.bottom,
        chipTop: c.top,
        chipBottom: c.bottom,
        headerOverlap,
        headerHit,
        chipOverlap,
        chipHit,
        closeTop: closeRect.top,
        closeBottom: closeRect.bottom,
        closeHit,
      };
    });
    expect(geometry).not.toBeNull();
    expect(Math.abs(geometry.top - viewport.height * 0.25)).toBeLessThanOrEqual(2);
    expect(geometry.top).toBeGreaterThanOrEqual(0);
    expect(geometry.bottom).toBeLessThanOrEqual(viewport.height + 1);
    expect(geometry.chipOverlap).toBe(true);
    expect(geometry.chipHit).toBe(true);
    expect(geometry.headerOverlap).toBe(viewport.headerOverlap);
    if (viewport.headerOverlap) expect(geometry.headerHit).toBe(true);
    expect(geometry.closeTop).toBeGreaterThanOrEqual(geometry.top);
    expect(geometry.closeBottom).toBeLessThanOrEqual(geometry.bottom + 1);
    expect(geometry.closeHit).toBe(true);
    expect(await page.evaluate(() => scrollY)).toBe(scrollBefore);

    fs.writeFileSync(
      path.join(ARTIFACT_DIR, 'short-height-popover-' + viewport.width + 'x' + viewport.height + '.json'),
      JSON.stringify(geometry, null, 2),
    );
    await panel.getByRole('button', { name: /Закрыть/ }).click();
    await expect(panel).toBeHidden();
  }
});



test('rapid search reopen owns focus while destination module settles', async ({page}, testInfo) => {
  const mobile = ['android-pixel7','iphone-safari'].includes(testInfo.project.name);
  await page.setViewportSize({width:mobile?390:1200,height:844});
  await page.emulateMedia({reducedMotion:'reduce'});
  let release, pending=0;
  const gate=new Promise(resolve=>{release=resolve;});
  await page.route(/\/assets\/TrackDetailPage-[^/]+\.js(?:\?.*)?$/,async route=>{
    pending++;
    await gate;
    await route.continue();
  });
  await page.addInitScript(()=>{
    window.__w07Focus=[];
    document.addEventListener('focusin',event=>{
      window.__w07Focus.push({at:performance.now(),path:location.pathname,tag:event.target?.tagName,id:event.target?.id,role:event.target?.getAttribute('role')});
    },true);
    document.addEventListener('click',event=>{
      const button=event.target?.closest?.('button');
      if(button)window.__w07Focus.push({at:performance.now(),path:location.pathname,click:button.getAttribute('aria-label'),trusted:event.isTrusted});
    },true);
  });
  const track='command-option-track-yesenin-ya-ustalym-takim-eshche-ne-byl';
  const opener=page.getByRole('button',{name:mobile?'Открыть поиск и все разделы':'Открыть поиск — Ctrl K'});
  const input=page.getByRole('combobox',{name:'Поисковый запрос'});
  const dialog=page.getByRole('dialog',{name:'Поиск по сайту'});
  const rows=page.getByRole('listbox').locator('[role="option"][id]');
  const ids=()=>rows.evaluateAll(nodes=>nodes.map(n=>n.id));
  try {
    await page.goto(BASE_URL+'/privacy',{waitUntil:'domcontentloaded'});
    await expect(page.locator('main h1').first()).toBeVisible();
    await opener.click();
    await expect(input).toBeFocused();
    await input.fill('ещё');
    await expect(page.locator('#'+track)).toBeAttached();
    await expect.poll(async()=> (await ids()).some(id=>id.startsWith('command-option-essay-'))).toBe(true);
    const before=await ids(), article=before.find(id=>id.startsWith('command-option-essay-'));
    for(let i=0;i<before.indexOf(track);i++)await input.press('ArrowDown');
    await expect(input).toHaveAttribute('aria-activedescendant',track);
    await input.press('Enter');
    await expect(page).toHaveURL(/\/music\/yesenin-ya-ustalym-takim-eshche-ne-byl\/?$/);
    await expect.poll(()=>pending).toBeGreaterThan(0);
    await expect(dialog).toBeHidden();
    // A real user can open the persistent chrome while the destination is still loading.
    await expect(page.getByRole('heading',{name:'Я усталым таким ещё не был',exact:true,level:1,includeHidden:true})).toHaveCount(0);
    await opener.click();
    await expect(dialog).toBeVisible();
    await expect(input).toBeFocused();
    await input.fill('ещё');
    await expect.poll(ids).toContain(article);
    const witness=await page.evaluate(()=>window.__w07Focus);
    expect(witness.some(x=>x.path.includes('/music/')&&x.trusted&&x.click)).toBe(true);
    const snapshot=()=>page.evaluate(()=>({active:document.activeElement?.getAttribute('role') || document.activeElement?.tagName, mainInert:document.getElementById('main-content')?.inert,mainAria:document.getElementById('main-content')?.getAttribute('aria-hidden'),overlay:window.__TLP_OVERLAY_DEBUG,rootClass:document.documentElement.className,dialogs:document.querySelectorAll('[role="dialog"]').length}));
    const beforeRelease = await snapshot();
    expect(beforeRelease.mainInert).toBe(true);
    expect(beforeRelease.mainAria).toBe('true');
    expect(beforeRelease.overlay.depth).toBe(1);
    expect(beforeRelease.overlay.topLabel).toBe('command-palette');
    release();
    await expect(page.getByRole('heading',{name:'Я усталым таким ещё не был',exact:true,level:1,includeHidden:true})).toBeVisible();
    const afterSettle = await snapshot();
    expect(afterSettle.mainInert).toBe(true);
    expect(afterSettle.mainAria).toBe('true');
    expect(afterSettle.overlay.depth).toBe(1);
    expect(afterSettle.overlay.topLabel).toBe('command-palette');
    await expect(dialog).toBeVisible();
    await expect(input).toBeFocused();
    await expect(input).toHaveValue('\u0435\u0449\u0451');
    const events = await page.evaluate(() => window.__w07Focus);
    const reopenedAt = events.findIndex(x => x.path.includes('/music/') && x.trusted && x.click);
    expect(reopenedAt).toBeGreaterThanOrEqual(0);
    expect(events.slice(reopenedAt).some(x => x.id === 'main-content')).toBe(false);
    const fresh=await ids();
    expect(fresh).toContain(article);
    expect(fresh.indexOf(article)).toBeLessThan(fresh.indexOf(track));
    await input.press('Escape');
    await expect(dialog).toBeHidden();
    await expect.poll(async () => (await snapshot()).overlay.depth).toBe(0);
    await expect.poll(async () => (await snapshot()).mainInert).toBe(false);
  } finally {
    release();
    const witness=await page.evaluate(()=>window.__w07Focus).catch(()=>[]);
    await testInfo.attach('rapid-reopen-focus.json',{body:JSON.stringify({pending,witness},null,2),contentType:'application/json'});
    console.log('W07_REOPEN_WITNESS',JSON.stringify({pending,witness}));
  }
});
