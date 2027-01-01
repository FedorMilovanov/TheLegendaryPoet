import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const BASE_URL = process.env.QA_BASE_URL || 'http://127.0.0.1:4173';
const ARTIFACT_DIR = path.resolve('qa-artifacts');
fs.mkdirSync(ARTIFACT_DIR, { recursive: true });

async function waitForRoute(page) {
  await page.locator('#main-content').waitFor({ state: 'visible', timeout: 20_000 });
  await page.waitForTimeout(850);
}

async function exercisePage(page) {
  await page.evaluate(async () => {
    const max = Math.max(document.body.scrollHeight, document.documentElement.scrollHeight);
    const step = Math.max(420, Math.floor(window.innerHeight * 0.8));
    for (let y = 0; y < max; y += step) {
      window.scrollTo(0, y);
      await new Promise((resolve) => setTimeout(resolve, 55));
    }
    window.scrollTo(0, 0);
  });
  await page.waitForTimeout(500);
}

async function readOverlayDebug(page) {
  return page.evaluate(() => window.__TLP_OVERLAY_DEBUG ?? null);
}

test.describe('native scroll continuity', () => {
  test.use({ viewport: { width: 1440, height: 1000 }, locale: 'ru-RU', timezoneId: 'Europe/Paris', colorScheme: 'dark' });

  test('real wheel impulses remain progressive and uncancelled on a long poet page', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium-core', 'Desktop wheel input is certified in the Chromium core profile.');

    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(String(error?.stack || error)));
    await page.goto(`${BASE_URL}/poets/sergei-yesenin`, { waitUntil: 'domcontentloaded' });
    await waitForRoute(page);

    const geometry = await page.evaluate(() => ({
      scrollHeight: Math.max(document.body.scrollHeight, document.documentElement.scrollHeight),
      viewportHeight: window.innerHeight,
    }));
    expect(geometry.scrollHeight - geometry.viewportHeight).toBeGreaterThan(3_000);

    await page.evaluate(() => {
      window.scrollTo(0, 0);
      window.__TLP_WHEEL_EVENTS = [];
      window.addEventListener('wheel', (event) => {
        window.__TLP_WHEEL_EVENTS.push({
          deltaY: event.deltaY,
          defaultPrevented: event.defaultPrevented,
          observedAt: performance.now(),
        });
      }, { passive: true });
    });
    await page.mouse.move(720, 500);
    await page.waitForTimeout(150);

    const positions = [];
    let previousPosition = await page.evaluate(() => window.scrollY);
    for (let index = 0; index < 6; index += 1) {
      await page.mouse.wheel(0, 620);
      await expect.poll(
        () => page.evaluate(() => window.scrollY),
        { timeout: 1_200, intervals: [50, 100, 150] },
      ).toBeGreaterThan(previousPosition + 50);
      const position = await page.evaluate(() => window.scrollY);
      positions.push(position);
      previousPosition = position;
    }

    const diagnostics = await page.evaluate(() => ({
      scrollY: window.scrollY,
      wheelEvents: window.__TLP_WHEEL_EVENTS ?? [],
      htmlOverflowY: getComputedStyle(document.documentElement).overflowY,
      bodyOverflowY: getComputedStyle(document.body).overflowY,
    }));
    fs.writeFileSync(
      path.join(ARTIFACT_DIR, 'desktop-native-wheel-continuity.json'),
      JSON.stringify({ geometry, positions, ...diagnostics }, null, 2),
    );

    expect(diagnostics.wheelEvents.length).toBeGreaterThanOrEqual(6);
    expect(diagnostics.wheelEvents.every((event) => event.deltaY > 0 && event.defaultPrevented === false)).toBe(true);
    expect(positions[0]).toBeGreaterThan(100);
    for (let index = 1; index < positions.length; index += 1) {
      expect(positions[index]).toBeGreaterThan(positions[index - 1] + 50);
    }
    expect(positions.at(-1)).toBeGreaterThan(2_000);
    expect(pageErrors).toEqual([]);
  });
});

test.describe('focused community interactions', () => {
  test.use({ viewport: { width: 1440, height: 1000 }, locale: 'ru-RU', timezoneId: 'Europe/Paris', colorScheme: 'dark' });

  test('poet rating, comment and helpful state remain target-scoped and durable', async ({ page }) => {
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(String(error?.stack || error)));

    await page.goto(`${BASE_URL}/poets`, { waitUntil: 'domcontentloaded' });
    await waitForRoute(page);
    const href = await page.locator('a[href^="/poets/"]').first().getAttribute('href');
    expect(href).toMatch(/^\/poets\//);

    await page.goto(`${BASE_URL}${href}`, { waitUntil: 'domcontentloaded' });
    await waitForRoute(page);

    // Match the exact author even if a containing section also includes ratings for individual works.
    const poetId = new URL(href, BASE_URL).pathname.split('/').filter(Boolean).at(-1);
    const poetPanel = page.locator(`section[data-community-target="poet:${poetId}"]`)
      .filter({ has: page.getByRole('heading', { name: /^Оценка:/ }) });
    await expect(poetPanel).toBeVisible();

    const groups = poetPanel.getByRole('radiogroup');
    await expect(groups).toHaveCount(4);
    for (let index = 0; index < 4; index += 1) {
      const group = groups.nth(index);
      await group.getByRole('radio').first().focus();
      await page.keyboard.press('End');
      await expect(group.getByRole('radio').last()).toBeChecked();
    }

    await poetPanel.getByRole('button', { name: 'Зафиксировать оценку' }).click();
    await expect(poetPanel.getByRole('button', { name: 'Обновить оценку' })).toBeVisible();

    const text = 'Проверка сохранения комментария, полезности и клавиатурной отправки.';
    await poetPanel.getByPlaceholder('Ваше имя или псевдоним — необязательно').fill('Ручной QA');
    const composer = poetPanel.getByPlaceholder('Что особенно точно, спорно, сильно или слабо?');
    await composer.fill(text);
    await composer.press('Control+Enter');
    await expect(composer).toHaveValue('');

    let card = poetPanel.locator('article').filter({ hasText: text });
    await expect(card).toBeVisible();
    const helpful = card.getByRole('button', { name: /Отметить комментарий полезным/ });
    await helpful.click();
    await expect(card.getByRole('button', { name: /Вы отметили комментарий полезным/ })).toHaveAttribute('aria-pressed', 'true');

    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForRoute(page);
    await expect(poetPanel.getByRole('button', { name: 'Обновить оценку' })).toBeVisible();
    card = poetPanel.locator('article').filter({ hasText: text });
    await expect(card).toBeVisible();
    await expect(card.getByRole('button', { name: /Вы отметили комментарий полезным/ })).toHaveAttribute('aria-pressed', 'true');

    // A full document can include dozens of poems. Capture the restored controls in the viewport.
    await card.scrollIntoViewIfNeeded();
    await expect(card).toBeInViewport();
    await expect(card.getByRole('button', { name: /Вы отметили комментарий полезным/ })).toBeInViewport();
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'desktop-community-persisted.png') });
    expect(pageErrors).toEqual([]);
  });
});

test.describe('nested overlay ownership', () => {
  test.use({ viewport: { width: 1440, height: 1000 }, locale: 'ru-RU', timezoneId: 'Europe/Paris', colorScheme: 'dark' });

  test('search stays above immersive mode and background media keys remain isolated', async ({ page }) => {
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(String(error?.stack || error)));
    const overlayTimeline = [];

    await page.goto(`${BASE_URL}/music`, { waitUntil: 'domcontentloaded' });
    await waitForRoute(page);
    await page.evaluate(() => window.scrollTo(0, 420));
    await page.waitForTimeout(250);

    const primaryPlay = page.getByRole('button', { name: /Воспроизвести трек|Поставить на паузу/ }).first();
    await primaryPlay.click();
    await page.waitForTimeout(900);
    await primaryPlay.click();
    const audio = page.locator('audio');
    await expect(audio).toHaveCount(1);
    await expect.poll(() => audio.evaluate((element) => element.paused)).toBe(true);

    const immersiveOpener = page.getByRole('button', { name: 'Погружение' }).first();
    await immersiveOpener.scrollIntoViewIfNeeded();
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const scrollBefore = await page.evaluate(() => window.scrollY);
    await immersiveOpener.click();
    const immersive = page.locator('[role="dialog"][aria-labelledby="immersive-track-title"]');
    const immersiveClose = immersive.getByRole('button', { name: 'Выйти' });
    await expect(immersive).toBeVisible();
    await expect(immersiveClose).toBeFocused();
    await expect.poll(() => page.evaluate(() => Boolean(window.__TLP_MODAL_OPEN))).toBe(true);
    overlayTimeline.push({ step: 'immersive-open', state: await readOverlayDebug(page) });

    const mediaBefore = await audio.evaluate((element) => ({ paused: element.paused, muted: element.muted, currentTime: element.currentTime }));
    await page.keyboard.press('Control+K');
    const search = page.getByRole('dialog', { name: 'Поиск по сайту' });
    const input = page.getByRole('combobox', { name: 'Поисковый запрос' });
    await expect(search).toBeVisible();
    await expect(input).toBeFocused();
    overlayTimeline.push({ step: 'search-open', state: await readOverlayDebug(page) });
    await input.fill('музыка');
    await page.keyboard.press('Space');
    await page.keyboard.press('KeyM');
    await page.keyboard.press('ArrowRight');
    const mediaDuringSearch = await audio.evaluate((element) => ({ paused: element.paused, muted: element.muted, currentTime: element.currentTime }));
    expect(mediaDuringSearch.paused).toBe(mediaBefore.paused);
    expect(mediaDuringSearch.muted).toBe(mediaBefore.muted);
    expect(Math.abs(mediaDuringSearch.currentTime - mediaBefore.currentTime)).toBeLessThan(1.2);

    // The nested dialog is fixed. Keep the actual viewport when verifying its position.
    await expect(input).toBeInViewport();
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'desktop-nested-search-over-immersive.png') });
    await page.keyboard.press('Escape');
    await expect(search).toBeHidden();
    await expect(immersive).toBeVisible();
    await expect.poll(() => page.evaluate(() => Boolean(window.__TLP_MODAL_OPEN))).toBe(true);
    await expect(immersiveClose).toBeFocused();
    const afterSearchClose = await readOverlayDebug(page);
    overlayTimeline.push({ step: 'search-closed', state: afterSearchClose });
    expect(afterSearchClose).toMatchObject({ depth: 1, topLabel: 'immersive-player', lastEscapeLabel: 'command-palette' });

    await page.keyboard.press('Escape');
    await expect.poll(() => page.evaluate(() => Boolean(window.__TLP_MODAL_OPEN))).toBe(false);
    const afterImmersiveEscape = await readOverlayDebug(page);
    overlayTimeline.push({ step: 'immersive-escape', state: afterImmersiveEscape });
    fs.writeFileSync(path.join(ARTIFACT_DIR, 'desktop-overlay-timeline.json'), JSON.stringify(overlayTimeline, null, 2));
    expect(afterImmersiveEscape?.escapeCount).toBeGreaterThanOrEqual(2);
    expect(afterImmersiveEscape?.lastEscapeLabel).toBe('immersive-player');
    // The logical lock releases immediately, while AnimatePresence intentionally
    // keeps the fading dialog mounted for 450 ms. Wait for that visible contract
    // instead of treating its exit animation as a stuck overlay.
    await expect(immersive).toBeHidden({ timeout: 2_000 });
    await expect(immersiveOpener).toBeFocused();
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeCloseTo(scrollBefore, 0);
    expect(pageErrors).toEqual([]);
  });
});

test.describe('settled slow-network visual', () => {
  test.use({ viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true, locale: 'ru-RU', timezoneId: 'Europe/Paris', colorScheme: 'dark' });

  test('articles settle after delayed chunks and lazy content is paint-ready', async ({ page, context }) => {
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(String(error?.stack || error)));
    await context.route('**/assets/**', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 180));
      await route.continue();
    });

    await page.goto(`${BASE_URL}/articles`, { waitUntil: 'domcontentloaded' });
    await waitForRoute(page);
    await exercisePage(page);
    await expect(page.locator('[aria-busy="true"]')).toHaveCount(0, { timeout: 15_000 });
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

    const diagnostics = await page.evaluate(() => ({
      overflow: Math.max(document.body.scrollWidth, document.documentElement.scrollWidth) - document.documentElement.clientWidth,
      failedImages: [...document.querySelectorAll('[data-image-state="failed"]')].length,
      brokenImages: [...document.images].filter((image) => image.complete && image.naturalWidth === 0).length,
    }));
    fs.writeFileSync(path.join(ARTIFACT_DIR, 'mobile-slow-network-settled.json'), JSON.stringify(diagnostics, null, 2));
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'mobile-slow-network-articles-settled.png'), fullPage: true });

    expect(diagnostics.overflow).toBeLessThanOrEqual(2);
    expect(diagnostics.failedImages).toBe(0);
    expect(diagnostics.brokenImages).toBe(0);
    expect(pageErrors).toEqual([]);
  });
});


test.describe('premium home poet windows', () => {
  test.use({ viewport: { width: 1440, height: 1000 }, locale: 'ru-RU', timezoneId: 'Europe/Paris', colorScheme: 'dark' });
  test('six canonical poets keep working links, focus and premium hover depth', async ({ page }) => {
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(String(error?.stack || error)));
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
    await waitForRoute(page);
    const windows = page.locator('[data-hero-poet-window]');
    await expect(windows).toHaveCount(6);
    expect(await windows.evaluateAll((links) => links.map((link) => link.getAttribute('href')))).toEqual([
      '/poets/sergei-yesenin', '/poets/mikhail-lermontov', '/poets/alexander-pushkin',
      '/poets/fyodor-tyutchev', '/poets/vladimir-mayakovsky', '/poets/afanasy-fet',
    ]);
    const decoded = await windows.locator('img').evaluateAll((images) => images.map((image) => ({ complete: image.complete, width: image.naturalWidth, height: image.naturalHeight })));
    expect(decoded.every((image) => image.complete && image.width > 0 && image.height > 0)).toBe(true);
    const first = windows.first();
    const surface = first.locator('[data-hero-poet-window-surface]');
    const glow = first.locator('[data-hero-poet-window-glow]');
    const before = await surface.evaluate((node) => ({ transform: getComputedStyle(node).transform, glowOpacity: getComputedStyle(node.querySelector('[data-hero-poet-window-glow]')).opacity }));
    await first.hover();
    await expect.poll(() => surface.evaluate((node) => getComputedStyle(node).transform), { timeout: 2_500 }).not.toBe(before.transform);
    await expect.poll(() => glow.evaluate((node) => getComputedStyle(node).opacity), { timeout: 2_500 }).not.toBe(before.glowOpacity);
    await first.focus();
    await expect(first).toBeFocused();
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'desktop-premium-poet-windows.png'), fullPage: true });
    expect(pageErrors).toEqual([]);
  });
});

test.describe('visible-label accessibility authority', () => {
  test('every home portrait link names its visible poet and life dates at desktop and touch widths', async ({ page }) => {
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
      await waitForRoute(page);

      const portraits = page.locator('[data-hero-poet-window]');
      await expect(portraits).toHaveCount(6);
      for (const portrait of await portraits.all()) {
        const poetName = (await portrait.locator('[data-hero-poet-window-name]').innerText()).trim();
        const lifeDates = (await portrait.locator('.hero-poet-window-dates').innerText()).trim();
        await expect(portrait).toHaveAccessibleName(
          `${poetName} ${lifeDates} — открыть страницу поэта`,
        );
        expect((await portrait.getAttribute('href')) ?? '').toContain('/poets/');
      }
    }
  });

  test('every published player exposes its visible and live volume percentage to accessibility APIs', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const routes = [
      '/music',
      '/music/yesenin-ya-ustalym-takim-eshche-ne-byl',
      '/music/pushkin-tucha',
      '/music/blok-rossiya',
    ];
    for (const route of routes) {
      await page.goto(`${BASE_URL}${route}`, { waitUntil: 'domcontentloaded' });
      await waitForRoute(page);
      const volumeButton = page.locator('button[aria-expanded][aria-label$="настроить громкость"]');
      await expect(volumeButton, route).toHaveCount(1);

      const visiblePercentage = (await volumeButton.innerText()).trim();
      expect(visiblePercentage, route).toMatch(/^[0-9]{1,3}%$/);
      await expect(volumeButton).toHaveAccessibleName(`${visiblePercentage} — настроить громкость`);

      await volumeButton.click();
      await expect(volumeButton).toHaveAttribute('aria-expanded', 'true');
      const volumeSlider = volumeButton.locator('..').getByRole('slider', { name: 'Громкость' });
      await expect(volumeSlider).toBeVisible();
      await volumeSlider.focus();
      await volumeSlider.press('End');
      await expect(volumeButton).toHaveText('100%');
      await expect(volumeButton).toHaveAccessibleName('100% — настроить громкость');
      await volumeSlider.press('Home');
      await expect(volumeButton).toHaveText('0%');
      await expect(volumeButton).toHaveAccessibleName('0% — настроить громкость');
    }
  });
});

test.describe('stationary pointer targets', () => {
  test.use({ viewport: { width: 1280, height: 720 } });
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('tlp:analytics-consent:v1', 'denied'));
  });

  async function visit(page, route) {
    await page.goto(BASE_URL + route, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('main h1').first()).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
  }

  // Check the unhovered target first. A trial hover would move the pointer
  // and measuring only the final frame would miss a lost and regained hit.
  async function holdEdge(page, target, duration = 650) {
    await page.mouse.move(0, 0);
    await target.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await expect.poll(() => target.evaluate(node => {
      const reveal = node.closest('[data-reveal-state]');
      if (reveal && (reveal.dataset.revealState !== 'visible' || getComputedStyle(reveal).opacity !== '1')) return false;
      const r = node.getBoundingClientRect();
      return !node.matches(':hover') && node.contains(document.elementFromPoint(r.left + r.width / 2, r.bottom - 1));
    })).toBe(true);
    const point = await target.evaluate(node => {
      const r = node.getBoundingClientRect();
      node.dataset.pointerLeaves = '0';
      node.addEventListener('pointerleave', () => { node.dataset.pointerLeaves = '1'; }, { once: true });
      return { x: Math.floor(r.left + r.width / 2), y: Math.floor(r.bottom - 1) };
    });
    await page.mouse.move(point.x, point.y);
    const held = await target.evaluate(async (node, { x, y, duration }) => {
      const end = performance.now() + duration;
      do {
        await new Promise(requestAnimationFrame);
        if (!node.contains(document.elementFromPoint(x, y))) return false;
      } while (performance.now() < end);
      return node.matches(':hover') && node.dataset.pointerLeaves === '0';
    }, { ...point, duration });
    expect(held, 'the original target must own every frame at its bottom edge').toBe(true);
  }

  test('home links keep the last pixel above stats and navigate on the original press', async ({ page }) => {
    await visit(page, '/');
    const links = page.locator('.hero-links a');
    await expect(links).toHaveCount(5);
    await holdEdge(page, page.locator('[data-hero-poet-window]').first(), 1050);
    for (let i = 4; i >= 0; i--) await holdEdge(page, links.nth(i));
    await page.mouse.down();
    await page.mouse.up();
    await expect(page).toHaveURL(BASE_URL + '/poets');
  });

  test('letter dwell preserves both pointer ownership and the surrounding word', async ({ page }) => {
    await visit(page, '/');
    const letter = page.locator('.kinetic-letter').first();
    await holdEdge(page, letter, 1150);
    const glyphs = letter.locator('..').locator('.kinetic-ink');
    await expect.poll(() => glyphs.first().evaluate(node =>
      new DOMMatrix(getComputedStyle(node).transform).a)).toBeGreaterThan(1.05);
    const siblings = await glyphs.evaluateAll(nodes => nodes.slice(1).map(node => {
      const style = getComputedStyle(node);
      return style.filter === 'none' && Number(style.opacity) >= 0.85;
    }));
    expect(siblings.length).toBeGreaterThan(0);
    expect(siblings.every(Boolean)).toBe(true);
  });

  test('a moving pointer may explore search without stealing the next keyboard choice', async ({ page }) => {
    await visit(page, '/privacy');
    await page.keyboard.press('Control+k');
    const input = page.getByRole('combobox', { name: 'Поисковый запрос' });
    await input.fill('Музыка');
    const options = page.getByRole('listbox').locator('[role="option"][id]');
    await expect(options.nth(1)).toBeVisible();
    await expect(options.first()).toHaveAttribute('aria-selected', 'true');
    await input.hover();
    await options.nth(1).evaluate(node => node.addEventListener('pointermove', event => {
      node.dataset.hoverPoint = JSON.stringify({ clientX: event.clientX, clientY: event.clientY });
    }, { once: true }));
    await options.nth(1).hover();
    await expect(options.nth(1)).toHaveAttribute('aria-selected', 'true');
    await expect(input).toHaveAttribute('aria-activedescendant', await options.nth(1).getAttribute('id'));
    const point = JSON.parse(await options.nth(1).getAttribute('data-hover-point'));
    await input.press('ArrowUp');
    await options.nth(1).dispatchEvent('pointermove', { ...point, pointerType: 'mouse', movementX: 0, movementY: 0 });
    await options.nth(1).dispatchEvent('pointermove', { pointerType: 'touch', movementY: 24 });
    await expect(options.first()).toHaveAttribute('aria-selected', 'true');
    await expect(input).toBeFocused();
    await input.press('Enter');
    await expect(page).toHaveURL(BASE_URL + '/music');
  });

  test('the last result stays under a held click while the article index finishes', async ({ page }) => {
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    await page.route('**/data/essay-search-index.json*', async route => {
      await gate;
      await route.continue();
    });
    try {
      await page.setViewportSize({ width: 1200, height: 550 });
      await visit(page, '/privacy');
      await page.keyboard.press('Control+k');
      const input = page.getByRole('combobox', { name: 'Поисковый запрос' });
      await input.fill('Пушкин');
      const options = page.getByRole('listbox').locator('[role="option"][id]');
      await expect(options).toHaveCount(10);
      const loading = page.getByText('Загрузка поиска по статьям…');
      await expect(loading).toBeVisible();
      for (let i = 1; i < 10; ++i) await input.press('ArrowDown');
      const last = options.last();
      await expect(last).toHaveAttribute('aria-selected', 'true');
      const id = await last.getAttribute('id');
      const box = await last.boundingBox();
      const point = { x: box.x + box.width / 2, y: box.y + box.height - 2 };
      const target = () => page.evaluate(({ x, y }) =>
        document.elementFromPoint(x, y)?.closest('[role="option"]')?.id, point);
      expect(await target()).toBe(id);
      await page.mouse.move(point.x, point.y);
      await page.mouse.down();
      try {
        release();
        await expect(loading).toBeHidden();
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        expect(await target()).toBe(id);
        await expect(input).toHaveAttribute('aria-activedescendant', id);
      } finally {
        await page.mouse.up();
      }
      await expect(page).toHaveURL(BASE_URL + '/poets/alexander-pushkin#poem-pushkin-8');
      await expect(page.locator('#poem-pushkin-8')).toBeInViewport();
    } finally { release(); }
  });

  test('a phone shows the complete multi-line poem title in search', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 820 });
    await visit(page, '/articles');
    await page.keyboard.press('Control+k');
    await page.getByRole('combobox', { name: 'Поисковый запрос' }).fill('Клён ты мой опавший');
    const title = page.getByRole('option').filter({ hasText: 'клён заледенелый' }).first().locator('.command-title');
    await expect(title).toBeInViewport({ ratio: .99 });
    await page.evaluate(() => document.fonts.ready);
    const size = await title.evaluate(node => ({
      lines: node.clientHeight / parseFloat(getComputedStyle(node).lineHeight),
      cropped: node.scrollWidth > node.clientWidth || node.scrollHeight > node.clientHeight,
    }));
    expect(size.cropped).toBe(false);
    expect(size.lines).toBeGreaterThan(1.5);
  });

  test('an enlarged search keeps its controls and active descendant visible in landscape', async ({ page }) => {
    await visit(page, '/articles');
    await page.keyboard.press('Control+k');
    const input = page.getByRole('combobox', { name: 'Поисковый запрос' });
    await input.fill('Есенин');
    for (let i = 0; i < 6; ++i) await input.press('ArrowDown');
    const id = await input.getAttribute('aria-activedescendant');
    const active = page.getByRole('option', { selected: true });
    const close = page.getByRole('button', { name: 'Закрыть поиск' });
    await page.setViewportSize({ width: 320, height: 256 });
    await page.evaluate(() => { document.documentElement.style.fontSize = '32px'; });
    await expect(active).toHaveAttribute('id', id);
    for (const control of [input, close, active]) await expect(control).toBeInViewport({ ratio: .99 });
    await input.press('ArrowUp');
    await expect(active).not.toHaveAttribute('id', id);
    await expect(active).toBeInViewport({ ratio: .99 });
    await expect(input).toBeFocused();
    await input.press('Tab');
    await expect(close).toBeFocused();
  });

  test('poem index keeps its lower edge', async ({ page }) => {
    await visit(page, '/poets/alexander-blok');
    await holdEdge(page, page.locator('.poet-reading-index ol > li > a').first());
  });

  test('playback and publication links keep their lower edge', async ({ page }) => {
    await visit(page, '/music');
    await holdEdge(page, page.getByRole('button', { name: 'Слушать', exact: true }).first());
    await holdEdge(page, page.locator('article a[aria-label^="Открыть публикацию"]').first());
  });

  test('source and series links keep their lower edge', async ({ page }) => {
    await visit(page, '/essays/sergei-yesenin-1921-1925');
    await holdEdge(page, page.locator('#sources li a').first());
    await holdEdge(page, page.getByRole('navigation', { name: 'Навигация по серии' }).getByRole('link').first());
  });
});
