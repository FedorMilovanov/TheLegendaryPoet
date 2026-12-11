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
      if (current.hasAttribute('data-reveal-state') || /(?:^|;)\s*(?:opacity|filter|transform)\s*:/.test(inlineStyle)) {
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
    const opacityOwners = [];
    // Sample the original assertion before inspecting optional animation metadata.
    while (current && current !== document.documentElement) {
      const opacity = Number.parseFloat(getComputedStyle(current).opacity || '1');
      effectiveOpacity *= opacity;
      opacityOwners.push({ element: current, opacity });
      current = current.parentElement;
    }
    const style = getComputedStyle(node);
    const rect = node.getBoundingClientRect();
    const filter = style.filter || 'none';
    const blurMatch = /blur\(([-\d.]+)px\)/.exec(filter);
    const blurPx = blurMatch ? Math.abs(Number.parseFloat(blurMatch[1])) : 0;
    // Record which owner is still transitioning; distinguish a late reveal,
    // a running/stalled CSS timeline and opacity inherited from an ancestor.
    // These are read-only observations, not a second wait or forced finish.
    const sampledAt = performance.now();
    const animationOwners = opacityOwners.map(({ element, opacity }) => {
      const computed = getComputedStyle(element);
      const animations = typeof element.getAnimations === 'function'
        ? element.getAnimations().map(animation => {
            const timing = animation.effect?.getComputedTiming();
            return {
              property: animation.transitionProperty ?? null,
              playState: animation.playState,
              pending: animation.pending,
              startTime: animation.startTime,
              currentTime: animation.currentTime,
              duration: timing?.duration ?? null,
              delay: timing?.delay ?? null,
              progress: timing?.progress ?? null,
            };
          })
        : [];
      return {
        tag: element.tagName,
        id: element.id || null,
        revealState: element.getAttribute('data-reveal-state'),
        opacity,
        inlineOpacity: element.style?.opacity ?? null,
        transitionProperty: computed.transitionProperty,
        transitionDuration: computed.transitionDuration,
        transitionDelay: computed.transitionDelay,
        animations,
      };
    });
    return {
      effectiveOpacity,
      filter,
      blurPx,
      intersectsViewport: rect.width > 2 && rect.height > 2 && rect.bottom > 0 && rect.top < window.innerHeight,
      width: rect.width,
      height: rect.height,
      sampledAt,
      timelineTime: document.timeline?.currentTime ?? null,
      animationOwners,
    };
  });
}

for (const section of HOME_SECTIONS) {
  test(`WebKit home principal section ${section.slug} reveals in a fresh context`, async ({ page }, testInfo) => {
    onlySafari(testInfo, 'one bounded WebKit document scroll per fresh page/context');
    const runtime = attachRuntimeDiagnostics(page);
    await gotoRoute(page, '/');
    const { target, surface } = await locateHomeRevealSurface(page, section);
    const sharedOwner = section.slug !== 'faith-culture';
    const staticPresentation = await surface.evaluate(node => {
      const style = getComputedStyle(node);
      return { owner: node.hasAttribute('data-reveal-state'), opacity: style.opacity,
        transform: style.transform, filter: style.filter, translate: style.translate,
        transition: style.transitionProperty, willChange: style.willChange, animationName: style.animationName,
        inlineOpacity: node.style.opacity, inlineTransform: node.style.transform,
        inlineFilter: node.style.filter, inlineTranslate: node.style.translate };
    });
    if (sharedOwner) {
      expect(staticPresentation, section.label + ': readable before entrance').toMatchObject({
        owner: true, opacity: '1', filter: 'none', animationName: 'none',
        inlineOpacity: '', inlineTransform: '', inlineFilter: '', inlineTranslate: '',
      });
      if (section.slug === 'poet-count') {
        expect(staticPresentation.transition, 'the stat card keeps its authored hover transition').toContain('transform');
      }
    }

    // A locator action waits for Framer Motion's transformed surface to become
    // stable and can terminate Linux WebKit. The shared helper performs at most
    // two direct scrollingElement assignments and already proves all isolated
    // Safari routes without actionability or cumulative scroll stress.
    await scrollLocatorIntoViewport(page, surface, `${section.label} reveal surface`);
    await page.waitForTimeout(WEBKIT_REVEAL_SETTLE_MS);
    const visual = await inspectRevealSurface(surface);
    await expect(target).toBeVisible();

    const diagnostics = await collectDiagnostics(page);
    const screenshot = await page.screenshot({
      path: path.join(ARTIFACT_DIR, `iphone-safari-home-${section.slug}.png`),
      fullPage: false,
    });
    const alphaPlane = await measureScreenshotAlphaPlane(page, screenshot);
    fs.writeFileSync(path.join(ARTIFACT_DIR, `iphone-safari-home-${section.slug}-attempt-${testInfo.retry}.png`), screenshot);
    writeArtifact(`iphone-safari-home-${section.slug}.json`, {
      project: testInfo.project.name,
      section,
      staticPresentation,
      visual,
      diagnostics,
      alphaPlane,
      runtime,
    });
    writeArtifact(`iphone-safari-home-${section.slug}-attempt-${testInfo.retry}.json`, {
      project: testInfo.project.name, section, staticPresentation, visual, diagnostics, alphaPlane, runtime,
    });
    expect(alphaPlane.nonopaque, `${section.label}: opaque page viewport must have no transparent pixels`).toBe(0);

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


test('WebKit music transparent quadrant: hit stack and screenshot clip origin', async ({ page }, testInfo) => {
  onlySafari(testInfo, 'diagnostic only: distinguish viewport paint loss from screenshot-origin loss');
  const runtime = attachRuntimeDiagnostics(page);
  await gotoRoute(page, '/music');
  const cover = page.locator('.hero-cover');
  await expect(cover).toBeVisible();
  await cover.evaluate(async image => { await image.decode(); });
  await page.evaluate(() => document.fonts.ready);
  await expect.poll(() => page.evaluate(() => scrollY), {timeout: 12_000}).toBe(0);

  const full = await page.screenshot({
    path: path.join(ARTIFACT_DIR, 'iphone-safari-music-origin-full.png'),
    fullPage: false,
  });
  const paintStack = await inspectMusicPaintStack(page);
  const fullAlpha = await measureScreenshotAlphaPlane(page, full);

  // R84: the large origin tile is gone, but a smaller alpha footprint may
  // remain at the bottom-left while the mobile rail is not painted.
  // Keep the original first capture and strict gate completely unchanged.
  let residualDock = null;
  if (fullAlpha.nonopaque > 0 && fullAlpha.bounds?.top >= (paintStack.viewport.height - 16) * paintStack.viewport.dpr) {
    const readDock = () => page.evaluate(() => {
      const inspect = selector => {
        const node = document.querySelector(selector);
        if (!node) return null;
        const r = node.getBoundingClientRect(), c = getComputedStyle(node);
        return {rect:{x:r.x,y:r.y,w:r.width,h:r.height},opacity:c.opacity,transform:c.transform,
          display:c.display,visibility:c.visibility,filter:c.filter,backdropFilter:c.backdropFilter,
          animations:node.getAnimations().map(a=>({playState:a.playState,currentTime:a.currentTime}))};
      };
      return {at:performance.now(),scrollY,dpr:devicePixelRatio,width:innerWidth,height:innerHeight,
        chromeHidden:document.documentElement.classList.contains('chrome-hidden'),
        dock:inspect('.mobile-dock'),rail:inspect('.dock-rail'),fab:inspect('.dock-fab'),
        bottomLeft:document.elementsFromPoint(8,innerHeight-4).slice(0,6).map(n=>({tag:n.tagName,classes:n.getAttribute('class')}))};
    });
    const firstState=await readDock();
    // Observe natural entrance completion at unchanged scroll position.
    // No synthetic scroll, CSS override, forced repaint or timeout waiver.
    let settled=false;
    try {
      await page.waitForFunction(()=>{
        const rail=document.querySelector('.dock-rail');
        if(!rail)return false;
        const c=getComputedStyle(rail);
        const matrix=c.transform==='none'?null:new DOMMatrixReadOnly(c.transform);
        return scrollY===0&&Number(c.opacity)>=0.999&&(!matrix||Math.abs(matrix.m42)<0.25);
      },null,{timeout:3000});
      settled=true;
    } catch { /* diagnostic must report rather than hide an unsettled rail */ }
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const settledState=await readDock();
    const settledPng=await page.screenshot({path:path.join(ARTIFACT_DIR,'iphone-safari-music-residual-dock-settled.png'),fullPage:false});
    const settledPaint=await measureHistoricalNoiseTile(page,settledPng);
    const clip=await page.screenshot({path:path.join(ARTIFACT_DIR,'iphone-safari-music-residual-bottom-clip.png'),
      clip:{x:0,y:paintStack.viewport.height-16,width:64,height:16}});
    residualDock={firstState,settled,settledState,afterCaptureState:await readDock(),
      settledPaint,clipAlpha:await measureScreenshotAlphaPlane(page,clip)};
    console.log('MUSIC_RESIDUAL_DOCK',JSON.stringify(residualDock));
  }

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
  await expect.poll(() => page.evaluate(() => Math.abs(scrollY - 180)), {timeout:12_000}).toBeLessThanOrEqual(1);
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
    residualDock,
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


test('WebKit music cold and reloaded document has complete painted label and opaque viewport', async ({ page }, testInfo) => {
  onlySafari(testInfo, 'verify the actual production shell without altering its layers');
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
    await expect.poll(() => page.evaluate(() => Math.abs(scrollY)), {timeout:12_000}).toBeLessThanOrEqual(1);
    const screenshot = await page.screenshot({
      path: path.join(ARTIFACT_DIR, 'iphone-safari-music-paint-gate-' + phase + '.png'),
      fullPage: false,
    });
    const pixels = await measureHistoricalNoiseTile(page, screenshot);
    fs.writeFileSync(path.join(ARTIFACT_DIR, 'iphone-safari-music-paint-gate-' + phase + '-attempt-' + testInfo.retry + '.png'), screenshot);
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

  const report = {
    testedSha: process.env.TESTED_SHA,
    sourceRepair: true,
    shellLayerPreserved: false,
    first,
    second,
    runtime,
  };
  writeArtifact('iphone-safari-music-paint-gate.json', report);
  writeArtifact('iphone-safari-music-paint-gate-attempt-' + testInfo.retry + '.json', report);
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

 
// W85: diagnostic only. This contour runs only after the unchanged strict
// gate reports the bottom-edge footprint; each case uses a fresh test page.
// A clean intervention has causal value only if the sibling control fails
// comparably. Never substitute these captures for the strict default gate.
for (const variant of ['control','stationary','no-backdrop']) {
  test('WebKit music residual dock cold intervention '+variant, async ({page},testInfo)=>{
    test.skip(process.env.TLP_WEBKIT_PROCESS_ID!=='music-residual-'+variant,'only explicit residual diagnostic process');
    onlySafari(testInfo,'bounded bottom-edge isolation after strict paint failure');
    const runtime=attachRuntimeDiagnostics(page);
    const rules={
      control:'',
      stationary:'.mobile-dock .dock-rail { transform:none!important; translate:none!important; opacity:1!important; }',
      'no-backdrop':'.mobile-dock .dock-rail { backdrop-filter:none!important; -webkit-backdrop-filter:none!important; }',
    };
    await page.addInitScript(({css,variant})=>{
      // Apply before the app creates the rail, not by forcing repaint after
      // a failing frame. The control installs the same empty style element.
      const install=()=>{
        if(!document.head)return false;
        const style=document.createElement('style');
        style.setAttribute('data-qa-dock-intervention',variant);
        style.textContent=css;document.head.append(style);
        return true;
      };
      if(!install()){
        const observer=new MutationObserver(()=>{if(install())observer.disconnect();});
        observer.observe(document,{childList:true,subtree:true});
      }
    },{css:rules[variant],variant});
    await gotoRoute(page,'/music');
    await expect(page.locator('.noise-bg, [data-shell-noise]')).toHaveCount(0);
    const cover=page.locator('.hero-cover');
    await expect(cover).toBeVisible();
    await expect.poll(()=>cover.evaluate(image=>image.complete&&image.naturalWidth>0),{timeout:12_000}).toBe(true);
    await expectDockInsideViewport(page);
    await cover.evaluate(image=>image.decode());
    await page.evaluate(()=>document.fonts.ready);
    await expect.poll(()=>page.evaluate(()=>Math.abs(scrollY)),{timeout:12_000}).toBeLessThanOrEqual(1);
    const state=()=>page.evaluate(()=>{
      const describe=selector=>{
        const el=document.querySelector(selector);
        if(!el)return null;
        const c=getComputedStyle(el),r=el.getBoundingClientRect();
        return {rect:{x:r.x,y:r.y,w:r.width,h:r.height},opacity:Number(c.opacity),
          transform:c.transform,translate:c.translate,backdrop:c.backdropFilter||c.webkitBackdropFilter,
          visibility:c.visibility,display:c.display};
      };
      const rail=describe('.dock-rail');
      const matrix=rail&&rail.transform!=='none'?new DOMMatrixReadOnly(rail.transform):null;
      return {at:performance.now(),width:innerWidth,height:innerHeight,dpr:devicePixelRatio,
        docWidth:document.documentElement.scrollWidth,docHeight:document.documentElement.scrollHeight,
        scrollX,scrollY,chromeHidden:document.documentElement.classList.contains('chrome-hidden'),
        installed:document.querySelector('[data-qa-dock-intervention]')?.getAttribute('data-qa-dock-intervention')??null,
        dock:describe('.mobile-dock'),rail,fab:describe('.dock-fab'),railY:matrix?.m42??0};
    });
    const before=await state();
    const stem='iphone-safari-music-residual-intervention-'+variant+'-attempt-'+testInfo.retry;
    const png=await page.screenshot({path:path.join(ARTIFACT_DIR,stem+'.png'),fullPage:false});
    const after=await state();
    const paint=await measureHistoricalNoiseTile(page,png);
    const effective=before.installed===variant&&after.installed===variant&&!!before.rail&&!!after.rail&&(
      variant==='control'||
      (variant==='stationary'?[before,after].every(s=>s.rail.opacity>=0.999&&s.rail.transform==='none'&&(!s.rail.translate||s.rail.translate==='none')):
        [before,after].every(s=>s.rail.backdrop==='none')));
    const comparable=before.width===393&&before.height===659&&before.dpr===3&&
      after.width===before.width&&after.height===before.height&&after.dpr===before.dpr&&
      before.scrollX===0&&Math.abs(before.scrollY)<=1&&after.scrollX===0&&Math.abs(after.scrollY)<=1&&
      before.docWidth===after.docWidth&&before.docHeight===after.docHeight&&
      !before.chromeHidden&&!after.chromeHidden&&paint.labelPaint.prefix.matching>0&&paint.labelPaint.suffix.matching>0;
    const result={diagnosticOnly:true,testedSha:process.env.TESTED_SHA,variant,retry:testInfo.retry,
      before,after,paint,effective,comparable,runtime};
    writeArtifact(stem+'.json',result);
    console.log('MUSIC_RESIDUAL_INTERVENTION',JSON.stringify(result));
    // Report the intervention's effectiveness, not an acceptance waiver.
    expect(effective,'diagnostic CSS intervention must actually be active').toBe(true);
    expect(comparable,'diagnostic viewport and glyph controls must be comparable').toBe(true);
    expectCleanRuntime(runtime);
  });
}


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
