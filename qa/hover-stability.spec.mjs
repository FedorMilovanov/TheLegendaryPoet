import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const BASE_URL = process.env.QA_BASE_URL || 'http://127.0.0.1:4173';
const ARTIFACT_DIR = path.resolve('qa-artifacts', 'hover-stability');
const MAX_IMAGES_PER_SURFACE = 6;
const MAX_CANDIDATES_PER_SURFACE = 16;
const INTERACTIVE_MEDIA_SELECTOR = [
  'img.hover-media',
  'img[class*="group-hover:scale-"]',
  'img[class*="hover:scale-"]',
  'img[class*="group-focus-within:scale-"]',
  'img[class*="focus-visible:scale-"]',
  'img[class*="group-hover:rotate-"]',
  'img[class*="hover:rotate-"]',
  'img[class*="group-hover:translate-"]',
  'img[class*="hover:translate-"]',
  'img[class*="group-hover:saturate-"]',
  'img[class*="hover:saturate-"]',
  'img[class*="group-hover:brightness-"]',
  'img[class*="hover:brightness-"]',
  'img[class*="group-hover:contrast-"]',
  'img[class*="hover:contrast-"]',
  'img[class*="group-hover:opacity-"]',
  'img[class*="hover:opacity-"]',
].join(',');
fs.mkdirSync(ARTIFACT_DIR, { recursive: true });

const surfaces = [
  { name: 'home', path: '/', minimum: 0 },
  { name: 'articles', path: '/articles', minimum: 1 },
  { name: 'essay', path: '/essays/yesenin-duncan-first-meeting-documents', minimum: 0, faithfulMinimum: 1 },
  { name: 'poets', path: '/poets', minimum: 1 },
  { name: 'music', path: '/music', minimum: 1 },
  { name: 'archive', path: '/archive', minimum: 0 },
  { name: 'ratings', path: '/ratings', minimum: 0 },
];

async function isRenderableImage(image) {
  return image.evaluate((node) => {
    const style = getComputedStyle(node);
    const rect = node.getBoundingClientRect();
    return style.visibility !== 'hidden' && style.display !== 'none' && rect.width > 0 && rect.height > 0;
  });
}

async function getSampledImages(page) {
  const images = page.locator(INTERACTIVE_MEDIA_SELECTOR);
  const sampledImages = [];
  const count = Math.min(await images.count(), MAX_CANDIDATES_PER_SURFACE);
  for (let index = 0; index < count && sampledImages.length < MAX_IMAGES_PER_SURFACE; index += 1) {
    const image = images.nth(index);
    await image.scrollIntoViewIfNeeded().catch(() => undefined);
    if (await image.isVisible() && await isRenderableImage(image)) sampledImages.push(image);
  }
  return sampledImages;
}

async function imageSnapshot(image) {
  return image.evaluate((node) => {
    const style = getComputedStyle(node);
    return {
      connected: node.isConnected,
      src: node.currentSrc || node.src,
      complete: node.complete,
      naturalWidth: node.naturalWidth,
      naturalHeight: node.naturalHeight,
      state: node.dataset.imageState ?? 'native',
      opacity: Number(style.opacity),
      visibility: style.visibility,
      display: style.display,
      transform: style.transform,
      filter: style.filter,
      scale: style.scale,
      translate: style.translate,
      rotate: style.rotate,
      buttonTransform: node.closest('button[data-essay-image-presentation]') ? getComputedStyle(node.closest('button[data-essay-image-presentation]')).transform : null,
      transitionProperty: style.transitionProperty,
      backfaceVisibility: style.backfaceVisibility,
    };
  });
}

async function ensureNativeImageReady(image) {
  await image.scrollIntoViewIfNeeded();
  await expect(image).toBeVisible();
  await image.evaluate(async (node) => {
    node.loading = 'eager';
    if (node.complete) return;
    await Promise.race([
      new Promise((resolve) => {
        node.addEventListener('load', resolve, { once: true });
        node.addEventListener('error', resolve, { once: true });
      }),
      new Promise((resolve) => setTimeout(resolve, 12_000)),
    ]);
  });
  await expect.poll(
    async () => {
      const snapshot = await imageSnapshot(image);
      return snapshot.connected
        && snapshot.complete
        && snapshot.naturalWidth > 0
        && snapshot.state !== 'failed'
        && snapshot.opacity > 0
        && snapshot.visibility !== 'hidden'
        && snapshot.display !== 'none';
    },
    { timeout: 15_000, message: 'native image completed and its reveal transition settled visibly' },
  ).toBe(true);
}

async function prepareImageForSampling(image, finePointer) {
  await ensureNativeImageReady(image);
  await expect.poll(
    async () => (await imageSnapshot(image)).state,
    { timeout: 4_000, message: 'component image state settled after native completion' },
  ).not.toBe('loading');

  let initial = await imageSnapshot(image);
  expect(initial.state).not.toBe('failed');

  if (initial.opacity <= 0.01) {
    const className = await image.getAttribute('class') ?? '';
    const intentionalReveal = /(?:group-hover|hover|group-focus-within|focus-visible):opacity-(?!0(?:\s|$))/.test(className);

    if (!intentionalReveal) {
      await expect.poll(
        async () => (await imageSnapshot(image)).opacity,
        { timeout: 4_000, message: 'loaded interactive artwork became painted' },
      ).toBeGreaterThan(0.01);
      initial = await imageSnapshot(image);
      return { initial, enforceOpacity: true };
    }

    if (finePointer) {
      await image.hover();
      await expect.poll(
        async () => (await imageSnapshot(image)).opacity,
        { timeout: 2_000, message: 'intentional hover-reveal artwork became painted' },
      ).toBeGreaterThan(0.01);
      initial = await imageSnapshot(image);
    }
    return { initial, enforceOpacity: false };
  }

  return { initial, enforceOpacity: true };
}

async function samplePointerInteraction(page, image, finePointer) {
  const samples = [];
  const box = await image.boundingBox();
  expect(box).not.toBeNull();

  if (finePointer) {
    for (const [x, y] of [[0.2, 0.2], [0.5, 0.5], [0.8, 0.72]]) {
      await page.mouse.move(box.x + box.width * x, box.y + box.height * y, { steps: 5 });
      await page.waitForTimeout(70);
      samples.push(await imageSnapshot(image));
    }
    await page.mouse.move(2, 2, { steps: 4 });
    await page.waitForTimeout(380);
    samples.push(await imageSnapshot(image));
  } else {
    await page.evaluate(() => window.scrollBy({ top: 72, behavior: 'auto' }));
    await page.waitForTimeout(140);
    samples.push(await imageSnapshot(image));
  }

  return samples;
}

function assertStableSamples(initial, samples, enforceOpacity) {
  const minimumOpacity = Math.max(0.01, initial.opacity - 0.05);
  for (const sample of samples) {
    expect(sample.connected).toBe(true);
    expect(sample.src).toBe(initial.src);
    expect(sample.complete).toBe(true);
    expect(sample.naturalWidth).toBe(initial.naturalWidth);
    expect(sample.naturalHeight).toBe(initial.naturalHeight);
    expect(sample.state).not.toBe('failed');
    if (enforceOpacity) expect(sample.opacity).toBeGreaterThanOrEqual(minimumOpacity);
    expect(sample.visibility).not.toBe('hidden');
    expect(sample.display).not.toBe('none');
    expect(sample.backfaceVisibility).toBe('hidden');
  }
}

test('TiltCard follows live pointer input without a transition backlog', async ({ page }) => {
  await page.goto(`${BASE_URL}/articles`, { waitUntil: 'domcontentloaded' });
  const card = page.locator('.tilt-card-inner').first();
  await expect(card).toBeVisible();
  await card.scrollIntoViewIfNeeded();

  const box = await card.boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.move(box.x + box.width * 0.18, box.y + box.height * 0.2);
  await expect.poll(async () => card.getAttribute('data-tilt-tracking')).toBe('true');

  const active = await card.evaluate((node) => {
    const style = getComputedStyle(node);
    return { transform: style.transform, transitionDuration: style.transitionDuration };
  });
  expect(active.transform).not.toBe('none');
  expect(active.transitionDuration).toBe('0s');

  await page.mouse.move(2, 2);
  await expect.poll(async () => card.getAttribute('data-tilt-tracking')).toBeNull();
});


test('TiltCard uses live hit geometry after an in-place layout shift', async ({ page }) => {
  await page.goto(`${BASE_URL}/articles`, { waitUntil: 'domcontentloaded' });
  test.skip(!await page.evaluate(() => matchMedia('(hover: hover) and (pointer: fine)').matches), 'fine-pointer geometry only');
  const wrapper = page.locator('.tilt-card-wrapper').first();
  const card = wrapper.locator('.tilt-card-inner');
  await wrapper.scrollIntoViewIfNeeded();
  const before = await wrapper.boundingBox();
  expect(before).not.toBeNull();
  if (!before) return;
  const point = { x: before.x + before.width * 0.45, y: before.y + before.height * 0.45 };
  await page.mouse.move(point.x, point.y);
  await expect(card).toHaveAttribute('data-tilt-tracking', 'true');
  await expect.poll(() => card.evaluate(node => parseFloat(node.style.getPropertyValue('--tilt-sheen-y')))).toBeCloseTo(45, 0);

  // Reflow the existing hit owner; do not remount it or synthesize pointer events.
  await wrapper.evaluate(node => { node.style.position = 'relative'; node.style.top = '32px'; });
  const shifted = await wrapper.boundingBox();
  expect(shifted).not.toBeNull();
  if (!shifted) return;
  expect(shifted.y - before.y).toBeCloseTo(32, 0);
  expect(point.y).toBeGreaterThan(shifted.y);
  expect(point.y).toBeLessThan(shifted.y + shifted.height);
  await page.mouse.move(point.x + 2, point.y);
  const target = 100 * (point.y - shifted.y) / shifted.height;
  await expect.poll(() => card.evaluate(node => parseFloat(node.style.getPropertyValue('--tilt-sheen-y')))).toBeCloseTo(target, 0);
  await page.mouse.move(2, 2);
  await expect(card).not.toHaveAttribute('data-tilt-tracking', 'true');
});

test('article title remains painted throughout live 3D pointer tracking', async ({ page }) => {
  await page.goto(`${BASE_URL}/articles`, { waitUntil: 'domcontentloaded' });
  const card = page.locator('.tilt-card-inner').first();
  const title = card.locator('h2').first();
  await expect(card).toBeVisible();
  await expect(title).toBeVisible();
  await card.scrollIntoViewIfNeeded();
  const expectedText = await title.textContent();
  const box = await card.boundingBox();
  expect(box).not.toBeNull();
  if (!box) return;

  for (const [x, y] of [[0.16, 0.2], [0.5, 0.5], [0.84, 0.78]]) {
    await page.mouse.move(box.x + box.width * x, box.y + box.height * y, { steps: 6 });
    await expect(card).toHaveAttribute('data-tilt-tracking', 'true');
    await expect(title).toHaveText(expectedText ?? '');
    const state = await title.evaluate((node) => {
      const style = getComputedStyle(node);
      const rect = node.getBoundingClientRect();
      return {
        connected: node.isConnected,
        opacity: Number(style.opacity),
        visibility: style.visibility,
        display: style.display,
        width: rect.width,
        height: rect.height,
      };
    });
    expect(state.connected).toBe(true);
    expect(state.opacity).toBeGreaterThan(0.95);
    expect(state.visibility).not.toBe('hidden');
    expect(state.display).not.toBe('none');
    expect(state.width).toBeGreaterThan(1);
    expect(state.height).toBeGreaterThan(1);
  }
});

for (const surface of surfaces) {
  test(`${surface.name} interactive artwork uses the universal stable-hover contract`, async ({ page }, testInfo) => {
    const errors = [];
    page.on('pageerror', (error) => errors.push(String(error?.stack || error)));

    const response = await page.goto(`${BASE_URL}${surface.path}`, { waitUntil: 'domcontentloaded' });
    expect(response?.status()).toBeLessThan(400);
    await page.waitForLoadState('networkidle').catch(() => undefined);

    if (surface.minimum > 0) {
      await expect.poll(
        async () => page.locator(INTERACTIVE_MEDIA_SELECTOR).count(),
        { timeout: 15_000, message: `interactive artwork on ${surface.path}` },
      ).toBeGreaterThanOrEqual(surface.minimum);
    }

    const unprotected = await page.locator(INTERACTIVE_MEDIA_SELECTOR).evaluateAll((images) => images
      .filter((image) => getComputedStyle(image).backfaceVisibility !== 'hidden')
      .map((image) => ({
        alt: image.getAttribute('alt') ?? '',
        className: image.className,
        src: image.getAttribute('src') ?? '',
        backfaceVisibility: getComputedStyle(image).backfaceVisibility,
      })));
    expect(unprotected, `interactive artwork without compositor protection on ${surface.path}`).toEqual([]);

    const sampledImages = await getSampledImages(page);
    expect(sampledImages.length, `renderable interactive artwork on ${surface.path}`).toBeGreaterThanOrEqual(surface.minimum);
    const finePointer = await page.evaluate(() => matchMedia('(hover: hover) and (pointer: fine)').matches);

    // Documentary evidence is intentionally excluded from decorative hover
    // motion. Require real painted faithful artwork on the existing essay
    // route rather than treating an empty interactive selector as success.
    if (surface.faithfulMinimum) {
      const faithful = page.locator('button[data-essay-image-presentation="faithful"] img');
      await expect.poll(() => faithful.count(), {
        timeout: 15_000, message: 'faithful documentary artwork on ' + surface.path,
      }).toBeGreaterThanOrEqual(surface.faithfulMinimum);
      const count = await faithful.count();
      for (let i = 0; i < Math.min(count, MAX_IMAGES_PER_SURFACE); i += 1) {
        const image = faithful.nth(i);
        await ensureNativeImageReady(image);
        await expect.poll(async () => (await imageSnapshot(image)).opacity).toBeGreaterThanOrEqual(0.95);
        const initial = await imageSnapshot(image);
        expect(await image.evaluate((node, selector) => ({
          interactive: node.matches(selector),
          tilted: Boolean(node.closest('.tilt-card-inner')),
          opensDialog: node.closest('button')?.getAttribute('aria-haspopup'),
        }), INTERACTIVE_MEDIA_SELECTOR)).toEqual({
          interactive: false, tilted: false, opensDialog: 'dialog',
        });
        const samples = await samplePointerInteraction(page, image, finePointer);
        for (const sample of [initial, ...samples]) {
          expect(sample.connected).toBe(true);
          expect(sample.complete).toBe(true);
          expect(sample.src).toBe(initial.src);
          expect(sample.naturalWidth).toBe(initial.naturalWidth);
          expect(sample.naturalHeight).toBe(initial.naturalHeight);
          expect(sample.state).toBe('ready');
          expect(sample.opacity).toBeGreaterThanOrEqual(0.9);
          expect(sample.transitionProperty).toBe('none');
          expect(sample.visibility).toBe('visible');
          expect(sample.transform).toBe('none');
          expect(sample.filter).toBe('none');
          expect(sample.scale).toBe('none');
          expect(sample.translate).toBe('none');
          expect(sample.rotate).toBe('none');
          expect(sample.buttonTransform).toBe('none');
        }
      }
    }

    for (const image of sampledImages) {
      const { initial, enforceOpacity } = await prepareImageForSampling(image, finePointer);
      expect(initial.transitionProperty).not.toContain('all');
      expect(initial.backfaceVisibility).toBe('hidden');
      const samples = await samplePointerInteraction(page, image, finePointer);
      assertStableSamples(initial, samples, enforceOpacity);

      const compositor = await image.evaluate((node) => {
        const inner = node.closest('.tilt-card-inner');
        const content = inner?.querySelector(':scope > .tilt-card-content');
        const directCard = inner?.querySelector(':scope > .luxury-card');
        return {
          hasTilt: Boolean(inner),
          hasStableContentPlane: Boolean(content),
          hasLegacyDirectCard: Boolean(directCard),
          innerBackface: inner ? getComputedStyle(inner).backfaceVisibility : null,
        };
      });

      if (compositor.hasTilt) {
        expect(compositor.hasStableContentPlane).toBe(true);
        expect(compositor.hasLegacyDirectCard).toBe(false);
        expect(compositor.innerBackface).toBe('hidden');
      }
    }

    expect(errors).toEqual([]);
    await page.screenshot({
      path: path.join(ARTIFACT_DIR, `${testInfo.project.name}-${surface.name}.png`),
      fullPage: false,
    });
  });
}
