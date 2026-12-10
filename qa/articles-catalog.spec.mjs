import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const BASE_URL = process.env.QA_BASE_URL || 'http://127.0.0.1:4173';
const ARTIFACT_DIR = path.resolve('qa-artifacts');
const EXPECTED_PUBLISHED_ESSAY_HREFS = [
  '/essays/borodino-lermontov-istoriya-sozdaniya',
  '/essays/fet-perepletis-novyi-god',
  '/essays/simonov-syn-artillerista-realnaya-istoriya',
  '/essays/galina-benislavskaya-yesenin-manuscripts-publishing-archive',
  '/essays/vykhozhu-odin-ya-na-dorogu-lermontov',
  // Separate source-led acceptance list: every approved public release is explicit,
  // so a missing catalog card cannot pass by comparing data to itself.
  '/essays/pushkin-lermontov-dva-proroka',
  '/essays/yesenin-kutezhi',
  '/essays/sergei-yesenin-1895-1921',
  '/essays/sergei-yesenin-1921-1925',
  '/essays/yesenin-duncan-first-meeting-documents',
  '/essays/mayakovsky-before-revolution',
  '/essays/mayakovsky-gromovoy',
  '/essays/brik-case',
];
const EXPECTED_YESENIN_ESSAY_HREFS = [
  '/essays/galina-benislavskaya-yesenin-manuscripts-publishing-archive',
  '/essays/yesenin-kutezhi',
  '/essays/sergei-yesenin-1895-1921',
  '/essays/sergei-yesenin-1921-1925',
  '/essays/yesenin-duncan-first-meeting-documents',
];
const EXPECTED_MAYAKOVSKY_ESSAY_HREFS = [
  '/essays/mayakovsky-before-revolution',
  '/essays/mayakovsky-gromovoy',
  '/essays/brik-case',
];
const EXPECTED_LERMONTOV_ESSAY_HREFS = [
  '/essays/borodino-lermontov-istoriya-sozdaniya',
  '/essays/vykhozhu-odin-ya-na-dorogu-lermontov',
];
fs.mkdirSync(ARTIFACT_DIR, { recursive: true });

async function essayLinks(page) {
  return page.locator('a[href^="/essays/"]');
}

async function expectEssayHrefSet(page, expectedHrefs) {
  const links = await essayLinks(page);
  await expect(links).toHaveCount(expectedHrefs.length);
  const hrefs = await links.evaluateAll((anchors) => anchors
    .map((anchor) => anchor.getAttribute('href'))
    .filter(Boolean)
    .sort());
  expect(hrefs).toEqual([...expectedHrefs].sort());
}

async function waitForSettledRoute(page) {
  const main = page.locator('#main-content');
  await main.waitFor({ state: 'visible', timeout: 20_000 });
  await expect(main.locator('[aria-busy="true"]:visible')).toHaveCount(0);
  await expect(main.locator('h1, [role="heading"][aria-level="1"]').first()).toBeVisible();
}

function collectEssayPayloadRequests(page) {
  const requests = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname.includes('/data/essays/') && url.pathname.endsWith('.json')) {
      requests.push(url.pathname);
    }
  });
  return requests;
}

async function expectNoAutomaticRetry(readAttempts) {
  const attempts = readAttempts();
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(readAttempts()).toBe(attempts);
}

async function expectLegacyRedirect(context, sourcePath, destination) {
  // Each legacy route gets a fresh page in the same project context. WebKit can
  // keep a client-side replace navigation alive while another route opens;
  // isolation prevents the previous redirect from interrupting the next goto.
  const probe = await context.newPage();
  try {
    const response = await probe.goto(`${BASE_URL}${sourcePath}`, { waitUntil: 'domcontentloaded' });
    expect(response).not.toBeNull();
    expect(response.status()).toBeLessThan(400);
    await expect(probe).toHaveURL(destination, { timeout: 12_000 });
    await waitForSettledRoute(probe);
    await expect(probe).toHaveURL(destination);
  } finally {
    await probe.close();
  }
}

async function expectUnknownLegacyNotFound(context, sourcePath) {
  const probe = await context.newPage();
  try {
    const response = await probe.goto(`${BASE_URL}${sourcePath}`, { waitUntil: 'domcontentloaded' });
    expect(response).not.toBeNull();
    expect(response.status()).toBeLessThan(400);
    await waitForSettledRoute(probe);
    await expect(probe).toHaveURL(new RegExp(`${sourcePath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`));
    await expect(probe.getByRole('heading', { level: 1, name: /Страница Не Найдена/i })).toBeVisible();
    await expect(probe.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/i);
  } finally {
    await probe.close();
  }
}

test('articles catalog exposes the complete premium longform library', async ({ page }, testInfo) => {
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(String(error?.stack || error)));

  const response = await page.goto(`${BASE_URL}/articles`, { waitUntil: 'domcontentloaded' });
  expect(response.status()).toBeLessThan(400);

  await expect(page.getByRole('heading', { level: 1, name: /Исследования.*большие статьи/i })).toBeVisible();
  await expectEssayHrefSet(page, EXPECTED_PUBLISHED_ESSAY_HREFS);
  await expect(page.locator('a[href="/essays/sergei-yesenin-1921-1925"]')).toHaveCount(1);
  await expect(page.locator('a[href^="/articles/article-"]')).toHaveCount(0);
  await expect(page.getByText('Тайна русской души в поэзии: христианский взгляд')).toHaveCount(0);
  await expect(page.getByText('Музыка слов: как поэзия становится песней')).toHaveCount(0);
  await expect(page.getByRole('link', { name: /Выхожу один я на дорогу/i })).toHaveAttribute(
    'href',
    '/essays/vykhozhu-odin-ya-na-dorogu-lermontov',
  );

  const cards = await essayLinks(page);
  await expect(cards.locator('img')).toHaveCount(EXPECTED_PUBLISHED_ESSAY_HREFS.length);
  const emptyAlts = await cards.locator('img').evaluateAll((images) => images.filter((image) => !image.getAttribute('alt')?.trim()).length);
  expect(emptyAlts).toBe(0);

  await page.getByRole('button', { name: 'Сергей Есенин', exact: true }).click();
  await expectEssayHrefSet(page, EXPECTED_YESENIN_ESSAY_HREFS);
  await page.getByRole('button', { name: 'Владимир Маяковский', exact: true }).click();
  await expectEssayHrefSet(page, EXPECTED_MAYAKOVSKY_ESSAY_HREFS);
  await page.getByRole('button', { name: 'Михаил Лермонтов', exact: true }).click();
  await expectEssayHrefSet(page, EXPECTED_LERMONTOV_ESSAY_HREFS);
  await page.getByRole('button', { name: 'Все материалы', exact: true }).click();
  await expectEssayHrefSet(page, EXPECTED_PUBLISHED_ESSAY_HREFS);

  const state = await page.evaluate(() => ({
    pathname: location.pathname,
    overflow: Math.max(document.body.scrollWidth, document.documentElement.scrollWidth) - document.documentElement.clientWidth,
    failedImages: document.querySelectorAll('[data-image-state="failed"]').length,
  }));
  expect(state.pathname).toBe('/articles');
  expect(state.overflow).toBeLessThanOrEqual(2);
  expect(state.failedImages).toBe(0);
  expect(pageErrors).toEqual([]);

  await page.screenshot({
    path: path.join(ARTIFACT_DIR, `${testInfo.project.name}-articles-catalog-top.png`),
  });
});

test('browser essay payloads remain target-scoped and unknown slugs stay honest', async ({ context }) => {
  const listing = await context.newPage();
  const listingRequests = collectEssayPayloadRequests(listing);
  try {
    const response = await listing.goto(`${BASE_URL}/articles`, { waitUntil: 'domcontentloaded' });
    expect(response).not.toBeNull();
    expect(response.status()).toBeLessThan(400);
    await waitForSettledRoute(listing);
    await expectEssayHrefSet(listing, EXPECTED_PUBLISHED_ESSAY_HREFS);
    expect([...new Set(listingRequests)]).toEqual(['/data/essays/catalog.json']);
  } finally {
    await listing.close();
  }

  const detail = await context.newPage();
  const detailRequests = collectEssayPayloadRequests(detail);
  try {
    const response = await detail.goto(`${BASE_URL}/essays/sergei-yesenin-1921-1925`, { waitUntil: 'domcontentloaded' });
    expect(response).not.toBeNull();
    expect(response.status()).toBeLessThan(400);
    await waitForSettledRoute(detail);
    await expect(detail.getByRole('heading', { level: 1, name: /Сергей Есенин.*1921–1925/i })).toBeVisible();
    expect([...new Set(detailRequests)].sort()).toEqual([
      '/data/essays/catalog.json',
      '/data/essays/sergei-yesenin-1921-1925.json',
    ]);
  } finally {
    await detail.close();
  }

  const missing = await context.newPage();
  try {
    const response = await missing.goto(`${BASE_URL}/essays/not-a-real-essay`, { waitUntil: 'domcontentloaded' });
    expect(response).not.toBeNull();
    expect(response.status()).toBeLessThan(400);
    await waitForSettledRoute(missing);
    await expect(missing.getByRole('heading', { level: 1, name: /Статья не найдена/i })).toBeVisible();
    await expect(missing.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/i);
    await expect(missing).toHaveURL(/\/essays\/not-a-real-essay$/);
  } finally {
    await missing.close();
  }
});

test('homepage remains available when the essay catalog fails and retries after a new SPA visit', async ({ page }) => {
  let catalogAttempts = 0;
  let documentRequests = 0;

  page.on('request', (request) => {
    if (request.resourceType() === 'document') documentRequests += 1;
  });
  await page.route('**/data/essays/catalog.json', async (route) => {
    catalogAttempts += 1;
    if (catalogAttempts === 1) {
      await route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'temporary catalog failure' }),
      });
      return;
    }
    await route.continue();
  });

  const response = await page.goto(`${BASE_URL}/`, { waitUntil: 'domcontentloaded' });
  expect(response).not.toBeNull();
  expect(response.status()).toBeLessThan(400);
  await expect(page.getByRole('heading', { level: 1, name: /THE LEGENDARY POET/i })).toBeVisible();
  await expect.poll(() => catalogAttempts).toBe(1);
  await expect(page.getByLabel('Количество исследований пока недоступно')).toHaveCount(1);
  await expect(page.getByRole('heading', { level: 1, name: /Попробуем восстановить страницу/i })).toHaveCount(0);
  await expectNoAutomaticRetry(() => catalogAttempts);

  await page.locator('a[href="/poets"]:visible').first().click();
  await expect(page).toHaveURL(/\/poets$/);
  await waitForSettledRoute(page);
  await page.locator('a[href="/"]:visible').first().click();
  await expect(page).toHaveURL(new RegExp(`${BASE_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/?$`));
  await expect(page.getByRole('heading', { level: 1, name: /THE LEGENDARY POET/i })).toBeVisible();
  await expect.poll(() => catalogAttempts).toBe(2);
  await expect(page.getByLabel('Количество исследований пока недоступно')).toHaveCount(0);
  expect(documentRequests).toBe(1);
});

test('failed catalog Suspense visit stays stable until a later SPA visit retries it', async ({ page }) => {
  let catalogAttempts = 0;
  let documentRequests = 0;

  page.on('request', (request) => {
    if (request.resourceType() === 'document') documentRequests += 1;
  });
  await page.route('**/data/essays/catalog.json', async (route) => {
    catalogAttempts += 1;
    if (catalogAttempts === 1) {
      await route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'temporary catalog failure' }),
      });
      return;
    }
    await route.continue();
  });

  const response = await page.goto(`${BASE_URL}/articles`, { waitUntil: 'domcontentloaded' });
  expect(response).not.toBeNull();
  expect(response.status()).toBeLessThan(400);
  await expect(page.getByRole('heading', { level: 1, name: /Попробуем восстановить страницу/i })).toBeVisible();
  await expect.poll(() => catalogAttempts).toBe(1);
  await expectNoAutomaticRetry(() => catalogAttempts);

  await page.getByRole('link', { name: /На главную/i }).click();
  await expect(page).toHaveURL(new RegExp(`${BASE_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/?$`));
  await expect(page.getByRole('heading', { level: 1, name: /THE LEGENDARY POET/i })).toBeVisible();
  await expect.poll(() => catalogAttempts).toBe(2);

  await page.getByRole('link', { name: /Изучить статьи/i }).click();
  await expect(page).toHaveURL(/\/articles$/);
  await waitForSettledRoute(page);
  await expectEssayHrefSet(page, EXPECTED_PUBLISHED_ESSAY_HREFS);
  expect(catalogAttempts).toBe(2);
  expect(documentRequests).toBe(1);
});

test('failed essay body stays stable until revisit, then success remains cached', async ({ page }) => {
  const slug = 'sergei-yesenin-1921-1925';
  let catalogAttempts = 0;
  let bodyAttempts = 0;
  let documentRequests = 0;

  page.on('request', (request) => {
    if (request.resourceType() === 'document') documentRequests += 1;
  });
  await page.route('**/data/essays/catalog.json', async (route) => {
    catalogAttempts += 1;
    await route.continue();
  });
  await page.route(`**/data/essays/${slug}.json`, async (route) => {
    bodyAttempts += 1;
    if (bodyAttempts === 1) {
      await route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'temporary essay failure' }),
      });
      return;
    }
    await route.continue();
  });

  const response = await page.goto(`${BASE_URL}/articles`, { waitUntil: 'domcontentloaded' });
  expect(response).not.toBeNull();
  expect(response.status()).toBeLessThan(400);
  await waitForSettledRoute(page);
  await expect(page.locator(`a[href="/essays/${slug}"]`)).toHaveCount(1);
  await expect.poll(() => catalogAttempts).toBe(1);

  await page.locator(`a[href="/essays/${slug}"]`).click();
  await expect(page.getByRole('heading', { level: 1, name: /Попробуем восстановить страницу/i })).toBeVisible();
  await expect.poll(() => bodyAttempts).toBe(1);
  await expectNoAutomaticRetry(() => bodyAttempts);

  await page.getByRole('link', { name: /На главную/i }).click();
  await expect(page).toHaveURL(new RegExp(`${BASE_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/?$`));
  await expect(page.getByRole('heading', { level: 1, name: /THE LEGENDARY POET/i })).toBeVisible();
  await page.getByRole('link', { name: /Изучить статьи/i }).click();
  await expect(page).toHaveURL(/\/articles$/);
  await waitForSettledRoute(page);

  await page.locator(`a[href="/essays/${slug}"]`).click();
  await expect(page.getByRole('heading', { level: 1, name: /Сергей Есенин.*1921–1925/i })).toBeVisible();
  await expect.poll(() => bodyAttempts).toBe(2);

  await page.getByRole('link', { name: /Все статьи/i }).click();
  await expect(page).toHaveURL(/\/articles$/);
  await waitForSettledRoute(page);
  await page.locator(`a[href="/essays/${slug}"]`).click();
  await expect(page.getByRole('heading', { level: 1, name: /Сергей Есенин.*1921–1925/i })).toBeVisible();
  expect(bodyAttempts).toBe(2);
  expect(catalogAttempts).toBe(1);
  expect(documentRequests).toBe(1);
});

test('known legacy article URLs redirect while unknown ids remain real NotFound routes', async ({ context }) => {
  await expectLegacyRedirect(context, '/articles/article-2', /\/essays\/yesenin-kutezhi$/);
  await expectLegacyRedirect(context, '/articles/article-main-2', /\/music$/);
  await expectUnknownLegacyNotFound(context, '/articles/unknown-old-id');
});
test('Simonov diary source distinguishes the electronic host from the print edition', async ({ page }) => {
  await page.goto(`${BASE_URL}/essays/simonov-syn-artillerista-realnaya-istoriya`);
  const source = page.locator('#source-simonov-diary-militera');
  await expect(source).toContainText('Сайт «Военная литература» (Militera)');
  await expect(source).toContainText('1982');
  await expect(source).toContainText('OCR-передача, не факсимиле');
  await expect(source).toContainText('Художественная литература');
  await expect(source.locator('a')).toHaveAttribute('href', 'https://militera.lib.ru/db/simonov_km/1_19.html');
  await source.scrollIntoViewIfNeeded();
  await expect(source).toBeInViewport();
});

test('Fet collection links the album, source map, reader and poet across responsive layouts', async ({ page }, testInfo) => {
  const errors = [];
  page.on('pageerror', error => errors.push(String(error)));
  await page.goto(`${BASE_URL}/music#new-year-symphony`, { waitUntil: 'domcontentloaded' });
  const card = page.locator('#new-year-symphony');
  const entry = card.locator('#new-year-symphony-fet-new-year-ball');
  await expect(card.getByRole('heading', { name: 'Новогодняя Симфония Русской Поэзии' })).toBeVisible();
  await expect(card.getByRole('link', { name: 'Плейлист на YouTube' })).toHaveAttribute('href', 'https://www.youtube.com/playlist?list=PLZH4xU7Qrx5k');
  await expect(entry.getByRole('link', { name: 'Смотреть Клип' })).toHaveAttribute('href', 'https://www.youtube.com/watch?v=K9sZYuUnzCk');
  await expect(entry.locator('time')).toHaveAttribute('datetime', '2026-11-27T17:30:27+03:00');
  await expect(entry.locator('.poetry-collection-date')).toContainText('Опубликовано:');
  await expect(entry.locator('.poetry-collection-date')).not.toContainText('Запланированный выпуск');
  await expect(card.getByRole('heading', { name: 'Новогодняя Симфония Русской Поэзии' })).toBeInViewport();
  await card.scrollIntoViewIfNeeded();
  await expect(card.locator('img')).toHaveAttribute('data-image-state', 'loaded');
  const sourceDetails = entry.locator('details');
  const sourceList = sourceDetails.locator('.poetry-collection-source-list');
  const summary = sourceDetails.locator('summary');
  await expect(sourceList).toBeHidden();
  expect(await sourceList.evaluate(el => el.getBoundingClientRect().height)).toBe(0);
  if (testInfo.project.name === 'chromium-core') {
    await summary.focus();
    await page.keyboard.press('Enter');
    await expect(sourceDetails).toHaveAttribute('open', '');
    await expect(sourceList).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(sourceDetails.locator('.poetry-collection-source-main').first()).toBeFocused();
  } else {
    await summary.click();
    await expect(sourceList).toBeVisible();
  }
  await summary.click();
  await expect(sourceList).toBeHidden();
  expect(await sourceList.evaluate(el => el.getBoundingClientRect().height)).toBe(0);
  await summary.click();
  await expect(entry.locator('.poetry-collection-source-list li')).toHaveCount(9);
  await expect(entry.locator('a.poetry-collection-original[target="_blank"]')).toHaveCount(9);
  await expect(entry.getByRole('link', {name: 'Читать в библиотеке: Певице'})).toHaveAttribute('href', '/poets/afanasy-fet#poem-fet-4');
  await expect(entry.getByRole('link', {name: 'Читать в библиотеке: Скрип шагов вдоль улиц белых…'})).toHaveAttribute('href', '/poets/afanasy-fet#poem-fet-5');
  await expect(entry.getByRole('link', {name: 'Читать в библиотеке: Благовонная ночь, благодатная ночь…'})).toHaveAttribute('href', '/poets/afanasy-fet#poem-fet-6');
  await expect(entry.locator('.poetry-collection-library-link')).toHaveCount(8);
  await expect(entry.getByRole('link', {name: 'Читать в библиотеке: На двойном стекле узоры…'})).toHaveAttribute('href', '/poets/afanasy-fet#poem-fet-7');
  await expect(entry.getByRole('link', {name: 'Читать в библиотеке: Сегодня все звезды так пышно…'})).toHaveAttribute('href', '/poets/afanasy-fet#poem-fet-8');
  await expect(entry.getByRole('link', {name: 'Читать в библиотеке: Если зимнее небо звезда́ми горит…'})).toHaveAttribute('href', '/poets/afanasy-fet#poem-fet-9');
  await expect(entry.getByRole('link', {name: 'Читать в библиотеке: В руке с тамбурином, в глазах с упоеньем…'})).toHaveAttribute('href', '/poets/afanasy-fet#poem-fet-10');
  await expect(entry.getByRole('link', {name: 'Читать в библиотеке: Дифирамб на Новый год'})).toHaveAttribute('href', '/poets/afanasy-fet#poem-fet-11');
  await expect(entry.getByRole('link', {name: 'Первоисточник: Дифирамб на Новый год'})).toHaveAttribute('href', 'https://imwerden.de/pdf/fet_sobranie_sochinenij_v_20tt_tom01_2002__ocr.pdf#page=324');
  await expect(entry.locator('.poetry-collection-source-list li').first()).toBeVisible();
  const bounds = await card.evaluate(el => ({ width: el.scrollWidth, client: el.clientWidth, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth }));
  expect(bounds.width - bounds.client).toBeLessThanOrEqual(1);
  expect(bounds.overflow).toBeLessThanOrEqual(1);
  await page.screenshot({path: path.join(ARTIFACT_DIR, `${testInfo.project.name}-new-year-collection.png`)});
  await entry.locator('.poetry-collection-source-main').filter({ hasText: 'Дифирамб на Новый год' }).click();
  await expect(page).toHaveURL(/\/essays\/fet-perepletis-novyi-god#literary-fragment-dithyramb$/);
  await expect(page.getByRole('heading', {level: 1, name: /Зимняя Поэзия Афанасия Фета/i})).toBeVisible();
  await expect(page.locator('#literary-fragment-dithyramb')).toHaveCount(1);
  await expect(page.locator('#literary-fragment-dithyramb')).toContainText('Дифирамб на Новый Год · 1840');
  await expect(page.locator('#literary-fragment-dithyramb')).toBeInViewport();
  await expect(page.locator('#source-dithyramb')).toHaveCount(1);
  const fragmentIds = await page.locator('[id^="literary-fragment-"]').evaluateAll(elements => elements.map(el => el.id));
  expect(fragmentIds).toHaveLength(9);
  expect(new Set(fragmentIds).size).toBe(9);
  await expect(page.getByRole('link', { name: 'Новогодняя Симфония Русской Поэзии' })).toHaveAttribute('href', '/music#new-year-symphony');
  await page.getByRole('link', { name: 'Новогодняя Симфония Русской Поэзии' }).click();
  await expect(page).toHaveURL(/\/music#new-year-symphony$/);
  await expect(card.getByRole('heading', { name: 'Новогодняя Симфония Русской Поэзии' })).toBeInViewport();
  await summary.click();
  await entry.getByRole('link', {name: 'Читать в библиотеке: Певице'}).click();
  await expect(page).toHaveURL(/\/poets\/afanasy-fet#poem-fet-4$/);
  await expect(page.locator('#poem-fet-4')).toBeInViewport();
  await expect(page.getByRole('link', { name: /Зимняя Поэзия Афанасия Фета/i })).toHaveAttribute('href', '/essays/fet-perepletis-novyi-god');
  await expect(page.getByRole('link', { name: 'Новогодняя Симфония Русской Поэзии' })).toHaveAttribute('href', '/music#new-year-symphony');
  expect(errors).toEqual([]);
});

// A decoded raster can still be invisible under a reveal/opacity transition.
// Capture only when the image and all its ancestors are fully painted.
async function waitForPaintedImage(img) {
  await img.scrollIntoViewIfNeeded();
  await img.evaluate(node => node.decode());
  await expect(img).toBeInViewport({ ratio: 0.6 });
  await expect.poll(() => img.evaluate(node => {
    if (!node.complete || node.naturalWidth <= 0) return false;
    for (let el = node; el; el = el.parentElement) {
      const style = getComputedStyle(el);
      if (Number(style.opacity) < 0.99 || style.visibility !== 'visible' || style.display === 'none') return false;
    }
    return true;
  }), { timeout: 15_000 }).toBe(true);
}

// Test the actual image and its frame, not just object-fit: contain. A
// contained scan inside an unrelated fixed rectangle can still letterbox.
async function expectIntrinsicDocument(img) {
  await img.scrollIntoViewIfNeeded();
  await expect.poll(() => img.evaluate(node => node.complete && node.naturalWidth > 0), { timeout: 20_000 }).toBe(true);
  await img.evaluate(node => node.decode());
  await expect(img).toHaveAttribute('data-image-state', 'ready');
  const frame = img.locator('xpath=ancestor::button[1]');
  await expect(frame).toHaveAttribute('data-essay-image-fit', 'intrinsic');
  await expect(frame).toHaveCSS('border-radius', '0px');
  await expect(img).toHaveCSS('object-fit', 'contain');
  const measured = await img.evaluate(node => {
    const frame = node.closest('button');
    const naturalRatio = node.naturalWidth / node.naturalHeight;
    return {
      relativeRatioError: Math.abs(node.clientWidth / node.clientHeight / naturalRatio - 1),
      widthGap: Math.abs(frame.clientWidth - node.clientWidth),
      heightGap: Math.abs(frame.clientHeight - node.clientHeight),
    };
  });
  expect(measured.relativeRatioError, 'document retains its intrinsic aspect ratio').toBeLessThan(0.01);
  expect(measured.widthGap, 'no horizontal mount inside document frame').toBeLessThanOrEqual(1);
  expect(measured.heightGap, 'no vertical mount inside document frame').toBeLessThanOrEqual(1);
}

// Real-route visual evidence for the owner-selected Borodino article.
// Runs in the existing Chromium, Android and iPhone projects. No mocked art.
for (const theme of ['dark', 'light']) {
  test(`Borodino: native comparison table and isolated hover (${theme})`, async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript(mode => localStorage.setItem('tlp-theme-mode', mode), theme);
    await page.goto(`${BASE_URL}/essays/borodino-lermontov-istoriya-sozdaniya`, { waitUntil: 'domcontentloaded' });
    await waitForSettledRoute(page);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    const block = page.locator('.essay-body [data-essay-block="comparison"]');
    await expect(block).toHaveCount(1);
    const table = block.getByRole('table');
    const cells = table.locator('tbody td');
    await expect(cells).toHaveCount(12);
    await expect(table.locator('tbody th[scope="row"]')).toHaveCount(4);
    await expect(table.locator('thead th[scope="col"]')).toHaveCount(4);
    await expect(block.locator('img, svg')).toHaveCount(0);
    await block.scrollIntoViewIfNeeded();
    await expect.poll(() => block.evaluate(el => {
      for (let node = el; node; node = node.parentElement) if (Number(getComputedStyle(node).opacity) < 0.99) return false;
      return true;
    })).toBe(true);
    const geometry = await table.evaluate(el => {
      const rect = el.getBoundingClientRect();
      return {
        width: rect.width,
        overflow: Math.max(document.body.scrollWidth, document.documentElement.scrollWidth) - document.documentElement.clientWidth,
        clipped: [...el.querySelectorAll('thead th:not(:first-child),tbody th,td,td>div')].some(node => node.scrollWidth > node.clientWidth + 2),
        links: [...el.querySelectorAll('td')].every(td => (td.getAttribute('headers') || '').split(' ').every(id => Boolean(document.getElementById(id)))),
        stacked: getComputedStyle(el.querySelector('tbody td')).display === 'grid',
        rules: [...el.querySelectorAll('tr > :last-child')].every(node => getComputedStyle(node).borderLeftWidth === '2px'),
      };
    });
    expect(geometry.overflow).toBeLessThanOrEqual(2);
    expect(geometry.clipped).toBe(false);
    expect(geometry.links).toBe(true);
    expect(geometry.rules).toBe(true);
    expect(geometry.stacked).toBe(geometry.width <= 650);
    const hover = await page.evaluate(() => matchMedia('(hover: hover) and (pointer: fine)').matches);
    const inner = theme === 'dark' ? 'rgb(25, 48, 68)' : 'rgb(212, 229, 242)';
    const outer = theme === 'dark' ? 'rgb(35, 34, 30)' : 'rgb(233, 227, 216)';
    const backgrounds = () => table.evaluate(el => [...el.querySelectorAll('tbody td')].map(node => getComputedStyle(node).backgroundColor));
    if (hover) {
      for (let i = 0; i < 12; i++) {
        await cells.nth(i).hover();
        const active = await backgrounds();
        expect(active.map((color, index) => color === inner ? index : -1).filter(index => index !== -1)).toEqual([i]);
        await expect(table.locator('tbody tr').nth(Math.floor(i / 3)).locator('th')).toHaveCSS('background-color', outer);
        await expect(table.locator('thead th').nth(i % 3 + 1)).toHaveCSS('background-color', outer);
      }
      await page.mouse.move(1, 1);
      expect((await backgrounds()).includes(inner)).toBe(false);
    }
    await block.screenshot({path: path.join(ARTIFACT_DIR, `${testInfo.project.name}-borodino-${theme}-comparison.png`), animations: 'disabled'});
    // Element screenshots are cropped; record viewport margins and prove that
    // both scroll directions expose all cell text without fixed chrome covering it.
    const checkReading = async () => {
      const margins = await table.evaluate(el => {
        const r = el.getBoundingClientRect();
        return { left: r.left, right: document.documentElement.clientWidth - r.right };
      });
      const mobile = await page.evaluate(() => innerWidth < 640);
      expect(margins.left, 'table left viewport margin').toBeGreaterThanOrEqual(mobile ? 15 : 0);
      expect(margins.right, 'table right viewport margin').toBeGreaterThanOrEqual(mobile ? 15 : 0);
      for (const i of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0]) {
        const copy = cells.nth(i).locator(':scope > div');
        await copy.evaluate(node => node.scrollIntoView({block: 'center', inline: 'nearest', behavior: 'instant'}));
        await expect(copy).toBeInViewport({ratio: 0.99});
        const visible = await copy.evaluate(node => {
          const r = node.getBoundingClientRect();
          return [r.top + 2, r.bottom - 2, (r.top + r.bottom) / 2].every(y =>
            [r.left + 2, r.right - 2, (r.left + r.right) / 2].every(x => {
              const top = document.elementFromPoint(x, y);
              return top && node.contains(top);
            }));
        });
        expect(visible, 'uncovered cell text ' + i).toBe(true);
      }
    };
    await checkReading();
    await table.locator('thead th').nth(1).evaluate(node => node.scrollIntoView({block:'center', behavior:'instant'}));
    await page.screenshot({path: path.join(ARTIFACT_DIR, `${testInfo.project.name}-borodino-${theme}-comparison-viewport.png`), animations:'disabled'});
    if (testInfo.project.name === 'chromium-core') {
      for (const width of [320, 360, 390, 412, 768, 1024]) {
        await page.setViewportSize({width, height: 740});
        await checkReading();
        if ([320,768,1024].includes(width)) {
          await table.locator('thead th').nth(1).evaluate(node => node.scrollIntoView({block:'center', behavior:'instant'}));
          await page.screenshot({path: path.join(ARTIFACT_DIR, `chromium-${width}-borodino-${theme}-comparison-viewport.png`), animations:'disabled'});
        }
      }
    }
  });
  test(`Borodino: responsive reading and complete archival figures (${theme})`, async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript(mode => localStorage.setItem('tlp-theme-mode', mode), theme);
    await page.goto(`${BASE_URL}/essays/borodino-lermontov-istoriya-sozdaniya`, { waitUntil: 'domcontentloaded' });
    await waitForSettledRoute(page);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expect(page.getByRole('heading', { level: 1, name: /Как Лермонтов Написал «Бородино»/i })).toBeVisible();
    const hero = page.locator('header img[src*="borodino-origin-hero.webp"]').first();
    await expect(hero).toBeVisible();
    await expect.poll(() => hero.evaluate(img => img.complete && img.naturalWidth === 1280 && img.naturalHeight === 720)).toBe(true);
    await waitForPaintedImage(hero);
    await page.screenshot({path: path.join(ARTIFACT_DIR, `${testInfo.project.name}-borodino-${theme}-hero.png`), animations: 'disabled'});
    const title = page.getByRole('heading', { level: 1, name: /Как Лермонтов Написал «Бородино»/i });
    await title.evaluate(node => node.scrollIntoView({block: 'center', behavior: 'instant'}));
    await expect(title).toBeInViewport({ ratio: 0.95 });
    await page.screenshot({path: path.join(ARTIFACT_DIR, `${testInfo.project.name}-borodino-${theme}-title.png`), animations: 'disabled'});
    const figures = page.locator('.essay-body figure img');
    await expect(figures).toHaveCount(4);
    for (let i = 0; i < 4; i++) {
      const img = figures.nth(i);
      await img.evaluate(node => node.scrollIntoView({block: 'center', behavior: 'instant'}));
      await expect.poll(() => img.evaluate(node => node.complete && node.naturalWidth > 0), {timeout: 20_000}).toBe(true);
      await expect(img).toBeVisible();
      await waitForPaintedImage(img);
      await expect(img).toHaveCSS('filter', 'none');
      await expect(img.locator('xpath=ancestor::button[1]')).toHaveAttribute('data-essay-image-presentation', 'faithful');
      const caption = img.locator('xpath=ancestor::figure[1]').locator('figcaption');
      expect(await caption.evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(13);
      const sourceLink = caption.getByRole('link', {name:'Источник'});
      await expect(sourceLink).toHaveCSS('min-height', '44px');
      const captionLayout = await caption.evaluate(el => {
        const text = el.firstElementChild.getBoundingClientRect();
        const link = el.querySelector('a').getBoundingClientRect();
        return { width: text.width / el.clientWidth, linkBelow: link.top >= text.bottom - 1 };
      });
      expect(captionLayout.width).toBeGreaterThanOrEqual(0.9);
      expect(captionLayout.linkBelow).toBe(true);
      await page.screenshot({path: path.join(ARTIFACT_DIR, `${testInfo.project.name}-borodino-${theme}-figure-${i + 1}.png`), animations: 'disabled'});
    }
    if (await page.evaluate(() => innerWidth < 768 && matchMedia('(hover: none)').matches)) {
      // The control must not depend on mouse hover on a touch device.
      const indicator = figures.first().locator('xpath=ancestor::button[1]').locator('span.pointer-events-none').last();
      await expect(indicator).toHaveCSS('opacity', '1');
    }
    // Identify the document by its preserved source, independently of local delivery.
    const docFigure = page.locator('.essay-body figure').filter({
      has: page.locator('a[href$="File:Lermontov-Borodino-Sovremennik1837.jpg"]'),
    });
    await expect(docFigure).toHaveCount(1);
    const documentImage = docFigure.locator('img');
    await expect(documentImage).toHaveAttribute('src', '/images/essays/lermontov/borodino-first-print-1837.jpg');
    await expect.poll(() => documentImage.evaluate(img =>
      img.complete && img.naturalWidth === 573 && img.naturalHeight === 784
    )).toBe(true);
    if (theme === 'light') {
      await expect(documentImage.locator('xpath=ancestor::button[1]')).toHaveCSS('background-color', 'rgb(244, 236, 219)');
    }
    await expectIntrinsicDocument(documentImage);
    await expect(docFigure.getByRole('link', {name:'Источник'})).toHaveAttribute('href', /File:Lermontov-Borodino-Sovremennik1837\.jpg$/);
    // Capture actual literary reading rhythms, not just isolated pictures.
    const poemFrames = page.locator('.essay-body [data-essay-block="poem"]');
    if (await page.evaluate(() => innerWidth < 640)) {
      await expect(poemFrames.first()).toHaveCSS('padding-left', '20px');
    }
    if (await page.evaluate(() => innerWidth < 768)) {
      await expect(page.locator('.site-header')).toHaveCSS('background-color', theme === 'light' ? 'rgb(255, 250, 240)' : 'rgb(5, 5, 5)');
      await expect(page.locator('.dock-rail')).toHaveCSS('backdrop-filter', 'none');
      await expect(page.locator('.section-chip-btn')).toHaveCSS('background-color', theme === 'light' ? 'rgb(255, 252, 245)' : 'rgb(10, 11, 15)');
    }
    await expect(poemFrames).toHaveCount(3);
    for (let i = 0; i < 3; i++) {
      const poem = poemFrames.nth(i);
      await poem.scrollIntoViewIfNeeded();
      await expect(poem).toBeInViewport();
      await expect.poll(() => poem.evaluate(el => {
        for (let node = el; node; node = node.parentElement) {
          if (Number(getComputedStyle(node).opacity) < 0.99) return false;
        }
        return true;
      })).toBe(true);
      await page.screenshot({path: path.join(ARTIFACT_DIR, `${testInfo.project.name}-borodino-${theme}-verse-${i + 1}.png`), animations: 'disabled'});
    }
    await expect(page.locator('#two-camps')).toBeAttached();
    const geometry = () => page.evaluate(() => ({
      viewport: document.documentElement.clientWidth,
      overflow: Math.max(document.body.scrollWidth, document.documentElement.scrollWidth) - document.documentElement.clientWidth,
      figures: [...document.querySelectorAll('.essay-body figure img')].map(img => ({
        width: img.getBoundingClientRect().width,
        placement: getComputedStyle(img.closest('figure').parentElement).cssFloat,
      })),
    }));
    const normal = await geometry();
    expect(normal.overflow).toBeLessThanOrEqual(2);
    expect(normal.figures.every(f => f.width > 0 && f.width <= normal.viewport)).toBe(true);
    if (normal.viewport >= 1024) {
      expect(normal.figures.map(f => f.placement)).toEqual(['right','none','left','right']);
    } else {
      expect(normal.figures.every(f => f.placement === 'none')).toBe(true);
    }
    // A genuinely narrow viewport in the same Chromium context, not a second
    // browser process. Verify the complete editorial layout does not overflow.
    if (testInfo.project.name === 'chromium-core') {
      await page.setViewportSize({width:320,height:740});
      const narrow = await geometry();
      expect(narrow.overflow).toBeLessThanOrEqual(2);
      expect(narrow.figures.every(f => f.width > 0 && f.width <= narrow.viewport && f.placement === 'none')).toBe(true);
      // Re-enter the route at the narrow viewport so the evidence is not a
      // transitional frame from the old desktop scroll position.
      await page.goto(`${BASE_URL}/essays/borodino-lermontov-istoriya-sozdaniya`, { waitUntil: 'domcontentloaded' });
      await waitForSettledRoute(page);
      await expectIntrinsicDocument(documentImage);
      await waitForPaintedImage(documentImage);
      await page.screenshot({path:path.join(ARTIFACT_DIR,`chromium-320-borodino-${theme}-document.png`), animations: 'disabled'});
    }
  });
}


// A shared Essay renderer change must survive the entire published corpus, not
// only the editorial pilot. Keep this bounded to one narrow Chromium context;
// the existing focused browser matrix still covers both themes and engines.
test('shared essay renderer: narrow-width corpus geometry', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium-core', 'bounded corpus sweep in Chromium');
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 320, height: 740 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const href of EXPECTED_PUBLISHED_ESSAY_HREFS) {
    await test.step(href, async () => {
      await page.goto(`${BASE_URL}${href}`, { waitUntil: 'domcontentloaded' });
      await waitForSettledRoute(page);
      await expect(page.locator('.essay-body')).toBeVisible();
      await expect(page.locator('.site-header')).toHaveCSS('backdrop-filter', 'none');
      await expect(page.locator('.dock-rail')).toHaveCSS('backdrop-filter', 'none');
      await expect(page.getByRole('navigation', { name: 'Хлебные крошки' })).toBeHidden();
      await expect(page.getByRole('link', { name: 'Все статьи', exact: true })).toBeVisible();
      const cover = page.locator('.essay-cover-frame');
      // Record the settled image or a genuine fallback, never a loading frame.
      await expect(cover).toHaveAttribute('data-cover-state', /^(loaded|fallback|failed)$/);
      const poemFrame = page.locator('.essay-body [data-essay-block="poem"]').first();
      if (await poemFrame.count()) await expect(poemFrame).toHaveCSS('padding-left', '20px');
      // Record another real rendering for every article, not only the pilot.
      await page.screenshot({path: path.join(ARTIFACT_DIR, `chromium-320-corpus-${href.split('/').pop()}.png`), animations: 'disabled'});
      await page.getByRole('heading', { level: 1 }).evaluate(node => node.scrollIntoView({block: 'center', behavior: 'instant'}));
      await expect(page.getByRole('heading', { level: 1 })).toBeInViewport();
      await page.screenshot({path: path.join(ARTIFACT_DIR, `chromium-320-corpus-${href.split('/').pop()}-title.png`), animations: 'disabled'});
      // Exercise every document in the published corpus, including the
      // Mayakovsky registration card, instead of assuming Borodino is unique.
      const documents = page.locator('.essay-body figure img.object-contain');
      for (let index = 0; index < await documents.count(); index++) {
        const documentImage = documents.nth(index);
        await expectIntrinsicDocument(documentImage);
        await page.screenshot({path: path.join(ARTIFACT_DIR, `chromium-320-corpus-${href.split('/').pop()}-document-${index + 1}.png`), animations: 'disabled'});
      }
      const geometry = await page.evaluate(() => {
        const viewport = document.documentElement.clientWidth;
        const overflow = Math.max(document.body.scrollWidth, document.documentElement.scrollWidth) - viewport;
        const captions = [...document.querySelectorAll('.essay-body figure')]
          .filter(figure => figure.querySelector('img'))
          .flatMap(figure => {
            const caption = figure.querySelector('figcaption');
            const text = caption?.firstElementChild;
            if (!caption || !text) return [];
            const link = caption.querySelector('a');
            const rect = text.getBoundingClientRect();
            return [{ widthRatio: rect.width / Math.max(1, caption.clientWidth), linkBelow: !link || link.getBoundingClientRect().top >= rect.bottom - 1 }];
          });
        return { overflow, captions };
      });
      expect.soft(geometry.overflow, `${href}: horizontal overflow`).toBeLessThanOrEqual(2);
      for (const [index, caption] of geometry.captions.entries()) {
        expect.soft(caption.widthRatio, `${href}: figure ${index + 1} caption width`).toBeGreaterThanOrEqual(0.9);
        expect.soft(caption.linkBelow, `${href}: figure ${index + 1} source placement`).toBe(true);
      }
    });
  }
});
