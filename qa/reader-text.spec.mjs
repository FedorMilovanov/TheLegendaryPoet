import { test, expect } from '@playwright/test';
import { registerMediaContract } from './media-contract.mjs';

registerMediaContract(test);

const BASE_URL = process.env.QA_BASE_URL || 'http://127.0.0.1:4173';
const POET_PATH = '/poets/sergei-yesenin';

function useChromiumCore(testInfo) {
  test.skip(testInfo.project.name !== 'chromium-core', 'reader text certification runs once in Chromium core');
}

test('poem text has an exact selectable canonical layer separate from animated visual text', async ({ page }, testInfo) => {
  useChromiumCore(testInfo);

  const response = await page.goto(`${BASE_URL}${POET_PATH}`, { waitUntil: 'networkidle' });
  expect(response?.status()).toBeLessThan(400);

  const poem = page.locator('[data-poem-text]').first();
  const canonical = poem.locator('[data-poem-canonical]');
  const visual = poem.locator('[data-poem-visual][aria-hidden="true"]');

  await expect(poem).toBeVisible({ timeout: 15_000 });
  await expect(canonical).toBeVisible();
  await expect(visual).toBeVisible();

  const snapshot = await canonical.evaluate((node) => ({
    text: node.textContent ?? '',
    userSelect: getComputedStyle(node).userSelect,
    whiteSpace: getComputedStyle(node).whiteSpace,
    ariaHidden: node.getAttribute('aria-hidden'),
  }));

  expect(snapshot.text.length).toBeGreaterThan(0);
  expect(snapshot.userSelect).not.toBe('none');
  expect(snapshot.whiteSpace).toContain('pre-wrap');
  expect(snapshot.ariaHidden).not.toBe('true');
  await expect(visual).toHaveAttribute('aria-hidden', 'true');

  const selected = await canonical.evaluate((node) => {
    const selection = window.getSelection();
    selection?.removeAllRanges();
    const range = document.createRange();
    range.selectNodeContents(node);
    selection?.addRange(range);
    return selection?.toString() ?? '';
  });

  expect(selected).toBe(snapshot.text);
  expect(selected).toContain('\n');
  // A range spanning the entire poem must not copy the second visual plane.
  const wholePoem = await poem.evaluate(node => {
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(node);
    selection.removeAllRanges();
    selection.addRange(range);
    return selection.toString();
  });
  // Selecting the complete grid may include one terminal block-boundary newline.
  // Allow exactly that separator; duplicate content or any other difference still fails.
  expect(wholePoem === snapshot.text || wholePoem === `${snapshot.text}\n`).toBe(true);
  expect(await visual.evaluate(node => getComputedStyle(node).userSelect)).toBe('none');
  await page.evaluate(() => window.getSelection()?.removeAllRanges());
  // The ink and the selectable text must coincide at rest, not just occupy
  // the same outer grid. Otherwise a visible word selects a different word.
  expect(await visual.textContent()).toBe(snapshot.text);
  await expect.poll(() => poem.evaluate(node => {
    const semantic = [...node.querySelectorAll('[data-poem-canonical-word]')];
    const ink = [...node.querySelectorAll('[data-poem-visual] > div > span')];
    if (!semantic.length || semantic.length !== ink.length) return Infinity;
    return Math.max(...semantic.map((word, index) => {
      const a = word.getBoundingClientRect(), b = ink[index].getBoundingClientRect();
      return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
    }));
  })).toBeLessThanOrEqual(1);
});

test('word dwell leaves every line readable and aligned with selection', async ({ page }, testInfo) => {
  useChromiumCore(testInfo);
  await page.goto(BASE_URL + '/poets/alexander-blok', { waitUntil: 'domcontentloaded' });
  const poem = page.locator('[data-poem-text]').filter({ has: page.locator('[data-reading-flow="poem-blok-1"]') });
  const words = poem.locator('[data-poem-canonical-word]');
  const ink = poem.locator('[data-poem-visual] > div > span');
  await expect(words.first()).toBeVisible();
  // The exhibit above the verse loads independently and moves the pointer's
  // target when its photos replace the loading message.
  await expect(page.locator('#memory-places article').first()).toBeAttached();
  await page.evaluate(() => document.fonts.ready);
  await expect(ink).toHaveCount(await words.count());
  await words.first().evaluate(word => word.scrollIntoView({ block: 'center', behavior: 'instant' }));
  const geometry = () => poem.evaluate(node => {
    const targets = [...node.querySelectorAll('[data-poem-canonical-word]')];
    return [...node.querySelectorAll('[data-poem-visual] > div > span')].every((word, i) => {
      const style = getComputedStyle(word);
      const a = word.getBoundingClientRect(), b = targets[i].getBoundingClientRect();
      return style.willChange === 'auto' && style.filter === 'none' && style.opacity === '1' &&
        Math.abs(a.x - b.x) <= 1 && Math.abs(a.y - b.y) <= 1 && Math.abs(a.width - b.width) <= 1;
    });
  });
  const colour = word => word.evaluate(n => getComputedStyle(n).color);
  await expect.poll(geometry).toBe(true);
  const rest = await colour(ink.nth(1));
  await words.nth(1).dispatchEvent('pointerover', { pointerType: 'touch' });
  await words.nth(1).dispatchEvent('pointerover', { pointerType: 'mouse', buttons: 1 });
  await words.first().hover();
  await expect(ink.first()).toHaveCSS('color', 'rgb(245, 230, 163)');
  expect(await geometry()).toBe(true);
  expect(await colour(ink.nth(1))).toBe(rest);
  await page.mouse.down();
  try {
    await expect(ink.first()).toHaveCSS('text-decoration-line', 'none');
    await expect(ink.first()).toHaveCSS('color', 'rgb(212, 175, 55)');
  } finally {
    await page.mouse.up();
  }
  expect(await geometry()).toBe(true);
});

test('kinetic headings expose one readable text layer without naming generic spans', async ({ page }, testInfo) => {
  useChromiumCore(testInfo);
  await page.goto(BASE_URL, { waitUntil: 'networkidle' });
  const roots = page.locator(':is(span, p, h1, h2, h3):has(> .kinetic-word)');
  await expect(roots).toHaveCount(2);
  const phrases = [
    { text: 'Эпохи', heading: 'Лица Эпохи' },
    { text: 'Трезвая Оценка', heading: 'Вера, Культура и Трезвая Оценка' },
  ];
  for (const [index, phrase] of phrases.entries()) {
    const root = roots.nth(index);
    expect(await root.getAttribute('aria-label')).toBeNull();
    await expect(root.locator(':scope > .sr-only')).toHaveText(phrase.text);
    const words = root.locator(':scope > .kinetic-word');
    expect(await words.count()).toBeGreaterThan(0);
    for (const word of await words.all()) await expect(word).toHaveAttribute('aria-hidden', 'true');
    const heading = page.getByRole('heading', { level: 2, name: phrase.heading, exact: true });
    await heading.scrollIntoViewIfNeeded();
    await expect(heading).toHaveAccessibleName(phrase.heading);
    // The visual layer must not become a second accessible copy or gain focus.
    await expect(root.locator('button, a, [tabindex]')).toHaveCount(0);
  }
});

// Text-only resize, not native zoom. Keep every destination and the search
// action available; root overflow alone misses clipped fixed-position chrome.
async function dockGeometry(page) {
  return page.locator('.mobile-dock').evaluate((dock) => {
    const rail = dock.querySelector('.dock-rail').getBoundingClientRect();
    const targets = [...dock.querySelectorAll('a, button')];
    const rects = targets.map((node) => node.getBoundingClientRect());
    const failures = [];
    for (const [i, node] of targets.entries()) {
      const rect = rects[i], name = node.getAttribute('aria-label');
      if (rect.width < 44 || rect.height < 44) failures.push(`${name}: small target`);
      if (rect.left < rail.left || rect.right > rail.right || rect.top < 0 || rect.bottom > innerHeight) failures.push(`${name}: outside rail/viewport`);
      const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      if (!hit || !node.contains(hit)) failures.push(`${name}: obscured target`);
      for (const other of rects.slice(i + 1)) {
        if (rect.left < other.right && rect.right > other.left && rect.top < other.bottom && rect.bottom > other.top) failures.push(`${name}: overlapping target`);
      }
      const label = node.querySelector('.dock-label');
      if (label) {
        const range = document.createRange(); range.selectNodeContents(label);
        for (const line of range.getClientRects()) {
          if (line.left < rect.left - 1 || line.right > rect.right + 1 || line.top < rect.top || line.bottom > rect.bottom) failures.push(`${name}: clipped text`);
        }
      }
    }
    const height = Math.max(rail.bottom, ...rects.map(r => r.bottom)) - Math.min(rail.top, ...rects.map(r => r.top));
    const published = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--tlp-mobile-dock-clearance'));
    if (!Number.isFinite(published) || published < height - 1 || published > height + 2) failures.push('stale dock clearance');
    return failures;
  });
}

for (const theme of ['dark', 'light']) for (const width of [320, 390]) {
  test.describe(`mobile dock text resize ${theme} ${width}`, () => {
    test.use({ viewport: { width, height: 844 }, colorScheme: theme, isMobile: true, hasTouch: true, contextOptions: { reducedMotion: 'reduce' } });
    test('all destinations survive 100→200→100% text with live clearance and keyboard search', async ({ page }, testInfo) => {
      useChromiumCore(testInfo);
      await page.addInitScript(t => localStorage.setItem('tlp-theme-mode', t), theme);
      await page.goto(BASE_URL, { waitUntil: 'networkidle' });
      const dock = page.getByRole('navigation', { name: 'Мобильная навигация' });
      await expect(dock).toBeVisible();
      for (const font of [16, 32, 16]) {
        await page.evaluate(f => { document.documentElement.style.fontSize = `${f}px`; }, font);
        await expect.poll(() => dockGeometry(page), { message: `${font}px root: complete reachable dock` }).toEqual([]);
        const sizes = await dock.locator('.dock-label').evaluateAll(nodes => nodes.map(n => parseFloat(getComputedStyle(n).fontSize)));
        expect(sizes).toHaveLength(4);
        for (const size of sizes) expect(size).toBeCloseTo(font * 0.6, 1);
      }
      // Exercise the compact layout, rather than returning to 100% for actions.
      await page.evaluate(() => { document.documentElement.style.fontSize = '32px'; });
      await expect.poll(() => dockGeometry(page)).toEqual([]);
      for (const [name, pathname] of [['Поэты','/poets'],['Рейтинг','/ratings'],['Статьи','/articles'],['Главная','/']]) {
        await dock.getByRole('link', { name, exact: true }).tap();
        await expect.poll(() => new URL(page.url()).pathname).toBe(pathname);
        await expect(dock.getByRole('link', { name, exact: true })).toHaveAttribute('aria-current', 'page');
      }
      await dock.getByRole('link', { name: 'Главная', exact: true }).focus();
      for (const name of ['Поэты', 'Открыть поиск и все разделы', 'Рейтинг', 'Статьи']) {
        await page.keyboard.press('Tab');
        await expect(dock.getByRole(name.startsWith('Открыть') ? 'button' : 'link', { name, exact: true })).toBeFocused();
      }
      const search = dock.getByRole('button', { name: 'Открыть поиск и все разделы' });
      await search.focus(); await page.keyboard.press('Enter');
      const dialog = page.getByRole('dialog', { name: 'Поиск по сайту' });
      await expect(dialog).toBeVisible();
      await expect(page.getByRole('combobox', { name: 'Поисковый запрос' })).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      await expect(search).toBeFocused();
      await expect.poll(() => dockGeometry(page)).toEqual([]);
    });
  });
}

// Verify the RVB (2023) source-critical copy-text, not the retired
// iLibrary reading (see W58 Lermontov editorial collation).
test('Lermontov Prophet keeps the verified colon in its selectable text', async ({ page }, testInfo) => {
  useChromiumCore(testInfo);
  await page.goto(`${BASE_URL}/poets/mikhail-lermontov`, { waitUntil: 'networkidle' });
  const canonical = page.locator('[data-poem-canonical]').filter({ hasText: 'С тех пор как вечный судия' });
  await expect(canonical).toBeVisible();
  const text = await canonical.textContent();
  const lines = text.split('\n').filter(Boolean);
  expect(lines).toHaveLength(28);
  expect(lines[5]).toBe('И правды чистыя ученья:');
  expect(lines[21]).toBe('Он горд был, не ужился с нами.');
  expect(lines[23]).toBe('Что бог гласит его устами?');
  expect(lines[25]).toBe('Как он угрюм и худ и бледен!');
  const selected = await canonical.evaluate((node) => {
    const selection = window.getSelection();
    selection.removeAllRanges();
    const range = document.createRange();
    range.selectNodeContents(node);
    selection.addRange(range);
    return selection.toString();
  });
  expect(selected).toBe(text);
});

// Measure the actual reading column, not only document overflow: two nested
// 32px paddings previously left just 156px for poetry on a 320px viewport.
test('shared poem cards retain usable mobile reading width', async ({ page }, testInfo) => {
  useChromiumCore(testInfo);
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    for (const poet of ['mikhail-lermontov', 'sergei-yesenin']) {
      await page.goto(`${BASE_URL}/poets/${poet}`, { waitUntil: 'networkidle' });
      const surfaces = page.locator('[data-poem-text]');
      await expect(surfaces.first()).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      // Late optional sections can move the poem while Motion settles.
      // Poll the complete geometry together, requiring three consecutive
      // frames to satisfy the same strict bounds. Do not validate a second,
      // unrelated snapshot after the clipping check has already succeeded.
      await expect(async () => {
        const frames = await page.evaluate(async () => {
          const samples = [];
          for (let frame = 0; frame < 3; frame++) {
            await new Promise(requestAnimationFrame);
            const columns = [...document.querySelectorAll('[data-poem-text]')].map((node) => {
              const canonical = node.querySelector('[data-poem-canonical]').getBoundingClientRect();
              const visual = node.querySelector('[data-poem-visual]').getBoundingClientRect();
              const words = [...node.querySelectorAll('[data-poem-visual] > div > span')];
              const semanticWords = [...node.querySelectorAll('[data-poem-canonical-word]')];
              const paired = semanticWords.length === words.length && words.length > 0;
              const wordDelta = paired ? Math.max(...semanticWords.map((word, i) => {
                const a = word.getBoundingClientRect(), b = words[i].getBoundingClientRect();
                return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
              })) : Number.POSITIVE_INFINITY;
              const visualBottom = words.length
                ? Math.max(...words.map((word) => word.getBoundingClientRect().bottom))
                : Number.POSITIVE_INFINITY;
              return {
                canonicalWidth: canonical.width,
                visualWidth: visual.width,
                delta: Math.abs(canonical.left - visual.left),
                wordDelta,
                textMatches: node.querySelector('[data-poem-canonical]').textContent === node.querySelector('[data-poem-visual]').textContent,
                clippedBottom: visualBottom - node.getBoundingClientRect().bottom,
              };
            });
            samples.push({ columns, overflow: document.documentElement.scrollWidth - innerWidth });
          }
          return samples;
        });
        for (const { columns, overflow } of frames) {
          expect(columns.length).toBeGreaterThan(0);
          for (const column of columns) {
            expect(column.canonicalWidth).toBeGreaterThanOrEqual(width - 104);
            expect(column.visualWidth).toBeGreaterThanOrEqual(width - 104);
            expect(column.delta).toBeLessThanOrEqual(1);
            expect(column.wordDelta).toBeLessThanOrEqual(1);
            expect(column.textMatches).toBe(true);
            expect(column.clippedBottom).toBeLessThanOrEqual(0);
          }
          expect(overflow).toBeLessThanOrEqual(1);
        }
      }).toPass({ timeout: 10_000 });
    }
  }
});
