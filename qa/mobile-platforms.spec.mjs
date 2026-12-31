import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const BASE_URL = process.env.QA_BASE_URL || 'http://127.0.0.1:4173';
const ARTIFACT_DIR = path.resolve('qa-artifacts');
const CHROME_TRANSITION_MS = 700;
const MOBILE_LANDMARK_SELECTOR = [
  '#main-content section',
  '#main-content article',
  '#main-content img[loading="lazy"]',
  '#main-content [data-image-state]',
  '#main-content h1',
  '#main-content h2',
].join(',');

fs.mkdirSync(ARTIFACT_DIR, { recursive: true });

const routes = [
  ['home', '/'],
  ['poets', '/poets'],
  ['ratings', '/ratings'],
  ['articles', '/articles'],
  ['music', '/music'],
  ['archive', '/archive'],
  ['about', '/about'],
  ['not-found', '/mobile-platform-route-that-does-not-exist'],
];

function platformName(testInfo) {
  return testInfo.project.name;
}

function isWebKitProject(testInfo) {
  return testInfo.project.name === 'iphone-safari';
}

function attachRuntimeDiagnostics(page) {
  const result = { pageErrors: [], consoleErrors: [], localRequestFailures: [] };

  page.on('pageerror', (error) => result.pageErrors.push(String(error?.stack || error)));
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const text = message.text();
    if (/Failed to load resource/i.test(text)) return;
    result.consoleErrors.push(text);
  });
  page.on('requestfailed', (request) => {
    const url = request.url();
    if (!url.startsWith(BASE_URL)) return;
    const failure = request.failure()?.errorText || 'unknown failure';
    if (/ERR_ABORTED/i.test(failure)) return;

    const resourceType = request.resourceType();
    const expectedNavigationCancellation = /load request cancelled/i.test(failure)
      && ['image', 'font', 'stylesheet', 'script'].includes(resourceType);
    if (expectedNavigationCancellation) return;
    if ((resourceType === 'media' || /\.mp3(?:$|\?)/i.test(url)) && /cancelled/i.test(failure)) return;

    result.localRequestFailures.push(`${request.method()} ${url}: ${failure}`);
  });

  return result;
}

async function settle(page) {
  await page.locator('#main-content').waitFor({ state: 'visible', timeout: 20_000 });
  const analyticsConsent = page.locator('aside[aria-label="Настройки аналитики"]');
  if (await analyticsConsent.isVisible().catch(() => false)) {
    await analyticsConsent.getByRole('button', { name: 'Без аналитики' }).click();
    await expect(analyticsConsent).toBeHidden();
  }
  await page.waitForTimeout(700);
}

async function scrollAndYield(page, top, delay = 80) {
  await page.evaluate((scrollTop) => {
    window.scrollTo({ top: scrollTop, left: 0, behavior: 'auto' });
  }, top);
  await page.waitForTimeout(delay);
}

async function scrollDocumentTo(page, top, delay = 120) {
  await page.evaluate((scrollTop) => {
    const scrollingElement = document.scrollingElement;
    if (scrollingElement) {
      scrollingElement.scrollTop = scrollTop;
      scrollingElement.scrollLeft = 0;
      return;
    }
    window.scrollTo({ top: scrollTop, left: 0, behavior: 'auto' });
  }, top);
  await page.waitForTimeout(delay);
}

async function readChromeTopState(page) {
  return page.evaluate(() => ({
    scrollY: window.scrollY,
    hidden: document.documentElement.classList.contains('chrome-hidden'),
  }));
}

async function expectStableChromeAtTop(page, timeout = 8_000) {
  let stableSamples = 0;
  await expect.poll(
    async () => {
      const state = await readChromeTopState(page);
      stableSamples = state.scrollY <= 1 && !state.hidden ? stableSamples + 1 : 0;
      return stableSamples;
    },
    { timeout, message: 'site chrome should remain visible at the document top' },
  ).toBeGreaterThanOrEqual(3);
}

async function collectGeometryLandmarks(page, selector, limit = 5) {
  return page.evaluate(({ selector: query, limit: maximum }) => {
    const nodes = [...document.querySelectorAll(query)];
    const seen = new Set();
    const candidates = [];

    for (const node of nodes) {
      if (seen.has(node)) continue;
      seen.add(node);
      if (!(node instanceof HTMLElement)) continue;
      if (node.classList.contains('sr-only') || node.closest('.sr-only,[aria-hidden="true"]')) continue;

      const style = getComputedStyle(node);
      const rect = node.getBoundingClientRect();
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      if (rect.width <= 2 || rect.height <= 2) continue;

      const id = `mobile-webkit-${candidates.length}`;
      node.dataset.qaScrollLandmark = id;
      candidates.push({ id, tagName: node.tagName, elementId: node.id || null });
    }

    if (!candidates.length) {
      const main = document.querySelector('#main-content');
      if (main instanceof HTMLElement) {
        const rect = main.getBoundingClientRect();
        if (rect.width > 2 && rect.height > 2) {
          main.dataset.qaScrollLandmark = 'mobile-webkit-fallback';
          candidates.push({ id: 'mobile-webkit-fallback', tagName: main.tagName, elementId: main.id });
        }
      }
    }

    if (candidates.length <= maximum) return candidates;
    const selected = [];
    for (let slot = 0; slot < maximum; slot += 1) {
      const index = Math.round((candidates.length - 1) * (slot / (maximum - 1)));
      const candidate = candidates[index];
      if (!selected.some((entry) => entry.id === candidate.id)) selected.push(candidate);
    }
    return selected;
  }, { selector, limit });
}

async function readLiveLandmarkState(page, id) {
  return page.evaluate((landmarkId) => {
    const node = document.querySelector(`[data-qa-scroll-landmark="${landmarkId}"]`);
    if (!(node instanceof HTMLElement)) return null;

    const rect = node.getBoundingClientRect();
    const documentHeight = Math.max(document.body.scrollHeight, document.documentElement.scrollHeight);
    const maxScroll = Math.max(0, documentHeight - window.innerHeight);
    const visibleHeight = Math.min(rect.height, window.innerHeight * 0.65);
    const centerOffset = Math.max(24, (window.innerHeight - visibleHeight) / 2);

    return {
      intersects: rect.width > 2 && rect.height > 2 && rect.bottom > 0 && rect.top < window.innerHeight,
      top: Math.min(maxScroll, Math.max(0, window.scrollY + rect.top - centerOffset)),
    };
  }, id);
}

async function landmarkIntersectsViewport(page, id) {
  const state = await readLiveLandmarkState(page, id);
  return Boolean(state?.intersects);
}

async function visitNativeWebKitLandmarks(page) {
  const landmarks = await collectGeometryLandmarks(page, MOBILE_LANDMARK_SELECTOR, 5);
  expect(landmarks.length, 'geometry-eligible native WebKit landmarks').toBeGreaterThan(0);
  expect(landmarks.length, 'bounded native WebKit landmark budget').toBeLessThanOrEqual(5);

  const visited = [];
  for (const landmark of landmarks) {
    const initial = await readLiveLandmarkState(page, landmark.id);
    expect(initial, `${landmark.id} live geometry`).not.toBeNull();
    if (!initial.intersects) await scrollDocumentTo(page, initial.top, 160);

    const corrected = await readLiveLandmarkState(page, landmark.id);
    if (corrected && !corrected.intersects && Math.abs(corrected.top - initial.top) > 1) {
      await scrollDocumentTo(page, corrected.top, 170);
    }

    await expect.poll(
      () => landmarkIntersectsViewport(page, landmark.id),
      { timeout: 5_000, message: `${landmark.id} should intersect the WebKit viewport` },
    ).toBe(true);
    visited.push({ ...landmark, liveTop: corrected?.top ?? initial.top });
  }

  return visited;
}

async function restoreChromeAtTop(page, { nativeWebKit = false } = {}) {
  if (nativeWebKit) {
    const initial = await page.evaluate(() => ({
      scrollY: window.scrollY,
      maxScroll: Math.max(0, document.documentElement.scrollHeight - window.innerHeight),
    }));
    if (initial.scrollY <= 16 && initial.maxScroll > 32) {
      await scrollDocumentTo(page, Math.min(64, initial.maxScroll));
    } else if (initial.scrollY > 96) {
      await scrollDocumentTo(page, initial.scrollY - 96);
    }
    await scrollDocumentTo(page, 0, 180);
    await page.waitForTimeout(CHROME_TRANSITION_MS);
    await expectStableChromeAtTop(page);
    return;
  }

  const initial = await page.evaluate(() => ({
    scrollY: window.scrollY,
    maxScroll: Math.max(0, document.documentElement.scrollHeight - window.innerHeight),
  }));

  if (initial.scrollY <= 16 && initial.maxScroll > 32) {
    await scrollAndYield(page, Math.min(64, initial.maxScroll));
  }

  const currentY = await page.evaluate(() => window.scrollY);
  await scrollAndYield(page, Math.max(0, currentY - 96));
  await scrollAndYield(page, 0);

  await expect.poll(
    () => page.evaluate(() => window.scrollY <= 1 && !document.documentElement.classList.contains('chrome-hidden')),
    { timeout: 5_000, message: 'site chrome should return after an upward mobile scroll' },
  ).toBe(true);

  await page.waitForTimeout(CHROME_TRANSITION_MS);
}

async function expectLocatorInsideViewport(locator, message, timeout = 5_000) {
  await expect(locator).toBeVisible();
  await expect.poll(
    () => locator.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return rect.left >= -1
        && rect.right <= window.innerWidth + 1
        && rect.top >= -1
        && rect.bottom <= window.innerHeight + 1;
    }),
    { timeout, message },
  ).toBe(true);
}

async function expectDockInsideViewport(page) {
  const dock = page.locator('.mobile-dock');
  await expect(dock).toBeVisible();
  await expect.poll(
    () => dock.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return rect.left >= -1
        && rect.right <= window.innerWidth + 1
        && rect.top >= -1
        && rect.bottom <= window.innerHeight + 1;
    }),
    { timeout: 5_000, message: 'mobile dock should finish returning inside the visual viewport' },
  ).toBe(true);
}

async function exerciseLazyContent(page, { nativeWebKit = false } = {}) {
  if (nativeWebKit) {
    await visitNativeWebKitLandmarks(page);
    await restoreChromeAtTop(page, { nativeWebKit: true });
    return;
  }

  const { max, step } = await page.evaluate(() => ({
    max: Math.max(document.body.scrollHeight, document.documentElement.scrollHeight),
    step: Math.max(420, Math.floor(window.innerHeight * 0.8)),
  }));
  for (let y = 0; y < max; y += step) {
    await scrollAndYield(page, y, 35);
  }
  await restoreChromeAtTop(page);
}

async function collectDiagnostics(page) {
  return page.evaluate(() => {
    const root = document.documentElement;
    const dockElement = document.querySelector('.mobile-dock');
    const dockRect = dockElement?.getBoundingClientRect();
    const dockStyle = dockElement ? getComputedStyle(dockElement) : null;
    const visibleImages = [...document.images].filter((image) => {
      const rect = image.getBoundingClientRect();
      const style = getComputedStyle(image);
      return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 2 && rect.height > 2;
    });

    return {
      title: document.title,
      pathname: location.pathname,
      userAgent: navigator.userAgent,
      platform: navigator.platform,
      maxTouchPoints: navigator.maxTouchPoints,
      coarsePointer: matchMedia('(pointer: coarse)').matches,
      touchEventSurface: 'ontouchstart' in window || typeof TouchEvent === 'function',
      viewport: { width: innerWidth, height: innerHeight },
      screen: { width: screen.width, height: screen.height },
      visualViewport: window.visualViewport
        ? {
            width: window.visualViewport.width,
            height: window.visualViewport.height,
            offsetTop: window.visualViewport.offsetTop,
            offsetLeft: window.visualViewport.offsetLeft,
            scale: window.visualViewport.scale,
          }
        : null,
      supportsDynamicViewport: CSS.supports('height: 100dvh'),
      supportsSafeArea: CSS.supports('padding-bottom: env(safe-area-inset-bottom)'),
      horizontalOverflow: Math.max(document.body.scrollWidth, root.scrollWidth) - root.clientWidth,
      brokenImages: visibleImages
        .filter((image) => image.complete && image.naturalWidth === 0)
        .map((image) => image.currentSrc || image.src || image.alt || '<unknown>'),
      failedResilientImages: [...document.querySelectorAll('[data-image-state="failed"]')].length,
      visibleBusyRegions: [...document.querySelectorAll('[aria-busy="true"]')].filter((element) => {
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      }).length,
      dock: dockRect && dockStyle && dockRect.width > 0
        ? {
            left: dockRect.left,
            right: dockRect.right,
            top: dockRect.top,
            bottom: dockRect.bottom,
            width: dockRect.width,
            height: dockRect.height,
            computedBottom: dockStyle.bottom,
            transform: dockStyle.transform,
          }
        : null,
      chromeHidden: root.classList.contains('chrome-hidden'),
      modalOpen: Boolean(window.__TLP_MODAL_OPEN),
    };
  });
}

async function readEffectiveA11yIsolation(locator) {
  return locator.evaluate((element) => ({
    inert: Boolean(element.closest('[inert]')),
    ariaHidden: Boolean(element.closest('[aria-hidden="true"]')),
  }));
}

async function expectCleanRuntime(runtime) {
  expect(runtime.pageErrors, 'uncaught page errors').toEqual([]);
  expect(runtime.consoleErrors, 'console errors').toEqual([]);
  expect(runtime.localRequestFailures, 'failed same-origin requests').toEqual([]);
}

for (const [name, route] of routes) {
  test(`${name}: mobile engine rendering, safe area, images and runtime`, async ({ page }, testInfo) => {
    test.skip(
      testInfo.project.name === 'iphone-safari' && name === 'home',
      'dedicated bounded WebKit home audit provides equivalent coverage',
    );
    const nativeWebKit = isWebKitProject(testInfo);
    const runtime = attachRuntimeDiagnostics(page);
    const response = await page.goto(`${BASE_URL}${route}`, {
      waitUntil: 'domcontentloaded',
      timeout: 30_000,
    });
    expect(response, 'navigation response exists').not.toBeNull();
    expect(response.status(), `HTTP status for ${route}`).toBeLessThan(400);
    await settle(page);
    await exerciseLazyContent(page, { nativeWebKit });
    await expectDockInsideViewport(page);

    const diagnostics = await collectDiagnostics(page);
    const platform = platformName(testInfo);
    fs.writeFileSync(
      path.join(ARTIFACT_DIR, `${platform}-${name}.json`),
      JSON.stringify({ platform, route, runtime, diagnostics }, null, 2),
    );
    await page.screenshot({
      path: path.join(ARTIFACT_DIR, `${platform}-${name}.png`),
      fullPage: true,
    });

    expect(diagnostics.horizontalOverflow, `horizontal overflow on ${platform}`).toBeLessThanOrEqual(2);
    expect(diagnostics.brokenImages, 'visible broken images').toEqual([]);
    expect(diagnostics.failedResilientImages, 'failed resilient images').toBe(0);
    expect(diagnostics.visibleBusyRegions, 'stuck loading regions').toBe(0);
    expect(diagnostics.visualViewport, 'visual viewport API').not.toBeNull();
    expect(diagnostics.coarsePointer, 'coarse pointer media query').toBe(true);
    expect(
      diagnostics.maxTouchPoints > 0 || diagnostics.touchEventSurface,
      'touch event surface',
    ).toBe(true);
    expect(diagnostics.supportsDynamicViewport, 'dynamic viewport units').toBe(true);
    expect(diagnostics.supportsSafeArea, 'safe-area environment variables').toBe(true);
    expect(diagnostics.chromeHidden, 'chrome unexpectedly hidden at page top').toBe(false);
    if (diagnostics.dock) {
      expect(diagnostics.dock.left).toBeGreaterThanOrEqual(-1);
      expect(diagnostics.dock.right).toBeLessThanOrEqual(diagnostics.viewport.width + 1);
      expect(diagnostics.dock.top).toBeGreaterThanOrEqual(-1);
      expect(diagnostics.dock.bottom).toBeLessThanOrEqual(diagnostics.viewport.height + 1);
    }
    await expectCleanRuntime(runtime);
  });
}

test('mobile dock, search sheet and tap targets remain usable', async ({ page }, testInfo) => {
  const nativeWebKit = isWebKitProject(testInfo);
  const runtime = attachRuntimeDiagnostics(page);
  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await settle(page);
  if (nativeWebKit) {
    await expectStableChromeAtTop(page);
  } else {
    await restoreChromeAtTop(page);
  }

  const dock = page.locator('.mobile-dock');
  await expectDockInsideViewport(page);
  const tapTargets = await dock.locator('a, button').evaluateAll((elements) => elements.map((element) => {
    const rect = element.getBoundingClientRect();
    return {
      name: element.getAttribute('aria-label') || element.textContent?.trim() || element.tagName,
      width: rect.width,
      height: rect.height,
    };
  }));
  expect(tapTargets.length).toBeGreaterThanOrEqual(4);
  for (const target of tapTargets) {
    expect(target.width, `${target.name} touch width`).toBeGreaterThanOrEqual(44);
    expect(target.height, `${target.name} touch height`).toBeGreaterThanOrEqual(44);
  }

  const searchButtons = page.getByRole('button', { name: /поиск/i });
  expect(await searchButtons.count()).toBeGreaterThan(0);
  await searchButtons.last().tap();
  const dialog = page.getByRole('dialog', { name: 'Поиск по сайту' });
  const input = page.getByRole('combobox', { name: 'Поисковый запрос' });
  await expect(dialog).toBeVisible();
  await expect(input).toBeFocused();
  await input.fill('Есенин');
  await expect(page.getByRole('listbox', { name: 'Результаты поиска' })).toBeVisible();

  const focusedState = await page.evaluate(() => ({
    activeTag: document.activeElement?.tagName,
    scrollLocked: getComputedStyle(document.body).overflow === 'hidden',
    modalOpen: Boolean(window.__TLP_MODAL_OPEN),
    visualViewportHeight: window.visualViewport?.height ?? null,
  }));
  expect(focusedState.activeTag).toBe('INPUT');
  expect(focusedState.scrollLocked).toBe(true);
  expect(focusedState.modalOpen).toBe(true);
  expect(focusedState.visualViewportHeight).not.toBeNull();

  const platform = platformName(testInfo);
  await page.screenshot({
    path: path.join(ARTIFACT_DIR, `${platform}-search-sheet.png`),
    fullPage: false,
  });

  await page.getByRole('button', { name: 'Закрыть поиск' }).tap();
  await expect(dialog).toBeHidden();
  await expect.poll(() => page.evaluate(() => Boolean(window.__TLP_MODAL_OPEN))).toBe(false);
  await expectCleanRuntime(runtime);
});

test('ratings and community input survive touch entry and reload', async ({ page }, testInfo) => {
  const runtime = attachRuntimeDiagnostics(page);
  await page.goto(`${BASE_URL}/ratings`, { waitUntil: 'domcontentloaded' });
  await settle(page);

  const search = page.getByRole('searchbox', { name: 'Найти поэта в рейтинге' });
  await search.fill('Есенин');
  await expect(page).toHaveURL(/q=%D0%95%D1%81%D0%B5%D0%BD%D0%B8%D0%BD/);
  await expect(page.getByText(/Найдено:/)).toContainText('1');
  await page.getByRole('checkbox', { name: 'Только с голосами' }).check();
  await expect(page).toHaveURL(/rated=1/);
  await page.getByRole('button', { name: /сбросить/i }).click();
  await expect(search).toHaveValue('');

  await page.goto(`${BASE_URL}/poets`, { waitUntil: 'domcontentloaded' });
  await settle(page);
  const poetLinks = page.locator('a[href^="/poets/"]');
  expect(await poetLinks.count()).toBeGreaterThan(0);
  const href = await poetLinks.first().getAttribute('href');
  expect(href).toMatch(/^\/poets\//);
  await page.goto(`${BASE_URL}${href}`, { waitUntil: 'domcontentloaded' });
  await settle(page);

  const submit = page.getByRole('button', { name: /зафиксировать оценку|обновить оценку/i }).first();
  const panel = submit.locator('xpath=ancestor::section[1]');
  const groups = panel.getByRole('radiogroup');
  expect(await groups.count()).toBe(4);
  for (let index = 0; index < 4; index += 1) {
    const radios = groups.nth(index).getByRole('radio');
    expect(await radios.count()).toBe(5);
    await radios.nth(4).tap();
    await expect(radios.nth(4)).toBeChecked();
  }
  await expect(submit).toBeEnabled();
  await submit.tap();

  const text = `Мобильная проверка ${platformName(testInfo)}: оценка и комментарий сохраняются.`;
  const author = panel.getByPlaceholder('Ваше имя или псевдоним — необязательно');
  const composer = panel.getByPlaceholder('Что особенно точно, спорно, сильно или слабо?');
  const commentCard = panel.getByRole('article').filter({ hasText: text });
  await author.fill('Mobile QA');
  await composer.fill(text);
  await composer.press(testInfo.project.name === 'iphone-safari' ? 'Meta+Enter' : 'Control+Enter');
  await expect(composer).toHaveValue('');
  await expect(commentCard).toHaveCount(1);
  await expect(commentCard).toBeVisible();

  await page.reload({ waitUntil: 'domcontentloaded' });
  await settle(page);
  await expect(commentCard).toHaveCount(1);
  await expect(commentCard).toBeVisible();
  await expect(page.getByRole('button', { name: 'Обновить оценку' }).first()).toBeVisible();
  await expectCleanRuntime(runtime);
});

test('music shell, immersive dialog and mobile dock do not collide', async ({ page }, testInfo) => {
  const nativeWebKit = isWebKitProject(testInfo);
  const runtime = attachRuntimeDiagnostics(page);
  await page.goto(`${BASE_URL}/music`, { waitUntil: 'domcontentloaded' });
  await settle(page);

  const playButtons = page.getByRole('button', { name: /воспроизвести трек|поставить на паузу|повторить загрузку аудио/i });
  expect(await playButtons.count()).toBeGreaterThan(0);
  await playButtons.first().tap();
  await page.waitForTimeout(1_200);
  const audio = page.locator('audio');
  await expect(audio).toHaveCount(1);
  const audioState = await audio.evaluate((element) => ({
    currentSrc: element.currentSrc,
    networkState: element.networkState,
    readyState: element.readyState,
    error: element.error?.message || null,
  }));
  expect(audioState.currentSrc).toContain('/audio/');

  const immersiveButtons = page.getByRole('button', { name: 'Погружение' });
  expect(await immersiveButtons.count()).toBeGreaterThan(0);
  await immersiveButtons.first().tap();
  const immersive = page.locator('[role="dialog"][aria-labelledby="immersive-track-title"]');
  await expect(immersive).toBeVisible();
  await expect.poll(() => page.evaluate(() => Boolean(window.__TLP_MODAL_OPEN))).toBe(true);
  await immersive.getByRole('button', { name: 'Выйти' }).tap();
  // The dialog lives inside AnimatePresence, so its DOM node outlives the tap by
  // as long as the exit animation takes: the flag flips with the state change,
  // the node only goes once the animation finishes and the child unmounts.
  // Asserting the flag first separates the two ways closing can fail — a tap
  // that never landed leaves the flag true, an exit that never completes leaves
  // it false while the node stays on screen. A single toBeHidden() cannot tell
  // them apart, and on a loaded runner it reports the wrong one.
  await expect
    .poll(() => page.evaluate(() => Boolean(window.__TLP_MODAL_OPEN)), { timeout: 10_000 })
    .toBe(false);
  await expect(immersive).toBeHidden({ timeout: 15_000 });

  await restoreChromeAtTop(page, { nativeWebKit });
  await expectDockInsideViewport(page);
  await page.locator('.mobile-dock').getByRole('link', { name: 'Рейтинг' }).tap();
  await expect(page).toHaveURL(/\/ratings\/?$/);
  await expect(audio).toHaveCount(1);

  const geometry = await page.evaluate(() => {
    const read = (selector) => {
      const rect = document.querySelector(selector)?.getBoundingClientRect();
      return rect ? { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom } : null;
    };
    const overlaps = (left, right) => left && right
      ? left.left < right.right && left.right > right.left && left.top < right.bottom && left.bottom > right.top
      : false;
    const player = read('.global-audio-mini');
    const dock = read('.mobile-dock');
    return { player, dock, overlap: overlaps(player, dock) };
  });
  expect(geometry.player).not.toBeNull();
  expect(geometry.dock).not.toBeNull();
  expect(geometry.overlap, 'mini-player overlaps mobile dock').toBe(false);

  const platform = platformName(testInfo);
  fs.writeFileSync(
    path.join(ARTIFACT_DIR, `${platform}-audio-state.json`),
    JSON.stringify({ audioState, geometry }, null, 2),
  );
  await page.screenshot({
    path: path.join(ARTIFACT_DIR, `${platform}-music-shell.png`),
    fullPage: false,
  });
  await expectCleanRuntime(runtime);
});

test('portrait, landscape and back navigation stay stable', async ({ page }, testInfo) => {
  const nativeWebKit = isWebKitProject(testInfo);
  const runtime = attachRuntimeDiagnostics(page);
  await page.goto(`${BASE_URL}/articles`, { waitUntil: 'domcontentloaded' });
  await settle(page);
  if (nativeWebKit) {
    const maxScroll = await page.evaluate(() => Math.max(0, document.documentElement.scrollHeight - window.innerHeight));
    await scrollDocumentTo(page, Math.min(520, maxScroll));
  } else {
    await scrollAndYield(page, 520);
  }
  const original = page.viewportSize();

  await page.setViewportSize({ width: 844, height: 390 });
  await page.waitForTimeout(450);
  const landscape = await collectDiagnostics(page);
  expect(landscape.horizontalOverflow, 'landscape horizontal overflow').toBeLessThanOrEqual(2);
  if (landscape.dock) expect(landscape.dock.right).toBeLessThanOrEqual(landscape.viewport.width + 1);

  await page.goto(`${BASE_URL}/ratings`, { waitUntil: 'domcontentloaded' });
  await settle(page);
  await page.goBack({ waitUntil: 'domcontentloaded' });
  await expect(page).toHaveURL(/\/articles\/?$/);
  await settle(page);

  if (original) await page.setViewportSize(original);
  await restoreChromeAtTop(page, { nativeWebKit });
  const portrait = await collectDiagnostics(page);
  expect(portrait.horizontalOverflow, 'restored portrait horizontal overflow').toBeLessThanOrEqual(2);

  const platform = platformName(testInfo);
  fs.writeFileSync(
    path.join(ARTIFACT_DIR, `${platform}-orientation.json`),
    JSON.stringify({ landscape, portrait }, null, 2),
  );
  await expectCleanRuntime(runtime);
});


test('reading-mode chrome leaves the accessibility tree and restores exact ownership', async ({ page }) => {
  await page.goto(`${BASE_URL}/articles`, { waitUntil: 'domcontentloaded' });
  await settle(page);

  const header = page.locator('.site-header');
  const headerControl = header.locator('a[href], button:not([disabled])').first();
  await expect(headerControl).toBeVisible();
  await headerControl.focus();
  await expect(headerControl).toBeFocused();

  await page.evaluate(() => {
    const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    window.scrollTo({ top: Math.min(1100, Math.max(500, maxScroll)), behavior: 'auto' });
  });
  await expect.poll(
    () => page.evaluate(() => document.documentElement.classList.contains('chrome-hidden')),
    { timeout: 5_000, message: 'reading-mode chrome should hide after downward scroll' },
  ).toBe(true);

  await expect(header).toHaveAttribute('aria-hidden', 'true');
  expect(await header.evaluate((element) => element.inert)).toBe(true);
  await expect(page.locator('#main-content')).toBeFocused();

  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'auto' }));
  await expect.poll(
    () => page.evaluate(() => document.documentElement.classList.contains('chrome-hidden')),
    { timeout: 5_000, message: 'reading-mode chrome should restore on upward/top scroll' },
  ).toBe(false);
  expect(await header.evaluate((element) => element.inert)).toBe(false);
  await expect(header).not.toHaveAttribute('aria-hidden', 'true');
});

test('reading chrome and command palette keep independent accessibility leases', async ({ page }, testInfo) => {
  await page.goto(`${BASE_URL}/articles`, { waitUntil: 'domcontentloaded' });
  await settle(page);
  const html = page.locator('html');
  const main = page.locator('#main-content');
  const header = page.locator('.site-header');
  const dock = page.locator('.mobile-dock');
  const input = page.getByRole('combobox', { name: 'Поисковый запрос' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const read = () => page.evaluate(() => {
    const attributes = selector => {
      const element = document.querySelector(selector);
      return element ? { inert: element.inert, ariaHidden: element.getAttribute('aria-hidden') } : null;
    };
    return {
      chromeHidden: document.documentElement.classList.contains('chrome-hidden'),
      overlayOpen: document.documentElement.classList.contains('overlay-open'),
      bodyPosition: document.body.style.position,
      header: attributes('.site-header'),
      dock: attributes('.mobile-dock'),
      main: attributes('#main-content'),
    };
  });

  await expect(header).toBeVisible();
  await expect(dock).toBeVisible();
  const baseline = await read();
  expect(baseline.header).toEqual({ inert: false, ariaHidden: null });
  expect(baseline.dock).toEqual({ inert: false, ariaHidden: null });
  await page.evaluate(() => {
    document.scrollingElement.scrollTop = Math.min(1100, document.scrollingElement.scrollHeight - innerHeight);
  });
  await expect(html).toHaveClass(/chrome-hidden/);
  await expect(header).toHaveJSProperty('inert', true);
  await expect(dock).toHaveJSProperty('inert', true);
  const hidden = await read();

  await page.keyboard.press('Control+k');
  await expect(input).toBeFocused();
  await expect(html).toHaveClass(/overlay-open/);
  await expect(html).toHaveClass(/chrome-hidden/);
  await expect(main).toHaveJSProperty('inert', true);
  const both = await read();

  // Use the application's existing route/fragment reveal event rather than
  // writing DOM state. Releasing the chrome owner must not release the modal.
  await page.evaluate(() => window.dispatchEvent(new Event('tlp-reveal-chrome')));
  await expect(html).not.toHaveClass(/chrome-hidden/);
  await expect(html).toHaveClass(/overlay-open/);
  await expect(header).toHaveJSProperty('inert', true);
  await expect(header).toHaveAttribute('aria-hidden', 'true');
  await expect(dock).toHaveJSProperty('inert', true);
  await expect(dock).toHaveAttribute('aria-hidden', 'true');
  await expect(input).toBeFocused();
  const modalOnly = await read();

  await input.press('Escape');
  await expect(input).toBeHidden();
  await expect(html).not.toHaveClass(/overlay-open|chrome-hidden/);
  await expect.poll(read).toEqual(baseline);
  await expect(header).toHaveJSProperty('inert', false);
  await expect(dock).toHaveJSProperty('inert', false);
  await expect(main).toHaveJSProperty('inert', false);
  const final = await read();
  await testInfo.attach('chrome-modal-lease-evidence', {
    body: JSON.stringify({ baseline, hidden, both, modalOnly, final, errors }, null, 2),
    contentType: 'application/json',
  });
  expect(errors).toEqual([]);
});

test('hash destinations and archive removals keep deterministic focus ownership', async ({ page }) => {
  await page.goto(`${BASE_URL}/essays/yesenin-duncan-first-meeting-documents`, { waitUntil: 'domcontentloaded' });
  await settle(page);

  const citation = page.locator('a[href^="#source-"]').first();
  await expect(citation).toBeVisible();
  await citation.click();
  await expect.poll(
    () => page.evaluate(() => {
      const targetId = decodeURIComponent(window.location.hash.replace(/^#/, ''));
      return Boolean(targetId) && document.activeElement instanceof HTMLElement && document.activeElement.id === targetId;
    }),
    { timeout: 8_000, message: 'settled citation target should own programmatic focus' },
  ).toBe(true);

  await page.goto(`${BASE_URL}/poets/sergei-yesenin`, { waitUntil: 'domcontentloaded' });
  await settle(page);
  for (let index = 0; index < 2; index += 1) {
    const add = page.getByRole('button', { name: /Добавить «.+» в архив/ }).first();
    await expect(add).toBeVisible();
    await add.click();
  }

  await page.goto(`${BASE_URL}/archive`, { waitUntil: 'domcontentloaded' });
  await settle(page);
  let removeButtons = page.locator('[data-archive-remove-id]');
  await expect(removeButtons).toHaveCount(2);
  const nextId = await removeButtons.nth(1).getAttribute('data-archive-remove-id');
  expect(nextId).toBeTruthy();

  await removeButtons.first().focus();
  await expect(removeButtons.first()).toBeFocused();
  await removeButtons.first().click();
  await expect.poll(
    () => page.evaluate(() => document.activeElement?.getAttribute('data-archive-remove-id') ?? null),
    { timeout: 5_000, message: 'archive removal should hand focus to the next stable remove control' },
  ).toBe(nextId);

  removeButtons = page.locator('[data-archive-remove-id]');
  await expect(removeButtons).toHaveCount(1);
  await removeButtons.first().click();
  const status = page.getByRole('status');
  await expect(status).toContainText('Стихотворение удалено из архива.');
  await expect(status).toBeFocused();
});

test('seek focus is visible and nested overlays isolate only the topmost accessibility environment', async ({ page }) => {
  await page.goto(`${BASE_URL}/music`, { waitUntil: 'domcontentloaded' });
  await settle(page);

  const play = page.getByRole('button', { name: /Воспроизвести трек|Поставить на паузу|Повторить загрузку аудио/i }).first();
  await expect(play).toBeVisible();
  await play.click();

  const miniSeek = page.getByRole('slider', { name: 'Позиция текущего релиза' });
  const miniIndicator = page.locator('[data-seek-focus-indicator="mini"]');
  await expect(miniSeek).toBeVisible();
  const miniFocus = await miniSeek.evaluate(input => {
    input.focus({ preventScroll: true });
    const indicator = input.nextElementSibling;
    const ring = indicator.getBoundingClientRect();
    const surface = indicator.closest('.audio-mini-surface').getBoundingClientRect();
    return { focused: document.activeElement === input, opacity: Number(getComputedStyle(indicator).opacity),
      inside: ring.top >= surface.top && ring.left >= surface.left && ring.bottom <= surface.bottom && ring.right <= surface.right };
  });
  expect(miniFocus, 'seek focus must be immediate and inside the clipped mini surface').toEqual({ focused: true, opacity: 1, inside: true });
  await expect(miniSeek).toBeFocused();
  await expect.poll(
    () => miniIndicator.evaluate((element) => Number.parseFloat(getComputedStyle(element).opacity)),
    { timeout: 3_000, message: 'mini-player seek focus indicator should be visibly painted' },
  ).toBeGreaterThan(0.5);

  const miniPlayer = page.locator('.global-audio-mini');
  const openImmersive = miniPlayer.getByRole('button', { name: 'Открыть режим погружения' });
  await expectLocatorInsideViewport(miniPlayer, 'mini-player must remain fully inside the viewport while focused');
  await expectLocatorInsideViewport(openImmersive, 'mini-player immersive control must remain actionable inside the viewport');
  await openImmersive.focus();
  await expect.poll(() => miniIndicator.evaluate(element => Number(getComputedStyle(element).opacity))).toBe(0);
  await openImmersive.click();
  const immersive = page.locator('[role="dialog"][aria-labelledby="immersive-track-title"]');
  const main = page.locator('#main-content');
  await expect(immersive).toBeVisible();
  await expect.poll(async () => (await readEffectiveA11yIsolation(main)).inert).toBe(true);
  expect((await readEffectiveA11yIsolation(main)).ariaHidden).toBe(true);

  const immersiveSeek = immersive.getByRole('slider', { name: 'Позиция воспроизведения' });
  const immersiveIndicator = immersive.locator('[data-seek-focus-indicator="immersive"]');
  const immersiveFocus = await immersiveSeek.evaluate(input => {
    input.focus({ preventScroll: true });
    return { focused: document.activeElement === input, opacity: Number(getComputedStyle(input.nextElementSibling).opacity) };
  });
  expect(immersiveFocus, 'immersive seek focus must be immediate').toEqual({ focused: true, opacity: 1 });
  await expect(immersiveSeek).toBeFocused();
  // The dialog's queued initial-focus frame must not reclaim focus from seek.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(immersiveSeek).toBeFocused();
  await expect.poll(
    () => immersiveIndicator.evaluate((element) => Number.parseFloat(getComputedStyle(element).opacity)),
    { timeout: 3_000, message: 'immersive seek focus indicator should be visibly painted' },
  ).toBeGreaterThan(0.5);

  await page.keyboard.press('Control+K');
  const search = page.getByRole('dialog', { name: 'Поиск по сайту' });
  await expect(search).toBeVisible();
  await expect.poll(() => immersive.evaluate((element) => element.inert)).toBe(true);
  await expect(immersive).toHaveAttribute('aria-hidden', 'true');
  expect((await readEffectiveA11yIsolation(main)).inert).toBe(true);

  await page.keyboard.press('Escape');
  await expect(search).toBeHidden();
  await expect.poll(() => immersive.evaluate((element) => element.inert)).toBe(false);
  await expect(immersive).not.toHaveAttribute('aria-hidden', 'true');
  expect((await readEffectiveA11yIsolation(main)).inert).toBe(true);
  expect((await readEffectiveA11yIsolation(main)).ariaHidden).toBe(true);

  await immersive.getByRole('button', { name: 'Выйти' }).click();
  // Same split as above: the application's own close state first, then the DOM
  // node once the exit animation has had a realistic window to finish.
  await expect
    .poll(() => page.evaluate(() => Boolean(window.__TLP_MODAL_OPEN)), { timeout: 10_000 })
    .toBe(false);
  await expect(immersive).toBeHidden({ timeout: 15_000 });
  await expect.poll(async () => (await readEffectiveA11yIsolation(main)).inert).toBe(false);
  expect((await readEffectiveA11yIsolation(main)).ariaHidden).toBe(false);
});

test('engine identity is honest for Android Chrome and iPhone Safari', async ({ page }, testInfo) => {
  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await settle(page);
  const identity = await page.evaluate(() => ({
    userAgent: navigator.userAgent,
    platform: navigator.platform,
    maxTouchPoints: navigator.maxTouchPoints,
    coarsePointer: matchMedia('(pointer: coarse)').matches,
    touchEventSurface: 'ontouchstart' in window || typeof TouchEvent === 'function',
    webkitAppearance: CSS.supports('-webkit-appearance: none'),
  }));

  if (testInfo.project.name === 'iphone-safari') {
    expect(identity.userAgent).toContain('iPhone');
    expect(identity.userAgent).toContain('AppleWebKit');
    expect(identity.userAgent).toContain('Safari');
    expect(identity.webkitAppearance).toBe(true);
  } else {
    expect(identity.userAgent).toContain('Android');
    expect(identity.userAgent).toContain('Chrome');
    expect(identity.maxTouchPoints).toBeGreaterThan(0);
  }
  expect(identity.coarsePointer).toBe(true);
  expect(identity.maxTouchPoints > 0 || identity.touchEventSurface).toBe(true);
});

test('route changes cannot inherit hidden reading chrome', async ({ page }, testInfo) => {
  const runtime = attachRuntimeDiagnostics(page);
  // Passive, bounded observations only. Do not send a synthetic scroll,
  // change classes, retry the stimulus or extend the original gate.
  await page.addInitScript(() => {
    const rows = [];
    const record = (kind, event) => {
      const root = document.documentElement;
      rows.push({ kind, at: performance.now(), y: window.scrollY,
        trusted: event?.isTrusted ?? null, documentTarget: event?.target === document,
        hidden: root?.classList.contains('chrome-hidden') ?? false,
        overlay: root?.classList.contains('overlay-open') ?? false,
        hash: location.hash, active: document.activeElement?.tagName ?? null });
      if (rows.length > 256) rows.shift();
    };
    window.__tlpChromeQaWitness = rows;
    for (const kind of ['scroll', 'wheel', 'pointerdown', 'keydown',
      'tlp-anchor-navigation', 'tlp-reveal-chrome', 'tlp-scroll-resumed']) {
      window.addEventListener(kind, event => record(kind, event), { passive: true });
    }
    const observe = () => {
      record('document-ready');
      new MutationObserver(() => record('root-class')).observe(document.documentElement,
        { attributes: true, attributeFilter: ['class'] });
    };
    if (document.documentElement) observe();
    else document.addEventListener('DOMContentLoaded', observe, { once: true });
  });
  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await settle(page);

  // A single early scrollTo is not evidence of a real downward scroll:
  // initial WebKit layout may still be growing, or route restoration may
  // reset the position. Prove sufficient live scroll range and a settled
  // visible top first, then assert that the browser actually moved before
  // testing the auto-hide class and its route-change reset.
  await expect.poll(
    () => page.evaluate(() => {
      const scrolling = document.scrollingElement ?? document.documentElement;
      return Math.max(0, scrolling.scrollHeight - window.innerHeight);
    }),
    { timeout: 10_000, message: 'home route must have enough real document range to test reading chrome' },
  ).toBeGreaterThan(520);
  await scrollDocumentTo(page, 0, 160);
  await expectStableChromeAtTop(page);

  await scrollDocumentTo(page, 900, 160);
  await expect.poll(
    () => page.evaluate(() => window.scrollY),
    { timeout: 5_000, message: 'document must actually scroll down before reading chrome can hide' },
  ).toBeGreaterThan(300);
  try {
    await expect.poll(
    () => page.evaluate(() => window.scrollY > 300 && document.documentElement.classList.contains('chrome-hidden') &&
      window.__tlpChromeQaWitness.some(row => row.kind === 'scroll' && row.trusted && row.documentTarget && row.y > 300)),
      { timeout: 5_000, message: 'actual downward scroll should hide reading chrome before route transition' },
    ).toBe(true);
  } catch (error) {
    const diagnostic = await page.evaluate(() => {
      const rows = window.__tlpChromeQaWitness ?? [];
      const relevant = rows.filter(row => [
        'scroll', 'wheel', 'pointerdown', 'keydown', 'tlp-anchor-navigation',
        'tlp-reveal-chrome', 'tlp-scroll-resumed', 'root-class',
      ].includes(row.kind));
      const scrolling = document.scrollingElement ?? document.documentElement;
      return {
        at: performance.now(),
        url: location.href,
        scrollY: window.scrollY,
        maxScroll: Math.max(0, scrolling.scrollHeight - innerHeight),
        rootClass: document.documentElement.className,
        overlayOpen: document.documentElement.classList.contains('overlay-open'),
        hidden: document.documentElement.classList.contains('chrome-hidden'),
        visibility: document.visibilityState,
        activeElement: document.activeElement?.tagName ?? null,
        recentEvents: relevant.slice(-32),
      };
    }).catch(captureError => ({ captureError: String(captureError) }));
    const body = JSON.stringify(diagnostic);
    console.error('CHROME_HIDE_BEFORE_ROUTE_FAILURE', body);
    throw new Error(String(error) + '\nCHROME_HIDE_BEFORE_ROUTE_FAILURE ' + body);
  } finally {
    const witness = await page.evaluate(() => ({
      y: window.scrollY, classes: document.documentElement.className,
      rows: window.__tlpChromeQaWitness ?? [],
    }));
    await testInfo.attach('reading-chrome-scroll-witness.json', {
      body: JSON.stringify(witness, null, 2), contentType: 'application/json',
    });
  }

  const navigated = await page.evaluate(() => {
    const link = document.querySelector('#main-content a[href="/poets"]');
    if (!(link instanceof HTMLAnchorElement)) return false;
    link.click();
    return true;
  });
  expect(navigated, 'homepage should expose a real poets route link').toBe(true);
  await expect(page).toHaveURL(/\/poets\/?$/);
  await settle(page);

  await expect.poll(
    () => page.evaluate(() => document.documentElement.classList.contains('chrome-hidden')),
    { timeout: 5_000, message: 'new route must begin with visible chrome ownership' },
  ).toBe(false);
  await expectDockInsideViewport(page);
  await expect(page.locator('.site-header')).not.toHaveAttribute('aria-hidden', 'true');
  await expect(page.locator('.mobile-dock')).not.toHaveAttribute('aria-hidden', 'true');
  await expectCleanRuntime(runtime);
});

test('mobile dock publishes live clearance for persistent audio geometry', async ({ page }) => {
  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await settle(page);
  await expectDockInsideViewport(page);

  const measurement = await page.evaluate(() => {
    const dock = document.querySelector('.mobile-dock');
    const rail = dock?.querySelector('.dock-rail');
    const fab = rail?.querySelector('.dock-fab');
    if (!(rail instanceof HTMLElement)) return null;
    // Rail and FAB share the same Framer Motion transform. Measuring both in
    // that coordinate space keeps the assertion invariant while the entrance
    // spring is still settling, especially in WebKit.
    const railRect = rail.getBoundingClientRect();
    const fabRect = fab instanceof HTMLElement ? fab.getBoundingClientRect() : null;
    const visualHeight = Math.max(railRect.bottom, fabRect?.bottom ?? railRect.bottom)
      - Math.min(railRect.top, fabRect?.top ?? railRect.top);
    const published = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--tlp-mobile-dock-clearance'));
    return { visualHeight, published };
  });

  expect(measurement).not.toBeNull();
  expect(measurement.published).toBeGreaterThanOrEqual(measurement.visualHeight - 1);
  expect(measurement.published).toBeLessThanOrEqual(measurement.visualHeight + 2);
});

test('mobile poet-window names include visible life dates and still open the intended poet', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'chromium-core', 'Real touch and WebKit are certified by the mobile projects.');
  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await settle(page);

  const portraits = page.locator('[data-hero-poet-window]');
  await expect(portraits).toHaveCount(6);
  for (const portrait of await portraits.all()) {
    const name = (await portrait.locator('[data-hero-poet-window-name]').innerText()).trim();
    const years = (await portrait.locator('.hero-poet-window-dates').innerText()).trim();
    await expect(portrait).toHaveAccessibleName(`${name} ${years} — открыть страницу поэта`);
  }

  await portraits.first().tap();
  await expect(page).toHaveURL(/\/poets\/sergei-yesenin\/?$/);
  await expect(page.locator('main h1')).toContainText('Сергей Есенин');
});
for (const slug of ['sergei-yesenin', 'alexander-pushkin']) {
  test(`mobile poet sidebar stays in document scroll flow: ${slug}`, async ({ page }) => {
    await page.goto(`${BASE_URL}/poets/${slug}`, { waitUntil: 'domcontentloaded' });
    await settle(page);
    const sidebar = page.locator('aside.reader-sticky-panel');
    await expect(sidebar).toBeVisible();

    const values = await sidebar.evaluate(node => {
      const style = getComputedStyle(node);
      return { position: style.position, overflow: style.overflowY, scrollWidth: node.scrollWidth, clientWidth: node.clientWidth };
    });
    expect(values.position, 'mobile sidebar must not be sticky').toBe('static');
    expect(values.overflow, 'mobile sidebar must never create nested vertical scrolling').not.toBe('auto');
    expect(values.scrollWidth - values.clientWidth, 'sidebar must not create horizontal overflow').toBeLessThanOrEqual(2);

    const links = sidebar.locator('a[href]');
    expect(await links.count()).toBeGreaterThan(1);
    const last = links.last();
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport({ ratio: 0.5 });
    await expect.poll(() => last.evaluate(node => {
      const r = node.getBoundingClientRect();
      const target = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return target === node || node.contains(target);
    })).toBe(true);
  });
}
