import { test, expect } from '@playwright/test';
import { registerMediaContract } from './media-contract.mjs';
import { contrastMeasurements, contrastRatio } from './contrast-helpers.mjs';
import fs from 'node:fs';
import path from 'node:path';

registerMediaContract(test);

const BASE_URL = process.env.QA_BASE_URL || 'http://127.0.0.1:4173';
const ARCHIVE_STORAGE_KEY = 'tlp-my-archive:v4';
const ARTIFACT_DIR = path.resolve('qa-artifacts', 'reader-journeys');
fs.mkdirSync(ARTIFACT_DIR, { recursive: true });

async function waitForRoute(page) {
  const main = page.locator('#main-content');
  await main.waitFor({ state: 'visible', timeout: 20_000 });
  await expect(main.locator('[aria-busy="true"]:visible')).toHaveCount(0);
  await expect(main.locator('h1, [role="heading"][aria-level="1"]').first()).toBeVisible();
  await page.evaluate(async () => {
    if (document.fonts?.ready) await document.fonts.ready;
  });
}

function attachRuntimeDiagnostics(page) {
  const pageErrors = [];
  const consoleErrors = [];
  page.on('pageerror', (error) => pageErrors.push(String(error?.stack || error)));
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const text = message.text();
    if (/Failed to load resource/i.test(text)) return;
    consoleErrors.push(text);
  });
  return { pageErrors, consoleErrors };
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

test.describe('reader outcome journeys', () => {
  test.use({ locale: 'ru-RU', timezoneId: 'Europe/Paris', colorScheme: 'dark' });

  test('touch surfaces keep Reveal content readable', async ({ page, hasTouch, browserName }, testInfo) => {
    test.skip(!hasTouch, 'touch-primary profile only; desktop animation is covered by the positive control');
    // Home renders Reveal in the statistics and featured-poet sections.
    await page.goto(`${BASE_URL}/`, { waitUntil: 'domcontentloaded' });
    await waitForRoute(page);

    const media = await page.evaluate(() => ({
      eligible: matchMedia('(hover: hover) and (pointer: fine) and (min-width: 1025px) and (prefers-reduced-motion: no-preference)').matches,
      hover: matchMedia('(hover: hover)').matches,
      fine: matchMedia('(pointer: fine)').matches,
      coarse: matchMedia('(pointer: coarse)').matches,
      maxTouchPoints: navigator.maxTouchPoints,
    }));
    expect(media.eligible).toBe(false);
    expect(media.hover).toBe(false);
    expect(media.coarse).toBe(true);
    // Linux Playwright WebKit emulates touch separately from the native hardware count.
    // Exact 3f742798 evidence: 28 observations on nine routes have coarse=true,
    // touchEventSurface=true, maxTouchPoints=0. The independent trusted tap below
    // is mandatory; no navigator override or browser-name-only success.
    const linuxIPhoneWebKit = browserName === 'webkit' && process.platform === 'linux' && testInfo.project.name === 'iphone-safari';
    if (linuxIPhoneWebKit) {
      expect(Number.isInteger(media.maxTouchPoints)).toBe(true);
      expect(media.maxTouchPoints).toBeGreaterThanOrEqual(0);
    } else {
      expect.soft(media.maxTouchPoints, 'native navigator touch capability').toBeGreaterThan(0);
    }
    expect(media.fine).toBe(false);

    const revealNodes = page.locator('#main-content [data-reveal-motion]');
    await expect.poll(() => revealNodes.count()).toBeGreaterThan(0);
    const proof = await revealNodes.evaluateAll(nodes => ({
      count: nodes.length,
      nonStatic: nodes.filter(node => node.getAttribute('data-reveal-motion') !== 'static').length,
      hidden: nodes.filter(node => {
        const style = getComputedStyle(node);
        return style.opacity !== '1' || style.visibility === 'hidden';
      }).length,
    }));

    expect(proof.count).toBeGreaterThan(0);
    expect(proof.nonStatic).toBe(0);
    expect(proof.hidden).toBe(0);

    // Exercise a live link with the same mobile viewport and hit testing.
    const catalogLink = page.locator('#main-content').getByRole('link', { name: /Каталог.*Исследовать поэтов/i });
    await expect(catalogLink).toBeVisible();
    await catalogLink.evaluate(link => {
      window.__tlpTouchWitness = [];
      for (const type of ['touchstart', 'touchend', 'pointerdown', 'pointerup', 'click']) {
        link.addEventListener(type, event => {
          window.__tlpTouchWitness.push({
            type, trusted: event.isTrusted, pointerType: event.pointerType ?? null,
            touches: event.touches?.length ?? null,
          });
        });
      }
    });
    // Keep geometry setup separate from the input witness. Playwright's
    // locator.tap() asks WebKit to scroll an off-screen target into view; the
    // site's native smooth-scroll policy can keep that box moving until the
    // action timeout. Place the link instantly, prove it is hit-test reachable,
    // then send a genuine touch at that point (no locator auto-scroll).
    await catalogLink.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
    const tapPoint = await catalogLink.evaluate(node => {
      const rect = node.getBoundingClientRect();
      const x = Math.round((rect.left + rect.right) / 2);
      const y = Math.round((rect.top + rect.bottom) / 2);
      return {
        x, y,
        reachable: rect.width > 0 && rect.height > 0 && rect.top >= 0 && rect.bottom <= innerHeight &&
          node.contains(document.elementFromPoint(x, y)),
      };
    });
    expect(tapPoint.reachable, 'catalog touch target must be visibly hit-test reachable before the gesture').toBe(true);
    let input = null;
    try {
      await page.touchscreen.tap(tapPoint.x, tapPoint.y);
      await expect(page).toHaveURL(url => url.pathname === '/poets');
    } finally {
      input = await page.evaluate(() => ({
        pathname: location.pathname,
        maxTouchPoints: navigator.maxTouchPoints,
        coarse: matchMedia('(pointer: coarse)').matches,
        hover: matchMedia('(hover: hover)').matches,
        events: window.__tlpTouchWitness ?? [],
      }));
      await testInfo.attach('touch-profile-and-reveal-witness', {
        body: JSON.stringify({ browserName, platform: process.platform, project: testInfo.project.name, linuxIPhoneWebKit, media, proof, input }, null, 2), contentType: 'application/json',
      });
    }
    expect(input.coarse).toBe(true);
    expect(input.hover).toBe(false);
    expect(input.events.some(e => e.trusted && e.type === 'touchstart' && e.touches > 0)).toBe(true);
    expect(input.events.some(e => e.trusted && e.type === 'touchend')).toBe(true);
    expect(input.events.some(e => e.trusted && e.type === 'click')).toBe(true);
  });


  test('saved poem travels through archive search and returns to the exact poem', async ({ page }, testInfo) => {
    const runtime = attachRuntimeDiagnostics(page);
    await page.goto(`${BASE_URL}/poets/sergei-yesenin`, { waitUntil: 'domcontentloaded' });
    await waitForRoute(page);

    // yesenin-4 is intentionally absent from the bundled three-poem fallback.
    const addButton = page.locator('#poem-yesenin-4').getByRole('button', { name: /^Добавить «.+» в архив$/ });
    await expect(addButton).toBeAttached({ timeout: 20_000 });
    await addButton.scrollIntoViewIfNeeded();
    const discoveredPoemCard = addButton.locator('xpath=ancestor::*[starts-with(@id,"poem-")][1]');
    const poemCardId = await discoveredPoemCard.getAttribute('id');
    const title = (await discoveredPoemCard.locator('h3').first().innerText()).replace(/[«»]/g, '').trim();
    expect(poemCardId).toBe('poem-yesenin-4');
    expect(title.length).toBeGreaterThan(1);

    // Freeze the card identity before clicking. A locator chained from the
    // “Добавить” button becomes empty as soon as the accessible name changes
    // to “Убрать”, even though the same card remains mounted and updates
    // correctly. The stable id proves the exact reader outcome instead.
    const poemCard = page.locator(`#${poemCardId}`);
    await expect(poemCard).toBeVisible();
    await addButton.click();
    const savedButton = poemCard.getByRole('button', { name: /^Убрать «.+» из архива$/ });
    await expect(savedButton).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('status').filter({ hasText: 'Добавлено в архив' })).toBeVisible();

    // A favorite from a newer catalog survives viewing an older release.
    // Unknown metadata is not evidence that the reader requested deletion.
    const beforeArchive = await page.evaluate(key => {
      const snapshot = JSON.parse(localStorage.getItem(key) || '{}');
      snapshot.operations.push({ id: 'future-catalog-poem', favorite: true,
        addedAt: Date.now(), generation: '1', writerId: 'fixture:future-catalog' });
      const raw = JSON.stringify(snapshot);
      localStorage.setItem(key, raw);
      return raw;
    }, ARCHIVE_STORAGE_KEY);

    await page.goto(`${BASE_URL}/archive`, { waitUntil: 'domcontentloaded' });
    await waitForRoute(page);
    await expect(page.getByRole('heading', { level: 1, name: /Мой Архив/i })).toBeVisible();

    const exactHref = `/poets/sergei-yesenin#${poemCardId}`;
    const archivedLink = page.locator(`a[href="${exactHref}"]`);
    await expect(archivedLink).toBeVisible();
    const persisted = await page.evaluate(key => JSON.parse(localStorage.getItem(key) || '{}'), ARCHIVE_STORAGE_KEY);
    expect(persisted.operations?.find(operation => operation.id === 'yesenin-4')?.favorite).toBe(true);
    expect(persisted.operations?.find(operation => operation.id === 'future-catalog-poem')?.favorite).toBe(true);
    expect(await page.evaluate(key => localStorage.getItem(key), ARCHIVE_STORAGE_KEY)).toBe(beforeArchive);
    await expect(page.locator('[data-archive-remove-id="future-catalog-poem"]')).toHaveCount(0);

    const search = page.getByRole('searchbox', { name: 'Поиск по сохранённым стихам' });
    await search.fill(title);
    await expect(archivedLink).toBeVisible();
    const sortByRating = page.getByRole('button', { name: 'По рейтингу' });
    await sortByRating.click();
    await expect(sortByRating).toHaveAttribute('aria-pressed', 'true');

    await archivedLink.click();
    await expect(page).toHaveURL(new RegExp(`${escapeRegExp(exactHref)}$`));
    await waitForRoute(page);
    const restoredCard = page.locator(`#${poemCardId}`);
    await restoredCard.scrollIntoViewIfNeeded();
    await expect(restoredCard).toBeVisible();
    await expect(restoredCard.getByRole('button', { name: /^Убрать «.+» из архива$/ })).toHaveAttribute('aria-pressed', 'true');

    await page.screenshot({ path: path.join(ARTIFACT_DIR, `${testInfo.project.name}-archive-roundtrip.png`), fullPage: false });
    expect(runtime.pageErrors).toEqual([]);
    expect(runtime.consoleErrors).toEqual([]);
  });

  test('blocked archive storage reports failure without dishonest success state', async ({ page }, testInfo) => {
    const runtime = attachRuntimeDiagnostics(page);
    await page.addInitScript((storageKey) => {
      const original = Storage.prototype.setItem;
      Object.defineProperty(Storage.prototype, 'setItem', {
        configurable: true,
        value(key, value) {
          if (key === storageKey) throw new DOMException('Archive storage blocked', 'QuotaExceededError');
          return original.call(this, key, value);
        },
      });
    }, ARCHIVE_STORAGE_KEY);

    await page.goto(`${BASE_URL}/poets/sergei-yesenin`, { waitUntil: 'domcontentloaded' });
    await waitForRoute(page);
    const addButton = page.getByRole('button', { name: /^Добавить «.+» в архив$/ }).first();
    await addButton.scrollIntoViewIfNeeded();
    await addButton.click();

    await expect(page.getByRole('status').filter({ hasText: 'Не удалось изменить архив' })).toBeVisible();
    await expect(addButton).toHaveAttribute('aria-pressed', 'false');
    await expect(addButton).toHaveAccessibleName(/^Добавить «.+» в архив$/);
    const persisted = await page.evaluate((storageKey) => window.localStorage.getItem(storageKey), ARCHIVE_STORAGE_KEY);
    expect(persisted).toBeNull();

    await page.screenshot({ path: path.join(ARTIFACT_DIR, `${testInfo.project.name}-blocked-storage-honesty.png`), fullPage: false });
    expect(runtime.pageErrors).toEqual([]);
    expect(runtime.consoleErrors).toEqual([]);
  });

  test('blocked archive removal keeps the poem visible and explains the unchanged state', async ({ page }, testInfo) => {
    const runtime = attachRuntimeDiagnostics(page);
    await page.goto(`${BASE_URL}/poets/sergei-yesenin`, { waitUntil: 'domcontentloaded' });
    await waitForRoute(page);

    const addButton = page.getByRole('button', { name: /^Добавить «.+» в архив$/ }).first();
    await addButton.scrollIntoViewIfNeeded();
    const poemCard = addButton.locator('xpath=ancestor::*[starts-with(@id,"poem-")][1]');
    const title = (await poemCard.locator('h3').first().innerText()).replace(/[«»]/g, '').trim();
    await addButton.click();
    await expect(page.getByRole('status').filter({ hasText: 'Добавлено в архив' })).toBeVisible();

    await page.goto(`${BASE_URL}/archive`, { waitUntil: 'domcontentloaded' });
    await waitForRoute(page);
    const removeButton = page.getByRole('button', { name: new RegExp(`^Удалить «${escapeRegExp(title)}» из архива$`) });
    await expect(removeButton).toBeVisible();

    await page.evaluate((storageKey) => {
      const original = Storage.prototype.setItem;
      Object.defineProperty(Storage.prototype, 'setItem', {
        configurable: true,
        value(key, value) {
          if (key === storageKey) throw new DOMException('Archive storage blocked', 'QuotaExceededError');
          return original.call(this, key, value);
        },
      });
    }, ARCHIVE_STORAGE_KEY);

    await removeButton.click();
    await expect(removeButton).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: /Не удалось удалить стихотворение.+список не изменён/ })).toBeVisible();
    const persisted = await page.evaluate((storageKey) => window.localStorage.getItem(storageKey), ARCHIVE_STORAGE_KEY);
    const snapshot = JSON.parse(persisted || '{}');
    expect(snapshot.operations?.some((operation) => operation?.favorite === true)).toBe(true);

    await page.screenshot({ path: path.join(ARTIFACT_DIR, `${testInfo.project.name}-blocked-removal-honesty.png`), fullPage: false });
    expect(runtime.pageErrors).toEqual([]);
    expect(runtime.consoleErrors).toEqual([]);
  });
});

test.describe('reduced-motion longform reader journey', () => {
  test.use({ locale: 'ru-RU', timezoneId: 'Europe/Paris', colorScheme: 'dark', contextOptions: { reducedMotion: 'reduce' } });

  test('reading progress is bounded to the article instead of the post-article tail', async ({ page }, testInfo) => {
    const runtime = attachRuntimeDiagnostics(page);
    await page.goto(`${BASE_URL}/essays/yesenin-duncan-first-meeting-documents`, { waitUntil: 'domcontentloaded' });
    await waitForRoute(page);

    const progress = page.getByRole('progressbar', { name: 'Прогресс чтения статьи' });
    const article = page.locator('#main-content article').first();
    await expect(progress).toBeVisible();
    await expect(article).toBeVisible();

    const geometry = await article.evaluate((node) => {
      const rect = node.getBoundingClientRect();
      const articleTop = window.scrollY + rect.top;
      const articleBottom = window.scrollY + rect.bottom;
      const articleEndScroll = Math.max(articleTop, articleBottom - window.innerHeight);
      const maxScroll = document.documentElement.scrollHeight - window.innerHeight;
      return {
        articleTop,
        articleBottom,
        articleEndScroll,
        maxScroll,
        postArticleTail: maxScroll - articleEndScroll,
      };
    });

    expect(geometry.articleEndScroll).toBeGreaterThan(geometry.articleTop + 500);
    expect(geometry.postArticleTail).toBeGreaterThan(120);

    await page.evaluate(() => {
      window.__tlpReaderNativeScrollEvents = 0;
      window.addEventListener('scroll', () => {
        window.__tlpReaderNativeScrollEvents += 1;
      }, { passive: true });
    });

    const readProgress = async () => Number(await progress.getAttribute('aria-valuenow'));
    const readScrollTop = async () => page.evaluate(() => Math.round(window.scrollY));
    const readScrollEvents = async () => page.evaluate(() => window.__tlpReaderNativeScrollEvents || 0);
    const scrollTo = async (top) => {
      const target = Math.round(top);
      const eventsBefore = await readScrollEvents();
      await page.evaluate((nextTop) => {
        window.scrollTo({ top: nextTop, left: 0, behavior: 'auto' });
      }, target);
      await expect.poll(
        readScrollTop,
        { timeout: 5_000, message: `physical reader scroll should reach ${target}px before progress is asserted` },
      ).toBeCloseTo(target, 0);
      await expect.poll(
        readScrollEvents,
        { timeout: 5_000, message: `native reader scroll event should be delivered after reaching ${target}px` },
      ).toBeGreaterThan(eventsBefore);
      await page.evaluate(() => new Promise((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(resolve));
      }));
    };

    await scrollTo(geometry.articleTop);
    await expect.poll(readProgress).toBeLessThanOrEqual(1);

    const midpoint = geometry.articleTop + (geometry.articleEndScroll - geometry.articleTop) / 2;
    await scrollTo(midpoint);
    await expect.poll(readProgress).toBeGreaterThanOrEqual(48);
    await expect.poll(readProgress).toBeLessThanOrEqual(52);

    await scrollTo(geometry.articleEndScroll);
    await expect.poll(readProgress).toBe(100);

    const tailScroll = Math.min(geometry.maxScroll, geometry.articleEndScroll + Math.max(120, geometry.postArticleTail / 2));
    expect(tailScroll).toBeGreaterThan(geometry.articleEndScroll + 100);
    await scrollTo(tailScroll);
    await expect.poll(readProgress).toBe(100);

    await page.screenshot({ path: path.join(ARTIFACT_DIR, `${testInfo.project.name}-article-bounded-progress.png`), fullPage: false });
    expect(runtime.pageErrors).toEqual([]);
    expect(runtime.consoleErrors).toEqual([]);
  });

  test('citation focus reveals its source and keeps the longform readable', async ({ page }, testInfo) => {
    const runtime = attachRuntimeDiagnostics(page);
    await page.goto(`${BASE_URL}/essays/yesenin-duncan-first-meeting-documents`, { waitUntil: 'domcontentloaded' });
    await waitForRoute(page);

    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.locator('.reading-progress')).toBeVisible();
    expect(await page.locator('.essay-body p').count()).toBeGreaterThan(8);

    const citationCandidates = page.locator('#main-content a[href^="#source-"]');
    await expect(citationCandidates.first()).toBeVisible();
    const href = await citationCandidates.first().getAttribute('href');
    expect(href).toMatch(/^#source-/);

    // Reveal can replace the first inline citation while scrolling on a slower
    // mobile compositor. Reacquire the exact href after scroll instead of
    // focusing the role locator that discovered the previous DOM node.
    const citation = page.locator(`#main-content a[href="${href}"]`).first();
    await citation.scrollIntoViewIfNeeded();
    await expect(citation).toBeAttached();
    await expect(citation).toBeVisible();
    await citation.focus();
    await expect(citation).toBeFocused();
    await expect(citation.locator('xpath=..').getByRole('tooltip')).toBeVisible();

    await citation.press('Enter');
    await expect(page).toHaveURL(new RegExp(`${escapeRegExp(href)}$`));
    const source = page.locator(`[id="${href.slice(1)}"]`);
    await expect(source).toBeVisible();

    const primaryFilter = page.getByRole('button', { name: /Первичные/ });
    await primaryFilter.click();
    await expect(primaryFilter).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#sources li').first()).toBeVisible();

    const overflow = await page.evaluate(() => Math.max(document.body.scrollWidth, document.documentElement.scrollWidth) - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(2);
    await page.screenshot({ path: path.join(ARTIFACT_DIR, `${testInfo.project.name}-longform-source.png`), fullPage: false });
    expect(runtime.pageErrors).toEqual([]);
    expect(runtime.consoleErrors).toEqual([]);
  });
});

for (const theme of ['dark', 'light']) {
  for (const reducedMotion of ['reduce', 'no-preference']) {
    test.describe(`image viewer viewport ${theme} ${reducedMotion}`, () => {
      test.use({ colorScheme: theme, contextOptions: { reducedMotion } });
      test('viewer escapes article containment while nested search remains above it', async ({ page }) => {
        const runtime = attachRuntimeDiagnostics(page);
        // A known decodable local fixture isolates geometry from Wikimedia
        // egress. This is not verification/replacement of production image bytes.
        const fixture = fs.readFileSync(path.resolve('public/images/essays/yesenin/yesenin-part-1-editorial.webp'));
        const fixtureRequests = [];
        const failedImageRequests = [];
        page.on('requestfailed', (request) => {
          if (/wikimedia\.org/.test(request.url())) {
            failedImageRequests.push({ url: request.url(), error: request.failure()?.errorText });
          }
        });
        await page.route(/^https:\/\/[^/]+\.wikimedia\.org\//, async (route) => {
          fixtureRequests.push(route.request().url());
          await route.fulfill({ contentType: 'image/webp', body: fixture });
        });
        await page.addInitScript((theme) => localStorage.setItem('tlp-theme-mode', theme), theme);
        await page.goto(`${BASE_URL}/essays/sergei-yesenin-1921-1925`, { waitUntil: 'domcontentloaded' });
        await waitForRoute(page);
        const opener = page.locator('.essay-body figure button[aria-haspopup="dialog"]').first();
        await opener.scrollIntoViewIfNeeded();
        await opener.focus();
        try {
          await expect(opener).toBeInViewport();
          await expect.poll(() => opener.locator('img').evaluate((node) => node.naturalWidth)).toBeGreaterThan(0);
        } catch (error) {
          // Preserve the assertion/timeout. Native CI annotations must expose
          // whether this is routing, decoding, or lazy-image visibility; signed
          // artifact/log delivery is not always reachable from the repair lane.
          const image = await opener.locator('img').evaluate((node) => ({
            scrollY: window.scrollY, viewportHeight: innerHeight,
            src: node.src, currentSrc: node.currentSrc, complete: node.complete,
            naturalWidth: node.naturalWidth, loading: node.loading,
            state: node.dataset.imageState,
            rect: node.getBoundingClientRect().toJSON(),
            ancestors: [node, node.parentElement, node.closest('figure')].map((element) => {
              const css = getComputedStyle(element);
              return { tag: element.tagName, contentVisibility: css.contentVisibility,
                visibility: css.visibility, opacity: css.opacity, transform: css.transform };
            }),
          }));
          const independentDecode = await page.evaluate(async (base64) => {
            const probe = new Image();
            probe.src = `data:image/webp;base64,${base64}`;
            return Promise.race([
              probe.decode().then(() => ({ width: probe.naturalWidth }), (error) => ({ error: String(error) })),
              new Promise((resolve) => setTimeout(() => resolve({ error: 'diagnostic decode pending after 2s' }), 2_000)),
            ]);
          }, fixture.toString('base64'));
          throw new Error(`${error.message}\nImage fixture diagnostics: ${JSON.stringify({
            fixtureBytes: fixture.length, fixtureRequests, failedImageRequests, image, independentDecode,
          })}`, { cause: error });
        }
        await opener.press('Enter');
        const dialog = page.getByRole('dialog').filter({ has: page.getByRole('button', { name: 'Закрыть изображение' }) });
        await expect(dialog).toBeVisible();
        await expect(dialog.getByRole('button', { name: 'Закрыть изображение' })).toBeFocused();
        await expect.poll(() => dialog.evaluate((node) => {
          const rect = node.getBoundingClientRect();
          return [rect.left, rect.top, rect.right - innerWidth, rect.bottom - innerHeight].map(Math.round);
        }), { timeout: 5_000, message: 'image dialog must cover the actual viewport, not its transformed article block' }).toEqual([0, 0, 0, 0]);
        const scrollY = await page.evaluate(() => Math.abs(Number.parseFloat(document.body.style.top || '0')));

        const viewerLayer = await dialog.evaluate((node) => Number(getComputedStyle(node).zIndex));
        await page.keyboard.press('Control+K');
        const search = page.getByRole('dialog', { name: 'Поиск по сайту' });
        await expect(search).toBeVisible();
        const input = search.getByRole('combobox', { name: 'Поисковый запрос' });
        await expect(input).toBeFocused();
        const searchLayer = await search.evaluate((node) => {
          for (let current = node; current; current = current.parentElement) {
            const z = getComputedStyle(current).zIndex;
            if (z !== 'auto') return Number(z);
          }
          return 0;
        });
        expect(searchLayer, 'nested search must paint above the body-level image dialog').toBeGreaterThan(viewerLayer);
        await expect.poll(() => input.evaluate((node) => {
          const r = node.getBoundingClientRect();
          return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === node;
        })).toBe(true);
        await page.keyboard.press('Escape');
        await expect(search).toBeHidden();
        await expect(dialog.getByRole('button', { name: 'Закрыть изображение' })).toBeFocused();
        // A true viewport backdrop must also receive clicks/taps outside the
        // article, rather than letting those reach header/dock controls.
        if (await page.evaluate(() => matchMedia('(pointer: coarse)').matches)) await page.touchscreen.tap(4, 4);
        else await page.mouse.click(4, 4);
        await expect(dialog).toBeHidden();
        await expect(opener).toBeFocused();
        await expect.poll(() => page.evaluate(() => window.scrollY)).toBeCloseTo(scrollY, 0);
        await expect.poll(() => page.evaluate(() => window.__TLP_OVERLAY_DEBUG?.depth)).toBe(0);
        expect(runtime.pageErrors).toEqual([]);
        expect(runtime.consoleErrors).toEqual([]);
      });
    });
  }
}

// This contract is deliberately local-only. It does not certify Worker/D1 or
// human Turnstile; the default QA build must expose its real local-mode status.
for (const theme of ['dark', 'light']) test.describe(`local community durability ${theme}`, () => {
  test.use({ colorScheme: theme, contextOptions: { reducedMotion: 'reduce' } });
  const text = 'Unicode QA 👨‍👩‍👧‍👦 е́  два пробела.\nВторая строка\tс табом и <b>не HTML</b>.';
  const storageKey = 'tlp-community-feedback:v3';
  const target = '[data-community-target="poet:alexander-pushkin"]';

  async function openLocalPanel(page) {
    await page.addInitScript(t => localStorage.setItem('tlp-theme-mode', t), theme);
    await page.goto(`${BASE_URL}/poets/alexander-pushkin`, { waitUntil: 'domcontentloaded' });
    await waitForRoute(page);
    const panel = page.locator(target);
    await expect(panel.getByText('Локальный режим: ответы сохраняются только в этом браузере.', { exact: true })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    return panel;
  }

  test('local Unicode comment survives reload without a duplicate or interpreted markup', async ({ page }, testInfo) => {
    const runtime = attachRuntimeDiagnostics(page);
    const writes = [];
    page.on('request', request => {
      if (request.method() === 'POST' && /\/v1\/(?:session|comments?|ratings?|helpful)(?:[/?]|$)/.test(request.url())) writes.push(request.url());
    });
    const panel = await openLocalPanel(page);
    await panel.getByPlaceholder('Ваше имя или псевдоним — необязательно').fill('Локальный QA');
    const editor = panel.getByPlaceholder('Что особенно точно, спорно, сильно или слабо?');
    await editor.fill(text);
    await editor.press('Control+Enter');
    await expect(editor).toHaveValue('');
    const saved = await page.evaluate(key => JSON.parse(localStorage.getItem(key)), storageKey);
    expect(saved.outbox).toEqual([]);
    expect(saved.localSnapshot.comments).toHaveLength(1);
    const entry = saved.localSnapshot.comments[0];
    expect(entry).toMatchObject({ text, author: 'Локальный QA', targetType: 'poet', targetId: 'alexander-pushkin' });

    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForRoute(page);
    const cards = page.locator(target).locator('[data-community-comment-id]');
    await expect(cards).toHaveCount(1);
    await expect(cards.first()).toHaveAttribute('data-community-comment-id', entry.id);
    const paint = await cards.locator('p').evaluate(node => ({ text: node.textContent, whiteSpace: getComputedStyle(node).whiteSpace, htmlElements: node.children.length }));
    expect(paint).toEqual({ text, whiteSpace: 'pre-wrap', htmlElements: 0 });
    const ink = await cards.locator('p').evaluate(node => {
      const probe = document.createElement('span');
      probe.style.color = 'var(--tlp-island-muted, var(--tlp-text-muted))';
      node.append(probe);
      const expected = getComputedStyle(probe).color;
      probe.remove();
      const style = getComputedStyle(node);
      return { color: style.color, fill: style.webkitTextFillColor, expected };
    });
    expect(ink.color, 'comment prose must own opaque theme-aware ink').toBe(ink.expected);
    expect(ink.fill, 'actual text fill must follow comment ink').toBe(ink.expected);
    expect(await contrastRatio(cards.locator('p')), 'rendered comment body contrast').toBeGreaterThanOrEqual(4.5);
    const cardText = await contrastMeasurements(cards.locator('div[title], time, span, button, p'), true);
    expect(cardText.length).toBeGreaterThanOrEqual(5);
    for (const { text: label, ratio } of cardText) {
      expect(ratio, `persisted comment metadata: ${label}`).toBeGreaterThanOrEqual(4.5);
    }
    const reloaded = await page.evaluate(key => JSON.parse(localStorage.getItem(key)), storageKey);
    expect(reloaded.localSnapshot.comments).toEqual([entry]);
    expect(reloaded.outbox).toEqual([]);
    expect(writes).toEqual([]);
    expect(runtime.pageErrors).toEqual([]);
    expect(runtime.consoleErrors).toEqual([]);
    await cards.first().screenshot({ path: path.join(ARTIFACT_DIR, `${testInfo.project.name}-${theme}-local-comment.png`) });
  });

  test('failed local persistence keeps the draft and never reports a saved comment', async ({ page }) => {
    const runtime = attachRuntimeDiagnostics(page);
    await page.addInitScript(key => {
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function (name, value) {
        if (this === localStorage && name === key) throw new DOMException('QA storage quota', 'QuotaExceededError');
        return original.call(this, name, value);
      };
    }, storageKey);
    const panel = await openLocalPanel(page);
    const editor = panel.getByPlaceholder('Что особенно точно, спорно, сильно или слабо?');
    await editor.fill(text);
    await expect(panel.getByRole('button', { name: 'Добавить комментарий', exact: true })).toBeEnabled();
    // The toast lasts 2.6s. Observe its real accessible DOM message before the
    // action, so a delayed browser round-trip cannot miss an already-gone alert.
    await panel.evaluate(node => {
      window.__qaLocalMessages = [];
      new MutationObserver(() => {
        for (const message of node.querySelectorAll('[role=alert], [role=status]')) {
          window.__qaLocalMessages.push(message.textContent);
        }
      }).observe(node, { childList: true, subtree: true, characterData: true });
    });
    await editor.press('Control+Enter');
    await expect.poll(() => page.evaluate(() => window.__qaLocalMessages)).toContain('Не удалось сохранить: локальное хранилище или очередь недоступны');
    expect(await page.evaluate(() => window.__qaLocalMessages)).not.toContain('Комментарий добавлен');
    await expect(editor).toHaveValue(text);
    await expect(panel.locator('[data-community-comment-id]')).toHaveCount(0);
    expect(await page.evaluate(key => localStorage.getItem(key), storageKey)).toBeNull();
    expect(runtime.pageErrors).toEqual([]);
    expect(runtime.consoleErrors).toEqual([]);
  });
});

test.describe('animated modal exit lifetime', () => {
  for (const surface of ['immersive-player', 'essay-image-lightbox']) {
    for (const reduced of [false, true]) {
      test(`${surface} retains focus and background ownership until exit ends; reduced=${reduced}`, async ({ page }, testInfo) => {
        await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' });
        const runtime = attachRuntimeDiagnostics(page);
        await page.addInitScript(() => {
          const state = { longTaskSupported: false, longTasks: [] };
          window.__tlpModalPerfDiagnostics = state;
          try {
            const supported = typeof PerformanceObserver !== 'undefined'
              ? PerformanceObserver.supportedEntryTypes ?? []
              : [];
            if (supported.includes('longtask')) {
              state.longTaskSupported = true;
              const observer = new PerformanceObserver(list => {
                for (const entry of list.getEntries()) {
                  state.longTasks.push({
                    startTime: Math.round(entry.startTime),
                    duration: Math.round(entry.duration),
                    name: entry.name,
                  });
                }
                if (state.longTasks.length > 20) state.longTasks.splice(0, state.longTasks.length - 20);
              });
              observer.observe({ type: 'longtask', buffered: true });
            }
          } catch {
            // WebKit may not expose the Long Tasks API; resource and image state
            // below remain available as independent first-use diagnostics.
          }
        });
        const touch = testInfo.project.name === 'android-pixel7' || testInfo.project.name === 'iphone-safari';
        let opener;
        if (surface === 'immersive-player') {
          await page.goto(`${BASE_URL}/music`, {waitUntil:'domcontentloaded'});
          await waitForRoute(page);
          opener = page.getByRole('button',{name:'Погружение'}).first();
        } else {
          await page.goto(`${BASE_URL}/essays/yesenin-duncan-first-meeting-documents`, {waitUntil:'domcontentloaded'});
          await waitForRoute(page);
          opener = page.getByRole('button',{name:/^Увеличить изображение:/}).first();
        }
        await opener.scrollIntoViewIfNeeded();
        await opener.focus();
        if (touch) await opener.tap(); else await opener.click();

        const dialog = page.locator('[role="dialog"][aria-modal="true"]').first();
        await expect(dialog).toBeVisible();
        await expect.poll(() => page.evaluate(() => window.__TLP_OVERLAY_DEBUG?.topLabel)).toBe(surface);
        await expect.poll(() => dialog.evaluate(node => node.contains(document.activeElement))).toBe(true);

        // Natural exit must begin from an already painted, settled entrance.
        // Visibility/focus alone does not establish opacity: the separate
        // interrupted-entrance regression below covers closing mid-entry.
        // Browser-local rAF observation avoids Node/WebKit round-trip sleeps.
        const entrance = await dialog.evaluate(node => new Promise((resolve, reject) => {
          const started = performance.now();
          let frame = 0;
          let previous = started;
          let samples = 0;
          let maxGap = 0;
          let stable = 0;
          let last = null;
          const diagnostics = () => {
            const images = Array.from(document.images).map(image => {
              const rect = image.getBoundingClientRect();
              return {
                src: image.currentSrc || image.src,
                complete: image.complete,
                naturalWidth: image.naturalWidth,
                loading: image.loading,
                decoding: image.decoding,
                visible: rect.width > 0 && rect.height > 0,
                inDialog: node.contains(image),
              };
            }).filter(image => image.visible || image.inDialog).slice(-16);
            const imageResources = performance.getEntriesByType('resource')
              .filter(entry => entry.initiatorType === 'img' || ['.avif', '.webp', '.png', '.jpg', '.jpeg'].some(extension => entry.name.toLowerCase().includes(extension)))
              .slice(-16)
              .map(entry => ({
                name: entry.name.split('/').pop(),
                startTime: Math.round(entry.startTime),
                duration: Math.round(entry.duration),
                transferSize: entry.transferSize,
                encodedBodySize: entry.encodedBodySize,
                decodedBodySize: entry.decodedBodySize,
              }));
            const perf = window.__tlpModalPerfDiagnostics;
            return {
              visibility: document.visibilityState,
              hasFocus: document.hasFocus(),
              longTaskSupported: perf?.longTaskSupported ?? false,
              longTasks: perf?.longTasks?.slice(-12) ?? [],
              images,
              imageResources,
            };
          };
          const finish = () => {
            cancelAnimationFrame(frame);
            clearTimeout(deadline);
          };
          const deadline = setTimeout(() => {
            finish();
            reject(new Error('Natural exit entrance never became paint-ready: ' + JSON.stringify({
              samples, maxGap, elapsed: performance.now() - started, last, diagnostics: diagnostics(),
            })));
          }, 5000);
          const observe = () => {
            const now = performance.now();
            maxGap = Math.max(maxGap, now - previous);
            previous = now;
            samples++;
            const opacity = Number(getComputedStyle(node).opacity);
            const runningOpacity = node.getAnimations().filter(animation =>
              (animation.pending || animation.playState === 'running') &&
              animation.effect?.getKeyframes().some(keyframe => keyframe.opacity !== undefined));
            last = { opacity, activeOpacityAnimations: runningOpacity.length,
              visibility: document.visibilityState, hasFocus: document.hasFocus(), connected: node.isConnected };
            stable = node.isConnected && document.visibilityState === 'visible' &&
              opacity >= 0.99 && runningOpacity.length === 0 ? stable + 1 : 0;
            // Preserve the certified entrance invariant: three consecutive
            // visible, opaque, animation-free frames within the existing deadline.
            // A sparse RAF cadence is a runtime performance signal, not a reason
            // to waive the third observation.
            if (stable >= 3) {
              finish();
              resolve({ samples, maxGap, elapsed: now - started, last, diagnostics: diagnostics() });
            } else frame = requestAnimationFrame(observe);
          };
          frame = requestAnimationFrame(observe);
        }));
        console.log('NATURAL_ENTRANCE_READY', JSON.stringify({ surface, reduced, entrance }));

        await page.evaluate(() => {
          window.__tlpExitDone = false;
          const dialogNode = document.querySelector('[role="dialog"][aria-modal="true"]');
          const root = document.getElementById('root');
          if (!dialogNode?.isConnected || !dialogNode.parentNode || !root) {
            throw new Error('Cannot certify exit: modal or accessibility root is detached');
          }

          const trace = window.__tlpExitTiming = {
            installed: performance.now(),
            keydown: null,
            unmounted: null,
            unmountState: null,
            visibility: document.visibilityState,
            animations: [],
            leaseMutations: [],
            focusEscapes: [],
            frames: [],
          };
          const snapshot = () => ({
            t: performance.now(),
            connected: dialogNode.isConnected,
            opacity: dialogNode.isConnected ? getComputedStyle(dialogNode).opacity : null,
            visibility: document.visibilityState,
            depth: window.__TLP_OVERLAY_DEBUG?.depth ?? null,
            inert: root.inert,
            hidden: root.getAttribute('aria-hidden'),
            position: document.body.style.position,
            focusInside: dialogNode.contains(document.activeElement),
          });
          let frameHandle = null;
          const sampleExitFrame = () => {
            if (!dialogNode.isConnected) return;
            trace.frames.push(snapshot());
            frameHandle = requestAnimationFrame(sampleExitFrame);
          };
          const onEscape = (event) => {
            if (event.key === 'Escape' && trace.keydown === null) {
              trace.keydown = performance.now();
            }
          };
          const onFocusIn = (event) => {
            if (dialogNode.isConnected && !dialogNode.contains(event.target)) {
              trace.focusEscapes.push({
                ...snapshot(),
                target: event.target instanceof HTMLElement
                  ? { tagName: event.target.tagName, id: event.target.id, ariaLabel: event.target.getAttribute('aria-label') }
                  : null,
              });
            }
          };
          window.addEventListener('keydown', onEscape, { capture: true });
          document.addEventListener('focusin', onFocusIn, true);

          const animate = dialogNode.animate.bind(dialogNode);
          dialogNode.animate = (...args) => {
            const animation = animate(...args);
            const entry = {
              started: performance.now(),
              duration: animation.effect?.getComputedTiming().duration,
              keyframes: animation.effect?.getKeyframes().map((frame) => ({
                opacity: frame.opacity,
                offset: frame.offset,
              })),
              finishEvent: null,
              finishState: null,
              finished: null,
              finishedState: null,
              cancelled: null,
            };
            trace.animations.push(entry);
            // Register before the component's completion listener so this
            // captures the overlay lease at the exact native finish event.
            animation.addEventListener('finish', () => {
              entry.finishEvent = performance.now();
              entry.finishState = snapshot();
            }, { once: true });
            void animation.finished.then(
              () => {
                entry.finished = performance.now();
                entry.finishedState = snapshot();
              },
              () => { entry.cancelled = performance.now(); },
            );
            return animation;
          };

          let resolveUnmount;
          let parentObserver;
          let leaseObserver;
          window.__tlpExitCompletion = new Promise((resolve) => {
            resolveUnmount = resolve;
          });
          const finishUnmount = () => {
            if (window.__tlpExitDone) return;
            window.__tlpExitDone = true;
            trace.unmounted = performance.now();
            trace.unmountState = snapshot();
            if (frameHandle !== null) cancelAnimationFrame(frameHandle);
            parentObserver?.disconnect();
            leaseObserver?.disconnect();
            document.removeEventListener('focusin', onFocusIn, true);
            window.removeEventListener('keydown', onEscape, { capture: true });
            resolveUnmount();
          };

          // Observe the lock owners, not animation frames. This detects an
          // early accessibility/scroll unlock even if WebKit skips paints.
          leaseObserver = new MutationObserver((records) => {
            for (const record of records) {
              trace.leaseMutations.push({
                at: performance.now(),
                target: record.target === root ? 'root' : 'body',
                attribute: record.attributeName,
                oldValue: record.oldValue,
                currentValue: record.target instanceof Element
                  ? record.target.getAttribute(record.attributeName)
                  : null,
                state: snapshot(),
              });
            }
          });
          leaseObserver.observe(root, {
            attributes: true,
            attributeFilter: ['inert', 'aria-hidden'],
            attributeOldValue: true,
          });
          leaseObserver.observe(document.body, {
            attributes: true,
            attributeFilter: ['style'],
            attributeOldValue: true,
          });

          parentObserver = new MutationObserver(() => {
            if (!dialogNode.isConnected) finishUnmount();
          });
          parentObserver.observe(dialogNode.parentNode, { childList: true });

          // Match the established lifetime contour: observe the already-open
          // dialog before sending Escape, then sample the same node until
          // unmount. The baseline must be a real rAF callback, not a synthetic
          // sample added after the fact. Do not pause or extend the animation.
          return new Promise(resolve => {
            frameHandle = requestAnimationFrame(() => {
              sampleExitFrame();
              resolve();
            });
          });
        });
        const escapeCountBefore = await page.evaluate(() => window.__TLP_OVERLAY_DEBUG?.escapeCount);
        await page.keyboard.press('Escape');
        await page.evaluate(async () => {
          // Use a browser-local event promise, not repeated protocol polling.
          // The same five-second bound remains and a failure includes the
          // actual overlay stack, Escape reception and animation state.
          let timeout;
          try {
            await Promise.race([
              window.__tlpExitCompletion,
              new Promise((_, reject) => {
                timeout = window.setTimeout(() => {
                  const node = document.querySelector('[role="dialog"][aria-modal="true"]');
                  reject(new Error('Modal failed to unmount after Escape: ' + JSON.stringify({
                    overlay: window.__TLP_OVERLAY_DEBUG,
                    connected: node?.isConnected,
                    focusTag: document.activeElement?.tagName,
                    leaseMutations: window.__tlpExitTiming?.leaseMutations,
                    focusEscapes: window.__tlpExitTiming?.focusEscapes,
                    timing: window.__tlpExitTiming,
                  })));
                }, 5000);
              }),
            ]);
          } finally {
            window.clearTimeout(timeout);
          }
        });
        const escapeCountAfter = await page.evaluate(() => window.__TLP_OVERLAY_DEBUG?.escapeCount);
        expect(escapeCountAfter, 'Escape must be received by the topmost dialog').toBeGreaterThan(escapeCountBefore);
        const timing = await page.evaluate(() => window.__tlpExitTiming);
        const exitAnimations = timing.animations.filter((animation) =>
          Array.isArray(animation.keyframes) &&
          animation.keyframes.some((frame) => frame.opacity !== undefined) &&
          animation.keyframes.some((frame) => Number(frame.opacity) === 0)
        );
        const frames = timing.frames;
        const beforeEscape = frames.filter(frame => frame.t < timing.keydown);
        const afterEscape = frames.filter(frame => frame.t >= timing.keydown);
        const exitGaps = afterEscape.slice(1).map((frame, i) => frame.t - afterEscape[i].t);
        console.log('NATURAL_EXIT_TIMING', JSON.stringify({
          surface,
          reduced,
          timing,
          exitAnimations,
          beforeEscapeSamples: beforeEscape.length,
          afterEscapeSamples: afterEscape.length,
          maxAfterEscapeGap: Math.max(0, ...exitGaps),
        }));
        expect(timing.keydown, 'Escape must be observed before exit completion').not.toBeNull();
        expect(timing.unmounted, 'the exiting dialog must eventually unmount').not.toBeNull();
        expect(exitAnimations, 'the dialog must run one native opacity exit').toHaveLength(1);
        const exit = exitAnimations[0];
        expect(exit.duration, 'the native exit must have a real duration').toBeGreaterThan(0);
        expect(frames.length, 'exit must have connected frames with a live lease').toBeGreaterThan(2);
        expect(beforeEscape.some(frame => Number(frame.opacity) >= 0.99),
          'a real pre-Escape frame must establish the fully open dialog baseline').toBe(true);
        expect(afterEscape.length, 'at least two real frame observations must follow Escape').toBeGreaterThan(1);
        expect(frames.every((frame) =>
          frame.connected === true &&
          frame.visibility === 'visible' &&
          frame.depth === 1 &&
          frame.inert === true &&
          frame.hidden === 'true' &&
          frame.position === 'fixed' &&
          frame.focusInside === true
        ), 'no frame may expose focus or unlock a still-painted modal').toBe(true);
        expect(afterEscape.some((frame) => Number(frame.opacity) > 0.01),
          'natural exit must include painted frames before terminal opacity').toBe(true);
        const completionEvidence = [
          { at: exit.finishEvent, state: exit.finishState },
          { at: exit.finished, state: exit.finishedState },
        ].filter((item) => Number.isFinite(item.at) && item.state);
        const lockedCompletion = completionEvidence.find(({ state }) =>
          state.connected === true &&
          state.visibility === 'visible' &&
          state.depth === 1 &&
          state.inert === true &&
          state.hidden === 'true' &&
          state.position === 'fixed' &&
          state.focusInside === true
        );
        expect(lockedCompletion, 'the overlay lease must remain held through native animation completion').toBeTruthy();
        expect(timing.unmounted).toBeGreaterThanOrEqual(lockedCompletion.at);
        expect(Number(lockedCompletion.state.opacity), 'the exit must reach its terminal transparent state').toBeLessThanOrEqual(0.01);
        const prematureLeaseMutations = timing.leaseMutations.filter((change) =>
          change.state.connected === true &&
          change.at < timing.unmounted &&
          (change.state.depth !== 1 ||
            change.state.inert !== true ||
            change.state.hidden !== 'true' ||
            change.state.position !== 'fixed' ||
            change.state.focusInside !== true)
        );
        expect(prematureLeaseMutations, 'no accessibility or scroll lease may be released while the dialog remains mounted').toEqual([]);
        expect(timing.focusEscapes, 'focus must not leave the still-mounted dialog during exit').toEqual([]);
        await expect.poll(() => page.evaluate(() => window.__TLP_OVERLAY_DEBUG?.depth), {timeout:2000}).toBe(0);
        await expect.poll(() => page.evaluate(() => document.getElementById('root')?.inert)).toBe(false);
        // Tap does not guarantee keyboard focus on a button (notably WebKit).
        // The native-finish lease assertion above remains unconditional.
        if (touch) await expect(opener).toBeVisible();
        else await expect(opener).toBeFocused();
        expect(runtime.pageErrors).toEqual([]);
      });
    }
  }
});

// Keep the controlled interruption in the page task that creates the real
// exit animation. A protocol round trip can exceed the product's independent
// liveness deadline; do not extend that deadline to accommodate the test.
async function armInterruptedNativeExit(dialog, interruption) {
  await dialog.evaluate((node, kind) => {
    const animate = node.animate.bind(node);
    window.__qaInterruptedExitProof = null;
    node.animate = (...args) => {
      const animation = animate(...args);
      const frames = args[0];
      if (Array.isArray(frames) && typeof frames[0]?.opacity === 'number' && frames[1]?.opacity === 0) {
        animation.pause();
        window.__qaInterruptedExit = animation;
        // Native exit installs its finish/cancel/visibility handlers before
        // returning to this microtask. Record the actual pre-stimulus lease.
        queueMicrotask(() => {
          const root = document.getElementById('root');
          const overlay = window.__TLP_OVERLAY_DEBUG;
          const proof = {
            at: performance.now(),
            connected: node.isConnected,
            depth: overlay?.depth,
            topLabel: overlay?.topLabel,
            inert: root?.inert,
            ariaHidden: root?.getAttribute('aria-hidden'),
            position: document.body.style.position,
            stimulus: null,
            error: null,
          };
          window.__qaInterruptedExitProof = proof;
          if (!proof.connected || proof.depth !== 1 || proof.topLabel !== 'immersive-player' ||
              proof.inert !== true || proof.ariaHidden !== 'true' || proof.position !== 'fixed') return;
          try {
            if (kind === 'cancel') animation.cancel();
            else {
              // The visibility transition is injected; the animation and portal are real.
              Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
              document.dispatchEvent(new Event('visibilitychange'));
            }
            proof.stimulus = kind;
          } catch (error) { proof.error = String(error); }
        });
      }
      return animation;
    };
  }, interruption);
}

async function expectInterruptedNativeExit(page, interruption) {
  await expect.poll(() => page.evaluate(() => window.__qaInterruptedExitProof ?? null))
    .toMatchObject({
      connected: true, depth: 1, topLabel: 'immersive-player',
      inert: true, ariaHidden: 'true', position: 'fixed', stimulus: interruption, error: null,
    });
}

for (const interruption of ['cancel', 'hidden']) {
  test(`immersive native exit interruption releases the actual dialog and overlay lease: ${interruption}`, async ({ page }) => {
    const runtime = attachRuntimeDiagnostics(page);
    await page.goto(`${BASE_URL}/music`, { waitUntil: 'domcontentloaded' });
    await waitForRoute(page);
    const opener = page.getByRole('button', { name: 'Погружение' }).first();
    await opener.scrollIntoViewIfNeeded();
    await opener.focus();
    // This test certifies keyboard focus restoration; touch opening is covered separately.
    await expect(opener).toBeFocused();
    await opener.press('Enter');
    const dialog = page.locator('[role="dialog"][aria-labelledby="immersive-track-title"]');
    await expect(dialog).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.__TLP_OVERLAY_DEBUG?.topLabel)).toBe('immersive-player');

    await armInterruptedNativeExit(dialog, interruption);
    const close = dialog.getByRole('button', { name: 'Выйти' });
    await close.press('Enter');
    await expectInterruptedNativeExit(page, interruption);
    await expect(dialog).toHaveCount(0, { timeout: 5000 });
    await expect.poll(() => page.evaluate(() => window.__TLP_OVERLAY_DEBUG?.depth)).toBe(0);
    await expect.poll(() => page.evaluate(() => document.getElementById('root').inert)).toBe(false);
    await expect(opener).toBeFocused();
    expect(runtime.pageErrors).toEqual([]);
  });
}

// Keep Playwright actionability checks. Record actual browser input separately
// from focus: element.focus() alone must never satisfy either touch assertion.
async function observeDialogTouch(target, side) {
  await target.evaluate((node, side) => {
    const events = (window.__qaDialogTouch ??= {});
    events[side] = [];
    for (const type of ['touchstart', 'touchend', 'click']) {
      node.addEventListener(type, event => {
        events[side].push({ type, trusted: event.isTrusted, at: performance.now() });
      }, { capture: true, passive: true });
    }
  }, side);
}

for (const interruption of ['cancel', 'hidden']) {
  test(`touch activation interrupted native exit releases the actual dialog and overlay lease: ${interruption}`, async ({ page, hasTouch }, testInfo) => {
    test.skip(!hasTouch, 'Touch activation requires a touch-enabled project');
    const runtime = attachRuntimeDiagnostics(page);
    await page.goto(`${BASE_URL}/music`, { waitUntil: 'domcontentloaded' });
    await waitForRoute(page);
    const opener = page.getByRole('button', { name: 'Погружение' }).first();
    // Put the control in the viewport without starting a smooth scroll. The
    // trusted taps below still require visible, stable, unobstructed buttons.
    await opener.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await opener.focus();
    await observeDialogTouch(opener, 'open');
    await expect(opener).toBeFocused();
    await opener.evaluate(node => {
      window.__qaTouchFocus = [];
      for (const type of ['pointerdown', 'focusout', 'click']) {
        node.addEventListener(type, () => window.__qaTouchFocus.push({
          type, active: document.activeElement?.tagName, opener: document.activeElement === node
        }), { capture: true });
      }
    });
    await opener.tap();
    const dialog = page.locator('[role="dialog"][aria-labelledby="immersive-track-title"]');
    await expect(dialog).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.__TLP_OVERLAY_DEBUG?.topLabel)).toBe('immersive-player');

    await armInterruptedNativeExit(dialog, interruption);
    const close = dialog.getByRole('button', { name: 'Выйти' });
    await observeDialogTouch(close, 'close');
    await close.tap();
    await expectInterruptedNativeExit(page, interruption);
    await expect(dialog).toHaveCount(0, { timeout: 5000 });
    await expect.poll(() => page.evaluate(() => window.__TLP_OVERLAY_DEBUG?.depth)).toBe(0);
    const releaseState = await page.evaluate(() => {
      const root = document.getElementById('root');
      return {
        rootInert: root?.inert ?? null,
        rootInertAttribute: root?.getAttribute('inert'),
        rootAriaHidden: root?.getAttribute('aria-hidden'),
        overlay: window.__TLP_OVERLAY_DEBUG,
        inertNodes: [...document.querySelectorAll('[inert]')].map(node => ({
          tag: node.tagName, id: node.id, className: typeof node.className === 'string' ? node.className : '',
          ariaHidden: node.getAttribute('aria-hidden'),
        })),
      };
    });
    console.log('TOUCH_OVERLAY_RELEASE_STATE', JSON.stringify(releaseState));
    await expect.poll(() => page.evaluate(() => document.getElementById('root').inert)).toBe(false);
    await expect(opener).toBeFocused();
    expect(await page.evaluate(() => Boolean(document.activeElement?.closest('[inert], [aria-hidden="true"]')))).toBe(false);
    const events = await page.evaluate(() => window.__qaDialogTouch);
    await testInfo.attach('native-dialog-touch.json', {
      body: JSON.stringify(events), contentType: 'application/json',
    });
    for (const side of ['open', 'close']) {
      expect(events[side].map(event => event.type)).toEqual(['touchstart', 'touchend', 'click']);
      expect(events[side].every(event => event.trusted)).toBe(true);
    }
    console.log('TOUCH_FOCUS', JSON.stringify(await page.evaluate(() => ({ events: window.__qaTouchFocus, final: document.activeElement?.tagName }))));
    expect(runtime.pageErrors).toEqual([]);
  });
}

test('mini player restores the explicit immersive invoker after native exit', async ({ page, hasTouch }, testInfo) => {
  await page.goto(`${BASE_URL}/music`, { waitUntil: 'domcontentloaded' });
  await waitForRoute(page);

  // Seed the mini player through the ordinary play control. This exercises the
  // same current-track transition without paying for a throwaway immersive
  // open/close cycle before the actual mini-invoker regression.
  const featuredPlay = page.getByRole('button', { name: 'Воспроизвести трек' }).first();
  await expect(featuredPlay).toBeVisible();
  await featuredPlay.click();

  const mini = page.locator('.global-audio-mini').getByRole('button', { name: 'Открыть режим погружения' });
  await expect(mini).toBeVisible({ timeout: 15_000 });
  const track = await mini.getAttribute('data-mini-immersive-track');
  expect(track).toBeTruthy();
  const original = await mini.elementHandle();
  expect(original).not.toBeNull();
  const originalHtml = await original.evaluate(node => node.outerHTML);

  const dialog = page.locator('[role="dialog"][aria-labelledby="immersive-track-title"]');
  let phase = 'activation';
  try {
    if (hasTouch) await mini.tap();
    else {
      await mini.focus();
      await mini.press('Enter');
    }
    await expect(dialog).toBeVisible();
    await expect.poll(() => dialog.evaluate(node => node.contains(document.activeElement))).toBe(true);
    // The mini button must actually leave the DOM. Otherwise focus restoration
    // can accidentally pass by returning to the still-connected old node.
    phase = 'mini-detach';
    await expect.poll(() => original.evaluate(node => node.isConnected), { timeout: 10_000 }).toBe(false);
    phase = 'dialog-entrance';
    // Playwright visibility alone accepts opacity zero. Keep a real entrance
    // gate before Escape, then capture pixels without fast-forwarding animation.
    await expect.poll(() => dialog.evaluate(node => Number(getComputedStyle(node).opacity)), { timeout: 5_000 }).toBe(1);
    await testInfo.attach('mini-player-immersive-entrance.png', {
      body: await page.screenshot({ timeout: 5_000 }), contentType: 'image/png',
    });

    const overlayBefore = await page.evaluate(() => ({
      escapeCount: window.__TLP_OVERLAY_DEBUG?.escapeCount ?? 0,
      topLabel: window.__TLP_OVERLAY_DEBUG?.topLabel ?? null,
    }));
    expect(overlayBefore.topLabel).toBeTruthy();
    phase = 'native-exit';
    await page.keyboard.press('Escape');

    // Prove the Escape reached the currently topmost immersive overlay,
    // then keep the native exit and final overlay-unlock limits strict.
    await expect.poll(() => page.evaluate(() => ({
      escapeCount: window.__TLP_OVERLAY_DEBUG?.escapeCount ?? 0,
      lastEscapeLabel: window.__TLP_OVERLAY_DEBUG?.lastEscapeLabel ?? null,
    })), { timeout: 5_000 }).toEqual({
      escapeCount: overlayBefore.escapeCount + 1,
      lastEscapeLabel: overlayBefore.topLabel,
    });
    await expect(dialog).toHaveCount(0, { timeout: 20_000 });
    await expect.poll(() => page.evaluate(() => window.__TLP_OVERLAY_DEBUG?.depth ?? -1), { timeout: 5_000 }).toBe(0);
    await expect(mini).toBeVisible();
    await expect(mini).toHaveAttribute('data-mini-immersive-track', track);
    await expect(mini).toBeFocused();
    expect(await original.evaluate(node => node.isConnected)).toBe(false);
  } catch (error) {
    const originalConnected = await original.evaluate(node => node.isConnected).catch(() => null);
    const diagnostic = await page.evaluate(({ expectedTrack, originalConnected, originalHtml, phase }) => {
      const dialogNode = document.querySelector('[role="dialog"][aria-labelledby="immersive-track-title"]');
      const miniNodes = [...document.querySelectorAll('.global-audio-mini')];
      const invokers = [...document.querySelectorAll('.global-audio-mini [data-mini-immersive-track]')];
      const describe = (element) => element instanceof HTMLElement ? {
        connected: element.isConnected,
        opacity: getComputedStyle(element).opacity,
        inlineStyle: element.getAttribute('style'),
        className: typeof element.className === 'string' ? element.className : '',
        animations: element.getAnimations().map(animation => ({
          playState: animation.playState,
          currentTime: animation.currentTime,
          pending: animation.pending,
          progress: animation.effect?.getComputedTiming?.().progress ?? null,
        })),
      } : null;
      const active = document.activeElement;
      return {
        at: performance.now(),
        visibility: document.visibilityState,
        focused: document.hasFocus(),
        phase,
        expectedTrack,
        originalConnected,
        originalHtml,
        modalOpen: window.__TLP_MODAL_OPEN ?? null,
        overlay: window.__TLP_OVERLAY_DEBUG ? { ...window.__TLP_OVERLAY_DEBUG } : null,
        dialog: describe(dialogNode),
        miniNodes: miniNodes.map(node => ({ ...describe(node), html: node.outerHTML })),
        invokers: invokers.map(node => ({
          ...describe(node),
          track: node.getAttribute('data-mini-immersive-track'),
          isFocused: node === active,
          html: node.outerHTML,
        })),
        root: {
          inert: document.getElementById('root')?.inert ?? null,
          ariaHidden: document.getElementById('root')?.getAttribute('aria-hidden') ?? null,
        },
        activeElement: active instanceof HTMLElement ? {
          tagName: active.tagName,
          id: active.id,
          ariaLabel: active.getAttribute('aria-label'),
          insideDialog: Boolean(dialogNode?.contains(active)),
          connected: active.isConnected,
        } : null,
      };
    }, { expectedTrack: track, originalConnected, originalHtml, phase }).catch(captureError => ({ captureError: String(captureError) }));
    const body = JSON.stringify(diagnostic, null, 2);
    console.error('MINI_PLAYER_FINAL_RELEASE_FAILURE', body);
    try {
      await testInfo.attach('mini-player-final-release-failure.json', { body, contentType: 'application/json' });
      await testInfo.attach('mini-player-final-release-failure.png', { body: await page.screenshot(), contentType: 'image/png' });
    } catch (attachError) {
      console.error('MINI_PLAYER_FINAL_RELEASE_ATTACH_FAILED', String(attachError));
    }
    throw error;
  } finally {
    await original.dispose();
  }
});
test('new reader focus survives dialog cleanup', async ({ page }, testInfo) => {
  await page.goto(`${BASE_URL}/music`, { waitUntil: 'domcontentloaded' });
  await waitForRoute(page);
  const opener = page.getByRole('button', { name: 'Погружение' }).first();
  await opener.press('Enter');
  const dialog = page.locator('[role="dialog"][aria-labelledby="immersive-track-title"]');
  await expect(dialog).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.getElementById('root').inert)).toBe(true);
  await expect.poll(() => dialog.evaluate(node => node.contains(document.activeElement))).toBe(true);
  await page.evaluate(() => {
    window.__qaFocusCleanup = { before: performance.now(), overlayBefore: { ...window.__TLP_OVERLAY_DEBUG }, events: [] };
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      window.__qaFocusCleanup.events.push({
        at: performance.now(), trusted: event.isTrusted, defaultPrevented: event.defaultPrevented,
        overlay: { ...window.__TLP_OVERLAY_DEBUG },
      });
    }, true);
    const root = document.getElementById('root');
    const destination = document.getElementById('main-content');
    window.__qaNewFocus = new Promise(resolve => {
      const observer = new MutationObserver(() => {
        if (root.inert) return;
        observer.disconnect();
        destination.focus({ preventScroll: true });
        const received = document.activeElement === destination;
        window.__qaFocusCleanup.release = { at: performance.now(), received };
        requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() =>
          resolve({ received, retained: document.activeElement === destination }))));
      });
      observer.observe(root, { attributes: true, attributeFilter: ['inert'] });
    });
  });
  await page.keyboard.press('Escape');
  try {
    await expect(dialog).toHaveCount(0);
  } catch (error) {
    const diagnostic = await page.evaluate(() => {
      const node = document.querySelector('[aria-labelledby="immersive-track-title"]');
      const active = document.activeElement;
      return {
        at: performance.now(), trace: window.__qaFocusCleanup,
        overlay: window.__TLP_OVERLAY_DEBUG ?? null,
        inert: document.getElementById('root')?.inert,
        miniPresent: Boolean(document.querySelector('.global-audio-mini')),
        focused: active instanceof HTMLElement ? { id: active.id, tag: active.tagName, insideDialog: Boolean(node?.contains(active)) } : null,
        dialog: node ? { opacity: getComputedStyle(node).opacity, animations: node.getAnimations().map(animation => ({
          state: animation.playState, pending: animation.pending, currentTime: animation.currentTime,
        })) } : null,
      };
    }).catch(captureError => ({ captureError: String(captureError) }));
    const body = JSON.stringify(diagnostic, null, 2);
    console.error('NEW_READER_FOCUS_CLEANUP_FAILURE', body);
    await testInfo.attach('new-reader-focus-cleanup-failure.json', { body, contentType: 'application/json' });
    throw error;
  }
  const proof = await page.evaluate(() => window.__qaNewFocus);
  expect(proof).toEqual({ received: true, retained: true });
  await expect(page.locator('#main-content')).toBeFocused();
});
test('stable overlay isolation does not flicker during player updates', async ({ page }) => {
  await page.goto(`${BASE_URL}/music`, { waitUntil: 'domcontentloaded' });
  await waitForRoute(page);
  await page.getByRole('button', { name: 'Погружение' }).first().click();
  const dialog = page.locator('[role="dialog"][aria-labelledby="immersive-track-title"]');
  await expect(dialog).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.getElementById('root').inert)).toBe(true);
  const mute = dialog.getByRole('button', { name: /Включить звук|Выключить звук/ });
  await mute.focus();
  await expect(mute).toBeFocused();
  await page.evaluate(() => {
    window.__qaIsolationChanges = [];
    const root = document.getElementById('root');
    const observer = new MutationObserver(records => {
      window.__qaIsolationChanges.push(...records.map(record => ({ name: record.attributeName, old: record.oldValue })));
    });
    observer.observe(root, { attributes: true, attributeFilter: ['inert', 'aria-hidden'], attributeOldValue: true });
  });
  const initial = await mute.getAttribute('aria-label');
  await mute.press('Enter');
  await expect(mute).not.toHaveAttribute('aria-label', initial);
  await mute.press('Enter');
  await expect(mute).toHaveAttribute('aria-label', initial);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(mute).toBeFocused();
  expect(await page.evaluate(() => window.__qaIsolationChanges)).toEqual([]);
  await expect.poll(() => page.evaluate(() => document.getElementById('root').inert)).toBe(true);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.getElementById('root').inert)).toBe(false);
});

test('immersive exit survives lost native completion without early overlay release', async ({ page }, testInfo) => {
  await page.goto(`${BASE_URL}/music`, { waitUntil: 'domcontentloaded' });
  await waitForRoute(page);
  const opener = page.getByRole('button', { name: 'Погружение' }).first();
  await page.evaluate(() => {
    window.__qaInputTrace = [];
    for (const type of ['keydown', 'keyup', 'pointerdown', 'pointerup', 'touchstart', 'touchend', 'click']) {
      document.addEventListener(type, (event) => {
        if (event.type === 'keydown' && !['Enter', 'Escape'].includes(event.key)) return;
        const target = event.target instanceof Element ? event.target.closest('button, [role="button"]') : null;
        window.__qaInputTrace.push({
          type: event.type,
          key: event instanceof KeyboardEvent ? event.key : null,
          pointerType: event instanceof PointerEvent ? event.pointerType : null,
          time: Math.round(performance.now()),
          isTrusted: event.isTrusted,
          defaultPrevented: event.defaultPrevented,
          target: target ? {
            tagName: target.tagName,
            id: target.id,
            ariaLabel: target.getAttribute('aria-label'),
            text: (target.textContent ?? '').trim().slice(0, 80),
          } : null,
        });
      }, true);
    }
  });
  await opener.press('Enter');
  const dialog = page.locator('[role="dialog"][aria-labelledby="immersive-track-title"]');
  await expect(dialog).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.__TLP_OVERLAY_DEBUG?.topLabel)).toBe('immersive-player');
  // Escape must originate inside the active dialog, not the now-inert invoker.
  await expect.poll(() => dialog.evaluate(node => node.contains(document.activeElement))).toBe(true);
  await dialog.evaluate(node => {
    const nativeAnimate = node.animate.bind(node);
    node.animate = (...args) => {
      const animation = nativeAnimate(...args);
      if (!Array.isArray(args[0]) || args[0][1]?.opacity !== 0) return animation;
      animation.pause();
      Object.defineProperty(animation, 'finished', { configurable: true, value: new Promise(() => {}) });
      const finish = animation.finish.bind(animation);
      window.__qaStalledNativeExit = { start: performance.now(), forced: null, animation };
      animation.finish = () => {
        window.__qaStalledNativeExit.forced = {
          elapsed: performance.now() - window.__qaStalledNativeExit.start,
          connected: node.isConnected,
          opacity: getComputedStyle(node).opacity,
          depth: window.__TLP_OVERLAY_DEBUG?.depth,
          inert: document.getElementById('root').inert,
        };
        finish();
      };
      return animation;
    };
  });
  await page.evaluate(() => {
    window.__qaEscapeObservation = [];
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      window.__qaEscapeObservation.push({
        defaultPrevented: event.defaultPrevented,
        modalOpen: window.__TLP_MODAL_OPEN ?? null,
        overlay: window.__TLP_OVERLAY_DEBUG ? { ...window.__TLP_OVERLAY_DEBUG } : null,
      });
    }, true);
  });
  await page.keyboard.press('Escape');
  try {
    await expect(dialog).toHaveCount(0, { timeout: 5000 });
  } catch (error) {
    const diagnostic = await page.evaluate(() => {
      const node = document.querySelector('[role="dialog"][aria-labelledby="immersive-track-title"]');
      const root = document.getElementById('root');
      const summarizeAnimation = (animation) => {
        if (!animation) return null;
        const timing = animation.effect?.getComputedTiming?.();
        return {
          playState: animation.playState,
          currentTime: animation.currentTime,
          playbackRate: animation.playbackRate,
          pending: animation.pending,
          timing: timing ? {
            duration: timing.duration,
            progress: timing.progress,
            endTime: timing.endTime,
          } : null,
        };
      };
      return {
        visibilityState: document.visibilityState,
        modalOpen: window.__TLP_MODAL_OPEN ?? null,
        inputTrace: window.__qaInputTrace ?? [],
        escapeObservation: window.__qaEscapeObservation ?? [],
        overlay: window.__TLP_OVERLAY_DEBUG ? { ...window.__TLP_OVERLAY_DEBUG } : null,
        stalledExit: window.__qaStalledNativeExit ? {
          start: window.__qaStalledNativeExit.start,
          forced: window.__qaStalledNativeExit.forced,
          animation: summarizeAnimation(window.__qaStalledNativeExit.animation),
        } : null,
        dialog: node ? {
          connected: node.isConnected,
          opacity: getComputedStyle(node).opacity,
          inlineStyle: node.getAttribute('style'),
          animations: node.getAnimations().map(summarizeAnimation),
        } : null,
        root: root ? { inert: root.inert, ariaHidden: root.getAttribute('aria-hidden') } : null,
        activeElement: document.activeElement instanceof HTMLElement ? {
          tagName: document.activeElement.tagName,
          id: document.activeElement.id,
          ariaLabel: document.activeElement.getAttribute('aria-label'),
          insideDialog: Boolean(node?.contains(document.activeElement)),
        } : null,
      };
    });
    const body = JSON.stringify(diagnostic, null, 2);
    try {
      await testInfo.attach('immersive-lost-completion-failure.json', { body, contentType: 'application/json' });
    } catch (attachError) {
      console.error('IMMERSIVE_LOST_COMPLETION_ATTACH_FAILED', String(attachError));
    }
    console.error('IMMERSIVE_LOST_COMPLETION_FAILURE', body);
    throw error;
  }
  const proof = await page.evaluate(() => window.__qaStalledNativeExit?.forced);
  expect(proof).toBeTruthy();
  expect(proof.elapsed).toBeGreaterThanOrEqual(1750);
  expect(proof).toMatchObject({ connected: true, opacity: '0', depth: 1, inert: true });
  await expect.poll(() => page.evaluate(() => window.__TLP_OVERLAY_DEBUG?.depth)).toBe(0);
  await expect.poll(() => page.evaluate(() => document.getElementById('root').inert)).toBe(false);
  await expect(opener).toBeFocused();
});

test('immersive entrance survives lost native completion without releasing overlay', async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    const nativeAnimate = Element.prototype.animate;
    Element.prototype.animate = function (...args) {
      const animation = nativeAnimate.apply(this, args);
      const frames = args[0];
      if (this.getAttribute('aria-labelledby') !== 'immersive-track-title' ||
          !Array.isArray(frames) || frames[0]?.opacity !== 0 || frames[1]?.opacity !== 1) return animation;
      animation.pause();
      animation.currentTime = 0;
      Object.defineProperty(animation, 'finished', { configurable: true, value: new Promise(() => {}) });
      const cancel = animation.cancel.bind(animation);
      const probe = { start: performance.now(), forced: null };
      window.__qaStalledEntrance = probe;
      animation.cancel = () => {
        probe.forced ??= {
          elapsed: performance.now() - probe.start,
          connected: this.isConnected,
          depth: window.__TLP_OVERLAY_DEBUG?.depth,
          inert: document.getElementById('root')?.inert,
        };
        cancel();
      };
      return animation;
    };
  });
  await page.goto(`${BASE_URL}/music`, { waitUntil: 'domcontentloaded' });
  await waitForRoute(page);
  const opener = page.getByRole('button', { name: 'Погружение' }).first();
  await opener.press('Enter');
  const dialog = page.locator('[role="dialog"][aria-labelledby="immersive-track-title"]');
  await expect(dialog).toBeVisible();
  await expect.poll(() => dialog.evaluate(node => ({
    forced: Boolean(window.__qaStalledEntrance?.forced),
    opacity: Number(getComputedStyle(node).opacity),
    focused: node.contains(document.activeElement),
    locked: document.getElementById('root')?.inert,
  })), { timeout: 5_000 }).toEqual({ forced: true, opacity: 1, focused: true, locked: true });
  const proof = await page.evaluate(() => window.__qaStalledEntrance.forced);
  expect(proof.elapsed).toBeGreaterThanOrEqual(1750);
  expect(proof).toMatchObject({ connected: true, depth: 1, inert: true });
  await testInfo.attach('immersive-recovered-entrance.png', {
    body: await page.screenshot({ timeout: 5_000 }), contentType: 'image/png',
  });
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0, { timeout: 5_000 });
  await expect.poll(() => page.evaluate(() => window.__TLP_OVERLAY_DEBUG?.depth)).toBe(0);
  await expect.poll(() => page.evaluate(() => document.getElementById('root').inert)).toBe(false);
  await expect(opener).toBeFocused();
});

test('immersive root reverses one native entrance without competing opacity writers', async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    const original = Element.prototype.animate;
    window.__qaRootFade = {
      entrance: null, exit: null, exitAnimation: null, escape: [],
      input: [], immersiveOpenAtExit: null, modalOpenAtExit: null,
      watchdog: null, entranceCancels: 0,
    };
    const captureInput = event => {
      const target = event.target instanceof Element ? event.target : null;
      const state = {
        type: event.type, at: performance.now(), trusted: event.isTrusted,
        key: event.key ?? null, button: event.button ?? null,
        pointerType: event.pointerType ?? null,
        target: target ? {
          tag: target.tagName, id: target.id,
          label: target.getAttribute('aria-label'),
          className: typeof target.className === 'string' ? target.className : '',
        } : null,
        focus: document.activeElement?.tagName,
        modalOpen: window.__TLP_MODAL_OPEN ?? null,
        overlay: window.__TLP_OVERLAY_DEBUG ?? null,
      };
      window.__qaRootFade.input.push(state);
      if (window.__qaRootFade.input.length > 24) window.__qaRootFade.input.shift();
      if (event.type === 'keydown' && event.key === 'Escape') window.__qaRootFade.escape.push(state);
    };
    for (const type of ['keydown', 'pointerdown', 'touchstart', 'click']) {
      window.addEventListener(type, captureInput, true);
    }
    Element.prototype.animate = function (...args) {
      const animation = original.apply(this, args);
      if (this.getAttribute('aria-labelledby') !== 'immersive-track-title' || !Array.isArray(args[0])) return animation;
      const frames = args[0];
      if (frames[0]?.opacity === 0 && frames[1]?.opacity === 1) {
        animation.pause();
        animation.currentTime = 180;
        const probe = window.__qaRootFade;
        probe.entrance = animation;
        const nativeCancel = animation.cancel.bind(animation);
        animation.cancel = () => {
          probe.entranceCancels += 1;
          nativeCancel();
        };
        // This fixture deliberately freezes the entrance at 180ms. Control
        // its corresponding liveness timer as well, so a slow Playwright
        // round trip cannot turn a reversal test into a recovery test.
        // The separate lost-completion test exercises the real watchdog.
        const nativeSetTimeout = window.setTimeout;
        window.setTimeout = function (callback, delay, ...args) {
          window.setTimeout = nativeSetTimeout;
          if (delay !== 1800 || typeof callback !== 'function') {
            probe.watchdogMismatch = delay;
            return nativeSetTimeout.call(window, callback, delay, ...args);
          }
          probe.watchdog = {
            delay, registered: performance.now(), dispatched: false,
            replay: () => callback(...args),
          };
          return nativeSetTimeout.call(window, () => {
            probe.watchdog.dispatched = true;
          }, delay);
        };
      } else if (frames[1]?.opacity === 0) {
        window.__qaRootFade.exitAnimation = animation;
        // The shared hook creates this root exit only after logicalOpen becomes
        // false. Record that source-derived state alongside the shared modal
        // flag so a retained-but-stuck portal can be distinguished from reopen.
        window.__qaRootFade.immersiveOpenAtExit = false;
        window.__qaRootFade.modalOpenAtExit = window.__TLP_MODAL_OPEN ?? null;
        window.__qaRootFade.exit = {
          from: frames[0]?.opacity,
          oldState: window.__qaRootFade.entrance?.playState,
          active: this.getAnimations().filter(item => item.playState !== 'idle').length,
          duration: animation.effect?.getComputedTiming().duration,
        };
      }
      return animation;
    };
  });
  await page.goto(`${BASE_URL}/music`, { waitUntil: 'domcontentloaded' });
  await waitForRoute(page);
  const opener = page.getByRole('button', { name: 'Погружение' }).first();
  await opener.evaluate(node => { window.__qaOriginalImmersiveOpener = node; });
  await page.evaluate(() => {
    window.__qaInputTrace = [];
    for (const type of ['keydown', 'keyup', 'pointerdown', 'pointerup', 'touchstart', 'touchend', 'click']) {
      document.addEventListener(type, (event) => {
        if (event.type === 'keydown' && !['Enter', 'Escape'].includes(event.key)) return;
        const target = event.target instanceof Element ? event.target.closest('button, [role="button"]') : null;
        window.__qaInputTrace.push({
          type: event.type,
          key: event instanceof KeyboardEvent ? event.key : null,
          pointerType: event instanceof PointerEvent ? event.pointerType : null,
          time: Math.round(performance.now()),
          isTrusted: event.isTrusted,
          defaultPrevented: event.defaultPrevented,
          target: target ? {
            tagName: target.tagName,
            id: target.id,
            ariaLabel: target.getAttribute('aria-label'),
            text: (target.textContent ?? '').trim().slice(0, 80),
          } : null,
        });
      }, true);
    }
  });
  await page.evaluate(() => {
    window.__qaFocusReturn = { capture: false, calls: [], events: [], frames: [] };
    const nativeFocus = HTMLElement.prototype.focus;
    HTMLElement.prototype.focus = function (...args) {
      const trace = window.__qaFocusReturn;
      if (trace?.capture && trace.calls.length < 60) {
        trace.calls.push({
          at: performance.now(),
          target: {
            tagName: this.tagName, id: this.id,
            ariaLabel: this.getAttribute('aria-label'),
            text: (this.textContent ?? '').trim().slice(0, 80),
            connected: this.isConnected,
            disabled: this instanceof HTMLButtonElement ? this.disabled : false,
            tabIndex: this.tabIndex,
          },
          activeBefore: document.activeElement instanceof HTMLElement ? {
            tagName: document.activeElement.tagName, id: document.activeElement.id,
            ariaLabel: document.activeElement.getAttribute('aria-label'),
          } : null,
        });
      }
      return nativeFocus.apply(this, args);
    };
    for (const type of ['focusin', 'focusout']) {
      document.addEventListener(type, event => {
        const trace = window.__qaFocusReturn;
        if (!trace?.capture || trace.events.length >= 60) return;
        const target = event.target instanceof HTMLElement ? event.target : null;
        trace.events.push({
          type, at: performance.now(),
          target: target ? {
            tagName: target.tagName, id: target.id,
            ariaLabel: target.getAttribute('aria-label'),
            text: (target.textContent ?? '').trim().slice(0, 80),
            connected: target.isConnected,
          } : null,
        });
      }, true);
    }
    const nativeRequestAnimationFrame = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = callback => nativeRequestAnimationFrame(timestamp => {
      const trace = window.__qaFocusReturn;
      if (trace?.capture) {
        // Several callbacks can belong to the same native RAF frame.
        // Cap distinct timestamps, not callback invocations.
        const last = trace.frames.at(-1);
        if (last?.timestamp === timestamp) {
          last.callbacks += 1;
        } else if (trace.frames.length < 120) {
          trace.frames.push({
            at: performance.now(), timestamp,
            gap: last ? timestamp - last.timestamp : null,
            callbacks: 1,
          });
        }
      }
      callback(timestamp);
    });
  });
  await opener.press('Enter');
  const dialog = page.locator('[role="dialog"][aria-labelledby="immersive-track-title"]');
  await expect(dialog).toBeVisible();
  await expect.poll(() => page.evaluate(() => Boolean(window.__qaRootFade.entrance))).toBe(true);
  await expect.poll(() => dialog.evaluate(node => node.contains(document.activeElement))).toBe(true);
  const entranceProof = await dialog.evaluate(node => {
    const probe = window.__qaRootFade;
    return {
      opacity: Number(getComputedStyle(node).opacity),
      state: probe.entrance?.playState, currentTime: probe.entrance?.currentTime,
      watchdogDelay: probe.watchdog?.delay, watchdogMismatch: probe.watchdogMismatch ?? null,
      dispatched: probe.watchdog?.dispatched, cancels: probe.entranceCancels,
    };
  });
  const body = JSON.stringify(entranceProof);
  await testInfo.attach('immersive-controlled-entrance.json', { body, contentType: 'application/json' });
  expect(entranceProof).toMatchObject({
    state: 'paused', currentTime: 180, watchdogDelay: 1800, watchdogMismatch: null, cancels: 0,
  });
  const opacity = entranceProof.opacity;
  expect(opacity).toBeGreaterThan(0);
  expect(opacity).toBeLessThan(1);
  // Observe after the overlay's document-capture handler so a failure
  // distinguishes missing Escape ownership from a stalled native exit.
  await page.evaluate(() => {
    window.__qaEscapeObservation = [];
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      window.__qaEscapeObservation.push({
        defaultPrevented: event.defaultPrevented,
        modalOpen: window.__TLP_MODAL_OPEN ?? null,
        overlay: window.__TLP_OVERLAY_DEBUG ? { ...window.__TLP_OVERLAY_DEBUG } : null,
      });
    }, true);
  });
  await page.evaluate(() => { if (window.__qaFocusReturn) window.__qaFocusReturn.capture = true; });
  await page.keyboard.press('Escape');
  try {
    await expect(dialog).toHaveCount(0, { timeout: 5000 });
  } catch (error) {
    // Preserve the five-second gate. Capture the failed attempt before retry
    // so missing input, missing ownership and native exit stalls are distinct.
    const diagnostic = await page.evaluate(() => {
      const probe = window.__qaRootFade ?? {};
      const node = document.querySelector('[aria-labelledby="immersive-track-title"]');
      const animation = value => value ? {
        state: value.playState, pending: value.pending,
        currentTime: value.currentTime, progress: value.effect?.getComputedTiming().progress,
      } : null;
      return {
        at: performance.now(), visibility: document.visibilityState,
        inputTrace: window.__qaInputTrace ?? [],
        escapeObservation: window.__qaEscapeObservation ?? [],
        escape: probe.escape, input: probe.input,
        immersiveOpenAtExit: probe.immersiveOpenAtExit,
        modalOpenAtExit: probe.modalOpenAtExit,
        modalOpenAtFailure: window.__TLP_MODAL_OPEN ?? null,
        overlay: window.__TLP_OVERLAY_DEBUG,
        entrance: animation(probe.entrance), exit: probe.exit,
        exitAnimation: animation(probe.exitAnimation),
        dialog: node ? { opacity: getComputedStyle(node).opacity,
          focusInside: node.contains(document.activeElement),
          animations: node.getAnimations().map(animation) } : null,
        inert: document.getElementById('root')?.inert,
        rootAriaHidden: document.getElementById('root')?.getAttribute('aria-hidden'),
        dialogInlineStyle: node?.getAttribute('style') ?? null,
        activeElement: document.activeElement instanceof HTMLElement ? {
          tagName: document.activeElement.tagName, id: document.activeElement.id,
          ariaLabel: document.activeElement.getAttribute('aria-label'),
          insideDialog: Boolean(node?.contains(document.activeElement)),
        } : null,
      };
    }).catch(error => ({ captureError: String(error) }));
    const body = JSON.stringify(diagnostic, null, 2);
    console.error('IMMERSIVE_ROOT_FADE_FAILURE', body);
    try {
      await testInfo.attach('immersive-root-fade-failure.json', { body, contentType: 'application/json' });
    } catch (attachError) {
      console.error('IMMERSIVE_ROOT_FADE_ATTACH_FAILED', String(attachError));
    }
    throw error;
  }
  const proof = await page.evaluate(() => window.__qaRootFade.exit);
  expect(proof).toBeTruthy();
  expect(proof.from).toBeCloseTo(opacity, 3);
  expect(proof).toMatchObject({ oldState: 'idle', active: 1, duration: 450 });
  // Replay the already-captured watchdog callback after the real Escape
  // cleanup: the old entrance token must no longer authorize cancellation.
  const stale = await page.evaluate(() => {
    const probe = window.__qaRootFade;
    const before = probe.entranceCancels;
    probe.watchdog.replay();
    return { before, after: probe.entranceCancels, state: probe.entrance.playState };
  });
  expect(stale).toEqual({ before: 1, after: 1, state: 'idle' });
  await expect.poll(() => page.evaluate(() => window.__TLP_OVERLAY_DEBUG?.depth)).toBe(0);
  try {
    await expect(opener).toBeFocused();
  } catch (error) {
    const diagnostic = await page.evaluate(() => {
      const describe = element => element instanceof HTMLElement ? {
        tagName: element.tagName, id: element.id,
        ariaLabel: element.getAttribute('aria-label'),
        text: (element.textContent ?? '').trim().slice(0, 100),
        connected: element.isConnected, disabled: element instanceof HTMLButtonElement ? element.disabled : false,
        tabIndex: element.tabIndex, hidden: element.hidden,
        ariaHidden: element.getAttribute('aria-hidden'),
        inert: element.inert,
        rect: (() => { const r = element.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })(),
      } : null;
      const original = window.__qaOriginalImmersiveOpener;
      const current = Array.from(document.querySelectorAll('button'))
        .find(node => (node.textContent ?? '').trim().includes('Погружение'));
      const ancestors = [];
      for (let node = current; node instanceof HTMLElement; node = node.parentElement) {
        if (node.inert || node.hidden || node.getAttribute('aria-hidden') === 'true') {
          ancestors.push({ tagName: node.tagName, id: node.id, className: typeof node.className === 'string' ? node.className : '',
            inert: node.inert, hidden: node.hidden, ariaHidden: node.getAttribute('aria-hidden') });
        }
      }
      return {
        at: performance.now(), visibility: document.visibilityState, focused: document.hasFocus(),
        route: location.href, historyKey: history.state?.key ?? null,
        originalOpener: describe(original), currentOpener: describe(current), sameNode: original === current,
        activeElement: describe(document.activeElement), inertAncestors: ancestors,
        root: { inert: document.getElementById('root')?.inert,
          ariaHidden: document.getElementById('root')?.getAttribute('aria-hidden') },
        overlay: window.__TLP_OVERLAY_DEBUG ? { ...window.__TLP_OVERLAY_DEBUG } : null,
        focusTrace: window.__qaFocusReturn ?? null,
      };
    }).catch(captureError => ({ captureError: String(captureError) }));
    const body = JSON.stringify(diagnostic, null, 2);
    console.error('IMMERSIVE_FOCUS_RETURN_FAILURE', body);
    try {
      await testInfo.attach('immersive-focus-return-failure.json', { body, contentType: 'application/json' });
    } catch (attachError) {
      console.error('IMMERSIVE_FOCUS_RETURN_ATTACH_FAILED', String(attachError));
    }
    // The Actions artifact URL can be unavailable to some runner clients. Keep
    // compact root-cause witnesses in the test annotation as well as the file.
    const focus = diagnostic?.focusTrace;
    const report = {
      ...diagnostic,
      focusTrace: focus ? {
        ...focus,
        frames: focus.frames?.slice(-12),
        calls: focus.calls?.slice(-12),
        events: focus.events?.slice(-12),
      } : null,
    };
    throw new Error(String(error) + '\nIMMERSIVE_FOCUS_RETURN_FAILURE ' + JSON.stringify(report));
  }
});
