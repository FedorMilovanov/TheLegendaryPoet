import { test, expect } from '@playwright/test';
import { registerMediaContract } from './media-contract.mjs';
import fs from 'node:fs';
import path from 'node:path';

registerMediaContract(test);

const BASE_URL = process.env.QA_BASE_URL || 'http://127.0.0.1:4173';
const ARTIFACT_DIR = path.resolve('qa-artifacts', 'essay-lightbox-overlay');
fs.mkdirSync(ARTIFACT_DIR, { recursive: true });

async function overlayDebug(page) {
  return page.evaluate(() => window.__TLP_OVERLAY_DEBUG ?? null);
}

test.describe('essay image lightbox overlay ownership', () => {
  test.use({ viewport: { width: 1440, height: 1000 }, locale: 'ru-RU', timezoneId: 'Europe/Paris', colorScheme: 'dark' });

  test('lightbox shares the global overlay stack with command search', async ({ page }, testInfo) => {
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(String(error?.stack || error)));

    await page.goto(`${BASE_URL}/essays/yesenin-duncan-first-meeting-documents`, { waitUntil: 'domcontentloaded' });
    await page.locator('#main-content').waitFor({ state: 'visible', timeout: 20_000 });

    const opener = page.getByRole('button', { name: /^Увеличить изображение:/ }).first();
    await opener.scrollIntoViewIfNeeded();
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await opener.click();

    const lightbox = page.getByRole('dialog').filter({ has: page.getByRole('button', { name: 'Закрыть изображение' }) });
    const close = lightbox.getByRole('button', { name: 'Закрыть изображение' });
    await expect(lightbox).toBeVisible();
    await expect(close).toBeFocused();
    await expect.poll(() => overlayDebug(page)).toMatchObject({ depth: 1, topLabel: 'essay-image-lightbox' });
    await expect.poll(() => page.evaluate(() => Boolean(window.__TLP_MODAL_OPEN))).toBe(true);
    const lockedScrollY = await page.evaluate(() => Math.abs(Number.parseFloat(document.body.style.top || '0')));
    expect(lockedScrollY).toBeGreaterThan(0);

    await page.keyboard.press('Control+K');
    const search = page.getByRole('dialog', { name: 'Поиск по сайту' });
    await expect(search).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Поисковый запрос' })).toBeFocused();
    await expect.poll(() => overlayDebug(page)).toMatchObject({ depth: 2, topLabel: 'command-palette' });

    await page.keyboard.press('Escape');
    await expect(search).toBeHidden();
    await expect(lightbox).toBeVisible();
    await expect(close).toBeFocused();
    await expect.poll(() => overlayDebug(page)).toMatchObject({ depth: 1, topLabel: 'essay-image-lightbox', lastEscapeLabel: 'command-palette' });

    await page.keyboard.press('Escape');
    await expect.poll(() => page.evaluate(() => Boolean(window.__TLP_MODAL_OPEN))).toBe(false);
    await expect(lightbox).toBeHidden({ timeout: 2_000 });
    await expect(opener).toBeFocused();
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeCloseTo(lockedScrollY, 0);
    await expect.poll(() => overlayDebug(page)).toMatchObject({ depth: 0, lastEscapeLabel: 'essay-image-lightbox' });

    await page.screenshot({
      path: path.join(ARTIFACT_DIR, `${testInfo.project.name}-closed-restored.png`),
      fullPage: false,
    });
    expect(pageErrors).toEqual([]);
  });
});

// Exercise a real mouse gesture on a known portrait with a constrained
// desktop-height viewport. Native touch scrolling is deliberately not intercepted.
test('essay zoom uses one scrollport for bounded pointer panning', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium-core', 'desktop pointer witness');
  await page.setViewportSize({ width: 700, height: 500 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(BASE_URL + '/essays/brik-case', { waitUntil: 'domcontentloaded' });
  const image = page.locator('main img[src$="lilya-brik-1914.webp"]').first();
  await image.scrollIntoViewIfNeeded();
  await image.locator('xpath=ancestor::button[1]').click();
  const dialog = page.getByRole('dialog').filter({ has: page.getByRole('button', { name: 'Закрыть изображение' }) });
  const stage = dialog.getByRole('region', { name: 'Область изображения' });
  const raster = stage.locator('img');
  await expect(raster).toHaveAttribute('data-image-state', 'ready');
  await dialog.getByRole('button', { name: 'Увеличить изображение', exact: true }).click();
  await expect.poll(() => stage.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(24);
  await expect.poll(() => stage.evaluate(el => Math.abs(el.scrollTop - (el.scrollHeight - el.clientHeight) / 2))).toBeLessThanOrEqual(1);
  const start = await stage.evaluate(el => el.scrollTop);
  const box = await stage.boundingBox(), img = await raster.boundingBox();
  const x = (Math.max(box.x, img.x) + Math.min(box.x + box.width, img.x + img.width)) / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 30, { steps: 4 });
  await page.mouse.up();
  await expect.poll(() => stage.evaluate(el => el.scrollTop)).toBeGreaterThan(start);
  const after = await stage.evaluate(el => el.scrollTop);
  await page.mouse.move(x, y + 30);
  expect(await stage.evaluate(el => el.scrollTop)).toBe(after);
  await expect(stage).toBeFocused();
  await page.screenshot({ path: testInfo.outputPath('essay-zoom-pointer-pan.png') });
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(image.locator('xpath=ancestor::button[1]')).toBeFocused();
});

// Permanent regression coverage for the exact-source archive recovery (#519).
const portraits = [
  { name: 'Лиля', file: 'lilya-brik-1914.webp', width: 300, height: 423 },
  { name: 'Осип', file: 'osip-brik-1928.webp', width: 300, height: 436 },
];

for (const mobile of [false, true]) {
  for (const theme of ['dark', 'light']) {
    test.describe(`restored Brik portraits ${mobile ? 'mobile' : 'desktop'} ${theme}`, () => {
      test.use({
        viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 1000 },
        isMobile: mobile,
        hasTouch: mobile,
        colorScheme: theme,
        contextOptions: { reducedMotion: 'reduce' },
      });
      test('exact archive portraits decode inline and in the shared lightbox', async ({ page }, testInfo) => {
        const pageErrors = [];
        const failedPortraits = [];
        page.on('pageerror', error => pageErrors.push(String(error)));
        page.on('requestfailed', request => {
          if (portraits.some(p => request.url().includes(p.file))) failedPortraits.push(request.url());
        });
        await page.addInitScript(mode => localStorage.setItem('tlp-theme-mode', mode), theme);
        await page.goto(`${BASE_URL}/essays/brik-case`, { waitUntil: 'domcontentloaded' });
        for (const portrait of portraits) {
          const image = page.locator(`main img[src$="${portrait.file}"]`).first();
          await image.scrollIntoViewIfNeeded();
          await expect(image).toBeVisible();
          const decode = img => img.decode().then(() => ({ width: img.naturalWidth, height: img.naturalHeight }));
          expect(await image.evaluate(decode)).toEqual({ width: portrait.width, height: portrait.height });
          const opener = image.locator('xpath=ancestor::button[1]');
          await opener.click();
          const dialog = page.getByRole('dialog').filter({ has: page.getByRole('button', { name: 'Закрыть изображение' }) });
          await expect(dialog).toBeVisible();
          expect(await dialog.locator('img').evaluate(decode)).toEqual({ width: portrait.width, height: portrait.height });
          await expect(dialog.locator('img')).toHaveAttribute('data-image-state', 'ready');
          await expect(dialog.locator('img')).toBeVisible();
          await expect.poll(() => dialog.locator('img').evaluate(img => {
            let opacity = 1;
            for (let node = img; node; node = node.parentElement) opacity *= Number(getComputedStyle(node).opacity);
            return opacity;
          })).toBeGreaterThanOrEqual(0.99);
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          await page.screenshot({ path: testInfo.outputPath(`${portrait.file}-${theme}.png`) });
          const stage = dialog.getByRole('region', { name: 'Область изображения' });
          const raster = stage.locator('img');
          const fit = await raster.evaluate(img => ({ width: img.clientWidth, height: img.clientHeight }));
          expect(fit.width).toBeGreaterThan(0);
          expect(fit.height).toBeGreaterThan(0);
          await dialog.getByRole('button', { name: 'Увеличить изображение', exact: true }).click();
          await expect(stage).toHaveAttribute('data-zoom', 'true');
          await expect.poll(() => raster.evaluate((img, width) => img.clientWidth / width, fit.width)).toBeGreaterThanOrEqual(1.63);
          expect(await raster.evaluate((img, width) => img.clientWidth / width, fit.width)).toBeLessThanOrEqual(1.67);
          if (mobile) {
            await expect.poll(() => stage.evaluate(el => el.scrollWidth - el.clientWidth)).toBeGreaterThan(0);
            await expect.poll(() => stage.evaluate(el => Math.abs(el.scrollLeft - (el.scrollWidth - el.clientWidth) / 2))).toBeLessThanOrEqual(1);
            const centeredLeft = await stage.evaluate(el => el.scrollLeft);
            expect(centeredLeft).toBeGreaterThan(0);
            await stage.focus();
            await stage.press('ArrowLeft');
            await expect.poll(() => stage.evaluate(el => el.scrollLeft)).toBeLessThan(centeredLeft);
          }
          await page.screenshot({ path: testInfo.outputPath(`${portrait.file}-${theme}-zoom.png`) });
          await dialog.getByRole('button', { name: 'Уменьшить изображение', exact: true }).click();
          await expect(stage).toHaveAttribute('data-zoom', 'false');
          await expect.poll(() => raster.evaluate(img => img.clientWidth)).toBe(fit.width);
          await page.keyboard.press('Escape');
          await expect(dialog).toBeHidden();
          await expect(opener).toBeFocused();
        }
        expect(failedPortraits).toEqual([]);
        expect(pageErrors).toEqual([]);
      });
      test('owner-selected Yesenin replacement is painted in hero and catalog card', async ({ page }, testInfo) => {
        await page.addInitScript(mode => localStorage.setItem('tlp-theme-mode', mode), theme);
        for (const route of ['essays/sergei-yesenin-1921-1925', 'articles']) {
          await page.goto(`${BASE_URL}/${route}`, { waitUntil: 'domcontentloaded' });
          const image = page.locator('main img[src$="yesenin-part-2-editorial.webp"]').first();
          await image.scrollIntoViewIfNeeded();
          await expect(image).toBeVisible();
          expect(await image.evaluate(img => img.decode().then(() => [img.naturalWidth, img.naturalHeight]))).toEqual([1920, 1080]);
          await expect(image.locator('xpath=ancestor::*[@data-cover-state][1]')).toHaveAttribute('data-cover-state', 'loaded');
          await expect.poll(() => image.evaluate(img => {
            let opacity = 1;
            for (let node = img; node; node = node.parentElement) opacity *= Number(getComputedStyle(node).opacity);
            return opacity;
          })).toBeGreaterThanOrEqual(0.99);
          if (route !== 'articles') {
            const credits = page.locator('[data-cover-credits]');
            await expect(credits).toHaveCount(1);
            await expect(credits).toBeVisible();
            if (mobile) {
              const imageBox = await image.boundingBox();
              const creditsBox = await credits.boundingBox();
              expect(creditsBox.y).toBeGreaterThanOrEqual(imageBox.y + imageBox.height);
            }
          }
          await page.screenshot({ path: testInfo.outputPath(`yesenin-${route === 'articles' ? 'card' : 'hero'}.png`) });
        }
      });
    });
  }
}
