import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const BASE_URL = process.env.QA_BASE_URL || 'http://127.0.0.1:4173';
const ARTIFACT_DIR = path.resolve('qa-artifacts');
fs.mkdirSync(ARTIFACT_DIR, { recursive: true });

async function afterPaint(page) {
  // Yield from the Playwright side. Linux WebKit can close the whole browser
  // process when page.evaluate owns nested requestAnimationFrame promises.
  await page.waitForTimeout(80);
}

async function settle(page) {
  await expect(page.locator('.page-wipe')).toBeHidden({ timeout: 20_000 });
  await page.locator('#main-content').waitFor({ state: 'visible', timeout: 20_000 });
  await expect(page.locator('[data-hero-poet-window]')).toHaveCount(6, { timeout: 20_000 });
  await page.getByRole('heading', { level: 1, name: 'THE LEGENDARY POET' }).waitFor({ state: 'visible', timeout: 20_000 });
  await afterPaint(page);
  await page.waitForTimeout(150);
}

async function waitForImages(page) {
  const images = page.locator('[data-hero-poet-window] img');
  await expect(images).toHaveCount(6, { timeout: 20_000 });
  await expect.poll(
    () => images.evaluateAll((nodes) => nodes.every((image) => image.complete && image.naturalWidth > 0 && image.naturalHeight > 0)),
    { timeout: 12_000, message: 'all six hero portraits should load' },
  ).toBe(true);
  await images.evaluateAll((nodes) => Promise.all(nodes.map((image) => image.decode())));
}

async function measurePortraitPaint(page, screenshot, portraits) {
  return page.evaluate(async ({ shot, portraitRects }) => {
    const image = new Image();
    image.src = `data:image/png;base64,${shot}`;
    await image.decode();

    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('Canvas 2D context unavailable for first-viewport pixel witness');
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    const scaleX = canvas.width / window.innerWidth;
    const scaleY = canvas.height / window.innerHeight;

    const patches = portraitRects.map((rect) => {
      const centerX = Math.round((rect.x + rect.width * 0.5) * scaleX);
      const centerY = Math.round((rect.y + rect.height * 0.42) * scaleY);
      const halfWidth = Math.max(3, Math.round(rect.width * scaleX * 0.12));
      const halfHeight = Math.max(3, Math.round(rect.height * scaleY * 0.12));
      const values = [];
      for (let y = Math.max(0, centerY - halfHeight); y < Math.min(canvas.height, centerY + halfHeight); y += 2) {
        for (let x = Math.max(0, centerX - halfWidth); x < Math.min(canvas.width, centerX + halfWidth); x += 2) {
          const offset = (y * canvas.width + x) * 4;
          values.push(pixels[offset] * 0.2126 + pixels[offset + 1] * 0.7152 + pixels[offset + 2] * 0.0722);
        }
      }
      const mean = values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length);
      const variance = values.reduce((sum, value) => sum + ((value - mean) ** 2), 0) / Math.max(1, values.length);
      return {
        id: rect.id,
        meanLuminance: Number(mean.toFixed(2)),
        luminanceStdDev: Number(Math.sqrt(variance).toFixed(2)),
        sampleCount: values.length,
      };
    });

    return {
      screenshot: { width: canvas.width, height: canvas.height },
      patches,
      paintedCount: patches.filter((patch) => patch.luminanceStdDev >= 5).length,
    };
  }, { shot: screenshot.toString('base64'), portraitRects: portraits });
}

async function inspectFirstViewport(page) {
  return page.evaluate(() => {
    const snapshot = (node) => {
      if (!node) return null;
      const style = getComputedStyle(node);
      const rect = node.getBoundingClientRect();
      return {
        tag: node.tagName.toLowerCase(),
        className: typeof node.className === 'string' ? node.className : node.getAttribute('class'),
        rect: {
          x: Number(rect.x.toFixed(2)),
          y: Number(rect.y.toFixed(2)),
          width: Number(rect.width.toFixed(2)),
          height: Number(rect.height.toFixed(2)),
          top: Number(rect.top.toFixed(2)),
          bottom: Number(rect.bottom.toFixed(2)),
        },
        opacity: Number(style.opacity),
        transform: style.transform,
        visibility: style.visibility,
        display: style.display,
        filter: style.filter,
        position: style.position,
        zIndex: style.zIndex,
      };
    };
    const ancestors = (node) => {
      const result = [];
      let current = node;
      while (current && current !== document.documentElement) {
        result.push(snapshot(current));
        current = current.parentElement;
      }
      return result;
    };
    const title = document.querySelector('.hero-title-lockup');
    const titleRect = title?.getBoundingClientRect();
    const dock = document.querySelector('.mobile-dock');
    const dockRect = dock?.getBoundingClientRect();
    const wipe = document.querySelector('.page-wipe');
    const firstWindow = document.querySelector('[data-hero-poet-window]');
    const firstImage = firstWindow?.querySelector('img');
    const portraitRects = Array.from(document.querySelectorAll('[data-hero-poet-window]')).map((node) => {
      const rect = node.getBoundingClientRect();
      return {
        id: node.getAttribute('data-hero-poet-window'),
        x: Number(rect.x.toFixed(2)),
        y: Number(rect.y.toFixed(2)),
        width: Number(rect.width.toFixed(2)),
        height: Number(rect.height.toFixed(2)),
      };
    });
    return {
      viewport: {
        width: window.innerWidth,
        height: window.innerHeight,
        devicePixelRatio: window.devicePixelRatio,
        visualViewportHeight: window.visualViewport?.height ?? null,
        visualViewportOffsetTop: window.visualViewport?.offsetTop ?? null,
      },
      pageWipe: snapshot(wipe),
      heroSection: snapshot(document.querySelector('section')),
      firstPortrait: snapshot(firstWindow),
      portraits: portraitRects,
      firstImage: firstImage ? {
        ...snapshot(firstImage),
        complete: firstImage.complete,
        naturalWidth: firstImage.naturalWidth,
        naturalHeight: firstImage.naturalHeight,
        currentSrc: firstImage.currentSrc,
      } : null,
      title: snapshot(title),
      titleAncestors: ancestors(title),
      dock: snapshot(dock),
      titleDockOverlap: Boolean(titleRect && dockRect && titleRect.bottom > dockRect.top && titleRect.top < dockRect.bottom),
      titleDockClearance: titleRect && dockRect ? Number((dockRect.top - titleRect.bottom).toFixed(2)) : null,
      effectiveTitleOpacity: title ? ancestors(title).reduce((value, item) => value * item.opacity, 1) : null,
      effectivePortraitOpacity: firstWindow ? ancestors(firstWindow).reduce((value, item) => value * item.opacity, 1) : null,
    };
  });
}

async function waitForHeroReveal(page) {
  const reveals = page.locator('.hero-blur-reveal');
  await reveals.first().waitFor({ state: 'attached', timeout: 20_000 });

  // Read the real CSS schedule once, wait on the Playwright side, then perform
  // one final rendered-state read. Repeated evaluateAll polling can terminate
  // Linux WebKit even after the visual animation has already completed.
  const timing = await reveals.evaluateAll((nodes) => {
    const parseTime = (value) => {
      const trimmed = value.trim();
      if (trimmed.endsWith('ms')) return Number.parseFloat(trimmed) || 0;
      if (trimmed.endsWith('s')) return (Number.parseFloat(trimmed) || 0) * 1000;
      return 0;
    };
    const parseList = (value) => value.split(',').map(parseTime);
    const maximumSchedule = (durations, delays) => {
      const width = Math.max(durations.length, delays.length, 1);
      let maximum = 0;
      for (let index = 0; index < width; index += 1) {
        const duration = durations[index % Math.max(1, durations.length)] || 0;
        const delay = delays[index % Math.max(1, delays.length)] || 0;
        maximum = Math.max(maximum, duration + delay);
      }
      return maximum;
    };

    const schedules = nodes.map((node) => {
      const style = getComputedStyle(node);
      return maximumSchedule(parseList(style.animationDuration), parseList(style.animationDelay));
    });
    return {
      count: nodes.length,
      maxTotalMs: Math.max(0, ...schedules),
      schedules,
    };
  });

  expect(timing.count).toBeGreaterThan(0);
  expect(timing.maxTotalMs).toBeLessThan(6_000);
  const settleMs = Math.max(1_800, Math.ceil(timing.maxTotalMs + 700));
  await page.waitForTimeout(settleMs);

  const finalStates = await reveals.evaluateAll((nodes) => nodes.map((node) => {
    const style = getComputedStyle(node);
    const opacity = Number.parseFloat(style.opacity || '0');
    const filter = style.filter || 'none';
    const blurMatch = /blur\(([-\d.]+)px\)/.exec(filter);
    return {
      opacity,
      blurPx: blurMatch ? Math.abs(Number.parseFloat(blurMatch[1])) : 0,
    };
  }));
  expect(finalStates).toHaveLength(timing.count);
  for (const state of finalStates) {
    expect(state.opacity).toBeGreaterThanOrEqual(0.995);
    expect(state.blurPx).toBeLessThanOrEqual(0.05);
  }
}

async function effectiveOpacity(locator) {
  return locator.evaluate((node) => {
    let opacity = 1;
    let current = node;
    while (current && current !== document.documentElement) {
      opacity *= Number.parseFloat(getComputedStyle(current).opacity || '1');
      current = current.parentElement;
    }
    return opacity;
  });
}

async function scrollTargetIntoView(page, target, { nativeWebKit = false } = {}) {
  if (nativeWebKit) {
    // Use Playwright's native locator scroll for Linux WebKit. This performs one
    // bounded protocol operation per principal section instead of a series of
    // page.evaluate(window.scrollTo) calls that can terminate the WebKit process.
    await target.scrollIntoViewIfNeeded();
    await expect(target).toBeInViewport();
    await page.waitForTimeout(240);
    await afterPaint(page);
    return;
  }

  // Chromium keeps the stronger stepped-scroll stress path. Several small
  // positions exercise the IntersectionObserver-driven reveal choreography.
  const state = await target.evaluate((node) => {
    const rect = node.getBoundingClientRect();
    const documentHeight = Math.max(document.body.scrollHeight, document.documentElement.scrollHeight);
    const maxScroll = Math.max(0, documentHeight - window.innerHeight);
    const visibleHeight = Math.min(rect.height, window.innerHeight * 0.65);
    const centerOffset = Math.max(24, (window.innerHeight - visibleHeight) / 2);
    return {
      from: window.scrollY,
      top: Math.min(maxScroll, Math.max(0, window.scrollY + rect.top - centerOffset)),
      viewportHeight: window.innerHeight,
    };
  });
  const distance = state.top - state.from;
  const stepDistance = Math.max(180, state.viewportHeight * 0.42);
  const steps = Math.max(3, Math.min(12, Math.ceil(Math.abs(distance) / stepDistance)));
  for (let index = 1; index <= steps; index += 1) {
    const progress = index / steps;
    const eased = 1 - ((1 - progress) ** 2);
    const top = state.from + distance * eased;
    await page.evaluate((nextTop) => {
      window.scrollTo({ top: nextTop, left: 0, behavior: 'auto' });
    }, top);
    await page.waitForTimeout(72);
  }
  await afterPaint(page);
  await page.waitForTimeout(120);
}

function percentile(values, fraction) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))];
}

function summarizeLongTasks(tasks) {
  return {
    count: tasks.length,
    max: Math.max(0, ...tasks.map((task) => task.duration)),
    total: tasks.reduce((sum, task) => sum + task.duration, 0),
    tasks,
  };
}

test('first viewport keeps six decoded portraits, crisp title and usable labels', async ({ page }, testInfo) => {
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(String(error?.stack || error)));

  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await settle(page);

  const homepageTitle = 'THE LEGENDARY POET — Поэзия, анализ, история';
  await expect(page).toHaveTitle(homepageTitle);
  await expect(page.locator('meta[property="og:title"]')).toHaveAttribute('content', homepageTitle);
  await expect(page.locator('meta[name="twitter:title"]')).toHaveAttribute('content', homepageTitle);

  const windows = page.locator('[data-hero-poet-window]');
  await expect(windows).toHaveCount(6);
  await waitForImages(page);

  const imageHints = await windows.locator('img').evaluateAll((images) => images.map((image) => ({
    loading: image.getAttribute('loading'),
    fetchPriority: image.getAttribute('fetchpriority'),
  })));
  expect(imageHints.slice(0, 2).every((image) => image.loading === 'eager' && image.fetchPriority === 'high')).toBe(true);
  expect(imageHints.slice(2).every((image) => image.loading === 'lazy' && image.fetchPriority === 'low')).toBe(true);

  await waitForHeroReveal(page);

  const coarsePointer = await page.evaluate(() => matchMedia('(hover: none) and (pointer: coarse)').matches);
  const touchProfile = testInfo.project.name !== 'home-desktop';
  const first = windows.first();
  const label = first.locator('[data-hero-poet-window-label]');
  if (touchProfile || coarsePointer) {
    await expect.poll(() => effectiveOpacity(label), { timeout: 2_500 }).toBeGreaterThan(0.85);
  } else {
    const before = await effectiveOpacity(label);
    await first.hover();
    await expect.poll(() => effectiveOpacity(label), { timeout: 2_500 }).toBeGreaterThan(before + 0.5);
  }

  const rimState = await first.locator('[data-hero-poet-window-rim]').evaluate((node) => {
    const style = getComputedStyle(node);
    const rect = node.getBoundingClientRect();
    return {
      backgroundImage: style.backgroundImage,
      width: rect.width,
      height: rect.height,
      opacity: Number(style.opacity),
    };
  });
  expect(rimState.backgroundImage).toContain('radial-gradient');
  expect(rimState.height).toBeGreaterThan(40);
  expect(rimState.width).toBeGreaterThan(40);

  const suspiciousHorizontalLayers = await first.locator('[data-hero-poet-window-surface] [aria-hidden="true"]').evaluateAll((nodes) => nodes.flatMap((node) => {
    const style = getComputedStyle(node);
    const rect = node.getBoundingClientRect();
    const visible = style.display !== 'none' && Number(style.opacity || '1') > 0.01;
    if (visible && rect.width > 28 && rect.height > 0 && rect.height <= 2.5) {
      return [{ className: node.className, width: rect.width, height: rect.height }];
    }
    return [];
  }));
  expect(suspiciousHorizontalLayers).toEqual([]);

  const overflow = await page.evaluate(() => Math.max(document.body.scrollWidth, document.documentElement.scrollWidth) - document.documentElement.clientWidth);
  await afterPaint(page);
  const firstViewport = await inspectFirstViewport(page);
  expect(overflow).toBeLessThanOrEqual(2);
  expect(pageErrors).toEqual([]);
  expect(firstViewport.effectiveTitleOpacity).toBeGreaterThan(0.98);
  expect(firstViewport.effectivePortraitOpacity).toBeGreaterThan(0.98);
  expect(firstViewport.titleDockOverlap).toBe(false);
  expect(firstViewport.title.rect.top).toBeGreaterThanOrEqual(0);
  expect(firstViewport.title.rect.bottom).toBeLessThanOrEqual(firstViewport.viewport.height);
  if (coarsePointer) {
    expect(firstViewport.pageWipe?.display).toBe('none');
    expect(firstViewport.pageWipe?.rect.height ?? 0).toBeLessThanOrEqual(1);
    expect(firstViewport.title.rect.bottom).toBeLessThanOrEqual(firstViewport.dock.rect.top - 8);
  }

  const firstScreenshot = await page.screenshot({
    path: path.join(ARTIFACT_DIR, `${testInfo.project.name}-home-first-viewport.png`),
    fullPage: false,
  });
  const firstPaint = await measurePortraitPaint(page, firstScreenshot, firstViewport.portraits);
  firstViewport.firstPaint = firstPaint;
  const facts = { project: testInfo.project.name, imageHints, coarsePointer, touchProfile, rimState, suspiciousHorizontalLayers, overflow, pageErrors, firstViewport };
  fs.writeFileSync(path.join(ARTIFACT_DIR, `${testInfo.project.name}-home-first-viewport.json`), JSON.stringify(facts, null, 2));
  expect(firstPaint.paintedCount).toBeGreaterThanOrEqual(5);

  await page.waitForTimeout(500);
  const lateScreenshot = await page.screenshot({
    path: path.join(ARTIFACT_DIR, `${testInfo.project.name}-home-first-viewport-late.png`),
    fullPage: false,
  });
  const latePaint = await measurePortraitPaint(page, lateScreenshot, firstViewport.portraits);
  firstViewport.latePaint = latePaint;
  facts.firstViewport = firstViewport;
  fs.writeFileSync(path.join(ARTIFACT_DIR, `${testInfo.project.name}-home-first-viewport.json`), JSON.stringify(facts, null, 2));
  expect(latePaint.paintedCount).toBeGreaterThanOrEqual(5);
});

test('desktop pointer pipeline remains responsive over premium poet depth', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'home-desktop', 'desktop fine-pointer performance contract');

  await page.addInitScript(() => {
    window.__tlpLongTasks = [];
    if ('PerformanceObserver' in window) {
      try {
        const observer = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            window.__tlpLongTasks.push({ startTime: entry.startTime, duration: entry.duration });
          }
        });
        observer.observe({ type: 'longtask', buffered: true });
      } catch {
        // Long Task API is optional; frame latency below remains authoritative.
      }
    }
  });

  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await settle(page);
  await waitForImages(page);
  // Measure interaction after the first viewport has finished its intentional
  // entrance work. Startup cost is recorded separately instead of contaminating
  // pointer latency with image decode and route hydration.
  await page.waitForTimeout(2_600);

  const first = page.locator('[data-hero-poet-window]').first();
  const box = await first.boundingBox();
  expect(box).not.toBeNull();

  const startupLongTasks = await page.evaluate(() => window.__tlpLongTasks || []);
  await page.evaluate(() => {
    window.__tlpPointerFrames = [];
    window.__tlpLongTasks = [];
    window.__tlpPointerMeasurementStart = performance.now();
    window.addEventListener('pointermove', () => {
      const start = performance.now();
      requestAnimationFrame(() => window.__tlpPointerFrames.push(performance.now() - start));
    }, { passive: true });
  });

  await page.mouse.move(box.x + 8, box.y + 12);
  await page.mouse.move(box.x + box.width - 8, box.y + box.height - 12, { steps: 72 });
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.35, { steps: 36 });
  await page.waitForTimeout(420);

  const metrics = await page.evaluate(() => {
    const dot = document.querySelector('[data-custom-cursor-dot]');
    const ring = document.querySelector('[data-custom-cursor-ring]');
    const measurementStart = window.__tlpPointerMeasurementStart || 0;
    return {
      pointerFrames: window.__tlpPointerFrames || [],
      longTasks: (window.__tlpLongTasks || []).filter((task) => task.startTime >= measurementStart),
      cursorReady: document.body.classList.contains('custom-cursor-ready'),
      dotMixBlendMode: dot ? getComputedStyle(dot).mixBlendMode : null,
      dotTransform: dot ? getComputedStyle(dot).transform : null,
      ringTransform: ring ? getComputedStyle(ring).transform : null,
    };
  });

  const p95FrameLatency = percentile(metrics.pointerFrames, 0.95);
  const maxFrameLatency = Math.max(0, ...metrics.pointerFrames);
  const startup = summarizeLongTasks(startupLongTasks);
  const interaction = summarizeLongTasks(metrics.longTasks);
  const report = {
    samples: metrics.pointerFrames.length,
    p95FrameLatency,
    maxFrameLatency,
    startupLongTasks: startup,
    interactionLongTasks: interaction,
    cursorReady: metrics.cursorReady,
    dotMixBlendMode: metrics.dotMixBlendMode,
    dotTransform: metrics.dotTransform,
    ringTransform: metrics.ringTransform,
  };
  const reportJson = JSON.stringify(report, null, 2);
  // Retain original failed measurements even when Playwright retries successfully.
  // Keep the canonical filename for existing downstream consumers.
  fs.writeFileSync(path.join(ARTIFACT_DIR, `home-desktop-pointer-performance-attempt-${testInfo.retry}.json`), reportJson);
  fs.writeFileSync(path.join(ARTIFACT_DIR, 'home-desktop-pointer-performance.json'), reportJson);
  await testInfo.attach('pointer-performance-attempt-' + testInfo.retry, {
    body: reportJson, contentType: 'application/json',
  });

  expect(metrics.pointerFrames.length).toBeGreaterThan(20);
  expect(p95FrameLatency).toBeLessThan(32);
  expect(maxFrameLatency).toBeLessThan(80);
  expect(interaction.max).toBeLessThan(160);
  expect(interaction.total).toBeLessThan(750);
  expect(metrics.cursorReady).toBe(true);
  expect(metrics.dotMixBlendMode).toBe('normal');
  expect(metrics.dotTransform).not.toBe('none');
  expect(metrics.ringTransform).not.toBe('none');
});

test('real stepped scrolling reveals all principal homepage sections', async ({ page }, testInfo) => {
  test.skip(
    testInfo.project.name === 'home-iphone-safari',
    'dedicated bounded WebKit home audit covers principal sections without duplicating process-heavy traversal',
  );
  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await settle(page);

  const targets = [
    page.getByText('Поэтов в базе', { exact: true }),
    page.getByText('Стихотворение дня', { exact: true }),
    page.getByText('Избранные авторы', { exact: true }),
    page.getByText('Вера, культура и', { exact: false }).last(),
  ];
  const nativeWebKit = testInfo.project.name === 'home-iphone-safari';

  for (const target of targets) {
    await scrollTargetIntoView(page, target, { nativeWebKit });
    await expect(target).toBeVisible();
    const label = (await target.textContent())?.trim() || 'homepage section';
    await expect.poll(
      () => effectiveOpacity(target),
      {
        timeout: nativeWebKit ? 8_000 : 5_000,
        message: `${label} should reveal after real stepped scrolling`,
      },
    ).toBeGreaterThan(0.9);
  }

  await page.screenshot({
    path: path.join(ARTIFACT_DIR, `${testInfo.project.name}-home-stepped-scroll.png`),
    fullPage: false,
  });
});

test('reduced motion removes title, hero-root, window and decorative movement', async ({ page }, testInfo) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await settle(page);
  await waitForImages(page);

  const state = await page.evaluate(() => {
    const title = document.querySelector('.hero-blur-reveal');
    const titleWord = document.querySelector('.hero-title-lockup .hero-word-text');
    const heroRoot = document.querySelector('.hero-title-lockup')?.parentElement;
    const shell = document.querySelector('[data-hero-poet-window-shell]');
    const surface = document.querySelector('[data-hero-poet-window-surface]');
    const shine = document.querySelector('.hero-poet-window-shine');
    if (!title || !titleWord || !heroRoot || !shell || !surface || !shine) {
      throw new Error('reduced-motion hooks missing');
    }
    return {
      titleAnimation: getComputedStyle(title).animationName,
      titleFilter: getComputedStyle(title).filter,
      titleWordTransform: getComputedStyle(titleWord).transform,
      heroRootOpacity: getComputedStyle(heroRoot).opacity,
      heroRootTransform: getComputedStyle(heroRoot).transform,
      shellOpacity: getComputedStyle(shell).opacity,
      shellTransform: getComputedStyle(shell).transform,
      surfaceTransform: getComputedStyle(surface).transform,
      shineDisplay: getComputedStyle(shine).display,
    };
  });

  expect(state.titleAnimation).toBe('none');
  expect(['none', 'blur(0px)']).toContain(state.titleFilter);
  expect(['none', 'matrix(1, 0, 0, 1, 0, 0)']).toContain(state.titleWordTransform);
  expect(state.heroRootOpacity).toBe('1');
  expect(['none', 'matrix(1, 0, 0, 1, 0, 0)']).toContain(state.heroRootTransform);
  expect(state.shellOpacity).toBe('1');
  expect(['none', 'matrix(1, 0, 0, 1, 0, 0)']).toContain(state.shellTransform);
  expect(['none', 'matrix(1, 0, 0, 1, 0, 0)']).toContain(state.surfaceTransform);
  expect(state.shineDisplay).toBe('none');

  await afterPaint(page);
  const coarsePointer = await page.evaluate(() => matchMedia('(hover: none) and (pointer: coarse)').matches);
  const firstViewport = await inspectFirstViewport(page);
  expect(firstViewport.title.rect.top).toBeGreaterThanOrEqual(0);
  expect(firstViewport.title.rect.bottom).toBeLessThanOrEqual(firstViewport.viewport.height);
  expect(firstViewport.effectiveTitleOpacity).toBeGreaterThan(0.98);
  expect(firstViewport.effectivePortraitOpacity).toBeGreaterThan(0.98);
  if (coarsePointer) {
    expect(firstViewport.pageWipe?.display).toBe('none');
    expect(firstViewport.pageWipe?.rect.height ?? 0).toBeLessThanOrEqual(1);
    expect(firstViewport.title.rect.bottom).toBeLessThanOrEqual(firstViewport.dock.rect.top - 8);
  }

  const screenshot = await page.screenshot({
    path: path.join(ARTIFACT_DIR, `${testInfo.project.name}-home-reduced-motion.png`),
    fullPage: false,
  });
  const paint = await measurePortraitPaint(page, screenshot, firstViewport.portraits);
  firstViewport.paint = paint;
  const evidence = { state, coarsePointer, firstViewport };
  fs.writeFileSync(path.join(ARTIFACT_DIR, `${testInfo.project.name}-home-reduced-motion.json`), JSON.stringify(evidence, null, 2));
  expect(paint.paintedCount).toBeGreaterThanOrEqual(5);
});

test('320px compact iPhone keeps six readable portraits and a clear title above the dock', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'home-iphone-safari', '320px narrow-phone layout contract');
  await page.setViewportSize({ width: 320, height: 659 });
  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await settle(page);
  const windows = page.locator('[data-hero-poet-window]');
  await expect(windows).toHaveCount(6);
  await waitForImages(page);
  await waitForHeroReveal(page);

  const firstViewport = await inspectFirstViewport(page);
  expect(firstViewport.viewport.width).toBe(320);
  expect(firstViewport.pageWipe?.display).toBe('none');
  expect(firstViewport.title.rect.top).toBeGreaterThanOrEqual(0);
  expect(firstViewport.title.rect.bottom).toBeLessThanOrEqual(firstViewport.viewport.height);
  expect(firstViewport.title.rect.bottom).toBeLessThanOrEqual(firstViewport.dock.rect.top - 8);
  expect(firstViewport.effectiveTitleOpacity).toBeGreaterThan(0.98);
  expect(firstViewport.effectivePortraitOpacity).toBeGreaterThan(0.98);
  expect(new Set(firstViewport.portraits.map((portrait) => Math.round(portrait.y))).size).toBe(2);

  const labels = await windows.locator('.hero-poet-window-label-panel').evaluateAll((panels) => panels.map((panel) => {
    const name = panel.querySelector('[data-hero-poet-window-name]');
    const dates = panel.querySelector('.hero-poet-window-dates');
    return {
      name: name?.textContent?.trim() || '',
      nameClientWidth: name?.clientWidth ?? 0,
      nameScrollWidth: name?.scrollWidth ?? 0,
      datesClientWidth: dates?.clientWidth ?? 0,
      datesScrollWidth: dates?.scrollWidth ?? 0,
    };
  }));
  expect(labels).toHaveLength(6);
  for (const label of labels) {
    expect(label.name).not.toBe('');
    expect(label.nameScrollWidth).toBeLessThanOrEqual(label.nameClientWidth + 1);
    expect(label.datesScrollWidth).toBeLessThanOrEqual(label.datesClientWidth + 1);
  }

  const screenshot = await page.screenshot({
    path: path.join(ARTIFACT_DIR, 'home-iphone-safari-320-home-first-viewport.png'),
    fullPage: false,
  });
  const paint = await measurePortraitPaint(page, screenshot, firstViewport.portraits);
  firstViewport.paint = paint;
  fs.writeFileSync(path.join(ARTIFACT_DIR, 'home-iphone-safari-320-home-first-viewport.json'), JSON.stringify({ firstViewport, labels }, null, 2));
  expect(paint.paintedCount).toBeGreaterThanOrEqual(5);
});

test('fine-pointer desktop retains poet-window hover choreography at 1024px', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'home-desktop', 'compact fine-pointer desktop contract');
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await settle(page);

  const first = page.locator('[data-hero-poet-window]').first();
  const glow = first.locator('.hero-poet-window-glow');
  const before = await glow.evaluate((node) => Number(getComputedStyle(node).opacity));
  await first.hover();
  await expect.poll(
    () => glow.evaluate((node) => Number(getComputedStyle(node).opacity)),
    { timeout: 3_000, message: 'fine-pointer hover glow should remain active at 1024px' },
  ).toBeGreaterThan(before + 0.3);
});

test('desktop keyboard activation opens the exact poet route', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'home-desktop', 'desktop keyboard contract');
  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await settle(page);

  const first = page.locator('[data-hero-poet-window="sergei-yesenin"]');
  await first.focus();
  await expect(first).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/poets\/sergei-yesenin$/);
  await expect(page.locator('#main-content')).toBeVisible();
});

// #696: record actual numeric content independently of the outer Reveal paint
// contract. The bounded timeline is evidence, not an added production delay.
for (const reducedMotion of ['no-preference', 'reduce']) {
  test('home stat counts report authoritative values (' + reducedMotion + ')', async ({ page }, testInfo) => {
    test.skip(!testInfo.project.name.startsWith('home-'), 'owned by the premium home process matrix');
    await page.emulateMedia({ reducedMotion });
    const readPayload = async (relative) => {
      const response = await page.request.get(new URL(relative, BASE_URL).href, { timeout: 10_000 });
      expect(response.ok(), relative).toBe(true);
      return response.json();
    };
    const [discovery, audio, essays] = await Promise.all([
      readPayload('/discovery-manifest.json'),
      readPayload('/audio/manifest.json'),
      readPayload('/data/essays/catalog.json'),
    ]);
    // The W10 inventory is independently checked against the full canonical library by validate:library.
    // Do not infer the full count from the deliberately abbreviated browser author projection.
    const registry = fs.readFileSync(new URL('../docs/CANONICAL_POEM_REGISTRY.md', import.meta.url), 'utf8');
    const inventory = registry.split('<!-- BEGIN CANONICAL POEM INVENTORY -->');
    expect(inventory).toHaveLength(2);
    const end = inventory[1].split('<!-- END CANONICAL POEM INVENTORY -->');
    expect(end).toHaveLength(2);
    const poemIds = [...end[0].matchAll(/^\|\s*`([a-z0-9-]+)`\s*\|/gm)].map(match => match[1]);
    expect(new Set(poemIds).size).toBe(poemIds.length);
    const expected = {
      poets: discovery.canonicalUrls.filter((entry) => entry.routeId === 'poet-detail').length,
      poems: poemIds.length,
      audio: audio.tracks.length,
      essays: essays.length,
    };
    expect(expected.poets).toBeGreaterThan(0);
    expect(expected.poems).toBeGreaterThan(0);
    expect(expected.audio).toBeGreaterThan(0);
    expect(expected.essays).toBeGreaterThan(0);

    const catalogResponses = [];
    page.on('response', (response) => {
      if (new URL(response.url()).pathname === '/data/essays/catalog.json') {
        catalogResponses.push({ status: response.status(), url: response.url() });
      }
    });
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('.page-wipe')).toBeHidden();
    const grid = page.getByText('Поэтов в базе', { exact: true }).locator('..').locator('..');
    await expect(grid.locator(':scope > .luxury-card')).toHaveCount(4);
    await expect.poll(
      () => catalogResponses.some(response => response.status >= 200 && response.status < 300),
      { timeout: 10_000, message: 'the browser page must successfully fetch the essay catalog' },
    ).toBe(true);

    // Independent native observer: do not replace the app's observer, RAF,
    // timers, styles or state. This is a geometry witness independent of the
    // numeric content, which must be authoritative even before intersection.
    await grid.evaluate((node) => {
      const events = [];
      const observer = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          const card = entry.target.closest('.luxury-card');
          events.push({
            at: performance.now(), label: card?.lastElementChild?.textContent?.trim(),
            target: entry.target === card ? 'outer' : 'nested',
            isIntersecting: entry.isIntersecting, ratio: entry.intersectionRatio,
          });
        }
        if (events.length > 200) events.splice(0, events.length - 200);
      }, { threshold: [0, 0.1, 0.55, 1] });
      for (const card of node.children) {
        observer.observe(card);
        const nested = card.querySelector('.font-serif.text-4xl > *');
        if (nested) observer.observe(nested);
      }
      window.__tlpHomeCountWitness = { observer, events };
    });

    const timeline = [];
    const read = () => grid.evaluate((node) => {
      const viewport = window.visualViewport;
      const left = viewport?.offsetLeft ?? 0;
      const top = viewport?.offsetTop ?? 0;
      const right = left + (viewport?.width ?? innerWidth);
      const bottom = top + (viewport?.height ?? innerHeight);
      return {
        at: performance.now(), scrollY: window.scrollY,
        reduced: matchMedia('(prefers-reduced-motion: reduce)').matches,
        cards: Array.from(node.children, (card) => {
          const count = card.querySelector('.font-serif.text-4xl');
          if (!count) throw new Error('stat count node missing');
          const nested = count.firstElementChild || count;
          const rect = nested.getBoundingClientRect();
          const intersection = Math.max(0, Math.min(rect.right, right) - Math.max(rect.left, left))
            * Math.max(0, Math.min(rect.bottom, bottom) - Math.max(rect.top, top));
          return {
            label: card.lastElementChild?.textContent?.trim(),
            value: count.textContent?.trim(),
            reveal: card.getAttribute('data-reveal-state'),
            opacity: getComputedStyle(card).opacity,
            ratio: intersection / Math.max(1, rect.width * rect.height),
            rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
          };
        }),
      };
    });

    try {
      timeline.push({ phase: 'before-scroll', ...await read() });
      await grid.evaluate((node) => node.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }));
      const start = Date.now();
      for (const offset of [0, 150, 500, 1800, 3000, 5000, 8000]) {
        const remaining = start + offset - Date.now();
        if (remaining > 0) await page.waitForTimeout(remaining);
        timeline.push({ phase: 'after-scroll', elapsed: Date.now() - start, ...await read() });
      }
    } finally {
      const observerEvents = await page.evaluate(() => {
        const witness = window.__tlpHomeCountWitness;
        witness?.observer.disconnect();
        return witness?.events ?? [];
      }).catch(() => []);
      const evidence = { testedSha: process.env.TESTED_SHA ?? process.env.GITHUB_SHA ?? null,
        project: testInfo.project.name, reducedMotion, expected, catalogResponses, timeline, observerEvents };
      const stem = 'home-stat-counts-' + testInfo.project.name + '-' + reducedMotion + '-attempt-' + testInfo.retry;
      fs.writeFileSync(path.join(ARTIFACT_DIR, stem + '.json'), JSON.stringify(evidence, null, 2));
      await testInfo.attach(stem, { body: JSON.stringify(evidence, null, 2), contentType: 'application/json' });
      await page.screenshot({ path: path.join(ARTIFACT_DIR, stem + '.png'), fullPage: false }).catch(() => {});
    }

    // Known facts must be correct even offscreen or while a browser delays
    // observer/animation callbacks. Only the optional essay catalog can start
    // as unavailable; after its count appears, it must never regress.
    let essaysResolved = false;
    for (const sample of timeline) {
      expect(sample.cards.slice(0, 3).map(card => card.value), sample.phase + ': known facts').toEqual([
        String(expected.poets), String(expected.poems), String(expected.audio),
      ]);
      const essayValue = sample.cards[3].value;
      if (essayValue === String(expected.essays)) essaysResolved = true;
      else {
        expect(essaysResolved, 'resolved essay count must not regress').toBe(false);
        expect(essayValue).toBe('—');
      }
    }
    const final = timeline.at(-1);
    expect(final.reduced).toBe(reducedMotion === 'reduce');
    expect(final.cards.map((card) => card.label)).toEqual([
      'Поэтов в базе', 'Текстов стихов', 'Аудио-треков', 'Больших исследований',
    ]);
    for (const card of final.cards) expect(card.ratio, card.label + ' must be in the actual viewport').toBeGreaterThanOrEqual(0.55);
    expect(final.cards[0].value).toBe(String(expected.poets));
    expect(final.cards[1].value).toBe(String(expected.poems));
    expect(final.cards[2].value).toBe(String(expected.audio));
    expect(catalogResponses.some((response) => response.status >= 200 && response.status < 300)).toBe(true);
    expect(final.cards[3].value).toBe(String(expected.essays));
  });
}

// Negative control: the dashboard fallback is accepted only when the actual
// browser catalog request fails. The preflight remains a separate proof that
// the authoritative catalog exists and contains a non-zero inventory.
test('home essay count uses fallback only after a failed browser catalog response', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'home-desktop', 'one deterministic negative control in the premium home matrix');
  const preflight = await page.request.get(new URL('/data/essays/catalog.json', BASE_URL).href, { timeout: 10_000 });
  expect(preflight.ok()).toBe(true);
  const catalog = await preflight.json();
  expect(catalog.length).toBeGreaterThan(0);

  const catalogResponses = [];
  await page.route('**/data/essays/catalog.json', route => route.fulfill({
    status: 503,
    contentType: 'application/json',
    body: JSON.stringify({ error: 'controlled catalog outage' }),
  }));
  page.on('response', response => {
    if (new URL(response.url()).pathname === '/data/essays/catalog.json') {
      catalogResponses.push({ status: response.status(), url: response.url() });
    }
  });

  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.page-wipe')).toBeHidden();
  const grid = page.getByText('Поэтов в базе', { exact: true }).locator('..').locator('..');
  await expect(grid.locator(':scope > .luxury-card')).toHaveCount(4);
  await expect.poll(() => catalogResponses.some(response => response.status === 503), {
    timeout: 10_000,
    message: 'the browser page must receive the controlled catalog failure',
  }).toBe(true);
  const essayCount = grid.locator(':scope > .luxury-card').nth(3).locator('.font-serif.text-4xl');
  await expect(essayCount).toHaveText('—');
});


for (const [width, height] of [[1366, 768], [844, 390], [568, 320]]) {
  test.describe(`home opening at ${width} × ${height}`, () => {
    test.use({ viewport: { width, height }, hasTouch: width < 900, isMobile: width < 900, contextOptions: { reducedMotion: 'reduce' } });
    test('six portraits and complete title precede the dock', async ({ page }, testInfo) => {
      test.skip(testInfo.project.name !== 'home-desktop', 'explicit Chromium viewport matrix');
      await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
      await settle(page);
      await page.evaluate(() => document.fonts.ready);
      expect(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(true);
      const positions = await page.evaluate(() => {
        const rect = (selector) => document.querySelector(selector)?.getBoundingClientRect();
        const dock = rect('nav.mobile-dock');
        return {
          lowerEdge: dock?.height ? dock.top - 8 : innerHeight,
          header: rect('.site-header').bottom,
          words: Array.from(document.querySelectorAll('.hero-title-lockup .hero-word-text'), el => el.getBoundingClientRect().toJSON()),
          portraits: Array.from(document.querySelectorAll('[data-hero-poet-window]'), el => el.getBoundingClientRect().toJSON()),
          links: rect('.hero-links').bottom,
          overflow: document.documentElement.scrollWidth - innerWidth,
        };
      });
      expect(positions.portraits).toHaveLength(6);
      expect(positions.words).toHaveLength(3);
      expect(positions.overflow).toBeLessThanOrEqual(1);
      for (const rect of [...positions.portraits, ...positions.words]) {
        expect(rect.top).toBeGreaterThanOrEqual(positions.header - 1);
        expect(rect.bottom).toBeLessThanOrEqual(positions.lowerEdge);
        expect(rect.left).toBeGreaterThanOrEqual(0);
        expect(rect.right).toBeLessThanOrEqual(width);
      }
      if (width === 1366) expect(positions.links).toBeLessThanOrEqual(height);
    });
  });
}
