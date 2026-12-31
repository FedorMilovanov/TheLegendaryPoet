import { test, expect } from '@playwright/test';

const BASE_URL = process.env.QA_BASE_URL || 'http://127.0.0.1:4173';

async function openEssay(page, slug, hash = '') {
  const response = await page.goto(BASE_URL + '/essays/' + slug + hash, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  if (response) expect(response.status()).toBeLessThan(400);
  await expect(page.locator('.essay-body > div').first()).toBeAttached();
}

// Sample the browser's real document position without making compositor RAF
// cadence part of the navigation contract. iPhone WebKit can leave long gaps
// between RAF callbacks while scrollY is already stationary; that must not
// restart the quiet window. The independent 100ms sampler also catches a
// position change if a browser coalesces or omits a scroll notification.
async function settledDocument(page, differentFrom = null, nativeInput = null) {
  return page.evaluate(({ previousY, nativeInput }) => new Promise((resolve, reject) => {
    let lastY = window.scrollY;
    let quietSince = performance.now();
    let samples = 0;
    let timer;
    let deadline;
    const cleanup = () => {
      clearInterval(timer);
      clearTimeout(deadline);
      window.removeEventListener('scroll', onScroll);
    };
    const observe = () => {
      const y = window.scrollY;
      if (y !== lastY) {
        lastY = y;
        quietSince = performance.now();
        samples = 0;
      }
      return y;
    };
    const onScroll = () => {
      observe();
      quietSince = performance.now();
      samples = 0;
    };
    // A quiet interval alone can be an intermediate native keyboard-scroll
    // position on a stalled WebKit runner. For the continuous A/B/A mobile
    // journey require the browser's real document scrollend after the final
    // trusted key release, in addition to the existing quiet-window gate.
    // The marker scopes evidence to this input burst, never an earlier jump.
    const nativeCompletion = y => {
      if (!nativeInput) return null;
      const trace = window.__tlpNativeHistoryTrace ?? [];
      const start = trace.findLastIndex(event => event.kind === 'reader-input-start' && event.label === nativeInput.label);
      if (start < 0) return null;
      const events = trace.slice(start + 1);
      const downs = events.filter(event => event.kind === 'reader-keydown' && event.trusted);
      const ups = events.filter(event => event.kind === 'reader-keyup' && event.trusted);
      if (downs.length !== nativeInput.count || ups.length !== nativeInput.count) return null;
      const lastRelease = ups.at(-1);
      const end = events.findLast(event => event.kind === 'document-scrollend' && event.trusted);
      if (!end || end.at < lastRelease.at || end.rawScrollY !== y ||
          Math.round(y) === previousY) return null;
      return { keydowns: downs.length, keyups: ups.length, lastReleaseAt: lastRelease.at,
        scrollendAt: end.at, rawScrollY: end.rawScrollY };
    };
    const sample = () => {
      const y = observe();
      samples++;
      if (samples < 4 || performance.now() - quietSince < 600 ||
          (previousY !== null && Math.round(y) === previousY)) return;
      const completion = nativeCompletion(y);
      if (nativeInput && !completion) return;
      cleanup();
      resolve({
        historyState: history.state,
        stateKey: history.state?.key ?? null,
        stateIndex: history.state?.idx ?? null,
        historyLength: history.length,
        hash: location.hash,
        rawScrollY: y,
        scrollY: Math.round(y),
        ...(completion ? { nativeCompletion: completion } : {}),
      });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    timer = setInterval(sample, 100);
    deadline = setTimeout(() => {
      cleanup();
      reject(new Error('Document did not settle: scrollY=' + window.scrollY +
        ', previous=' + previousY + ', samples=' + samples +
        ', requiredNativeInput=' + JSON.stringify(nativeInput) +
        ', nativeCompletion=' + JSON.stringify(nativeCompletion(window.scrollY))));
    }, 5_000);
    sample();
  }), { previousY: differentFrom, nativeInput });
}

// Observe settled reader position using real scroll events and interval reads,
// not RAF cadence. The fixed article-region screenshots below remain a separate paint witness.
async function stationaryDocument(page, expectedY = null) {
  return page.evaluate(expected => new Promise((resolve, reject) => {
    let lastY = window.scrollY;
    let quietSince = performance.now();
    let samples = 0;
    let timer;
    let deadline;
    const cleanup = () => {
      clearInterval(timer);
      clearTimeout(deadline);
      window.removeEventListener('scroll', onScroll);
    };
    const observe = () => {
      const y = window.scrollY;
      if (expected !== null && y !== expected) {
        cleanup();
        reject(new Error('TOC moved document: expected=' + expected + ', actual=' + y));
        return false;
      }
      if (y !== lastY) {
        lastY = y;
        quietSince = performance.now();
        samples = 0;
      }
      return true;
    };
    const onScroll = () => {
      if (!observe()) return;
      quietSince = performance.now();
      samples = 0;
    };
    const sample = () => {
      if (!observe()) return;
      if (++samples < 4 || performance.now() - quietSince < 600) return;
      cleanup();
      resolve({
        historyState: history.state,
        stateKey: history.state?.key ?? null,
        stateIndex: history.state?.idx ?? null,
        historyLength: history.length,
        hash: location.hash,
        rawScrollY: lastY,
        scrollY: Math.round(lastY),
      });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    timer = setInterval(sample, 100);
    deadline = setTimeout(() => {
      cleanup();
      reject(new Error('Stationary document observation timed out: scrollY=' + window.scrollY + ', samples=' + samples));
    }, 5_000);
    sample();
  }), expectedY);
}

// Use the same viewport-space rectangle before and after reader input.
// The rectangle must lie inside the essay body and remain hit-testable at
// multiple points. A screenshot of unrelated sticky chrome cannot satisfy it.
async function articlePaintRegion(page, fixedClip = null) {
  const region = await page.locator('article .essay-body').evaluate((body, fixed) => {
    const rect = body.getBoundingClientRect();
    const left = Math.ceil(Math.max(rect.left, 0) + 8);
    const right = Math.floor(Math.min(rect.right, innerWidth) - 8);
    const top = Math.ceil(Math.max(rect.top + 4, innerHeight * 0.35));
    const bottom = Math.floor(Math.min(rect.bottom - 4, innerHeight * 0.68));
    const clip = fixed ?? { x: left, y: top, width: right - left, height: bottom - top };
    const inside = clip.width >= 64 && clip.height >= 64 &&
      clip.x >= left && clip.x + clip.width <= right &&
      clip.y >= top && clip.y + clip.height <= bottom;
    if (!inside) return { clip, inside, hits: 0 };
    let hits = 0;
    for (const fx of [0.1, 0.5, 0.9]) {
      for (const fy of [0.1, 0.5, 0.9]) {
        const node = document.elementFromPoint(
          clip.x + clip.width * fx, clip.y + clip.height * fy,
        );
        if (node && body.contains(node)) hits++;
      }
    }
    return { clip, inside, hits };
  }, fixedClip);
  expect(region.inside, 'paint witness must remain inside the article and visible viewport').toBe(true);
  expect(region.hits, 'paint witness must sample article content, not surrounding chrome or overlays').toBe(9);
  return region.clip;
}

async function captureArticlePaint(page, clip) {
  await articlePaintRegion(page, clip);
  return page.screenshot({
    clip, type: 'png', scale: 'css', animations: 'disabled', caret: 'hide', timeout: 5_000,
  });
}

async function expectVisibleFragment(page, hash) {
  const top = await page.evaluate((id) => document.getElementById(id)?.getBoundingClientRect().top ?? -9999, decodeURIComponent(hash.slice(1)));
  expect(decodeURIComponent(new URL(page.url()).hash)).toBe(decodeURIComponent(hash));
  expect(top).toBeGreaterThan(80);
  expect(top).toBeLessThan(170);
}

test.describe('native fragment navigation and stable geometry', () => {
  test('article paint witness rejects chrome-only changes and detects real reader displacement', async ({ page }) => {
    await page.setContent('<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">' +
      '<style>html,body{margin:0} header{position:fixed;inset:0 0 auto;height:24px;background:#d00000;z-index:10}' +
      '.essay-body{margin:0 auto;width:80%}.essay-body section{height:100vh}' +
      '.essay-body section:nth-child(odd){background:#224466}.essay-body section:nth-child(even){background:#e8bc54}</style>' +
      '<header id="chrome">chrome</header><article><div class="essay-body">' +
      '<section>Passage one</section><section>Passage two</section><section>Passage three</section></div></article>');
    const clip = await articlePaintRegion(page);
    const options = { type: 'png', scale: 'css', animations: 'disabled', caret: 'hide', timeout: 5_000 };
    const beforeViewport = await page.screenshot(options);
    const beforeArticle = await captureArticlePaint(page, clip);
    await page.locator('#chrome').evaluate(node => { node.style.background = '#00a000'; });
    const afterChromeViewport = await page.screenshot(options);
    const afterChromeArticle = await captureArticlePaint(page, clip);
    expect(afterChromeViewport.equals(beforeViewport), 'negative control must visibly change chrome').toBe(false);
    expect(afterChromeArticle.equals(beforeArticle), 'chrome-only mutation must not change article paint evidence').toBe(true);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    await page.keyboard.press('PageDown');
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    await settledDocument(page, 0);
    const afterReaderArticle = await captureArticlePaint(page, clip);
    expect(afterReaderArticle.equals(afterChromeArticle), 'positive control must detect a different painted passage').toBe(false);
  });

  test('section anchors settle after real image layout and keep native history', async ({ page }) => {
    await openEssay(page, 'sergei-yesenin-1921-1925');
    const target = page.locator('aside nav a[href^="#sec-"]').nth(2);
    const hash = await target.getAttribute('href');
    expect(hash).toMatch(/^#sec-/);
    if ((page.viewportSize()?.width ?? 1280) < 1024) {
      await page.evaluate(() => window.scrollTo(0, 2400));
      await expect(page.locator('html')).toHaveClass(/chrome-hidden/);
      await page.locator('.section-chip-btn').click();
      await expect(page.locator('#essay-toc-popover')).toBeVisible();
      const row = page.locator('#essay-toc-popover').getByRole('link').nth(2);
      await expect(row).toHaveAttribute('href', hash);
      await row.click();
    } else {
      await target.focus();
      await page.keyboard.press('Enter');
    }
    // Assert settled painted geometry after the normal 780 ms reveal, not a transient jump.
    await page.waitForTimeout(1050);
    await expectVisibleFragment(page, hash);
    await page.goBack({ waitUntil: 'domcontentloaded' });
    await expect(page).not.toHaveURL(/#sec-/);
    await page.goForward({ waitUntil: 'domcontentloaded' });
    await expect(page).toHaveURL(/#sec-/);
  });

  test('same citation reopens its filtered source without a synthetic hash change', async ({ page }) => {
    await openEssay(page, 'brik-case');
    const citation = page.locator('.essay-body a[href^="#source-"]').first();
    await expect(citation).toBeVisible();
    const hash = await citation.getAttribute('href');
    const source = page.locator('[id="' + hash.slice(1) + '"]');
    await citation.click();
    await expect(source).toBeVisible();
    const historyBefore = await page.evaluate(() => history.length);
    await page.locator('#sources button').filter({ hasText: 'Архивы' }).first().click();
    await expect(source).toBeHidden();
    await citation.focus();
    await page.keyboard.press('Enter');
    await expect(source).toBeVisible();
    expect(decodeURIComponent(new URL(page.url()).hash)).toBe(hash);
    expect(await page.evaluate(() => history.length)).toBe(historyBefore);
  });

  test('malformed source fragments do not break the article or subsequent citations', async ({ page }) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await openEssay(page, 'brik-case', '#source-%');
    const citation = page.locator('.essay-body a[href^="#source-"]').first();
    await expect(citation).toBeVisible();
    await expect(page.locator('#sources')).toBeVisible();
    const hash = await citation.getAttribute('href');
    const source = page.locator('[id="' + hash.slice(1) + '"]');
    await citation.click();
    await expect(page).toHaveURL(url => url.hash === hash);
    await expect(source).toBeVisible();

    // Exercise the already-mounted hashchange handler as well as cold entry.
    await page.evaluate(() => new Promise(resolve => {
      window.addEventListener('hashchange', () => resolve(), { once: true });
      window.location.hash = '#source-%E0%A4%A';
    }));
    await expect(page.locator('#sources')).toBeVisible();
    await citation.click();
    await expect(page).toHaveURL(url => url.hash === hash);
    await expect(source).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('fresh source and section deep links expose their published targets', async ({ page }) => {
    await openEssay(page, 'brik-case');
    const section = await page.locator('aside nav a[href^="#sec-"]').first().getAttribute('href');
    const citation = await page.locator('.essay-body a[href^="#source-"]').first().getAttribute('href');
    await openEssay(page, 'brik-case', section);
    await page.waitForTimeout(1000);
    await expectVisibleFragment(page, section);
    await openEssay(page, 'brik-case', citation);
    await expect(page.locator('[id="' + citation.slice(1) + '"]')).toBeVisible();
    expect(decodeURIComponent(new URL(page.url()).hash)).toBe(citation);
  });
});

test('share selection rejects private or stale ranges and preserves later reader selection', async ({ page }) => {
  await page.addInitScript(() => {
    window.__shareWrites = [];
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: value => {
        window.__shareWrites.push(value);
        return new Promise(resolve => { window.__finishShareWrite = resolve; });
      },
    } });
  });
  await page.goto(BASE_URL + '/poets/alexander-blok', { waitUntil: 'domcontentloaded' });
  const intro = page.locator('.poet-bio-intro');
  const scope = intro.locator('..');
  const community = scope.locator('[data-community-target]').first();
  const verse = scope.locator('[data-poem-canonical]').first();
  const chip = scope.locator('.share-line-chip');
  await expect(intro).toBeVisible();
  await expect(community).toBeAttached();
  await expect(verse).toBeAttached();
  // This helper prepares a synthetic Range, not a user-scroll contract.
  // Avoid an extra actionability/stability round-trip when the target is
  // already in the viewport. Keep a real geometry assertion for setup.
  const select = async locator => {
    const intersectsViewport = await locator.evaluate(node => {
      const visible = rect => rect.width > 0 && rect.height > 0 &&
        rect.bottom > 0 && rect.top < innerHeight &&
        rect.right > 0 && rect.left < innerWidth;
      if (!visible(node.getBoundingClientRect())) {
        node.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
      }
      const range = document.createRange();
      range.selectNodeContents(node);
      const selection = document.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
      return [...range.getClientRects()].some(visible);
    });
    expect(intersectsViewport, 'selection setup must expose a real text rect').toBe(true);
  };

  await select(intro);
  await expect(chip).toBeVisible();
  // Change to community content and click the old chip in the same task.
  await chip.evaluate(node => {
    const region = node.parentElement.querySelector('[data-community-target]');
    const range = document.createRange();
    range.selectNodeContents(region);
    const selection = document.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    node.click();
    document.dispatchEvent(new Event('selectionchange'));
  });
  await expect(chip).toHaveCount(0);
  expect(await page.evaluate(() => window.__shareWrites)).toEqual([]);

  await select(intro);
  await expect(chip).toBeVisible();
  await scope.evaluate(node => {
    const range = document.createRange();
    range.setStartBefore(node.querySelector('.poet-bio-intro'));
    range.setEndAfter(node.querySelector('[data-poem-canonical]'));
    const selection = document.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
  });
  await expect(chip).toHaveCount(0);

  await select(intro);
  await expect(chip).toBeVisible();
  await chip.evaluate(node => node.click());
  expect(await page.evaluate(() => window.__shareWrites.length)).toBe(1);
  expect(new URL(await page.evaluate(() => window.__shareWrites[0])).hash).toContain('#:~:text=');
  const bio = scope.locator('.poetry-text > p').first();
  await select(bio);
  const selected = await page.evaluate(() => document.getSelection().toString());
  expect(selected.trim()).not.toBe('');
  await page.evaluate(() => window.__finishShareWrite());
  // Exercise the existing 1400ms feedback lifetime, not a navigation delay.
  await page.waitForTimeout(1500);
  expect(await page.evaluate(() => document.getSelection().toString())).toBe(selected);
  await expect(chip).toHaveText('Ссылка на строку');
});

test('share selection reports clipboard rejection and supports retry', async ({ page }) => {
  await page.addInitScript(() => {
    window.__shareWrites = [];
    window.__rejectShare = false;
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: value => {
        if (window.__rejectShare) return Promise.reject(new Error('Clipboard denied'));
        window.__shareWrites.push(value);
        return Promise.resolve();
      },
    } });
  });
  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto(BASE_URL + '/poets/alexander-blok', { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => { document.documentElement.style.fontSize = '32px'; });
  const verse = page.locator('[data-poem-canonical]').first();
  const word = verse.locator('[data-poem-canonical-word]').first();
  await word.scrollIntoViewIfNeeded();
  await word.evaluate(node => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const selection = document.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
  });
  const chip = page.locator('.share-line-chip');
  await expect(chip).toBeVisible();
  await chip.evaluate(node => node.click());
  await expect(chip).toHaveText('Скопировано');
  const shared = await page.evaluate(() => window.__shareWrites[0]);
  expect(new URL(shared).hash).toMatch(/^#read1\.poem-/);
  await page.evaluate(() => { window.__rejectShare = true; });
  await chip.evaluate(node => node.click());
  await expect(chip).toHaveText('Не удалось скопировать');
  await expect.poll(() => chip.evaluate(node => {
    const rect = node.getBoundingClientRect();
    return rect.left >= 7 && rect.right <= innerWidth - 7 && node.scrollWidth <= node.clientWidth;
  })).toBe(true);
  await page.evaluate(() => { window.__rejectShare = false; });
  await chip.evaluate(node => node.click());
  await expect(chip).toHaveText('Скопировано');
  expect(await page.evaluate(() => window.__shareWrites)).toEqual([shared, shared]);

  // A passage taller than the viewport must still offer a reachable chip.
  await page.setViewportSize({ width: 320, height: 480 });
  const poems = page.locator('[data-poem-canonical]');
  const longestIndex = await poems.evaluateAll(nodes => nodes.reduce((best, node, index) =>
    node.getBoundingClientRect().height > nodes[best].getBoundingClientRect().height ? index : best, 0));
  const longPoem = poems.nth(longestIndex);
  await longPoem.scrollIntoViewIfNeeded();
  await longPoem.evaluate(node => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const selection = document.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
  });
  await expect.poll(() => page.evaluate(() => {
    const rect = document.getSelection().getRangeAt(0).getBoundingClientRect();
    return rect.height > innerHeight && rect.bottom > 0 && rect.top < innerHeight;
  })).toBe(true);
  await expect.poll(() => chip.evaluate(node => {
    const rect = node.getBoundingClientRect();
    return rect.left >= 7 && rect.right <= innerWidth - 7 && rect.top >= 7 && rect.bottom <= innerHeight - 7;
  })).toBe(true);
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await expect(chip).toHaveCount(0);
});


test.describe('Reader release witnesses W223/W226/W262', () => {
  test('cold deep link to collapsed source 13 clears the mobile chapter chip', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(() => {
      const samples = [];
      const record = (phase) => {
        const source = document.getElementById('source-brik-variants');
        const chip = document.querySelector('.section-chip');
        if (!source || !chip || samples.length >= 100) return;
        const rect = source.getBoundingClientRect();
        samples.push({
          phase, at: performance.now(), scrollY, top: rect.top,
          transform: getComputedStyle(source).transform,
          listTransform: getComputedStyle(source.parentElement).transform,
          scrollMarginTop: getComputedStyle(source).scrollMarginTop,
          chipBottom: chip.getBoundingClientRect().bottom,
          chromeHidden: document.documentElement.classList.contains('chrome-hidden'),
        });
      };
      Object.defineProperty(window, '__tlpSource13Samples', { value: samples });
      const scrollTo = window.scrollTo.bind(window);
      window.scrollTo = function (...args) {
        record('before-scrollTo');
        const result = scrollTo(...args);
        record('after-scrollTo');
        requestAnimationFrame(() => record('next-frame'));
        return result;
      };
    });
    await openEssay(page, 'brik-case', '#source-brik-variants');
    const source = page.locator('#source-brik-variants');
    await expect(source).toBeAttached();
    await expect(source).toBeVisible();

    // Wait for SourceLibrary expansion, both scroll owners, sticky transitions,
    // and the bounded post-layout alignment to finish before measuring paint.
    await page.waitForTimeout(1_400);
    const geometry = await page.evaluate(() => {
      const source = document.getElementById('source-brik-variants');
      const chip = document.querySelector('.section-chip');
      const button = chip?.querySelector('.section-chip-btn');
      const header = document.querySelector('.site-header');
      if (!source || !chip || !button || !header) return null;
      const sourceRect = source.getBoundingClientRect();
      const chipRect = button.getBoundingClientRect();
      const headerRect = header.getBoundingClientRect();
      const wrapperRect = chip.getBoundingClientRect();
      return {
        sourceNumber: source.querySelector('span')?.textContent?.trim(),
        sourceTop: sourceRect.top,
        sourceBottom: sourceRect.bottom,
        sourceTransform: getComputedStyle(source).transform,
        sourceScrollMarginTop: getComputedStyle(source).scrollMarginTop,
        sourceDocumentTop: sourceRect.top + scrollY,
        chipTop: chipRect.top,
        chipBottom: chipRect.bottom,
        chipHeight: chipRect.height,
        chipCssTop: getComputedStyle(chip).top,
        chipWrapper: { top: wrapperRect.top, bottom: wrapperRect.bottom, height: wrapperRect.height },
        chipButton: { top: chipRect.top, bottom: chipRect.bottom, height: chipRect.height },
        placementSamples: window.__tlpSource13Samples ?? [],
        headerTop: headerRect.top,
        headerBottom: headerRect.bottom,
        rootFontSize: getComputedStyle(document.documentElement).fontSize,
        essayTocTop: getComputedStyle(document.documentElement).getPropertyValue('--essay-toc-top').trim(),
        chromeHidden: document.documentElement.classList.contains('chrome-hidden'),
        hash: location.hash,
        scrollY,
        viewportHeight: innerHeight,
      };
    });
    console.log('W223_SOURCE_13_GEOMETRY ' + JSON.stringify(geometry));
    await testInfo.attach('source-13-mobile-clearance.json', {
      body: JSON.stringify(geometry, null, 2),
      contentType: 'application/json',
    });
    expect(geometry).not.toBeNull();
    expect(geometry.sourceNumber).toBe('13');
    expect(geometry.hash).toBe('#source-brik-variants');
    expect(geometry.chromeHidden).toBe(false);
    expect(geometry.headerTop).toBeGreaterThanOrEqual(-1);
    expect(geometry.headerBottom).toBeGreaterThanOrEqual(80);
    expect(geometry.headerBottom).toBeLessThan(geometry.chipTop);
    expect(geometry.chipBottom).toBeLessThanOrEqual(geometry.sourceTop - 8);
    expect(geometry.placementSamples.length).toBeGreaterThan(0);
    for (const sample of geometry.placementSamples) {
      expect(sample.transform, sample.phase + ' source anchor geometry').toBe('none');
      expect(sample.listTransform, sample.phase + ' source list geometry').toBe('none');
    }
    expect(geometry.sourceBottom).toBeGreaterThan(geometry.sourceTop);
    expect(geometry.sourceTop).toBeLessThan(geometry.viewportHeight);
  });

  test('opening a reachable mobile TOC preserves the settled document position', async ({ page }, testInfo) => {
    test.skip(!['android-pixel7', 'iphone-safari'].includes(testInfo.project.name), 'mobile native popover');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openEssay(page, 'sergei-yesenin-1921-1925');
    await page.evaluate(() => document.fonts.ready);
    const panel = page.locator('#essay-toc-popover');
    const observe = () => page.evaluate(() => {
      const button = document.querySelector('.section-chip-btn');
      const rect = button.getBoundingClientRect();
      const x = (rect.left + rect.right) / 2, y = (rect.top + rect.bottom) / 2;
      return {
        scrollY, x, y,
        reachable: rect.top >= 0 && rect.bottom <= innerHeight && button.contains(document.elementFromPoint(x, y)),
        focus: document.activeElement?.id || document.activeElement?.tagName,
        chromeHidden: document.documentElement.classList.contains('chrome-hidden'),
        hash: location.hash, historyLength: history.length,
        stateKey: history.state?.key ?? null, stateIndex: history.state?.idx ?? null,
      };
    });
    for (const hidden of [true, false]) {
      // Geometry setup only, not a substitute for the real-input A/B/A witness.
      await page.evaluate(() => window.scrollTo({ top: 3200, behavior: 'instant' }));
      await expect(page.locator('html')).toHaveClass(/chrome-hidden/);
      if (!hidden) {
        await page.evaluate(() => window.scrollBy({ top: -180, behavior: 'instant' }));
        await expect(page.locator('html')).not.toHaveClass(/chrome-hidden/);
      }
      await expect.poll(async () => (await observe()).reachable).toBe(true);
      const settled = await stationaryDocument(page);
      const before = await observe();
      expect(before.scrollY).toBe(settled.rawScrollY);
      const item = { before };
      try {
        // A genuine touch at a proven hit point cannot invoke locator auto-scroll.
        await page.touchscreen.tap(before.x, before.y);
        await expect(panel).toBeVisible();
        item.open = await stationaryDocument(page, before.scrollY);
        expect(item.open.rawScrollY).toBe(before.scrollY);
        expect(item.open.hash).toBe(before.hash);
        expect(item.open.historyLength).toBe(before.historyLength);
        expect(item.open.stateKey).toBe(before.stateKey);
        expect(item.open.stateIndex).toBe(before.stateIndex);
        const close = panel.getByRole('button', { name: /Закрыть/ });
        const point = await close.evaluate(node => {
          const r = node.getBoundingClientRect();
          const x = (r.left + r.right) / 2, y = (r.top + r.bottom) / 2;
          return { x, y, hit: node.contains(document.elementFromPoint(x, y)) };
        });
        expect(point.hit).toBe(true);
        await page.touchscreen.tap(point.x, point.y);
        await expect(panel).toBeHidden();
        item.closed = await stationaryDocument(page, before.scrollY);
        expect(item.closed.rawScrollY).toBe(before.scrollY);
        expect(item.closed.hash).toBe(before.hash);
        expect(item.closed.historyLength).toBe(before.historyLength);
        expect(item.closed.stateKey).toBe(before.stateKey);
        expect(item.closed.stateIndex).toBe(before.stateIndex);
      } finally {
        await testInfo.attach('mobile-toc-position-' + (hidden ? 'hidden' : 'visible') + '.json', {
          body: JSON.stringify(item, null, 2), contentType: 'application/json',
        });
      }
    }
  });

  test('native A/B/A fragment entries restore every entry independently', async ({ page }, testInfo) => {
    // This continuous journey intentionally has three trusted activations,
    // five traversals and a viewport reflow. The 45s file default exhausted
    // itself before the fifth traversal on exact hosted traces. Keep every
    // transition in the same page, with independent bounded stages:
    // setup 15s + hash discovery 10s + 3*15s + 5*7s + reflow 15s + 10s evidence.
    // The existing 5s pixel-exact restore and 10s semantic gates are unchanged.
    test.setTimeout(130_000);
    await page.addInitScript(() => {
      const trace = [];
      let lastScroll = 0;
      const snapshot = (kind, detail = {}) => {
        trace.push({
          kind,
          at: performance.now(),
          hash: location.hash,
          scrollY: Math.round(window.scrollY),
          rawScrollY: window.scrollY,
          activeElement: document.activeElement?.id || document.activeElement?.tagName || null,
          historyLength: history.length,
          scrollRestoration: history.scrollRestoration,
          state: history.state && {
            key: history.state.key ?? null,
            idx: history.state.idx ?? null,
          },
          ...detail,
        });
        if (trace.length > 400) trace.shift();
      };
      Object.defineProperty(window, '__tlpNativeHistoryTrace', { value: trace });
      Object.defineProperty(window, '__tlpNativeHistorySnapshot', { value: snapshot });
      const replaceState = history.replaceState.bind(history);
      history.replaceState = function (state, unused, url) {
        const result = replaceState(state, unused, url);
        snapshot('replaceState', { writtenState: state && { key: state.key ?? null, idx: state.idx ?? null } });
        return result;
      };
      const pushState = history.pushState.bind(history);
      history.pushState = function (state, unused, url) {
        const result = pushState(state, unused, url);
        snapshot('pushState', { writtenState: state && { key: state.key ?? null, idx: state.idx ?? null } });
        return result;
      };
      const scrollTo = window.scrollTo.bind(window);
      window.scrollTo = function (...args) {
        snapshot('scrollTo', { args: args.map(value => typeof value === 'object' ? { ...value } : value) });
        return scrollTo(...args);
      };
      document.addEventListener('click', event => {
        if (!(event.target instanceof Element)) return;
        const link = event.target.closest('a[href^="#sec-"]');
        if (link) {
          const detail = { href: link.getAttribute('href'), trusted: event.isTrusted, button: event.button };
          snapshot('toc-click-capture', { ...detail, defaultPrevented: event.defaultPrevented });
          setTimeout(() => snapshot('toc-click-after-dispatch', { ...detail, defaultPrevented: event.defaultPrevented }), 0);
        }
      }, true);
      for (const kind of ['keydown', 'keyup']) {
        window.addEventListener(kind, event => {
          if (event.key === 'PageDown') snapshot('reader-' + kind, { trusted: event.isTrusted, key: event.key });
        }, true);
      }
      document.addEventListener('scrollend', event => {
        if (event.target === document) snapshot('document-scrollend', { trusted: event.isTrusted });
      });
      window.addEventListener('wheel', event => {
        const node = event.target instanceof Element ? event.target : null;
        snapshot('reader-wheel', {
          trusted: event.isTrusted, deltaY: event.deltaY,
          article: Boolean(node?.closest('article .essay-body')),
          rail: Boolean(node?.closest('.reader-sticky-panel')),
        });
      }, { capture: true, passive: true });
      window.addEventListener('hashchange', event => snapshot('hashchange', {
        oldURL: event.oldURL,
        newURL: event.newURL,
      }), true);
      window.addEventListener('popstate', event => snapshot('popstate', {
        eventState: event.state && { key: event.state.key ?? null, idx: event.state.idx ?? null },
      }), true);
      window.addEventListener('scroll', () => {
        const next = Math.round(window.scrollY);
        if (next !== lastScroll) {
          lastScroll = next;
          snapshot('scroll');
        }
      }, { passive: true });
    });
    await test.step('Open canonical essay', () => openEssay(page, 'sergei-yesenin-1921-1925'), { timeout: 15_000 });
    const mobile = ['android-pixel7', 'iphone-safari'].includes(testInfo.project.name);
    if (mobile) expect(await page.evaluate(() => 'onscrollend' in document),
      'locked mobile browsers must expose native document scroll completion').toBe(true);
    const trigger = page.locator('.section-chip-btn');
    const panel = page.locator('#essay-toc-popover');

    const readHashes = async () => {
      if (!mobile) {
        return page.locator('aside nav a[href^="#sec-"]').evaluateAll(
          anchors => anchors.slice(0, 2).map(anchor => anchor.getAttribute('href')),
        );
      }
      await trigger.scrollIntoViewIfNeeded();
      await expect(trigger).toBeVisible();
      await trigger.click();
      await expect(panel).toBeVisible();
      const values = await panel.locator('nav a[href^="#sec-"]').evaluateAll(
        anchors => anchors.slice(0, 2).map(anchor => anchor.getAttribute('href')),
      );
      await panel.getByRole('button', { name: /Закрыть/ }).click();
      await expect(panel).toBeHidden();
      return values;
    };

    const observations = { captures: [], activations: [], traversals: [] };
    const mark = (phase, label) => page.evaluate(({ phase, label }) => {
      window.__tlpNativeHistorySnapshot?.(phase, { label });
    }, { phase, label });

    try {
      const hashes = await test.step('Discover first two section hashes', readHashes, { timeout: 10_000 });
      expect(hashes).toHaveLength(2);
      const [hashA, hashB] = hashes;
      expect(hashA).toMatch(/^#sec-/);
      expect(hashB).toMatch(/^#sec-/);

      const activate = (hash, scrollInput, label) => test.step('Trusted activation ' + label, async () => {
        const initial = await stationaryDocument(page);
        const historyBefore = initial.historyLength;
        if (mobile && observations.activations.length) {
          expect(initial.scrollY, label + ' previous reading position must remain settled').toBe(observations.activations.at(-1).scrollY);
        }
        await mark('before-activation', label);
        if (mobile) {
          const tapReachable = async (locator) => {
            const point = await locator.evaluate(node => {
              const rect = node.getBoundingClientRect();
              const x = Math.round((rect.left + rect.right) / 2);
              const y = Math.round((rect.top + rect.bottom) / 2);
              return {
                x, y,
                reachable: rect.width > 0 && rect.height > 0 &&
                  rect.top >= 0 && rect.bottom <= innerHeight &&
                  node.contains(document.elementFromPoint(x, y)),
              };
            });
            expect(point.reachable, label + ' touch target must already be reachable; do not auto-scroll it').toBe(true);
            await page.touchscreen.tap(point.x, point.y);
          };
          await tapReachable(trigger);
          await expect(panel).toBeVisible();
          const opened = await stationaryDocument(page, initial.rawScrollY);
          expect(opened.rawScrollY, label + ' opening the TOC must not move the document').toBe(initial.rawScrollY);
          expect(opened.hash).toBe(initial.hash);
          expect(opened.historyLength).toBe(initial.historyLength);
          expect(opened.stateKey).toBe(initial.stateKey);
          expect(opened.stateIndex).toBe(initial.stateIndex);
          await mark('popover-open', label);
          const link = panel.locator('nav a[href="' + hash + '"]');
          await expect(link).toBeVisible();
          await tapReachable(link);
          await expect(panel).toBeHidden();
          await mark('popover-closed', label);
        } else {
          const link = page.locator('aside nav a[href="' + hash + '"]');
          await expect(link).toBeVisible();
          await link.click();
        }

        await expect(page).toHaveURL(url => url.hash === hash);
        await expect.poll(() => page.evaluate(() => history.length)).toBe(historyBefore + 1);
        const targetId = decodeURIComponent(hash.slice(1));
        const target = page.locator('[id="' + targetId + '"]');
        await expect(target).toBeVisible();
        await expect.poll(() => target.evaluate(node => {
          const rect = node.getBoundingClientRect();
          return rect.top < innerHeight && rect.bottom > 0;
        })).toBe(true);

        // Save a reader-owned position using real input. Never seed history
        // restoration with window.scrollTo(), which bypasses the reader path.
        const beforeCapturePosition = await stationaryDocument(page);
        // Separate compositor evidence from scroll geometry and RAF cadence.
        // Capture the same hit-tested article crop before and after actual reader input.
        const paintClip = await articlePaintRegion(page);
        const beforePaint = await captureArticlePaint(page, paintClip);
        // The iPhone WebKit trace showed a one-pixel scrollY adjustment during
        // the clipped screenshot sequence. Treat the screenshot as a passive
        // witness, then sample the exact settled position immediately before
        // trusted reader input; history identity must remain unchanged.
        const beforeInputPosition = await stationaryDocument(page);
        expect(beforeInputPosition.historyLength, label + ' paint capture must not create history').toBe(beforeCapturePosition.historyLength);
        expect(beforeInputPosition.hash, label + ' paint capture must not change the fragment').toBe(beforeCapturePosition.hash);
        expect(beforeInputPosition.stateKey, label + ' paint capture must retain the history key').toBe(beforeCapturePosition.stateKey);
        expect(beforeInputPosition.stateIndex, label + ' paint capture must retain the history index').toBe(beforeCapturePosition.stateIndex);
        const beforeY = beforeInputPosition.scrollY;
        observations.captures.push({
          label,
          before: beforeCapturePosition,
          beforeInput: beforeInputPosition,
          scrollDelta: beforeInputPosition.scrollY - beforeCapturePosition.scrollY,
          paintClip,
        });
        if (mobile) {
          await mark('reader-input-start', label);
          for (let step = 0; step < scrollInput; step++) await page.keyboard.press('PageDown');
        } else {
          // The previous click leaves the pointer inside the independently
          // scrollable TOC rail. Wheel over the article, not the sidebar.
          const point = await page.locator('article .essay-body').evaluate(body => {
            const rect = body.getBoundingClientRect();
            const x = Math.round((Math.max(0, rect.left) + Math.min(innerWidth, rect.right)) / 2);
            for (const fraction of [0.5, 0.35, 0.65]) {
              const y = Math.round(innerHeight * fraction);
              const hit = document.elementFromPoint(x, y);
              if (hit && body.contains(hit)) return { x, y };
            }
            return null;
          });
          expect(point, label + ' must have a hit-tested article wheel target').not.toBeNull();
          await page.mouse.move(point.x, point.y);
          await page.mouse.wheel(0, scrollInput);
        }
        await expect.poll(() => page.evaluate(() => Math.round(window.scrollY))).not.toBe(beforeY);
        const sample = await settledDocument(page, beforeY, mobile ? { label, count: scrollInput } : null);
        if (mobile) expect(sample.nativeCompletion, label + ' must finish the trusted native keyboard scroll').toBeTruthy();
        // Distinguish a late native input from geometry and snapshot side effects.
        // Record the same strict witness; do not re-sample away a displacement.
        const capturePhase = phase => page.evaluate(({ phase, label }) => {
          const viewport = window.visualViewport;
          const detail = {
            label, rawScrollY: window.scrollY,
            documentHeight: document.documentElement.scrollHeight,
            viewport: { width: innerWidth, height: innerHeight,
              pageTop: viewport?.pageTop ?? null, offsetTop: viewport?.offsetTop ?? null,
              scale: viewport?.scale ?? null },
            activeElement: document.activeElement?.id || document.activeElement?.tagName || null,
          };
          window.__tlpNativeHistorySnapshot?.(phase, detail);
          return detail;
        }, { phase, label });
        const capture = observations.captures.at(-1);
        capture.settledAfterInput = sample;
        capture.beforeRegion = await capturePhase('after-input-before-region');
        await articlePaintRegion(page, paintClip);
        capture.beforeSnapshot = await capturePhase('after-input-before-snapshot');
        const afterPaint = await page.screenshot({
          clip: paintClip, type: 'png', scale: 'css', animations: 'disabled', caret: 'hide', timeout: 5_000,
        });
        capture.afterSnapshot = await capturePhase('after-input-after-snapshot');
        await testInfo.attach('fragment-article-before-' + label + '.png', { body: beforePaint, contentType: 'image/png' });
        await testInfo.attach('fragment-article-after-' + label + '.png', { body: afterPaint, contentType: 'image/png' });
        expect(Math.round(capture.afterSnapshot.rawScrollY), label + ' final crop must preserve the sampled position').toBe(sample.scrollY);
        expect(afterPaint.equals(beforePaint), label + ' must paint a different article passage after reader input').toBe(false);
        observations.activations.push({ label, ...sample, paintClip });
        await mark('reading-position-sampled', label);
        expect(sample.scrollY).not.toBe(beforeY);
        return sample;
      }, { timeout: 15_000 });

      const scrollInputs = mobile ? [1, 2, 3] : [160, 320, 480];
      const a1 = await activate(hashA, scrollInputs[0], 'A1');
      const b = await activate(hashB, scrollInputs[1], 'B');
      const a2 = await activate(hashA, scrollInputs[2], 'A2');
      expect(new Set([a1.scrollY, b.scrollY, a2.scrollY]).size).toBe(3);
      Object.assign(observations, { a1, b, a2 });

      const traverse = (direction, hash, saved, label) => test.step(label, async () => {
        await mark('before-traversal', label);
        try {
          await page.evaluate(dir => history[dir](), direction);
          await expect(page).toHaveURL(url => url.hash === hash);
          try {
            await expect.poll(async () => {
              const first = await page.evaluate(() => Math.round(window.scrollY));
              await page.waitForTimeout(100);
              const second = await page.evaluate(() => Math.round(window.scrollY));
              return first === second ? second : null;
            }, {
              timeout: 5_000,
              message: label + ' must restore its own scroll position',
            }).toBe(saved.scrollY);
          } catch (error) {
            const diagnostic = await page.evaluate(() => ({
              scrollY: Math.round(window.scrollY),
              historyLength: history.length,
              stateIndex: history.state?.idx ?? null,
              recentNativeTrace: (window.__tlpNativeHistoryTrace ?? []).slice(-10).map(event => ({
                kind: event.kind,
                at: Math.round(event.at),
                y: event.scrollY,
                idx: event.state?.idx ?? event.eventState?.idx ?? event.writtenState?.idx ?? null,
                key: (event.state?.key ?? event.eventState?.key ?? event.writtenState?.key)?.slice(0, 5) ?? null,
                label: event.label ?? null,
                readerKey: event.key ?? null,
              })),
            })).catch(captureError => ({ captureError: String(captureError) }));
            const evidence = {
              label,
              expected: saved,
              direction,
              targetHash: hash,
              diagnostic,
            };
            const body = JSON.stringify(evidence);
            console.error('NATIVE_FRAGMENT_RESTORE_DIAGNOSTIC ' + body);
            await testInfo.attach('native-fragment-restore-diagnostic-' + label.replace(/[^a-z0-9-]/gi, '-'), {
              body: JSON.stringify(evidence, null, 2),
              contentType: 'application/json',
            });
            throw new Error(String(error) + '\nNATIVE_FRAGMENT_RESTORE_DIAGNOSTIC ' + body);
          }
          await page.waitForTimeout(600);
        } finally {
          const restored = await page.evaluate(() => ({
            historyState: history.state,
            stateKey: history.state?.key ?? null,
            stateIndex: history.state?.idx ?? null,
            historyLength: history.length,
            scrollY: Math.round(window.scrollY),
          }));
          observations.traversals.push({ label, expected: saved.scrollY, ...restored });
        }
        expect(observations.traversals.at(-1).scrollY, label + ' must remain settled').toBe(saved.scrollY);
        expect(observations.traversals.at(-1).stateKey, label + ' must retain entry identity').toBe(saved.stateKey);
        expect(observations.traversals.at(-1).stateIndex, label + ' must retain entry index').toBe(saved.stateIndex);
      }, { timeout: 7_000 });

      await traverse('back', hashB, b, 'Back to B');
      await traverse('back', hashA, a1, 'Back to A1');
      await traverse('forward', hashB, b, 'Forward to B');
      await traverse('forward', hashA, a2, 'Forward to A2');

      // Keep the existing pixel-exact traversal checks above. A real viewport
      // change while another history entry is active must instead restore the
      // same reading passage, not the old absolute scroll offset.
      const readingAddress = await page.evaluate(() => {
        const flow = document.querySelector('[data-reading-route] [data-reading-flow="essay"]');
        if (!flow) return null;
        const heading = flow.querySelector('h2[id]');
        const chip = flow.closest('[data-essay-toc-grid]')?.querySelector('.section-chip');
        const clearance = heading && chip?.offsetHeight
          ? parseFloat(getComputedStyle(heading).scrollMarginTop) || 96 : 96;
        const line = Math.max(innerHeight * 0.34, heading ? clearance + 8 : 0);
        const bounds = flow.getBoundingClientRect();
        if (line < bounds.top || line > bounds.bottom) return null;
        const center = bounds.left + bounds.width / 2;
        const candidates = Array.from(flow.children).flatMap((node, index) => {
          const rect = node.getBoundingClientRect();
          if (!rect.width || !rect.height) return [];
          const top = node.offsetParent === flow ? bounds.top + flow.clientTop + node.offsetTop : rect.top;
          const point = Math.min(top + rect.height, Math.max(top, line));
          return [{ index, fraction: (point - top) / rect.height, gap: line - point,
            inlineGap: Math.max(0, rect.left - center, center - rect.right) }];
        });
        candidates.sort((a, b) => Math.abs(a.gap) - Math.abs(b.gap) || a.inlineGap - b.inlineGap || a.index - b.index);
        return candidates[0] ?? null;
      });
      expect(readingAddress, 'departing history entry must have a real reading passage').not.toBeNull();
      const originalViewport = page.viewportSize();
      expect(originalViewport).not.toBeNull();
      await traverse('back', hashB, b, 'Back before viewport resize');
      await test.step('Restore same passage after viewport reflow', async () => {
        try {
          await page.setViewportSize({ width: originalViewport.width, height: originalViewport.height + 180 });
          await page.evaluate(() => history.forward());
          await expect(page).toHaveURL(url => url.hash === hashA);
          const semanticDistance = () => page.evaluate(address => {
            const flow = document.querySelector('[data-reading-route] [data-reading-flow="essay"]');
            const node = flow?.children[address.index];
            if (!node) return Infinity;
            const heading = flow.querySelector('h2[id]');
            const chip = flow.closest('[data-essay-toc-grid]')?.querySelector('.section-chip');
            const clearance = heading && chip?.offsetHeight
              ? parseFloat(getComputedStyle(heading).scrollMarginTop) || 96 : 96;
            const line = Math.max(innerHeight * 0.34, heading ? clearance + 8 : 0);
            const rect = node.getBoundingClientRect();
            const top = node.offsetParent === flow
              ? flow.getBoundingClientRect().top + flow.clientTop + node.offsetTop : rect.top;
            return Math.abs(top + rect.height * address.fraction + address.gap - line);
          }, readingAddress);
          try {
            await expect.poll(semanticDistance, {
              timeout: 10_000,
              message: 'Forward restores the same passage after viewport-only reflow',
            }).toBeLessThanOrEqual(2);
          } catch (error) {
            const diagnostic = await page.evaluate(address => {
              const flow = document.querySelector('[data-reading-route] [data-reading-flow="essay"]');
              const node = flow?.children[address.index];
              const rect = node?.getBoundingClientRect();
              const heading = flow?.querySelector('h2[id]');
              const chip = flow?.closest('[data-essay-toc-grid]')?.querySelector('.section-chip');
              const clearance = heading && chip?.offsetHeight
                ? parseFloat(getComputedStyle(heading).scrollMarginTop) || 96 : 96;
              const line = Math.max(innerHeight * 0.34, heading ? clearance + 8 : 0);
              const top = flow && node && rect
                ? node.offsetParent === flow
                  ? flow.getBoundingClientRect().top + flow.clientTop + node.offsetTop : rect.top
                : null;
              const historyState = history.state;
              return {
                at: performance.now(), href: location.href, scrollY: window.scrollY,
                viewport: { width: innerWidth, height: innerHeight },
                historyLength: history.length,
                historyState: historyState && { key: historyState.key ?? null, idx: historyState.idx ?? null },
                expected: address,
                actual: node && rect ? {
                  index: address.index, top, height: rect.height,
                  line, semanticDistance: top === null ? null : Math.abs(top + rect.height * address.fraction + address.gap - line),
                  text: node.textContent?.slice(0, 120) ?? '',
                } : null,
                recentNativeTrace: (window.__tlpNativeHistoryTrace ?? []).slice(-18).map(event => ({
                  kind: event.kind,
                  at: Math.round(event.at),
                  hashTail: event.hash?.slice(-24) ?? null,
                  scrollY: event.scrollY,
                  historyLength: event.historyLength,
                  stateKey: event.state?.key?.slice(0, 8) ?? null,
                  stateIndex: event.state?.idx ?? null,
                  eventKey: event.eventState?.key?.slice(0, 8) ?? null,
                  eventIndex: event.eventState?.idx ?? null,
                  writtenKey: event.writtenState?.key?.slice(0, 8) ?? null,
                  writtenIndex: event.writtenState?.idx ?? null,
                  label: event.label ?? null,
                  trusted: event.trusted ?? null,
                  readerKey: event.key ?? null,
                })),
              };
            }, readingAddress).catch(captureError => ({ captureError: String(captureError) }));
            const evidence = { diagnostic };
            const body = JSON.stringify(evidence);
            console.error('NATIVE_FRAGMENT_REFLOW_DIAGNOSTIC ' + body);
            await testInfo.attach('native-fragment-reflow-diagnostic.json', {
              body: JSON.stringify(evidence, null, 2),
              contentType: 'application/json',
            });
            throw new Error(String(error) + '\nNATIVE_FRAGMENT_REFLOW_DIAGNOSTIC ' + body);
          }
          observations.reflow = { address: readingAddress, ...(await settledDocument(page)) };
          expect(observations.reflow.stateKey).toBe(a2.stateKey);
          expect(observations.reflow.stateIndex).toBe(a2.stateIndex);
          expect(Math.abs(observations.reflow.scrollY - a2.scrollY), 'semantic regression must exercise a different raw offset').toBeGreaterThan(10);
        } finally {
          await page.setViewportSize(originalViewport);
        }
      }, { timeout: 15_000 });
    } finally {
      observations.historyTrace = await page.evaluate(() => window.__tlpNativeHistoryTrace ?? []);
      console.log('W226_NATIVE_FRAGMENT_HISTORY ' + JSON.stringify(observations));
      await testInfo.attach('native-fragment-history.json', {
        body: JSON.stringify(observations, null, 2),
        contentType: 'application/json',
      });
    }
  });

  test('first native citation activation transfers focus to the revealed source', async ({ page }) => {
    await openEssay(page, 'brik-case');
    const discovered = page.locator('.essay-body a[href^="#source-"]').first();
    await expect(discovered).toBeVisible();
    const href = await discovered.getAttribute('href');
    expect(href).toMatch(/^#source-/);
    const sourceId = decodeURIComponent(href.slice(1));
    const citation = page.locator('.essay-body a[href="' + href + '"]').first();

    await citation.scrollIntoViewIfNeeded();
    await citation.focus();
    await page.keyboard.press('Enter');

    await expect(page).toHaveURL(url => decodeURIComponent(url.hash.slice(1)) === sourceId);
    const source = page.locator('[id="' + sourceId + '"]');
    await expect(source).toBeVisible();
    await expect.poll(() => page.evaluate(id => document.activeElement?.id === id, sourceId)).toBe(true);
    await expect(source).toHaveAttribute('tabindex', '-1');
  });

  test('repeated same-hash citation activation transfers focus to the re-revealed source', async ({ page }) => {
    await openEssay(page, 'brik-case');
    const discovered = page.locator('.essay-body a[href^="#source-"]').first();
    await expect(discovered).toBeVisible();
    const href = await discovered.getAttribute('href');
    expect(href).toMatch(/^#source-/);
    const sourceId = decodeURIComponent(href.slice(1));
    const source = page.locator('[id="' + sourceId + '"]');
    const citation = page.locator('.essay-body a[href="' + href + '"]').first();

    await citation.scrollIntoViewIfNeeded();
    await citation.focus();
    await page.keyboard.press('Enter');
    await expect(source).toBeVisible();
    const historyBefore = await page.evaluate(() => history.length);

    await page.locator('#sources button').filter({ hasText: 'Архивы' }).first().click();
    await expect(source).toBeHidden();
    await citation.focus();
    await page.keyboard.press('Enter');

    await expect(source).toBeVisible();
    expect(decodeURIComponent(new URL(page.url()).hash.slice(1))).toBe(sourceId);
    expect(await page.evaluate(() => history.length)).toBe(historyBefore);
    await expect.poll(() => page.evaluate(id => document.activeElement?.id === id, sourceId)).toBe(true);
    await expect(source).toHaveAttribute('tabindex', '-1');
  });

  for (const reducedMotion of ['no-preference', 'reduce']) {
    test('repeat source navigation yields to new focus before placement (' + reducedMotion + ')', async ({ page }) => {
      await page.emulateMedia({ reducedMotion });
      await openEssay(page, 'brik-case', '#source-brik-variants');
      const source = page.locator('#source-brik-variants');
      const citation = page.locator('.essay-body a[href="#source-brik-variants"]').first();
      const other = page.locator('.essay-body a[href^="#source-"]:not([href="#source-brik-variants"])').first();
      await expect(source).toBeVisible();
      await page.locator('#sources button').filter({ hasText: 'Архивы' }).first().click();
      await expect(source).toBeHidden();
      await citation.scrollIntoViewIfNeeded();
      await citation.focus();
      const historyBefore = await page.evaluate(() => history.length);
      await page.evaluate(() => {
        const next = document.querySelector('.essay-body a[href^="#source-"]:not([href="#source-brik-variants"])');
        const state = { focusTaken: false, placements: 0 };
        window.__tlpSourceYield = state;
        const scrollIntoView = Element.prototype.scrollIntoView;
        Element.prototype.scrollIntoView = function (...args) {
          if (this.id === 'source-brik-variants') state.placements += 1;
          return scrollIntoView.apply(this, args);
        };
        window.addEventListener('click', () => {
          // The document-level repeat handler schedules its first RAF before
          // this bubble listener. Take focus between its first and second RAF.
          requestAnimationFrame(() => {
            next.focus({ preventScroll: true });
            state.focusTaken = document.activeElement === next;
          });
        }, { once: true });
      });
      await page.keyboard.press('Enter');
      await expect(source).toBeVisible();
      await expect.poll(() => page.evaluate(() => window.__tlpSourceYield.focusTaken)).toBe(true);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await expect(other).toBeFocused();
      expect(await page.evaluate(() => window.__tlpSourceYield.placements)).toBe(0);
      expect(await page.evaluate(() => history.length)).toBe(historyBefore);
      await expect(page).toHaveURL(url => url.hash === '#source-brik-variants');
    });
  }

  test('same-document citation re-reveals filtered source 13 with mobile chapter clearance', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openEssay(page, 'brik-case', '#source-brik-variants');
    const source = page.locator('#source-brik-variants');
    await expect(source).toBeVisible();
    await page.waitForTimeout(1_400);

    await page.locator('#sources button').filter({ hasText: 'Архивы' }).first().click();
    await expect(source).toBeHidden();

    const citation = page.locator('.essay-body a[href="#source-brik-variants"]').first();
    await expect(citation).toBeVisible();
    await citation.scrollIntoViewIfNeeded();
    await citation.focus();
    const historyBefore = await page.evaluate(() => history.length);
    await page.keyboard.press('Enter');

    await expect(page).toHaveURL(url => url.hash === '#source-brik-variants');
    await expect(source).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.activeElement?.id)).toBe('source-brik-variants');
    await expect(source).toHaveAttribute('tabindex', '-1');
    expect(await page.evaluate(() => history.length)).toBe(historyBefore);
    await page.waitForTimeout(1_400);

    const geometry = await page.evaluate(() => {
      const source = document.getElementById('source-brik-variants');
      const chip = document.querySelector('.section-chip-btn');
      const header = document.querySelector('.site-header');
      if (!source || !chip || !header) return null;
      const sourceRect = source.getBoundingClientRect();
      const chipRect = chip.getBoundingClientRect();
      const headerRect = header.getBoundingClientRect();
      return {
        sourceNumber: source.querySelector('span')?.textContent?.trim(),
        sourceTop: sourceRect.top,
        sourceBottom: sourceRect.bottom,
        chipTop: chipRect.top,
        chipBottom: chipRect.bottom,
        headerBottom: headerRect.bottom,
        chromeHidden: document.documentElement.classList.contains('chrome-hidden'),
        hash: location.hash,
        viewportHeight: innerHeight,
      };
    });
    expect(geometry).not.toBeNull();
    expect(geometry.sourceNumber).toBe('13');
    expect(geometry.hash).toBe('#source-brik-variants');
    expect(geometry.chromeHidden).toBe(false);
    expect(geometry.sourceTop).toBeLessThan(geometry.viewportHeight);
    expect(geometry.sourceBottom).toBeGreaterThan(geometry.sourceTop);
    expect(geometry.sourceTop).toBeGreaterThan(Math.max(geometry.chipBottom, geometry.headerBottom) + 8);
  });

});

async function sharePassage(page, target) {
  // Select visible ink. Cold WebKit may still be laying out the long
  // biography above this target when the poem first attaches.
  await page.evaluate(() => document.fonts.ready);
  await target.scrollIntoViewIfNeeded();
  await expect(target).toBeInViewport();
  const expected = await target.evaluate(node => {
    window.__quoteLink = null;
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async url => { window.__quoteLink = url; },
    } });
    node.scrollIntoView({ block: 'center', behavior: 'instant' });
    const range = document.createRange();
    range.selectNodeContents(node);
    const selection = document.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    return range.toString();
  });
  const button = page.locator('.share-line-chip');
  await expect(button).toBeVisible();
  await button.evaluate(node => node.click());
  const link = await page.evaluate(() => window.__quoteLink);
  expect(link).toBeTruthy();
  return { link, expected };
}

test('published passage returns to the selected word after a cold navigation', async ({ page }) => {
  const url = BASE_URL + '/poets/alexander-blok';
  await page.goto(url + '?private=never-copy', { waitUntil: 'domcontentloaded' });
  const repeats = page.locator('[data-reading-flow="poem-blok-1"] [data-poem-canonical-word]').filter({ hasText: /^Ночь,$/u });
  await expect(repeats).toHaveCount(2);
  const word = repeats.last();
  const { link, expected } = await sharePassage(page, word);
  expect(new URL(link).search).toBe('');
  await page.goto('about:blank');
  await page.goto(link, { waitUntil: 'domcontentloaded' });
  await expect(word).toBeAttached();
  await expect.poll(() => word.evaluate(node => {
    const rect = node.getBoundingClientRect();
    return rect.top >= 90 && rect.bottom < innerHeight;
  }), { timeout: 5000 }).toBe(true);
  await expect.poll(() => page.evaluate(() => {
    const highlight = CSS.highlights.get('tlp-passage');
    return highlight && [...highlight][0].toString();
  })).toEqual(expected);
  await expect(word).toBeFocused();
  expect(await repeats.first().evaluate(node => [...CSS.highlights.get('tlp-passage')][0].intersectsNode(node))).toBe(false);
  expect(await word.evaluate(node => [...CSS.highlights.get('tlp-passage')][0].intersectsNode(node))).toBe(true);
  expect(await page.evaluate(() => document.getSelection().toString())).toBe('');
});

test('published passage keeps the exact essay range after reflow and yields to the reader', async ({ page }) => {
  await openEssay(page, 'brik-case');
  const paragraph = page.locator('.essay-body > div p').nth(12);
  await expect(paragraph).toBeAttached();
  const { link, expected } = await sharePassage(page, paragraph);
  expect(new URL(link).hash).toMatch(/^#read1\.essay\./);
  await page.goto('about:blank');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(link, { waitUntil: 'domcontentloaded' });
  await expect.poll(() => page.evaluate(() => {
    const range = [...(CSS.highlights.get('tlp-passage') || [])][0];
    const rect = range && Array.from(range.getClientRects()).find(r => r.width && r.height);
    return rect && { visible: rect.top >= 120 && rect.top < innerHeight - 80, text: range.toString() };
  })).toEqual({ visible: true, text: expected });
  await page.keyboard.press('End');
  await expect.poll(() => paragraph.evaluate(el => el.getBoundingClientRect().bottom)).toBeLessThan(0);
  await page.evaluate(() => window.dispatchEvent(new Event('tlp-poet-corpus-hydrated')));
  await settledDocument(page);
  expect(await paragraph.evaluate(el => el.getBoundingClientRect().bottom)).toBeLessThan(0);
});

test('published passage refuses an earlier identical paragraph inserted after copying', async ({ page }) => {
  await openEssay(page, 'brik-case');
  const flow = page.locator('.essay-body');
  await flow.evaluate(root => {
    // Reproduce the old donor's counterexample inside a real published flow.
    const original = root.querySelectorAll('p')[12].closest('.essay-body > div');
    original.dataset.originalQuote = '';
    const copy = original.cloneNode(true);
    delete copy.dataset.originalQuote;
    original.before(copy);
  });
  const selected = page.locator('[data-original-quote] p').first();
  const { link } = await sharePassage(page, selected);
  const hash = new URL(link).hash;
  expect(hash).toMatch(/^#read1\.essay\./);
  const navigate = async hash => page.evaluate(hash => new Promise(resolve => {
    window.addEventListener('tlp-reveal-chrome', () => {
      requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))));
    }, { once: true });
    location.hash = hash;
  }), hash);
  await navigate(hash);
  await expect.poll(() => selected.evaluate(el => {
    const mark = CSS.highlights.get('tlp-passage');
    return Boolean(mark && [...mark][0].intersectsNode(el));
  })).toBe(true);
  await navigate('#main-content');
  await expect.poll(() => page.evaluate(() => CSS.highlights.has('tlp-passage'))).toBe(false);
  await flow.evaluate(root => {
    const original = root.querySelector('[data-original-quote]');
    original.before(original.previousElementSibling.cloneNode(true));
    document.getSelection().removeAllRanges();
    window.__wrongPlacements = 0;
    window.addEventListener('tlp-anchor-navigation', () => window.__wrongPlacements++);
  });
  await navigate(hash);
  await settledDocument(page);
  expect(await page.evaluate(() => [window.__wrongPlacements, CSS.highlights.has('tlp-passage')])).toEqual([0, false]);
});

test('share selection cannot copy a passage shifted away by late layout', async ({ page }) => {
  await openEssay(page, 'brik-case');
  const paragraph = page.locator('.essay-body > div p').nth(12);
  await sharePassage(page, paragraph);
  const chip = page.locator('.share-line-chip');
  await expect(chip).toBeVisible();
  const offscreen = await paragraph.evaluate(node => {
    window.__quoteLink = null;
    // A block can move without changing the size of its parent. WebKit
    // anchors a padding insertion by scrolling the same amount, even when
    // overflow-anchor is disabled. A translation keeps the ink offscreen.
    node.style.translate = '0 200vh';
    const below = node.getBoundingClientRect().top > innerHeight;
    document.querySelector('.share-line-chip').click();
    return below;
  });
  expect(offscreen).toBe(true);
  await expect(chip).toHaveCount(0);
  expect(await page.evaluate(() => window.__quoteLink)).toBeNull();
  await expect(paragraph).not.toBeInViewport();
  await paragraph.evaluate(el => { el.style.removeProperty('translate'); });
  await expect(chip).toBeVisible();
});

test('a late layout insertion cannot copy invisible ink, even if the browser re-anchors', async ({ page }) => {
  await openEssay(page, 'brik-case');
  const block = page.locator('.essay-body > div p').nth(12);
  await sharePassage(page, block);
  const displaced = await block.evaluate(node => {
    window.__quoteLink = null;
    document.documentElement.style.overflowAnchor = 'none';
    node.closest('.essay-body').style.paddingTop = '200vh';
    const below = node.getBoundingClientRect().top > innerHeight;
    document.querySelector('.share-line-chip').click();
    return below;
  });
  expect(displaced).toBe(true);
  await settledDocument(page);
  expect(await page.evaluate(() => window.__quoteLink)).toBeNull();
  await expect.poll(() => block.evaluate(node => {
    const rect = window.getSelection().getRangeAt(0).getBoundingClientRect();
    const button = document.querySelector('.share-line-chip');
    if (rect.top >= innerHeight || rect.bottom <= 0) return !button;
    return !!button && button.getBoundingClientRect().bottom > 0 && button.getBoundingClientRect().top < innerHeight;
  })).toBe(true);
  await block.evaluate(el => { el.closest('.essay-body').style.removeProperty('padding-top'); el.scrollIntoView({ block: 'center' }); });
  await expect(page.locator('.share-line-chip')).toBeVisible();
});

test.describe('reading position across search', () => {
  const input = page => page.getByRole('combobox', { name: 'Поисковый запрос' });

  for (const verse of [true, false]) {
    test(verse ? 'restore the same verse after widening' : 'restore the paragraph beside a float after narrowing', async ({ page }) => {
      await page.setViewportSize({ width: verse ? 390 : 1200, height: 650 });
      await page.goto(BASE_URL + (verse ? '/poets/alexander-blok' : '/essays/brik-case'), { waitUntil: 'domcontentloaded' });
      await expect(page.locator('main h1').first()).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      let block;
      if (verse) {
        block = page.locator('[data-reading-flow="poem-blok-1"] > span').nth(5);
      } else {
        const paragraphs = page.locator('.essay-body > :has(figure) + :has(p)');
        await expect(paragraphs.first()).toBeAttached();
        const index = await paragraphs.evaluateAll(nodes => nodes.findIndex(node => {
          const prev = node.previousElementSibling;
          return getComputedStyle(prev).float !== 'none' && prev.getBoundingClientRect().bottom > node.getBoundingClientRect().top + 55;
        }));
        expect(index).toBeGreaterThanOrEqual(0);
        block = paragraphs.nth(index);
      }
      await block.scrollIntoViewIfNeeded();
      // The entrance effect moves the ink, not the reading line. Establish
      // the reference from the visible paragraph once it is in place.
      if (!verse) {
        await expect.poll(() => block.evaluate(node => {
          const parent = node.offsetParent;
          return Math.abs(node.getBoundingClientRect().top - parent.getBoundingClientRect().top - parent.clientTop - node.offsetTop);
        })).toBeLessThan(0.6);
      }
      await page.evaluate(() => document.fonts.ready);
      await block.evaluate((node, verse) => {
        const rect = node.getBoundingClientRect();
        scrollBy({ top: rect.top + (verse ? rect.height / 2 : 44) - innerHeight * 0.34, behavior: 'instant' });
      }, verse);
      await settledDocument(page);
      const part = await block.evaluate(node => {
        const r = node.getBoundingClientRect();
        return (innerHeight * 0.34 - r.top) / r.height;
      });
      expect(part).toBeGreaterThan(0);
      expect(part).toBeLessThan(1);
      await page.keyboard.press('Control+k');
      await expect(input(page)).toBeFocused();
      await page.setViewportSize({ width: verse ? 1200 : 390, height: 650 });
      await page.keyboard.press('Escape');
      await expect(input(page)).toBeHidden();
      await settledDocument(page);
      await expect.poll(() => block.evaluate((node, part) => {
        const r = node.getBoundingClientRect();
        return Math.abs(r.top + r.height * part - innerHeight * 0.34);
      }, part)).toBeLessThan(2);
    });
  }

  test('search opened by pointer returns to the visible shell button across a breakpoint', async ({ page, hasTouch }) => {
    await page.setViewportSize({ width: 390, height: 650 });
    await page.goto(BASE_URL + '/articles', { waitUntil: 'domcontentloaded' });
    const opener = page.getByRole('button', { name: 'Открыть поиск и все разделы' });
    await page.locator('header a[href="/"]').first().focus();
    await opener.evaluate(el => el.addEventListener('mousedown', e => e.preventDefault(), { once: true }));
    if (hasTouch) await opener.tap();
    else await opener.click();
    await expect(input(page)).toBeFocused();
    await page.setViewportSize({ width: 1200, height: 560 });
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Открыть поиск — Ctrl K' })).toBeFocused();
  });

  test('a chapter opened from the search palette keeps focus after route settlement', async ({ page }) => {
    await page.goto(BASE_URL + '/privacy', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('main h1').first()).toBeVisible();
    await page.keyboard.press('Control+k');
    await input(page).fill('Берлин: книги');
    await expect(page.getByRole('option', { selected: true })).toHaveAccessibleName(/Берлин: книги/i);
    await input(page).press('Enter');
    const heading = page.locator('[id="sec-берлин-книги-деньги-и-литературная-работа"]');
    await expect(heading).toBeVisible();
    await settledDocument(page);
    await expect(heading).toBeFocused();
  });
});

test('biography keeps its paragraph through text zoom and links to the same published passage', async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 650 });
  await page.goto(BASE_URL + '/poets/alexander-blok', { waitUntil: 'domcontentloaded' });
  const paragraph = page.locator('[data-reading-flow="biography"] > p').first();
  await expect(paragraph).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await paragraph.evaluate(node => {
    const r = node.getBoundingClientRect();
    scrollBy({ top: r.top + r.height * .42 - innerHeight * .34, behavior: 'instant' });
  });
  await settledDocument(page);
  const fraction = await paragraph.evaluate(node => {
    const r = node.getBoundingClientRect();
    return (innerHeight * .34 - r.top) / r.height;
  });
  expect(fraction).toBeCloseTo(.42, 2);
  await page.keyboard.press('Control+k');
  const input = page.getByRole('combobox', { name: 'Поисковый запрос' });
  await expect(input).toBeFocused();
  await page.evaluate(() => { document.documentElement.style.fontSize = '24px'; });
  await page.keyboard.press('Escape');
  await expect(input).toBeHidden();
  await expect.poll(() => paragraph.evaluate((node, part) => {
    const r = node.getBoundingClientRect();
    return Math.abs(r.top + r.height * part - innerHeight * .34);
  }, fraction)).toBeLessThan(2);
  const { link } = await sharePassage(page, paragraph);
  expect(new URL(link).hash).toMatch(/^#read1\.biography\./);
  await page.goto('about:blank');
  await page.goto(link, { waitUntil: 'domcontentloaded' });
  await expect(paragraph).toBeFocused();
  await expect(paragraph).toBeInViewport();
});
