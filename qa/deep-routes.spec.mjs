import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const BASE_URL = process.env.QA_BASE_URL || 'http://127.0.0.1:4173';
const ARTIFACT_DIR = path.resolve('qa-artifacts');
fs.mkdirSync(ARTIFACT_DIR, { recursive: true });

async function settle(page) {
  await page.locator('#main-content').waitFor({ state: 'visible', timeout: 20_000 });
  await page.waitForTimeout(900);
  await page.evaluate(async () => {
    const max = Math.max(document.body.scrollHeight, document.documentElement.scrollHeight);
    const step = Math.max(420, Math.floor(window.innerHeight * 0.8));
    for (let y = 0; y < max; y += step) {
      window.scrollTo(0, y);
      await new Promise((resolve) => setTimeout(resolve, 45));
    }
    window.scrollTo(0, 0);
  });
  await page.waitForTimeout(450);
}

async function diagnostics(page) {
  return page.evaluate(() => ({
    overflow: Math.max(document.body.scrollWidth, document.documentElement.scrollWidth) - document.documentElement.clientWidth,
    brokenImages: [...document.images].filter((image) => image.complete && image.naturalWidth === 0).map((image) => image.currentSrc || image.src),
    failedImages: [...document.querySelectorAll('[data-image-state="failed"]')].length,
    title: document.title,
    pathname: location.pathname,
  }));
}

for (const profile of [
  { name: 'desktop', viewport: { width: 1440, height: 1000 }, mobile: false },
  { name: 'pixel7', viewport: { width: 412, height: 915 }, mobile: true },
]) {
  test.describe(`${profile.name} deep routes`, () => {
    test.use({
      viewport: profile.viewport,
      isMobile: profile.mobile,
      hasTouch: profile.mobile,
      locale: 'ru-RU',
      timezoneId: 'Europe/Paris',
      colorScheme: 'dark',
    });

    test('production Hall deep route is readable and bounded', async ({ page }) => {
      const pageErrors = [];
      page.on('pageerror', (error) => pageErrors.push(String(error?.stack || error)));
      const response = await page.goto(`${BASE_URL}/hall`, { waitUntil: 'domcontentloaded' });
      expect(response.status()).toBeLessThan(400);
      await settle(page);
      await expect(page.getByRole('heading', { name: /Зал Поэтов/i })).toBeVisible();
      const hallRoot = page.locator('[data-hall-production-mode]');
      await expect(hallRoot).toBeVisible();
      await expect.poll(async () => hallRoot.getAttribute('data-hall-production-mode'), { timeout: 20_000 }).not.toBe('loading');
      expect(['webgl', 'fallback']).toContain(await hallRoot.getAttribute('data-hall-production-mode'));
      await expect(hallRoot).toHaveAttribute('data-hall-layout', 'H3/R1/L0/UV0');
      await expect(hallRoot.getByText('Первый маршрут')).toBeVisible();
      const state = await diagnostics(page);
      fs.writeFileSync(path.join(ARTIFACT_DIR, `${profile.name}-hall.json`), JSON.stringify(state, null, 2));
      await page.screenshot({ path: path.join(ARTIFACT_DIR, `${profile.name}-hall.png`), fullPage: true });
      expect(state.overflow).toBeLessThanOrEqual(2);
      expect(state.brokenImages).toEqual([]);
      expect(state.failedImages).toBe(0);
      expect(pageErrors).toEqual([]);
    });

    test('featured track detail renders the release passport and player', async ({ page }) => {
      const pageErrors = [];
      page.on('pageerror', (error) => pageErrors.push(String(error?.stack || error)));
      await page.goto(`${BASE_URL}/music`, { waitUntil: 'domcontentloaded' });
      await settle(page);
      const href = await page.getByRole('link', { name: /Страница релиза/i }).first().getAttribute('href');
      expect(href).toMatch(/^\/music\//);
      const response = await page.goto(`${BASE_URL}${href}`, { waitUntil: 'domcontentloaded' });
      expect(response.status()).toBeLessThan(400);
      await settle(page);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Паспорт релиза' })).toBeVisible();
      await expect(page.getByRole('button', { name: /Воспроизвести трек|Поставить на паузу|Повторить загрузку аудио/i }).first()).toBeEnabled();
      const state = await diagnostics(page);
      fs.writeFileSync(path.join(ARTIFACT_DIR, `${profile.name}-track-detail.json`), JSON.stringify({ href, ...state }, null, 2));
      await page.screenshot({ path: path.join(ARTIFACT_DIR, `${profile.name}-track-detail.png`), fullPage: true });
      expect(state.overflow).toBeLessThanOrEqual(2);
      expect(state.brokenImages).toEqual([]);
      expect(state.failedImages).toBe(0);
      expect(pageErrors).toEqual([]);
    });

    test('representative article or essay detail survives a direct deep link', async ({ page }) => {
      const pageErrors = [];
      page.on('pageerror', (error) => pageErrors.push(String(error?.stack || error)));
      await page.goto(`${BASE_URL}/articles`, { waitUntil: 'domcontentloaded' });
      await settle(page);
      const deepLink = page.locator('a[href^="/essays/"], a[href^="/articles/"]').first();
      const href = await deepLink.getAttribute('href');
      expect(href).toMatch(/^\/(essays|articles)\//);
      const response = await page.goto(`${BASE_URL}${href}`, { waitUntil: 'domcontentloaded' });
      expect(response.status()).toBeLessThan(400);
      await settle(page);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      const state = await diagnostics(page);
      fs.writeFileSync(path.join(ARTIFACT_DIR, `${profile.name}-content-detail.json`), JSON.stringify({ href, ...state }, null, 2));
      await page.screenshot({ path: path.join(ARTIFACT_DIR, `${profile.name}-content-detail.png`), fullPage: true });
      expect(state.overflow).toBeLessThanOrEqual(2);
      expect(state.brokenImages).toEqual([]);
      expect(state.failedImages).toBe(0);
      expect(pageErrors).toEqual([]);
    });

    test('command search derives poems and essay sections, preserves Russian semantics and lands on exact anchors', async ({ page }) => {
      const pageErrors = [];
      page.on('pageerror', (error) => pageErrors.push(String(error?.stack || error)));
      await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
      await settle(page);

      await page.evaluate(() => window.dispatchEvent(new Event('tlp-open-command-palette')));
      const dialog = page.getByRole('dialog', { name: 'Поиск по сайту' });
      const input = page.getByRole('combobox', { name: 'Поисковый запрос' });
      const results = page.getByRole('listbox', { name: 'Результаты поиска' });
      await expect(dialog).toBeVisible();
      await expect(input).toBeFocused();

      await input.fill('федор тютчев');
      await expect(results).toContainText('Фёдор Тютчев');

      await input.fill('николаи гумилев');
      await expect(results).not.toContainText('Николай Гумилёв');
      await expect(results).toContainText('Ничего не найдено.');

      await input.fill('николай гумилев');
      await expect(results).toContainText('Николай Гумилёв');

      await input.fill('Гой ты, Русь');
      const poemResult = page.getByRole('option', { name: /Гой ты, Русь, моя родная/i });
      await expect(poemResult).toBeVisible();
      await poemResult.click();
      await expect(page).toHaveURL(/\/poets\/sergei-yesenin#poem-yesenin-3$/);

      const poemTarget = page.locator('#poem-yesenin-3');
      await expect(poemTarget).toBeVisible();
      // Assert the full JSON is committed: the fallback has only three poems.
      // The scroll coordinator must re-anchor after this 3→19 hydration.
      await expect(page.locator('div[id^="poem-yesenin-"]')).toHaveCount(19);
      const anchorDiagnostics = () => page.evaluate(() => {
        const target = document.getElementById('poem-yesenin-3');
        const rect = target?.getBoundingClientRect();
        const chrome = document.querySelector('.site-header')?.getBoundingClientRect();
        return {
          href: location.href, scrollY: window.scrollY,
          maxScrollY: document.scrollingElement.scrollHeight - innerHeight,
          targetTop: rect?.top ?? null, targetBottom: rect?.bottom ?? null,
          scrollMarginTop: target ? getComputedStyle(target).scrollMarginTop : null,
          headerBottom: chrome?.bottom ?? null,
          fontStatus: document.fonts.status,
          poems: document.querySelectorAll('div[id^="poem-yesenin-"]').length,
        };
      });
      try {
        await expect.poll(async () => poemTarget.evaluate((node) => node.getBoundingClientRect().top), { timeout: 15_000 }).toBeGreaterThanOrEqual(80);
        await expect.poll(async () => poemTarget.evaluate((node) => node.getBoundingClientRect().top), { timeout: 15_000 }).toBeLessThanOrEqual(112);
      } catch (error) {
        fs.writeFileSync(path.join(ARTIFACT_DIR, `${profile.name}-yesenin-anchor-diagnostics.json`),
          JSON.stringify(await anchorDiagnostics(), null, 2));
        await page.screenshot({ path: path.join(ARTIFACT_DIR, `${profile.name}-yesenin-anchor-failure.png`) });
        throw error;
      }

      const poemProof = await page.evaluate(() => ({
        href: `${location.pathname}${location.hash}`,
        scrollY: window.scrollY,
        targetTop: document.getElementById('poem-yesenin-3')?.getBoundingClientRect().top ?? null,
      }));
      expect(poemProof.href).toBe('/poets/sergei-yesenin#poem-yesenin-3');

      await page.evaluate(() => window.dispatchEvent(new Event('tlp-open-command-palette')));
      await expect(dialog).toBeVisible();
      await expect(input).toBeFocused();
      await input.fill('Когда и где появилось стихотворение');
      const essaySectionResult = page.getByRole('option', { name: /Когда и где появилось стихотворение/i });
      await expect(essaySectionResult).toBeVisible();
      await essaySectionResult.click();
      await expect(page).toHaveURL(/\/essays\/vykhozhu-odin-ya-na-dorogu-lermontov#history$/);

      const essaySectionTarget = page.locator('#history');
      await expect(essaySectionTarget).toBeVisible({ timeout: 20_000 });
      // Structural headings are rendered through the site's titleCase authority.
      await expect(essaySectionTarget).toContainText('Когда и Где Появилось Стихотворение');
      if (profile.mobile) {
        const clearance = () => essaySectionTarget.evaluate(node => {
          const chip = document.querySelector('.section-chip').getBoundingClientRect();
          const header = document.querySelector('.site-header').getBoundingClientRect();
          return node.getBoundingClientRect().top - Math.max(chip.bottom, header.bottom);
        });
        await expect(page.getByRole('button', { name: 'Оглавление статьи' })).toBeVisible();
        await expect(page.locator('html')).not.toHaveClass(/chrome-hidden/);
        await expect.poll(clearance, { timeout: 15_000 }).toBeGreaterThanOrEqual(6);
        await expect.poll(clearance, { timeout: 15_000 }).toBeLessThanOrEqual(16);
      } else {
        await expect.poll(async () => essaySectionTarget.evaluate(node => node.getBoundingClientRect().top), { timeout: 15_000 }).toBeGreaterThanOrEqual(80);
        await expect.poll(async () => essaySectionTarget.evaluate(node => node.getBoundingClientRect().top), { timeout: 15_000 }).toBeLessThanOrEqual(128);
      }

      const essaySectionProof = await page.evaluate(() => ({
        href: `${location.pathname}${location.hash}`,
        scrollY: window.scrollY,
        targetTop: document.getElementById('history')?.getBoundingClientRect().top ?? null,
        heading: document.getElementById('history')?.textContent?.replace(/\s+/g, ' ').trim() ?? null,
      }));
      expect(essaySectionProof.href).toBe('/essays/vykhozhu-odin-ya-na-dorogu-lermontov#history');
      expect(essaySectionProof.heading).toContain('Когда и Где Появилось Стихотворение');

      fs.writeFileSync(
        path.join(ARTIFACT_DIR, `${profile.name}-command-search.json`),
        JSON.stringify({ poem: poemProof, essaySection: essaySectionProof }, null, 2),
      );
      await page.screenshot({ path: path.join(ARTIFACT_DIR, `${profile.name}-command-search-essay-section.png`), fullPage: false });
      expect(pageErrors).toEqual([]);
    });
  });
}
