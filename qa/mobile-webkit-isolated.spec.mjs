import { test, expect } from '@playwright/test';
import path from 'node:path';
import fs from 'node:fs';
import {
  ARTIFACT_DIR,
  attachRuntimeDiagnostics,
  chooseRepresentativeLandmark,
  collectDiagnostics,
  expectCleanRuntime,
  expectDiagnostics,
  expectDockInsideViewport,
  gotoRoute,
  scrollLocatorIntoViewport,
  writeArtifact,
} from './mobile-webkit-isolated.helpers.mjs';

const WEBKIT_REVEAL_SETTLE_MS = 1_800;
const HOME_SECTIONS = [
  { slug: 'poet-count', label: 'Поэтов в базе', exact: true },
  { slug: 'poem-of-day', label: 'Стихотворение дня', exact: true },
  { slug: 'featured-poets', label: 'Избранные авторы', exact: true },
  { slug: 'faith-culture', label: 'Вера, культура и', exact: false },
];

const ROUTES = [
  ['poets', '/poets'],
  ['ratings', '/ratings'],
  ['articles', '/articles'],
  ['music', '/music'],
  ['archive', '/archive'],
  ['about', '/about'],
  ['hall', '/hall'],
  ['not-found', '/mobile-platform-route-that-does-not-exist'],
];

function onlySafari(testInfo, reason) {
  test.skip(testInfo.project.name !== 'iphone-safari', reason);
}

async function locateHomeRevealSurface(page, { slug, label, exact }) {
  const target = exact
    ? page.getByText(label, { exact: true }).first()
    : page.getByText(label, { exact: false }).last();
  await target.waitFor({ state: 'attached', timeout: 20_000 });

  const marked = await target.evaluate((node, key) => {
    let current = node;
    let animatedSurface = null;
    while (current && current.id !== 'main-content') {
      const inlineStyle = current.getAttribute('style') || '';
      if (/(?:^|;)\s*(?:opacity|filter|transform)\s*:/.test(inlineStyle)) {
        animatedSurface = current;
        break;
      }
      current = current.parentElement;
    }
    const surface = animatedSurface || node.closest('section') || node;
    if (!(surface instanceof HTMLElement)) return false;
    surface.dataset.qaHomeRevealSurface = key;
    if (node instanceof HTMLElement) node.dataset.qaHomeRevealLabel = key;
    return true;
  }, slug);
  expect(marked, `${label} reveal surface should be discoverable`).toBe(true);

  return {
    target: page.locator(`[data-qa-home-reveal-label="${slug}"]`),
    surface: page.locator(`[data-qa-home-reveal-surface="${slug}"]`),
  };
}

async function inspectRevealSurface(surface) {
  return surface.evaluate((node) => {
    let effectiveOpacity = 1;
    let current = node;
    while (current && current !== document.documentElement) {
      effectiveOpacity *= Number.parseFloat(getComputedStyle(current).opacity || '1');
      current = current.parentElement;
    }
    const style = getComputedStyle(node);
    const rect = node.getBoundingClientRect();
    const filter = style.filter || 'none';
    const blurMatch = /blur\(([-\d.]+)px\)/.exec(filter);
    const blurPx = blurMatch ? Math.abs(Number.parseFloat(blurMatch[1])) : 0;
    return {
      effectiveOpacity,
      filter,
      blurPx,
      intersectsViewport: rect.width > 2 && rect.height > 2 && rect.bottom > 0 && rect.top < window.innerHeight,
      width: rect.width,
      height: rect.height,
    };
  });
}

async function measureHistoricalNoiseTile(page, screenshot) {
  return page.evaluate(async (data) => {
    const image = new Image();
    image.src = data;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Screenshot canvas context unavailable');
    context.drawImage(image, 0, 0);
    // The page has an opaque background. Measure the complete alpha plane,
    // not merely the historical RGB crop; do not composite on a synthetic color.
    const allPixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let nonopaque = 0, zero = 0, minX = canvas.width, minY = canvas.height, maxX = -1, maxY = -1;
    for (let i = 3; i < allPixels.length; i += 4) {
      if (allPixels[i] === 255) continue;
      nonopaque++;
      if (allPixels[i] === 0) zero++;
      const p = (i - 3) / 4, x = p % canvas.width, y = Math.floor(p / canvas.width);
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
    const alphaPlane = { nonopaque, zero, bounds: nonopaque ? { left: minX, top: minY, right: maxX + 1, bottom: maxY + 1 } : null };
    const left = Math.round(canvas.width * 0 / 1179);
    const top = Math.round(canvas.height * 197 / 1977);
    const width = Math.round(canvas.width * 437 / 1179);
    const height = Math.round(canvas.height * 240 / 1977);
    const { data: rgba } = context.getImageData(left, top, width, height);
    let sum = 0;
    let square = 0;
    const count = rgba.length / 4;
    for (let i = 0; i < rgba.length; i += 4) {
      const luminance = (rgba[i] + rgba[i + 1] + rgba[i + 2]) / 3;
      sum += luminance;
      square += luminance * luminance;
    }
    const mean = sum / count;

    // Historical artifact 15570185015 contains a uniformly transparent
    // rectangle (540x297 at 1179x1977), which passes grayStd.
    // Test the actual observed footprint as well as the original RGB crop.
    const solidRect = {
      x: 0,
      y: Math.round(canvas.height * 243 / 1977),
      width: Math.round(canvas.width * 540 / 1179),
      height: Math.round(canvas.height * 297 / 1977),
    };
    const solidPixels = context.getImageData(solidRect.x, solidRect.y, solidRect.width, solidRect.height).data;
    let uniform = true;
    for (let i = 4; i < solidPixels.length; i += 4) {
      if (solidPixels[i] !== solidPixels[0] || solidPixels[i + 1] !== solidPixels[1] ||
          solidPixels[i + 2] !== solidPixels[2] || solidPixels[i + 3] !== solidPixels[3]) {
        uniform = false;
        break;
      }
    }

    // Positive paint witness: the rectangle hid the beginning of the music
    // section label while its suffix was still visible. DOM visibility alone
    // cannot detect that compositor failure. Derive the glyph bounds and ink
    // from the live label rather than a global screenshot brightness threshold.
    const label = [...document.querySelectorAll('.section-label')]
      .find((element) => element.textContent.trim() === 'Музыкальные публикации');
    if (!label || !label.firstChild || label.firstChild.nodeType !== Node.TEXT_NODE) {
      throw new Error('Music section-label text witness unavailable');
    }
    const inkCanvas = document.createElement('canvas');
    inkCanvas.width = inkCanvas.height = 1;
    const inkContext = inkCanvas.getContext('2d');
    if (!inkContext) throw new Error('Label ink canvas unavailable');
    inkContext.fillStyle = getComputedStyle(label).color;
    inkContext.fillRect(0, 0, 1, 1);
    const ink = [...inkContext.getImageData(0, 0, 1, 1).data].slice(0, 3);
    const text = label.firstChild;
    const scaleX = canvas.width / window.innerWidth;
    const scaleY = canvas.height / window.innerHeight;
    const sampleInk = (start, end) => {
      const range = document.createRange();
      range.setStart(text, start);
      range.setEnd(text, end);
      const rect = range.getBoundingClientRect();
      const x = Math.max(0, Math.floor(rect.left * scaleX));
      const y = Math.max(0, Math.floor(rect.top * scaleY));
      const right = Math.min(canvas.width, Math.ceil(rect.right * scaleX));
      const bottom = Math.min(canvas.height, Math.ceil(rect.bottom * scaleY));
      if (right <= x || bottom <= y) throw new Error('Music section-label glyphs outside screenshot');
      const pixels = context.getImageData(x, y, right - x, bottom - y).data;
      let matching = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        // Allow small antialiasing/color-rounding differences, not a dark tile.
        if (pixels[i + 3] === 255 && Math.max(...ink.map((channel, c) => Math.abs(channel - pixels[i + c]))) <= 24) matching++;
      }
      return { x, y, width: right - x, height: bottom - y, matching };
    };
    const labelPaint = {
      ink,
      prefix: sampleInk(0, 3),
      suffix: sampleInk(text.length - 3, text.length),
    };
    return {
      screenshot: { width: canvas.width, height: canvas.height },
      alphaPlane,
      solidRect: { ...solidRect, uniform, firstRgba: [...solidPixels.slice(0, 4)] },
      labelPaint,
      tile: {
        x: left, y: top, width, height, mean,
        grayStd: Math.sqrt(Math.max(0, square / count - mean * mean)),
      },
    };
  }, 'data:image/png;base64,' + screenshot.toString('base64'));
}


async function measureScreenshotAlphaPlane(page, screenshot) {
  return page.evaluate(async (data) => {
    const image = new Image();
    image.src = data;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Screenshot alpha context unavailable');
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let nonopaque = 0, zero = 0, minX = canvas.width, minY = canvas.height, maxX = -1, maxY = -1;
    for (let i = 3; i < pixels.length; i += 4) {
      if (pixels[i] === 255) continue;
      nonopaque++;
      if (pixels[i] === 0) zero++;
      const p = (i - 3) / 4, x = p % canvas.width, y = Math.floor(p / canvas.width);
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
    return {
      width: canvas.width,
      height: canvas.height,
      nonopaque,
      zero,
      bounds: nonopaque ? { left: minX, top: minY, right: maxX + 1, bottom: maxY + 1 } : null,
    };
  }, 'data:image/png;base64,' + screenshot.toString('base64'));
}

async function inspectMusicPaintStack(page) {
  return page.evaluate(() => {
    const describe = (node) => {
      if (!(node instanceof Element)) return null;
      const style = getComputedStyle(node);
      const rect = node.getBoundingClientRect();
      return {
        tag: node.tagName,
        id: node.id || null,
        classes: typeof node.className === 'string' ? node.className : null,
        text: (node.textContent || '').trim().slice(0, 90),
        rect: { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) },
        display: style.display,
        visibility: style.visibility,
        opacity: style.opacity,
        position: style.position,
        zIndex: style.zIndex,
        transform: style.transform,
        filter: style.filter,
        backdropFilter: style.backdropFilter || style.getPropertyValue('-webkit-backdrop-filter'),
        contain: style.contain,
        isolation: style.isolation,
        overflow: style.overflow,
        clipPath: style.clipPath,
        backgroundColor: style.backgroundColor,
        backgroundImage: style.backgroundImage,
        maskImage: style.maskImage || style.getPropertyValue('-webkit-mask-image'),
      };
    };
    const label = [...document.querySelectorAll('.section-label')]
      .find(node => node.textContent.trim() === 'Музыкальные публикации');
    const rangeRect = (start, end) => {
      if (!label?.firstChild || label.firstChild.nodeType !== Node.TEXT_NODE) return null;
      const range = document.createRange();
      range.setStart(label.firstChild, start);
      range.setEnd(label.firstChild, end);
      const r = range.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
    };
    const points = [
      { name: 'missing-label-prefix', x: 50, y: 153 },
      { name: 'visible-label-suffix', x: 230, y: 153 },
      { name: 'hero-title-left', x: 50, y: 230 },
      { name: 'hero-title-right', x: 230, y: 230 },
    ];
    return {
      viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio, scrollY },
      label: describe(label),
      labelPrefix: rangeRect(0, 3),
      labelSuffix: label?.firstChild?.textContent ? rangeRect(Math.max(0, label.firstChild.textContent.length - 3), label.firstChild.textContent.length) : null,
      globalLayers: ['.site-header', '[data-ambient-backdrop]', '.ambient-field', '#main-content', '.theme-page-surface', 'div[class*="z-[1]"]']
        .map(selector => ({ selector, nodes: [...document.querySelectorAll(selector)].slice(0, 3).map(describe) })),
      hitStacks: points.map(point => ({
        ...point,
        stack: document.elementsFromPoint(point.x, point.y).slice(0, 8).map(describe),
      })),
    };
  });
}

for (const section of HOME_SECTIONS) {
  test(`WebKit home principal section ${section.slug} reveals in a fresh context`, async ({ page }, testInfo) => {
    onlySafari(testInfo, 'one bounded WebKit document scroll per fresh page/context');
    const runtime = attachRuntimeDiagnostics(page);
    await gotoRoute(page, '/');
    const { target, surface } = await locateHomeRevealSurface(page, section);

    // A locator action waits for Framer Motion's transformed surface to become
    // stable and can terminate Linux WebKit. The shared helper performs at most
    // two direct scrollingElement assignments and already proves all isolated
    // Safari routes without actionability or cumulative scroll stress.
    await scrollLocatorIntoViewport(page, surface, `${section.label} reveal surface`);
    await page.waitForTimeout(WEBKIT_REVEAL_SETTLE_MS);
    const visual = await inspectRevealSurface(surface);
    await expect(target).toBeVisible();

    const diagnostics = await collectDiagnostics(page);
    writeArtifact(`iphone-safari-home-${section.slug}.json`, {
      project: testInfo.project.name,
      section,
      visual,
      diagnostics,
      runtime,
    });
    await page.screenshot({
      path: path.join(ARTIFACT_DIR, `iphone-safari-home-${section.slug}.png`),
      fullPage: false,
    });

    expect(visual.intersectsViewport, `${section.label} reveal surface should intersect the viewport`).toBe(true);
    expect(visual.width, `${section.label} reveal width`).toBeGreaterThan(2);
    expect(visual.height, `${section.label} reveal height`).toBeGreaterThan(2);
    expect(visual.effectiveOpacity, `${section.label} reveal surface opacity`).toBeGreaterThan(0.9);
    expect(visual.blurPx, `${section.label} reveal surface blur`).toBeLessThanOrEqual(0.05);
    expect(diagnostics.pathname).toBe('/');
    expectDiagnostics(diagnostics);
    expectCleanRuntime(runtime);
  });
}


// Diagnostics only: every variant gets its own fresh browser process through
// the isolated runner. Route interception inserts the CSS before document
// scripts and React render; hot mutations on a damaged backing surface are
// intentionally avoided. No production background, pixel masking or pass waiver.
const MUSIC_PREPAINT_PROBES = [
  { id: 'control', selector: null, declarations: '' },
  { id: 'empty-mask', selector: 'div[class*="mask-image:radial-gradient"]:empty', declarations: 'display:none!important' },
  { id: 'brand-compositing', selector: '[data-brand-raster-stage],[data-brand-raster-layer],[data-brand-raster-image]', declarations: 'transform:none!important;will-change:auto!important;backface-visibility:visible!important' },
  { id: 'music-backdrop', selector: '#main-content header,#main-content header .backdrop-blur', declarations: 'backdrop-filter:none!important;-webkit-backdrop-filter:none!important' },
  { id: 'hero-filter', selector: '.hero-cover', declarations: 'filter:none!important;-webkit-filter:none!important;transform:none!important;scale:none!important' },
  { id: 'music-stack', selector: 'div:has(> .hero-cover)', declarations: 'isolation:isolate!important' },
  { id: 'global-header-no-backdrop', selector: '.site-header', declarations: 'backdrop-filter:none!important;-webkit-backdrop-filter:none!important' },
  { id: 'global-header-no-compositor', selector: '.site-header', declarations: 'transform:none!important;filter:none!important;will-change:auto!important' },
  { id: 'ambient-backdrop-hidden', selector: '[data-ambient-backdrop]', declarations: 'display:none!important' },
  { id: 'ambient-backdrop-no-containment', selector: '[data-ambient-backdrop]', declarations: 'contain:none!important' },
  { id: 'ambient-backdrop-no-isolation', selector: '[data-ambient-backdrop]', declarations: 'isolation:auto!important' },
  { id: 'ambient-fields-no-transform', selector: '[data-ambient-backdrop] .ambient-field', declarations: 'transform:none!important;backface-visibility:visible!important' },
  { id: 'poetry-backdrop-hidden', selector: 'div[class*="z-[1]"]', declarations: 'display:none!important' },
  { id: 'opaque-page-root', selector: 'html,body', declarations: 'background-color:#050505!important' },
];

for (const probe of MUSIC_PREPAINT_PROBES) {
  test('WebKit music prepaint diagnostic ' + probe.id + ' fresh document', async ({ page }, testInfo) => {
    onlySafari(testInfo, 'diagnostic only: one fresh compositor per variant');
    const runtime = attachRuntimeDiagnostics(page);
    let injected = 0;
    await page.route(url => url.pathname === '/music' || url.pathname === '/music/', async route => {
      if (!route.request().isNavigationRequest()) return route.continue();
      const response = await route.fetch();
      const html = await response.text();
      const headEnd = html.toLowerCase().lastIndexOf('</head>');
      if (headEnd < 0) throw new Error('Missing document head for prepaint probe');
      const css = probe.selector ? probe.selector + '{' + probe.declarations + '}' : '';
      const body = html.slice(0, headEnd) + '<style id="qa-music-prepaint">' + css + '</style>' + html.slice(headEnd);
      injected++;
      await route.fulfill({ response, body });
    });
    await gotoRoute(page, '/music');
    expect(injected, 'one intercepted first document').toBeGreaterThan(0);
    await expect(page.locator('#qa-music-prepaint')).toHaveCount(1);
    await expect(page.locator('.noise-bg, [data-shell-noise]')).toHaveCount(0);
    const cover = page.locator('.hero-cover');
    await expect(cover).toBeVisible();
    await cover.evaluate(async image => { await image.decode(); });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(500);
    const applied = await page.evaluate(selector => {
      if (!selector) return [];
      return [...document.querySelectorAll(selector)].map(node => {
        const s = getComputedStyle(node);
        return { display: s.display, transform: s.transform, scale: s.scale,
          willChange: s.willChange, backface: s.backfaceVisibility, isolation: s.isolation,
          backdrop: s.getPropertyValue('backdrop-filter'), webkitBackdrop: s.getPropertyValue('-webkit-backdrop-filter'), filter: s.filter };
      });
    }, probe.selector);
    if (probe.selector) expect(applied.length, 'probe must match live source nodes').toBeGreaterThan(0);
    if (probe.id === 'empty-mask') expect(applied.every(x => x.display === 'none')).toBe(true);
    if (probe.id === 'brand-compositing') expect(applied.every(x => x.transform === 'none' && x.willChange === 'auto' && x.backface === 'visible')).toBe(true);
    if (probe.id === 'music-backdrop') expect(applied.every(x => (!x.backdrop || x.backdrop === 'none') && (!x.webkitBackdrop || x.webkitBackdrop === 'none'))).toBe(true);
    if (probe.id === 'hero-filter') expect(applied.every(x => x.filter === 'none' && x.transform === 'none' && (!x.scale || x.scale === 'none'))).toBe(true);
    if (probe.id === 'music-stack') expect(applied.every(x => x.isolation === 'isolate')).toBe(true);
    const name = 'iphone-safari-music-prepaint-' + probe.id;
    const screenshot = await page.screenshot({path: path.join(ARTIFACT_DIR, name + '.png'), fullPage: false});
    const pixels = await measureHistoricalNoiseTile(page, screenshot);
    const paintStack = await inspectMusicPaintStack(page);
    const diagnostics = await collectDiagnostics(page);
    writeArtifact(name + '.json', { diagnosticOnly: true, probe, injected, applied, pixels, paintStack, diagnostics, runtime });
    console.log('MUSIC_PREPAINT_DIAGNOSTIC', JSON.stringify({id: probe.id, alphaPlane: pixels.alphaPlane, labelPaint: pixels.labelPaint, hit: paintStack.hitStacks[0]?.stack?.[0]}));
    expectDiagnostics(diagnostics);
    expectCleanRuntime(runtime);
    // Do not turn a diagnostic result into repair acceptance. The independent
    // unmodified cold/reload test below remains the mandatory strict gate.
  });
}


test('WebKit music transparent quadrant: hit stack and screenshot clip origin', async ({ page }, testInfo) => {
  onlySafari(testInfo, 'diagnostic only: distinguish viewport paint loss from screenshot-origin loss');
  const runtime = attachRuntimeDiagnostics(page);
  await gotoRoute(page, '/music');
  const cover = page.locator('.hero-cover');
  await expect(cover).toBeVisible();
  await cover.evaluate(async image => { await image.decode(); });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(500);

  const full = await page.screenshot({
    path: path.join(ARTIFACT_DIR, 'iphone-safari-music-origin-full.png'),
    fullPage: false,
  });
  const paintStack = await inspectMusicPaintStack(page);
  const fullAlpha = await measureScreenshotAlphaPlane(page, full);

  // The observed hole occupies x=0..180,y=0..180 CSS px. A crop entirely to
  // its right distinguishes a viewport-fixed hole from a capture-origin tile.
  const rightClip = await page.screenshot({
    path: path.join(ARTIFACT_DIR, 'iphone-safari-music-origin-right-clip.png'),
    clip: { x: 181, y: 81, width: 212, height: 99 },
  });
  const rightClipAlpha = await measureScreenshotAlphaPlane(page, rightClip);
  const leftClip = await page.screenshot({
    path: path.join(ARTIFACT_DIR, 'iphone-safari-music-origin-left-clip.png'),
    clip: { x: 0, y: 81, width: 180, height: 99 },
  });
  const leftClipAlpha = await measureScreenshotAlphaPlane(page, leftClip);

  await page.evaluate(() => window.scrollTo({ top: 180, behavior: 'instant' }));
  await expect.poll(() => page.evaluate(() => scrollY), {timeout: 12_000}).toBe(180);
  const afterScroll = await page.screenshot({
    path: path.join(ARTIFACT_DIR, 'iphone-safari-music-origin-after-scroll.png'),
    fullPage: false,
  });
  const afterScrollAlpha = await measureScreenshotAlphaPlane(page, afterScroll);
  const afterScrollStack = await inspectMusicPaintStack(page);
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await expect.poll(() => page.evaluate(() => scrollY), {timeout:12_000}).toBe(0);
  const returned = await page.screenshot({
    path:path.join(ARTIFACT_DIR,'iphone-safari-music-origin-return-zero.png'),fullPage:false,
  });
  const returnedPixels = await measureHistoricalNoiseTile(page,returned);
  const returnedStack = await inspectMusicPaintStack(page);
  const cssScale = await page.screenshot({
    path:path.join(ARTIFACT_DIR,'iphone-safari-music-origin-css-scale.png'),fullPage:false,scale:'css',
  });
  const cssScalePixels = await measureHistoricalNoiseTile(page,cssScale);

  writeArtifact('iphone-safari-music-origin-diagnostic.json', {
    diagnosticOnly: true,
    fullAlpha,
    rightClipAlpha,
    leftClipAlpha,
    afterScrollAlpha,
    paintStack,
    afterScrollStack,
    returnedPixels,
    returnedStack,
    cssScalePixels,
    runtime,
  });
  console.log('MUSIC_ORIGIN_DIAGNOSTIC', JSON.stringify({
    fullAlpha,
    rightClipAlpha,
    leftClipAlpha,
    afterScrollAlpha,
    returnedAlpha: returnedPixels.alphaPlane,
    returnedLabel: returnedPixels.labelPaint,
    cssScaleAlpha: cssScalePixels.alphaPlane,
    cssScaleLabel: cssScalePixels.labelPaint,
    prefixHit: paintStack.hitStacks[0]?.stack?.[0],
  }));
  expectDiagnostics(await collectDiagnostics(page));
  expectCleanRuntime(runtime);
});

test('WebKit music cold document has no procedural shell grain or rectangular paint tile', async ({ page }, testInfo) => {
  onlySafari(testInfo, 'verify the production document without the removed SVG grain overlay');
  const runtime = attachRuntimeDiagnostics(page);
  await gotoRoute(page, '/music');
  await expect(page.locator('.noise-bg, [data-shell-noise]')).toHaveCount(0);

  const cover = page.locator('.hero-cover');
  await expect(cover).toBeVisible();
  await expect.poll(
    () => cover.evaluate((image) => image.complete && image.naturalWidth > 0),
    { timeout: 12_000 },
  ).toBe(true);
  await expectDockInsideViewport(page);

  const capture = async (phase) => {
    const decodedCover = await cover.evaluate(async (image) => {
      await image.decode();
      return { currentSrc: image.currentSrc, naturalWidth: image.naturalWidth, naturalHeight: image.naturalHeight };
    });
    expect(decodedCover.currentSrc, phase + ' decoded cover URL').toBeTruthy();
    expect(decodedCover.naturalWidth, phase + ' decoded cover width').toBeGreaterThan(0);
    expect(decodedCover.naturalHeight, phase + ' decoded cover height').toBeGreaterThan(0);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(500);
    const screenshot = await page.screenshot({
      path: path.join(ARTIFACT_DIR, 'iphone-safari-music-no-shell-grain-' + phase + '.png'),
      fullPage: false,
    });
    const pixels = await measureHistoricalNoiseTile(page, screenshot);
    return { phase, decodedCover, pixels, diagnostics: await collectDiagnostics(page) };
  };

  const first = await capture('initial');
  const landmark = await chooseRepresentativeLandmark(page);
  await scrollLocatorIntoViewport(page, landmark, 'music representative landmark');
  await gotoRoute(page, '/music');
  await expect(page.locator('.noise-bg, [data-shell-noise]')).toHaveCount(0);
  await expect(cover).toBeVisible();
  await expect.poll(
    () => cover.evaluate((image) => image.complete && image.naturalWidth > 0),
    { timeout: 12_000 },
  ).toBe(true);
  const second = await capture('after-scroll-reload');

  writeArtifact('iphone-safari-music-no-shell-grain.json', {
    sourceRepair: true,
    removedLayer: '.noise-bg',
    first,
    second,
    runtime,
  });
  expect(first.pixels.tile.grayStd, 'historical RGB tile must not return on cold load').toBeLessThan(10);
  expect(second.pixels.tile.grayStd, 'historical RGB tile must not return after scroll and reload').toBeLessThan(10);
  for (const captureResult of [first, second]) {
    const { phase, pixels } = captureResult;
    expect(pixels.alphaPlane.nonopaque, phase + ' opaque page must have no transparent screenshot pixels').toBe(0);
    expect(pixels.solidRect.uniform, phase + ' historical paint footprint must not be a solid rectangle').toBe(false);
    expect(pixels.labelPaint.prefix.matching, phase + ' music label prefix must be visibly painted').toBeGreaterThan(0);
    expect(pixels.labelPaint.suffix.matching, phase + ' music label suffix control must be visibly painted').toBeGreaterThan(0);
  }
  expectDiagnostics(first.diagnostics);
  expectDiagnostics(second.diagnostics);
  expectCleanRuntime(runtime);
});

// A DOM-visible heading can still be absent from a WebKit capture.
// Keep the original PNG and independently count opaque foreground ink in
// the plain first text run of the actual first-viewport heading.
async function inspectTopHeading(page) {
  return page.locator('#main-content h1').first().evaluate(node => {
    const rect = node.getBoundingClientRect();
    let opacity = 1;
    let visible = true;
    for (let parent = node; parent; parent = parent.parentElement) {
      const style = getComputedStyle(parent);
      opacity *= Number(style.opacity);
      visible &&= style.display !== 'none' && style.visibility === 'visible';
    }
    const text = [...node.childNodes].find(child =>
      child.nodeType === Node.TEXT_NODE && child.textContent.trim().length >= 2);
    if (!text) throw new Error('No plain heading text run for paint witness');
    const range = document.createRange();
    range.selectNodeContents(text);
    const runs = [...range.getClientRects()].filter(r => r.width > 2 && r.height > 2)
      .map(r => ({left:r.left,top:r.top,right:r.right,bottom:r.bottom}));
    const color = getComputedStyle(node).color;
    return {text:node.textContent.trim(), plainText:text.textContent.trim(),
      color, opacity, visible, scrollY, width:innerWidth, height:innerHeight,
      rect:{left:rect.left,top:rect.top,right:rect.right,bottom:rect.bottom}, runs};
  });
}
async function measureHeadingInk(page, screenshot, heading) {
  return page.evaluate(async ({data, heading}) => {
    const image = new Image();
    image.src = data;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Heading paint canvas unavailable');
    context.fillStyle = heading.color;
    context.fillRect(0,0,1,1);
    const ink = [...context.getImageData(0,0,1,1).data].slice(0,3);
    context.clearRect(0,0,canvas.width,canvas.height);
    context.drawImage(image,0,0);
    const sx = canvas.width / heading.width, sy = canvas.height / heading.height;
    const runs = heading.runs.map(r => {
      const x = Math.max(0,Math.floor(r.left*sx)), y = Math.max(0,Math.floor(r.top*sy));
      const right = Math.min(canvas.width,Math.ceil(r.right*sx));
      const bottom = Math.min(canvas.height,Math.ceil(r.bottom*sy));
      if (right <= x || bottom <= y) return {matching:0,area:0};
      const {data:pixels} = context.getImageData(x,y,right-x,bottom-y);
      let matching = 0;
      for(let i=0;i<pixels.length;i+=4) {
        if(pixels[i+3] === 255 && Math.max(...ink.map((c,k)=>Math.abs(c-pixels[i+k]))) <= 24) matching++;
      }
      return {x,y,right,bottom,matching,area:(right-x)*(bottom-y)};
    });
    return {ink,runs,matching:runs.reduce((sum,r)=>sum+r.matching,0)};
  }, {data:'data:image/png;base64,'+screenshot.toString('base64'),heading});
}

for (const [name, route] of ROUTES) {
  test(`WebKit ${name} route keeps one representative lazy landmark and runtime stable`, async ({ page }, testInfo) => {
    onlySafari(testInfo, 'isolated WebKit route probe');
    const runtime = attachRuntimeDiagnostics(page);
    await gotoRoute(page, route);
    const landmark = await chooseRepresentativeLandmark(page);
    await scrollLocatorIntoViewport(page, landmark, `${name} representative landmark`);
    const lowerDiagnostics = await collectDiagnostics(page);

    // A navigation reset is safer in Linux WebKit than a second sequence of
    // upward scroll commands, while the lower landmark has already been proved.
    await gotoRoute(page, route);
    await expectDockInsideViewport(page);
    const requireHeadingPaint = name === 'archive' || name === 'poets';
    let heading = null;
    if (requireHeadingPaint) {
      await page.evaluate(() => document.fonts.ready);
      await page.locator('#main-content h1').first().waitFor({state:'visible', timeout:20_000});
      await expect.poll(async () => {
        heading = await inspectTopHeading(page);
        return heading.visible && heading.opacity > 0.9 && Math.abs(heading.scrollY) <= 1
          && heading.runs.length > 0 && heading.runs.every(r =>
            r.top >= 0 && r.bottom <= heading.height && r.right > 0 && r.left < heading.width);
      }, {timeout:20_000, message:name+' first viewport heading ready for paint capture'}).toBe(true);
    }
    const topDiagnostics = await collectDiagnostics(page);
    const screenshot = await page.screenshot({
      path: path.join(ARTIFACT_DIR, `iphone-safari-${name}-isolated-route.png`),
      fullPage: false,
    });
    const afterCapture = requireHeadingPaint ? await inspectTopHeading(page) : null;
    const headingPaint = requireHeadingPaint ? await measureHeadingInk(page,screenshot,heading) : null;
    writeArtifact(`iphone-safari-${name}-isolated-route.json`, {
      project: testInfo.project.name,
      name,
      route,
      runtime,
      lowerDiagnostics,
      topDiagnostics,
      heading,
      afterCapture,
      headingPaint,
    });
    if (requireHeadingPaint) {
      expect(afterCapture.text, name+' heading unchanged during capture').toBe(heading.text);
      expect(Math.abs(afterCapture.scrollY-heading.scrollY),name+' capture scroll drift').toBeLessThanOrEqual(1);
      expect(afterCapture.runs.length,name+' heading run count stable').toBe(heading.runs.length);
      for (let i=0;i<heading.runs.length;i++) {
        for(const edge of ['left','top','right','bottom']) {
          expect(Math.abs(afterCapture.runs[i][edge]-heading.runs[i][edge]),name+' heading geometry stable: '+edge).toBeLessThanOrEqual(1);
        }
      }
      expect(headingPaint.matching, name+' actual heading foreground pixels in original PNG').toBeGreaterThan(0);
    }

    if (name === 'music') {
      const cover = page.locator('.hero-cover');
      await expect(cover).toBeVisible();
      await expect.poll(
        () => cover.evaluate((image) => image.complete && image.naturalWidth > 0 && image.naturalHeight > 0),
        { timeout: 12_000, message: 'music hero cover must decode before paint diagnostics' },
      ).toBe(true);
      // Record the real painted-layer candidates at the coordinates of the
      // previous RGB tile. The reference capture was 1179 x 1977 physical
      // pixels; map its crop to the current viewport's CSS coordinates.
      const inspectPaint = () => cover.evaluate((image) => {
        const describeStyle = (style) => ({
          display: style.display,
          visibility: style.visibility,
          opacity: style.opacity,
          position: style.position,
          zIndex: style.zIndex,
          pointerEvents: style.pointerEvents,
          filter: style.filter,
          backdropFilter: style.getPropertyValue('backdrop-filter'),
          transform: style.transform,
          scale: style.getPropertyValue('scale'),
          translate: style.getPropertyValue('translate'),
          rotate: style.getPropertyValue('rotate'),
          willChange: style.willChange,
          mixBlendMode: style.mixBlendMode,
          isolation: style.isolation,
          clipPath: style.clipPath,
          objectFit: style.objectFit,
          objectPosition: style.objectPosition,
        });
        const describe = (element) => {
          const rect = element.getBoundingClientRect();
          return {
            tag: element.tagName,
            id: element.id,
            classes: element.getAttribute('class'),
            src: (element.currentSrc || element.getAttribute('src') || '').slice(0, 512),
            rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
            ...describeStyle(getComputedStyle(element)),
          };
        };
        const ancestors = [];
        for (let node = image; node; node = node.parentElement) {
          ancestors.push({
            ...describe(node),
            pseudo: ['::before', '::after'].map((selector) => {
              const style = getComputedStyle(node, selector);
              return { selector, content: style.content, ...describeStyle(style) };
            }),
          });
        }
        const points = [
          [218.5, 317], [8, 205], [429, 205], [8, 429], [429, 429],
        ].map(([x, y]) => ({
          x: Math.min(innerWidth - 1, Math.max(0, x * innerWidth / 1179)),
          y: Math.min(innerHeight - 1, Math.max(0, y * innerHeight / 1977)),
        }));
        // elementsFromPoint omits pointer-events:none; retain those intersecting
        // candidates separately, including possible decorative compositor layers.
        const transparentCandidates = [...document.querySelectorAll('body *')]
          .filter((element) => {
            const rect = element.getBoundingClientRect();
            if (!points.some(({ x, y }) => x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom)) return false;
            const style = getComputedStyle(element);
            return style.pointerEvents === 'none' && style.display !== 'none'
              && style.visibility !== 'hidden' && Number(style.opacity) > 0;
          });
        return {
          src: image.currentSrc,
          naturalWidth: image.naturalWidth,
          naturalHeight: image.naturalHeight,
          ...describe(image),
          viewport: { width: innerWidth, height: innerHeight, devicePixelRatio },
          referenceCrop: { width: 1179, height: 1977, x: 0, y: 197, right: 437, bottom: 437 },
          ancestors,
          hitStacks: points.map(({ x, y }) => ({
            x, y, elements: document.elementsFromPoint(x, y).map(describe),
          })),
          pointerTransparentCount: transparentCandidates.length,
          pointerTransparent: transparentCandidates.slice(0, 80).map(describe),
        };
      });

      // The decoded source is independent of page CSS, transforms and
      // compositor overlays. Preserve its native-resolution pixels, not a
      // scaled thumbnail that could hide the observed artifact.
      const sourceEvidence = await cover.evaluate(async (image) => {
        try {
          await image.decode();
          const canvas = document.createElement('canvas');
          canvas.width = image.naturalWidth;
          canvas.height = image.naturalHeight;
          const context = canvas.getContext('2d');
          if (!context) throw new Error('Canvas 2D context unavailable');
          context.drawImage(image, 0, 0);
          return { dataUrl: canvas.toDataURL('image/png'), error: null };
        } catch (error) {
          return { dataUrl: null, error: String(error) };
        }
      });
      const { dataUrl, error: sourceError } = sourceEvidence;
      const sourceFile = dataUrl?.startsWith('data:image/png;base64,')
        ? 'iphone-safari-music-source-pixels.png'
        : null;
      if (sourceFile) {
        fs.writeFileSync(path.join(ARTIFACT_DIR, sourceFile), Buffer.from(dataUrl.split(',')[1], 'base64'));
      }

      // Preserve the settled baseline and isolate the cover and header
      // compositing candidates independently. The procedural SVG grain was
      // removed at source after source-canvas and cold no-grain witnesses
      // isolated it as the sole cause of the rectangular Safari paint tile.
      // Restore all overrides even on capture failure.
      await page.waitForTimeout(500);
      const paintState = await inspectPaint();
      expect(paintState.pointerTransparent.some((element) => (element.classes || '').includes('noise-bg')),
        'the removed procedural grain layer must not remain in the paint stack').toBe(false);
      await page.screenshot({
        path: path.join(ARTIFACT_DIR, 'iphone-safari-music-settled-repeat.png'),
        fullPage: false,
      });
      await page.addStyleTag({
        content: [
          'html[data-qa-music-no-filter] .hero-cover { filter: none !important; -webkit-filter: none !important; }',
          'html[data-qa-music-no-transform] .hero-cover { transform: none !important; scale: none !important; translate: none !important; rotate: none !important; }',
          'html[data-qa-music-no-cover] .hero-cover { visibility: hidden !important; }',
          'html[data-qa-music-no-header-backdrop] header { backdrop-filter: none !important; -webkit-backdrop-filter: none !important; }',
        ].join('\n'),
      });
      const variants = {};
      for (const variant of ['no-filter', 'no-transform', 'no-cover', 'no-header-backdrop']) {
        const attribute = 'data-qa-music-' + variant;
        await page.locator('html').evaluate((node, name) => node.setAttribute(name, ''), attribute);
        try {
          await page.waitForTimeout(250);
          variants[variant] = await inspectPaint();
          variants[variant].controls = await page.evaluate(() => {
            const describe = (element) => {
              const style = getComputedStyle(element);
              return {
                tag: element.tagName,
                classes: element.getAttribute('class'),
                display: style.display,
                visibility: style.visibility,
                opacity: style.opacity,
                backdropFilter: style.getPropertyValue('backdrop-filter'),
                webkitBackdropFilter: style.getPropertyValue('-webkit-backdrop-filter'),
              };
            };
            return {
              cover: [...document.querySelectorAll('.hero-cover')].map(describe),
              headers: [...document.querySelectorAll('header')].map(describe),
            };
          });
          await page.screenshot({
            path: path.join(ARTIFACT_DIR, 'iphone-safari-music-' + variant + '.png'),
            fullPage: false,
          });
        } finally {
          await page.locator('html').evaluate((node, name) => node.removeAttribute(name), attribute);
        }
      }
      writeArtifact('iphone-safari-music-paint-diagnostics.json', {
        project: testInfo.project.name,
        paintState,
        variants,
        sourcePixels: { file: sourceFile, error: sourceError },
        pageWipeHidden: await page.locator('.page-wipe').isHidden(),
      });
    }

    expectDiagnostics(lowerDiagnostics);
    expectDiagnostics(topDiagnostics, { requireTopChrome: true });
    expectCleanRuntime(runtime);
  });
}

test('WebKit home dock, search sheet and tap targets remain usable in a fresh context', async ({ page }, testInfo) => {
  onlySafari(testInfo, 'isolated replacement for the generic Safari dock/search test');
  const runtime = attachRuntimeDiagnostics(page);
  await gotoRoute(page, '/');
  await expectDockInsideViewport(page);

  const dock = page.locator('.mobile-dock');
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

  await page.screenshot({
    path: path.join(ARTIFACT_DIR, 'iphone-safari-search-sheet-isolated.png'),
    fullPage: false,
  });
  await page.getByRole('button', { name: 'Закрыть поиск' }).tap();
  await expect(dialog).toBeHidden();
  await expect.poll(() => page.evaluate(() => Boolean(window.__TLP_MODAL_OPEN))).toBe(false);
  expectCleanRuntime(runtime);
});
