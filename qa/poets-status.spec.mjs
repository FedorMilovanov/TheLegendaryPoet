import { test, expect } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { contrastRatio } from './contrast-helpers.mjs';

const BASE_URL = process.env.QA_BASE_URL || 'http://127.0.0.1:4173';

// Trace is worker-scoped; keep it at file scope rather than inside a nested describe.
test.use({ trace: 'retain-on-failure' });

// Clean component screenshots suppress fixed chrome and animated cursor:
 // a stitched mobile nav screenshot must not have its 3rd row occluded by
 // the live sticky header. Runtime dock/header behavior is tested separately.
const READING_INDEX_CAPTURE_STYLE = `
.site-header, .mobile-dock, .scroll-top-btn,
[data-custom-cursor-dot], [data-custom-cursor-ring], .cursor-trail { visibility: hidden !important; }
`;

async function assertReachableBeyondDock(entry) {
  // WebKit can keep a moving focused link "unstable" during native hash-layout
  // correction. Playwright's scrollIntoViewIfNeeded waits for stability before
  // even issuing the scroll; verify the reader-visible outcome instead.
  await entry.evaluate((node) => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
  const readGeometry = () => entry.evaluate((node) => {
    const link = node.getBoundingClientRect();
    const dock = document.querySelector('.mobile-dock');
    const box = dock?.getBoundingClientRect();
    const visible = Boolean(dock && box && getComputedStyle(dock).display !== 'none'
      && box.bottom > 0 && box.top < innerHeight);
    return {
      linkTop: link.top,
      linkBottom: link.bottom,
      dockTop: visible ? box.top : null,
      inViewport: link.top >= -1 && link.bottom <= innerHeight + 1,
      clear: !visible || link.bottom < box.top - 2 || link.top > box.bottom + 2,
    };
  });
  await expect.poll(async () => {
    const state = await readGeometry();
    return state.inViewport && state.clear;
  }, { message: 'Contents entry must be visible and unobscured by the mobile dock' }).toBe(true);
}

// The closed shortcut yields to the reading surface. Exercise that real state
// before returning to the biography, where its non-hero geometry is relevant.
async function preparePickerPhase(page, picker, phase) {
  const trigger = picker.locator('summary');
  if (phase === 'scrolled') {
    const firstPoem = page.locator('.luxury-card[id^="poem-"]').first();
    await expect(firstPoem).toBeAttached();
    await firstPoem.scrollIntoViewIfNeeded();
    await expect(picker).toHaveAttribute('data-reading-visible', 'true');
    await expect(trigger).toBeHidden();
    await page.locator('.poet-bio-intro').scrollIntoViewIfNeeded();
    await expect.poll(() => page.locator('.poet-hero-surface').evaluate(
      hero => hero.getBoundingClientRect().bottom,
    )).toBeLessThan(0);
    await expect(picker).toHaveAttribute('data-hero-visible', 'false');
  } else {
    await expect(picker).toHaveAttribute('data-hero-visible', 'true');
  }
  await expect(picker).toHaveAttribute('data-reading-visible', 'false');
  await expect(trigger).toBeVisible();
}

const BLOK_POEM_IDS = ['blok-1', 'blok-2', 'blok-3', 'blok-4', 'blok-5', 'blok-6', 'blok-7', 'blok-9', 'blok-10', 'blok-11', 'blok-8', 'blok-12', 'blok-13', 'blok-14', 'blok-15', 'blok-16', 'blok-17', 'blok-18', 'blok-19', 'blok-20', 'blok-21'];
const BLOK_LAST_ANCHOR = '#poem-' + BLOK_POEM_IDS.at(-1);

test.describe('poets result status accessibility', () => {
  test.afterEach(async ({ page }, testInfo) => {
    if (testInfo.status === testInfo.expectedStatus || page.isClosed()) return;
    const evidence = await page.evaluate(() => {
      const picker = document.querySelector('[data-poem-picker]');
      const read = node => {
        if (!node) return null;
        const r = node.getBoundingClientRect(), style = getComputedStyle(node);
        return { top: r.top, bottom: r.bottom, left: r.left, right: r.right,
          visibility: style.visibility, display: style.display, opacity: style.opacity };
      };
      const target = location.hash ? document.getElementById(location.hash.slice(1)) : null;
      const command = document.querySelector('[role="dialog"][aria-label="Поиск по сайту"]');
      const commandInput = command?.querySelector('[role="combobox"]');
      return { url: location.href, scrollY, width: innerWidth, height: innerHeight,
        active: document.activeElement?.outerHTML.slice(0, 240),
        command: { open: Boolean(command), overlayOpen: document.documentElement.classList.contains('overlay-open'),
          inputFocused: Boolean(commandInput && document.activeElement === commandInput),
          activeOption: commandInput?.getAttribute('aria-activedescendant'),
          events: window.__tlpQaCommandEvents ?? [] },
        picker: { open: picker?.open, hero: picker?.dataset.heroVisible,
          index: picker?.dataset.indexVisible, reading: picker?.dataset.readingVisible,
          trigger: read(picker?.querySelector('summary')), menu: read(picker?.querySelector('nav')) },
        target: read(target), dock: read(document.querySelector('.mobile-dock')),
        header: read(document.querySelector('.site-header')), scrollTop: read(document.querySelector('.scroll-top-btn')) };
    }).catch(error => ({ unavailable: String(error) }));
    const body = JSON.stringify({ test: testInfo.title, project: testInfo.project.name,
      retry: testInfo.retry, evidence }, null, 2);
    console.log('POET_PICKER_FAILURE_GEOMETRY', body);
    await testInfo.attach('picker-failure-geometry', { body, contentType: 'application/json' });
  });

  // The hero shortcut remains available through the biography, then yields to
  // the canonical inline index and poem text so it cannot cover verse lines.
  for (const [poetId, total] of [['alexander-pushkin', 10], ['alexander-blok', BLOK_POEM_IDS.length]]) {
    for (const width of [390, 1440]) {
      test('persistent poem picker ' + poetId + ' at ' + width + 'px', async ({ page }, testInfo) => {
        test.skip(width === 1440 && testInfo.project.name !== 'chromium-core', 'Desktop belongs to Chromium QA');
        await page.setViewportSize({ width, height: 900 });
        await page.goto(BASE_URL + '/poets/' + poetId, { waitUntil: 'domcontentloaded' });
        const picker = page.locator('[data-poem-picker]');
        const trigger = picker.locator('summary');
        await expect(trigger).toBeVisible();
        await expect(trigger).toContainText('Выбрать стих');
        const sheet = picker.locator('nav.poet-poem-picker-menu');
        await expect(sheet).toBeHidden();
        expect(await sheet.boundingBox()).toBeNull();
        const position = await trigger.boundingBox();
        expect(position, 'Hero shortcut must have visible geometry').not.toBeNull();
        expect(position.y).toBeGreaterThanOrEqual(0);
        expect(position.y + position.height).toBeLessThanOrEqual(901);
        if (width === 390) {
          await expect(picker).toHaveAttribute('data-hero-visible', 'true');
          const clearHero = await page.evaluate(() => {
            const title = document.querySelector('.poet-hero-surface h1')?.getBoundingClientRect();
            const button = document.querySelector('[data-poem-picker] summary')?.getBoundingClientRect();
            if (!title || !button) return false;
            return button.right <= title.left || button.left >= title.right
              || button.bottom <= title.top || button.top >= title.bottom;
          });
          expect(clearHero, 'Closed poem picker must not obscure the hero title').toBe(true);
        }

        await trigger.click();
        await expect(picker).toHaveAttribute('open', '');
        await expect(sheet).toBeVisible();
        const choices = picker.getByRole('navigation', { name: 'Быстрый выбор стихотворения' }).locator('a[href^="#poem-"]');
        await expect(choices).toHaveCount(total);
        if (testInfo.project.name === 'chromium-core') {
          mkdirSync('qa-artifacts', { recursive: true });
          await page.evaluate(() => document.fonts.ready);
          await page.screenshot({ path: 'qa-artifacts/poem-picker-' + poetId + '-' + width + '-dark.png' });
          await page.evaluate(() => document.documentElement.classList.add('theme-light'));
          await page.screenshot({ path: 'qa-artifacts/poem-picker-' + poetId + '-' + width + '-light.png' });
          await page.evaluate(() => document.documentElement.classList.remove('theme-light'));
        }
        const last = choices.last();
        const hash = await last.getAttribute('href');
        expect(hash).toMatch(/^#poem-/);
        await last.click();
        await expect(page).toHaveURL(new RegExp(hash + '$'));
        await expect(picker).not.toHaveAttribute('open', '');
        await expect(page.locator(hash)).toBeVisible();
        if (width === 390) await expect(picker).toHaveAttribute('data-hero-visible', 'false');
        await expect.poll(() => page.locator(hash).evaluate(node => {
          const { top } = node.getBoundingClientRect();
          return top >= 0 && top < 300;
        }), { message: 'Chosen poem must land in the actual reading viewport' }).toBe(true);
        await expect(picker).toHaveAttribute('data-reading-visible', 'true');
        await expect(trigger).toBeHidden();

        // The quick picker returns in the biography, where it no longer covers
        // the long poem reading surface.
        await page.locator('.poet-bio-intro').scrollIntoViewIfNeeded();
        await expect(picker).toHaveAttribute('data-reading-visible', 'false');
        await expect(trigger).toBeVisible();
        await trigger.click();
        await expect(picker).toHaveAttribute('open', '');
        await expect(picker.locator('a[href="' + hash + '"]')).toHaveAttribute('aria-current', 'location');
        await page.keyboard.press('Escape');
        await expect(picker).not.toHaveAttribute('open', '');
        await expect(sheet).toBeHidden();
        expect(await sheet.boundingBox()).toBeNull();
        await expect(trigger).toBeFocused();
      });
    }
  }

  test('closed floating picker yields to Memory Places prose on Lermontov and Yesenin', async ({ page }, testInfo) => {
    test.skip(!['chromium-core', 'iphone-safari', 'webkit-reader-desktop'].includes(testInfo.project.name),
      'Memory Places overlap is certified in Chromium, iPhone Safari, and desktop WebKit');
    const viewport = testInfo.project.name === 'iphone-safari'
      ? { width: 390, height: 844 }
      : { width: 1280, height: 720 };

    for (const poetId of ['mikhail-lermontov', 'sergei-yesenin']) {
      await page.setViewportSize(viewport);
      await page.goto(BASE_URL + '/poets/' + poetId + '/', { waitUntil: 'domcontentloaded' });
      const picker = page.locator('[data-poem-picker]');
      const trigger = picker.locator('summary');
      await expect(trigger).toBeVisible();

      const memoryPlaces = page.locator('#memory-places');
      await expect(memoryPlaces).toBeAttached({ timeout: 20000 });
      for (const selector of ['.memory-lead', '.memory-event-text']) {
        const prose = memoryPlaces.locator(selector).first();
        await expect(prose).toBeVisible({ timeout: 20000 });
        await prose.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
        await expect(picker).toHaveAttribute('data-reading-visible', 'true');
        await expect(trigger).toBeHidden();

        // Align the prose vertically with the fixed shortcut. The wide lead
        // must overlap in both axes; a narrow event column can be horizontally
        // disjoint at desktop widths. In either case the closed control must
        // yield to the real reading surface.
        await prose.evaluate(node => {
          const trigger = document.querySelector('[data-poem-picker] summary');
          if (!trigger) throw new Error('Poem picker summary is missing');
          const triggerRect = trigger.getBoundingClientRect();
          const proseRect = node.getBoundingClientRect();
          const delta = proseRect.top + proseRect.height / 2
            - (triggerRect.top + triggerRect.height / 2);
          const maxScroll = Math.max(0, document.documentElement.scrollHeight - innerHeight);
          const targetScroll = Math.min(maxScroll, Math.max(0, scrollY + delta));
          window.scrollTo({ top: targetScroll, behavior: 'instant' });
        });

        const geometry = await prose.evaluate(node => {
          const picker = document.querySelector('[data-poem-picker]');
          const trigger = picker?.querySelector('summary');
          const a = trigger?.getBoundingClientRect();
          const b = node.getBoundingClientRect();
          const pickerStyle = picker ? getComputedStyle(picker) : null;
          const triggerStyle = trigger ? getComputedStyle(trigger) : null;
          const hasGeometry = Boolean(a && a.width > 0 && a.height > 0 && b.width > 0 && b.height > 0);
          const horizontalOverlap = Boolean(hasGeometry && a.left < b.right && a.right > b.left);
          const verticalOverlap = Boolean(hasGeometry && a.top < b.bottom && a.bottom > b.top);
          const rectanglesIntersect = horizontalOverlap && verticalOverlap;
          return {
            pickerVisibility: pickerStyle?.visibility ?? 'missing',
            triggerVisibility: triggerStyle?.visibility ?? 'missing',
            hasGeometry,
            horizontalOverlap,
            verticalOverlap,
            rectanglesIntersect,
            textInViewport: b.width > 0 && b.height > 0 && b.bottom > 0 && b.top < innerHeight,
            triggerRect: a ? { top: a.top, bottom: a.bottom, left: a.left, right: a.right } : null,
            textRect: { top: b.top, bottom: b.bottom, left: b.left, right: b.right },
          };
        });
        await expect(picker).toHaveAttribute('data-reading-visible', 'true');
        expect(geometry.textInViewport, JSON.stringify(geometry)).toBe(true);
        expect(geometry.hasGeometry, JSON.stringify(geometry)).toBe(true);
        expect(geometry.verticalOverlap, JSON.stringify(geometry)).toBe(true);
        // A mandatory positive overlap witness for each author and browser:
        // never let a disjoint event column replace the wide lead proof.
        if (selector === '.memory-lead' || geometry.horizontalOverlap) {
          expect(geometry.rectanglesIntersect, JSON.stringify(geometry)).toBe(true);
        } else {
          expect(geometry.rectanglesIntersect, JSON.stringify(geometry)).toBe(false);
        }
        expect(geometry.pickerVisibility, JSON.stringify(geometry)).toBe('hidden');
        expect(geometry.triggerVisibility, JSON.stringify(geometry)).toBe('hidden');
        if (testInfo.project.name === 'webkit-reader-desktop') {
          await testInfo.attach(
            'memory-places-picker-' + poetId + '-' + selector.slice(1),
            { body: await page.screenshot({ fullPage: false }), contentType: 'image/png' },
          );
        }
      }

      // Leaving the exhibit restores the shortcut in biography.
      await page.locator('.poet-bio-intro').scrollIntoViewIfNeeded();
      await expect(picker).toHaveAttribute('data-reading-visible', 'false');
      await expect(trigger).toBeVisible();

      // A reader who deliberately opened the menu before scrolling keeps an
      // operable control; the closed-menu yield rule must not hide an open menu.
      await trigger.click();
      await expect(picker).toHaveAttribute('open', '');
      const lead = memoryPlaces.locator('.memory-lead').first();
      await lead.scrollIntoViewIfNeeded();
      await expect(picker).toHaveAttribute('data-reading-visible', 'true');
      await expect(picker).toHaveAttribute('open', '');
      await expect(trigger).toBeVisible();
      await expect(picker.locator('.poet-poem-picker-menu')).toBeVisible();
      await expect(picker.locator('.poet-poem-picker-menu a').first()).toBeVisible();
    }
  });

  // Each viewport is an independent cold document and receives the ordinary
  // per-test deadline. A slow first viewport must not consume the next one's
  // assertion budget. Keep the same assertions and desktop screenshot witness.
  for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
    test(`closed floating picker yields to the inline index and poem text, then returns in biography: ${viewport.width}px`, async ({ page }, testInfo) => {
      test.skip(!['chromium-core', 'iphone-safari', 'webkit-reader-desktop'].includes(testInfo.project.name),
        'Inline index and poem-text overlap is certified in Chromium, iPhone Safari, and desktop WebKit');
      test.skip(testInfo.project.name === 'iphone-safari' && viewport.width === 1440,
        'Desktop viewport is covered by Chromium and desktop WebKit');
      await page.setViewportSize(viewport);
      await page.goto(BASE_URL + '/poets/alexander-blok/', { waitUntil: 'domcontentloaded' });
      const index = page.locator('.poet-reading-index');
      const picker = page.locator('[data-poem-picker]');
      const trigger = picker.locator('summary');
      await expect(index.locator('a[href="#poem-blok-11"]')).toBeAttached();
      await expect(picker).toHaveAttribute('data-hero-visible', 'true');
      await expect(picker).toHaveAttribute('data-reading-visible', 'false');
      await expect(trigger).toBeVisible();

      const geometry = () => index.evaluate(node => {
        const rect = node.getBoundingClientRect();
        const shortcut = document.querySelector('[data-poem-picker]');
        return {
          top: rect.top, bottom: rect.bottom, width: rect.width,
          viewportHeight: innerHeight, scrollY,
          heroVisible: shortcut?.getAttribute('data-hero-visible'),
          indexVisible: shortcut?.getAttribute('data-index-visible'),
          readingVisible: shortcut?.getAttribute('data-reading-visible'),
          intersectsReadingViewport: rect.width > 0 && rect.bottom > 100 && rect.top < innerHeight - 100,
        };
      });
      try {
        await page.locator('.poet-bio-intro').scrollIntoViewIfNeeded();
        await expect(picker).toHaveAttribute('data-reading-visible', 'false');
        await expect(trigger).toBeVisible();

        const jump = page.getByRole('link', { name: /К оглавлению стихов/ });
        await expect(jump).toHaveAttribute('href', '#blok-contents');
        await jump.click();
        await expect(page).toHaveURL(/#blok-contents$/);
        await expect.poll(async () => (await geometry()).intersectsReadingViewport, {
          message: 'Inline index must actually intersect the reading viewport',
        }).toBe(true);
        await expect(picker).toHaveAttribute('data-index-visible', 'true');
        await expect(picker).toHaveAttribute('data-reading-visible', 'true');
        await expect(trigger).toBeHidden();
        if (testInfo.project.name === 'webkit-reader-desktop' && viewport.width === 1440) {
          await testInfo.attach('inline-index-picker-overlap-1440', {
            body: await page.screenshot({ fullPage: false }),
            contentType: 'image/png',
          });
        }

        await index.locator('a[href="#poem-blok-11"]').click();
        await expect(page).toHaveURL(/#poem-blok-11$/);
        await expect.poll(async () => (await geometry()).intersectsReadingViewport, {
          message: 'Inline index must leave the reading viewport after poem navigation',
        }).toBe(false);
        await expect(picker).toHaveAttribute('data-index-visible', 'false');
        await expect(picker).toHaveAttribute('data-reading-visible', 'true');
        await expect(trigger).toBeHidden();

        await page.locator('.poet-bio-intro').scrollIntoViewIfNeeded();
        await expect(picker).toHaveAttribute('data-reading-visible', 'false');
        await expect(trigger).toBeVisible();
        await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
        await expect.poll(() => picker.getAttribute('data-hero-visible')).toBe('true');
        await expect(trigger).toBeVisible();
      } catch (error) {
        const evidence = await geometry().catch(() => null);
        const path = testInfo.outputPath('inline-index-geometry-' + viewport.width + '.json');
        writeFileSync(path, JSON.stringify({ viewport, url: page.url(), evidence }, null, 2));
        await testInfo.attach('inline-index-geometry-' + viewport.width, {
          path, contentType: 'application/json',
        });
        throw error;
      }
    });
  }

  test('open or focused poem picker remains operable during reading-surface entry', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(BASE_URL + '/poets/alexander-blok/', { waitUntil: 'domcontentloaded' });
    const picker = page.locator('[data-poem-picker]');
    const trigger = picker.locator('summary');
    const sheet = picker.getByRole('navigation', { name: 'Быстрый выбор стихотворения' });
    const poem = page.locator('#poem-blok-11');
    const poemButton = poem.getByRole('button', { name: /из архива|в архив/ }).first();
    await expect(poem).toBeAttached();
    const enterReading = async () => {
      await poem.evaluate(node => node.scrollIntoView({ block: 'start', behavior: 'instant' }));
      await expect(picker).toHaveAttribute('data-reading-visible', 'true');
    };
    const leaveReading = async () => {
      await page.locator('.poet-bio-intro').scrollIntoViewIfNeeded();
      await expect(picker).toHaveAttribute('data-reading-visible', 'false');
      await expect(trigger).toBeVisible();
    };
    await leaveReading();
    await trigger.click();
    await expect(sheet).toBeVisible();
    await enterReading();
    await expect(picker).toHaveAttribute('open', '');
    await expect(sheet).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(picker).not.toHaveAttribute('open', '');
    await expect(sheet).toBeHidden();
    await expect(trigger).toBeFocused();
    await expect(trigger).toBeVisible();
    await poemButton.focus();
    await expect(poemButton).toBeFocused();
    await expect(trigger).toBeHidden();

    await leaveReading();
    await trigger.focus();
    await expect(trigger).toBeFocused();
    await enterReading();
    await expect(picker).not.toHaveAttribute('open', '');
    await expect(trigger).toBeFocused();
    await expect(trigger).toBeVisible();
    await poemButton.focus();
    await expect(poemButton).toBeFocused();
    await expect(trigger).toBeHidden();
  });

  test('same-author SPA search and native fragment history keep both poem indexes current', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium-core', 'Native selection is covered across browsers by the existing picker tests');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(BASE_URL + '/poets/alexander-blok#poem-blok-1', { waitUntil: 'domcontentloaded' });
    const index = page.locator('.poet-reading-index');
    const picker = page.locator('[data-poem-picker]');
    const current = async (hash) => {
      for (const nav of [index, picker]) {
        await expect(nav.locator('a[aria-current="location"]')).toHaveCount(1);
        await expect(nav.locator('a[aria-current="location"]')).toHaveAttribute('href', hash);
      }
    };
    await expect(index.locator('a[href="#poem-blok-11"]')).toBeAttached();
    await current('#poem-blok-1');
    await page.keyboard.press('Control+k');
    const input = page.getByRole('combobox', { name: 'Поисковый запрос' });
    await expect(input).toBeVisible();
    await input.fill('Опять над полем Куликовым');
    await page.getByRole('option').filter({ hasText: 'На поле Куликовом — V' }).click();
    await expect(page).toHaveURL(/#poem-blok-11$/);
    await current('#poem-blok-11');
    await page.goBack();
    await expect(page).toHaveURL(/#poem-blok-1$/);
    await current('#poem-blok-1');
    await page.goForward();
    await expect(page).toHaveURL(/#poem-blok-11$/);
    await current('#poem-blok-11');
    await expect(picker).toHaveAttribute('data-reading-visible', 'true');
    await expect(picker.locator('summary')).toBeHidden();
    await page.locator('.poet-bio-intro').scrollIntoViewIfNeeded();
    await expect(picker).toHaveAttribute('data-reading-visible', 'false');
    await expect(picker.locator('summary')).toBeVisible();
    await picker.locator('summary').click();
    await picker.locator('a[href="#poem-blok-1"]').click();
    await expect(page).toHaveURL(/#poem-blok-1$/);
    await current('#poem-blok-1');
    await expect(picker).not.toHaveAttribute('open', '');
  });

  test('short mobile poem picker stays clear of bottom dock and header', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === 'webkit-reader-desktop', 'Poet mobile picker belongs to core and mobile browsers');
    for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 667 }]) {
      await page.setViewportSize(viewport);
      await page.goto(BASE_URL + '/poets/alexander-pushkin/', { waitUntil: 'domcontentloaded' });
      const picker = page.locator('[data-poem-picker]');
      await expect(picker).toHaveAttribute('data-hero-visible', 'true');
      await picker.locator('summary').click();
      await expect(picker).toHaveAttribute('open', '');
      const nav = picker.getByRole('navigation', { name: 'Быстрый выбор стихотворения' });
      await expect(nav.locator('a[href^="#poem-"]')).toHaveCount(10);
      const geometry = await page.evaluate(() => {
        const menu = document.querySelector('[data-poem-picker] nav')?.getBoundingClientRect();
        const dock = document.querySelector('.mobile-dock')?.getBoundingClientRect();
        const header = document.querySelector('.site-header')?.getBoundingClientRect();
        return {
          menuTop: menu?.top ?? null,
          menuBottom: menu?.bottom ?? null,
          dockTop: dock?.top ?? null,
          headerBottom: header?.bottom ?? null,
          overflow: document.documentElement.scrollWidth > innerWidth + 1,
        };
      });
      expect(geometry.menuTop).not.toBeNull();
      expect(geometry.dockTop).not.toBeNull();
      expect(geometry.menuBottom, 'Open poem menu must not overlap mobile dock').toBeLessThanOrEqual(geometry.dockTop - 8);
      expect(geometry.menuTop, 'Open poem menu must remain below site header').toBeGreaterThanOrEqual(geometry.headerBottom);
      expect(geometry.overflow, 'No horizontal overflow on narrow phones').toBe(false);
      await nav.evaluate((node) => { node.scrollTop = node.scrollHeight; });
      const last = nav.locator('a[href^="#poem-"]').last();
      await expect.poll(() => last.evaluate((node) => {
        const item = node.getBoundingClientRect();
        const container = node.closest('nav')?.getBoundingClientRect();
        return Boolean(container && item.top >= container.top - 1 && item.bottom <= container.bottom + 1);
      }), { message: 'Last poem remains reachable within the scrolling menu' }).toBe(true);
    }
  });

  test('desktop floating picker yields to poem text while scroll-to-top remains available', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium-core', 'Desktop shared-controls geometry belongs to Chromium QA');
    for (const viewport of [{ width: 768, height: 720 }, { width: 1024, height: 768 }, { width: 1440, height: 900 }]) {
      await page.setViewportSize(viewport);
      await page.goto(BASE_URL + '/poets/alexander-pushkin/', { waitUntil: 'domcontentloaded' });
      const picker = page.locator('[data-poem-picker]');
      const trigger = picker.locator('summary');
      const scrollTop = page.locator('.scroll-top-btn');
      const lastPoem = page.locator('.luxury-card[id^="poem-"]').last();
      await expect(page.locator('.luxury-card[id^="poem-"]')).toHaveCount(10);
      // The biography is now the shared-controls surface, not the poem text.
      await page.locator('.poet-bio-intro').evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
      await expect(picker).toHaveAttribute('data-reading-visible', 'false');
      await expect(trigger).toBeVisible();
      await expect(scrollTop).toBeVisible();
      await expect.poll(() => page.evaluate(() => {
        const a = document.querySelector('[data-poem-picker] summary')?.getBoundingClientRect();
        const b = document.querySelector('.scroll-top-btn')?.getBoundingClientRect();
        return Boolean(a && b && a.top < b.bottom && a.bottom > b.top && b.left - a.right >= 8);
      }), { message: 'Both biography controls must remain reachable with an 8px gap' }).toBe(true);
      await trigger.click();
      await expect(picker).toHaveAttribute('open', '');
      await expect(picker.locator('nav')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(picker).not.toHaveAttribute('open', '');
      await expect(trigger).toBeFocused();
      // Move focus into the real reading target before scrolling; an intentionally
      // focused shortcut is required to remain visible by the accessibility test.
      await page.locator('.poet-contents-jump[href="#poem-contents"]').focus();
      await lastPoem.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
      await expect(picker).toHaveAttribute('data-reading-visible', 'true');
      await expect(trigger).toBeHidden();
      await expect(scrollTop).toBeVisible();
      await scrollTop.click();
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBeLessThan(10);
      await expect(picker).toHaveAttribute('data-reading-visible', 'false');
      try {
        await expect(trigger).toBeVisible();
      } catch (error) {
        const diagnostic = await page.evaluate(() => {
          const picker = document.querySelector('[data-poem-picker]');
          const trigger = picker?.querySelector('summary');
          const scrollTop = document.querySelector('.scroll-top-btn');
          const inspect = (node) => {
            if (!node) return null;
            const style = getComputedStyle(node);
            const rect = node.getBoundingClientRect();
            return {
              tag: node.tagName,
              className: typeof node.className === 'string' ? node.className : '',
              rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height, top: rect.top, bottom: rect.bottom },
              visibility: style.visibility,
              opacity: style.opacity,
              display: style.display,
              pointerEvents: style.pointerEvents,
              transform: style.transform,
              transitionProperty: style.transitionProperty,
              transitionDuration: style.transitionDuration,
              transitionDelay: style.transitionDelay,
              animations: node.getAnimations().map(animation => ({
                playState: animation.playState,
                currentTime: animation.currentTime,
                effect: animation.effect?.getTiming(),
              })),
            };
          };
          return {
            at: performance.now(),
            href: location.href,
            scrollY: window.scrollY,
            pickerAttributes: picker ? Object.fromEntries(Array.from(picker.attributes).map(attribute => [attribute.name, attribute.value])) : null,
            picker: inspect(picker),
            trigger: inspect(trigger),
            scrollTop: inspect(scrollTop),
            activeElement: document.activeElement instanceof HTMLElement ? {
              tag: document.activeElement.tagName,
              label: document.activeElement.getAttribute('aria-label'),
              className: typeof document.activeElement.className === 'string' ? document.activeElement.className : '',
            } : null,
            styleRules: Array.from(document.styleSheets).flatMap(sheet => {
              try { return Array.from(sheet.cssRules); } catch { return []; }
            }).filter(rule => rule.cssText?.includes('poet-poem-picker'))
              .map(rule => rule.cssText).slice(-12),
          };
        }).catch(captureError => ({ captureError: String(captureError) }));
        const body = JSON.stringify(diagnostic);
        console.error('POEM_PICKER_REVEAL_AFTER_SCROLL_TOP_FAILURE ' + body);
        await testInfo.attach('poem-picker-reveal-after-scroll-top-failure.json', {
          body: JSON.stringify(diagnostic, null, 2),
          contentType: 'application/json',
        });
        throw new Error(String(error) + '\nPOEM_PICKER_REVEAL_AFTER_SCROLL_TOP_FAILURE ' + body);
      }
    }
  });

  // Independent viewport journeys must not share a single 45s test budget.
  for (const viewport of [
    { width: 667, height: 375 },
    { width: 768, height: 360 },
    { width: 844, height: 390 },
    { width: 932, height: 430 },
  ]) {
    test(`landscape poem sheet clears header and reaches the last work: ${viewport.width}x${viewport.height}`, async ({ page }, testInfo) => {
      test.skip(!['chromium-core', 'iphone-safari'].includes(testInfo.project.name), 'Landscape regression belongs to Chrome and WebKit');
      await page.setViewportSize(viewport);
      await page.goto(BASE_URL + '/poets/alexander-blok/', { waitUntil: 'domcontentloaded' });
      const picker = page.locator('[data-poem-picker]');
      await expect(picker.locator('summary')).toBeVisible();
      await picker.locator('summary').click();
      await expect(picker).toHaveAttribute('open', '');
      const nav = picker.getByRole('navigation', { name: 'Быстрый выбор стихотворения' });
      const last = nav.locator('a[href^="#poem-"]').last();
      await expect(last).toHaveCount(1);
      const geometry = await page.evaluate(() => {
        const header = document.querySelector('.site-header')?.getBoundingClientRect();
        const menu = document.querySelector('.poet-poem-picker-menu')?.getBoundingClientRect();
        return {
          headerBottom: header?.bottom ?? null,
          menuTop: menu?.top ?? null,
          menuBottom: menu?.bottom ?? null,
          menuHeight: menu?.height ?? null,
          overflow: document.documentElement.scrollWidth > innerWidth + 1,
        };
      });
      expect(geometry.menuTop).not.toBeNull();
      expect(geometry.headerBottom).not.toBeNull();
      expect(geometry.menuTop).toBeGreaterThanOrEqual(geometry.headerBottom + 8);
      expect(geometry.menuBottom).toBeLessThanOrEqual(viewport.height);
      expect(geometry.menuHeight).toBeGreaterThanOrEqual(48);
      expect(geometry.overflow).toBe(false);
      await nav.evaluate((node) => { node.scrollTop = node.scrollHeight; });
      await expect.poll(() => last.evaluate((node) => {
        const item = node.getBoundingClientRect();
        const sheet = node.closest('nav')?.getBoundingClientRect();
        return Boolean(sheet && item.top >= sheet.top - 1 && item.bottom <= sheet.bottom + 1);
      }), { message: 'Last work remains reachable in landscape menu' }).toBe(true);
      const hash = await last.getAttribute('href');
      await last.click();
      await expect(page).toHaveURL(new RegExp(hash + '$'));
      await expect(picker).not.toHaveAttribute('open', '');
    });
  }

  // Each size and scroll state is its own fresh reader journey. The suite
  // must not carry a previous fragment scroll into the next viewport or spend
  // one test's timeout budget across eight independent interactions.
  for (const viewport of [
    { width: 320, height: 320 },
    { width: 568, height: 320 },
    { width: 667, height: 320 },
    { width: 390, height: 360 },
  ]) {
    for (const phase of ['hero', 'scrolled']) {
      test('short-height picker stays usable ' + viewport.width + 'x' + viewport.height + ': ' + phase, async ({ page }, testInfo) => {
        test.skip(!['chromium-core', 'iphone-safari'].includes(testInfo.project.name),
          'Short-viewport regression is owned by Chromium and iPhone Safari');
        await page.setViewportSize(viewport);
        await page.goto(BASE_URL + '/poets/alexander-blok/', { waitUntil: 'domcontentloaded' });
        const picker = page.locator('[data-poem-picker]');
        const trigger = picker.locator('summary');
        await preparePickerPhase(page, picker, phase);
        const closed = await page.evaluate(() => {
          const button = document.querySelector('[data-poem-picker] summary')?.getBoundingClientRect();
          const header = document.querySelector('.site-header')?.getBoundingClientRect();
          const title = document.querySelector('.poet-hero-surface h1')?.getBoundingClientRect();
          const heroOverlap = Boolean(button && title &&
            button.left < title.right && button.right > title.left &&
            button.top < title.bottom && button.bottom > title.top);
          return { belowHeader: Boolean(button && header && button.top >= header.bottom), heroOverlap };
        });
        expect(closed.belowHeader).toBe(true);
        expect(closed.heroOverlap).toBe(false);
        await trigger.click();
        const nav = picker.getByRole('navigation', { name: 'Быстрый выбор стихотворения' });
        await expect(nav).toBeVisible();
        const geometry = await page.evaluate(() => {
          const menu = document.querySelector('.poet-poem-picker-menu')?.getBoundingClientRect();
          const header = document.querySelector('.site-header')?.getBoundingClientRect();
          const dock = document.querySelector('.mobile-dock')?.getBoundingClientRect();
          return {
            height: menu?.height ?? 0,
            belowHeader: Boolean(menu && header && menu.top >= header.bottom),
            dockGap: menu && dock ? dock.top - menu.bottom : -1,
            overflow: document.documentElement.scrollWidth > innerWidth + 1,
          };
        });
        expect(geometry.height).toBeGreaterThanOrEqual(48);
        expect(geometry.belowHeader).toBe(true);
        expect(geometry.dockGap).toBeGreaterThanOrEqual(8);
        expect(geometry.overflow).toBe(false);
        const last = nav.locator('a[href^="#poem-"]').last();
        const hash = await last.getAttribute('href');
        await last.click();
        await expect.poll(() => page.evaluate(() => location.hash)).toBe(hash);
        await expect(picker).not.toHaveAttribute('open', '');
      });
    }
  }

  for (const phase of ['hero', 'scrolled']) {
    test('open poem picker survives low landscape rotation at 150% text: ' + phase, async ({ page }, testInfo) => {
      test.skip(!['chromium-core', 'iphone-safari'].includes(testInfo.project.name),
        'Landscape text resize belongs to Chromium and Safari');
      await page.setViewportSize({ width: 320, height: 568 });
      await page.goto(BASE_URL + '/poets/alexander-blok/', { waitUntil: 'domcontentloaded' });
      await page.evaluate(() => { document.documentElement.style.fontSize = '24px'; });
      const picker = page.locator('[data-poem-picker]');
      await preparePickerPhase(page, picker, phase);
      await picker.locator('summary').click();
      await expect(picker).toHaveAttribute('open', '');
      await page.setViewportSize({ width: 568, height: 320 });
      const nav = picker.getByRole('navigation', { name: 'Быстрый выбор стихотворения' });
      await expect(nav).toBeVisible();
      await expect.poll(() => page.evaluate(() => {
        const rect = (selector) => document.querySelector(selector)?.getBoundingClientRect();
        const menu = rect('.poet-poem-picker-menu');
        const header = rect('.site-header');
        const dock = rect('.mobile-dock');
        const summary = rect('[data-poem-picker] summary');
        return Boolean(menu && header && dock && summary &&
          menu.height >= 48 && menu.width >= 160 &&
          menu.top >= header.bottom + 8 && menu.bottom <= dock.top - 8 &&
          menu.right <= summary.left - 8 && summary.height >= 48 &&
          document.documentElement.scrollWidth <= innerWidth + 1 &&
          parseFloat(getComputedStyle(document.querySelector('[data-poem-picker] summary')).fontSize) >= 18);
      }), { message: 'Rotated and resized open picker must clear all fixed controls' }).toBe(true);
      await expect.poll(() => picker.locator('summary').evaluate(button => {
        const { x, y, width, height } = button.getBoundingClientRect();
        return button.contains(document.elementFromPoint(x + width / 2, y + height / 2));
      }), { message: 'The return-to-top arrow must not intercept the picker after rotation' }).toBe(true);
      const last = nav.locator('a[href^="#poem-"]').last();
      const hash = await last.getAttribute('href');
      await last.click();
      await expect.poll(() => page.evaluate(() => location.hash)).toBe(hash);
      await expect(picker).not.toHaveAttribute('open', '');
    });
  }

  // Reload between hero and deep-scroll variants: each represents a separate
  // reader journey, rather than interrupting a previous long hash scroll.
  for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 667 }]) {
    for (const scale of [1.5, 2]) {
      for (const phase of ['hero', 'scrolled']) {
        test('resized poem picker ' + viewport.width + 'px at ' + scale * 100 + '% text: ' + phase, async ({ page }, testInfo) => {
          test.skip(!['chromium-core', 'iphone-safari'].includes(testInfo.project.name),
            'Text-resize geometry belongs to Chromium and Safari');
          await page.setViewportSize(viewport);
          await page.goto(BASE_URL + '/poets/alexander-blok/', { waitUntil: 'domcontentloaded' });
          await page.evaluate((value) => {
            document.documentElement.style.fontSize = String(16 * value) + 'px';
            document.documentElement.classList.toggle('theme-light', value === 2);
          }, scale);
          const picker = page.locator('[data-poem-picker]');
          const trigger = picker.locator('summary');
          await preparePickerPhase(page, picker, phase);
          await trigger.click();
          const nav = picker.getByRole('navigation', { name: 'Быстрый выбор стихотворения' });
          await expect(nav).toBeVisible();
          const geometry = await page.evaluate(() => {
            const rect = (selector) => document.querySelector(selector)?.getBoundingClientRect();
            const menu = rect('.poet-poem-picker-menu');
            const header = rect('.site-header');
            const dock = rect('.mobile-dock');
            const summary = rect('[data-poem-picker] summary');
            return {
              menuHeight: menu?.height ?? 0,
              belowHeader: Boolean(menu && header && summary &&
                menu.top >= header.bottom - 1 && summary.top >= header.bottom - 1),
              dockGap: menu && dock ? dock.top - menu.bottom : -1,
              overflow: document.documentElement.scrollWidth > innerWidth + 1,
            };
          });
          expect(geometry.menuHeight, 'Resized menu must retain a usable scroll area').toBeGreaterThanOrEqual(48);
          expect(geometry.belowHeader, 'Resized picker must clear the fixed header').toBe(true);
          expect(geometry.dockGap, 'Resized menu must clear the measured mobile dock').toBeGreaterThanOrEqual(8);
          expect(geometry.overflow).toBe(false);
          const choices = nav.locator('a[href^="#poem-"]');
          await expect(choices).toHaveCount(BLOK_POEM_IDS.length);
          const last = choices.last();
          await expect(last).toHaveAttribute('href', BLOK_LAST_ANCHOR);
          await page.evaluate(() => document.fonts.ready);
          // Scroll the actual menu before testing the final entry. WebKit's
          // automatic click-scroll waits for stability before issuing a scroll.
          await last.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
          const readEntry = () => last.evaluate(node => {
            const link = node.getBoundingClientRect();
            const menu = node.closest('nav')?.getBoundingClientRect();
            const x = link.left + link.width / 2;
            const y = link.top + link.height / 2;
            const hit = document.elementFromPoint(x, y);
            return {
              link: { top: link.top, bottom: link.bottom, left: link.left, right: link.right },
              menu: menu ? { top: menu.top, bottom: menu.bottom, left: menu.left, right: menu.right } : null,
              viewport: { width: innerWidth, height: innerHeight },
              reachable: Boolean(menu && link.width > 0 && link.height > 0 &&
                y >= menu.top && y <= menu.bottom && x >= menu.left && x <= menu.right &&
                hit && node.contains(hit)),
            };
          });
          try {
            await expect.poll(async () => (await readEntry()).reachable, {
              message: 'Final canonical choice must be visible and hit-testable inside the resized menu',
            }).toBe(true);
            await last.click({ timeout: 10000 });
            await expect.poll(() => page.evaluate(() => window.location.hash)).toBe(BLOK_LAST_ANCHOR);
            await expect(picker).not.toHaveAttribute('open', '');
            await expect(page.locator(BLOK_LAST_ANCHOR)).toBeVisible();
          } catch (error) {
            const evidence = await readEntry().catch(() => null);
            const path = testInfo.outputPath('resized-picker-' + phase + '.json');
            writeFileSync(path, JSON.stringify({ phase, scale, viewport, url: page.url(), evidence }, null, 2));
            await testInfo.attach('resized-picker-' + phase, { path, contentType: 'application/json' });
            throw error;
          }
        });
      }
    }
  }

  test('result changes use one stable polite status without stealing search focus', async ({ page }) => {
    await page.goto(`${BASE_URL}/poets`, { waitUntil: 'domcontentloaded' });

    const search = page.getByRole('textbox', { name: 'Поиск поэтов' });
    const status = page.locator('#main-content').getByRole('status');

    await expect(search).toBeVisible();
    await expect(status).toHaveCount(1);
    await expect(status).toHaveAttribute('aria-live', 'polite');
    await expect(status).toHaveAttribute('aria-atomic', 'true');
    await expect(status).toContainText(/Найдено поэтов\s+\d+/);

    await search.focus();
    await search.fill('Есенин');
    await expect(status).toContainText(/Найдено поэтов\s+1\b/);
    await expect(search).toBeFocused();

    await search.fill('нет-такого-поэта-qa');
    await expect(status).toContainText(/Найдено поэтов\s+0\b/);
    await expect(page.getByText('Поэты не найдены')).toBeVisible();
    await expect(search).toBeFocused();

    await search.fill('');
    await expect(status).not.toContainText(/Найдено поэтов\s+0\b/);
    await expect(search).toBeFocused();
  });

  test('persistent rating pulse stops under reduced motion without hiding its state', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto(`${BASE_URL}/poets`, { waitUntil: 'domcontentloaded' });

    const pulse = page.locator('#main-content .animate-pulse').first();
    await expect(pulse).toBeVisible();
    await expect.poll(() => pulse.evaluate((node) => getComputedStyle(node).animationName)).not.toBe('none');

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect.poll(() => pulse.evaluate((node) => getComputedStyle(node).animationName)).toBe('none');
    await expect(pulse).toBeVisible();
    await expect(pulse.locator('xpath=..')).toContainText(/\d+(?:[.,]\d+)?/);
  });
  // Each independent viewport gets the existing 45-second test budget.
  // Preserve all corpus, focus, contrast and early/late screenshot assertions.
  for (const width of [390, 1440]) {
    test(`Blok contents preserve the complete corpus and five Kulikovo parts and responsive two-column navigation at ${width}px`, async ({ page }, testInfo) => {
      test.skip(width === 1440 && testInfo.project.name !== 'chromium-core', 'Desktop layout is covered by chromium-core');
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`${BASE_URL}/poets/alexander-blok`, { waitUntil: 'domcontentloaded' });

      const guide = page.getByRole('navigation', { name: 'Навигация по лирике' });
      const cards = page.locator('[id^="poem-blok-"]');
      await expect(cards).toHaveCount(BLOK_POEM_IDS.length);
      expect(await cards.evaluateAll(elements => elements.map(el => el.id))).toEqual(BLOK_POEM_IDS.map(id => 'poem-' + id));
      // Both layers must agree on word indices, including NBSP before the
      // dash in «Скифы»; otherwise hover/focus affects the wrong visual word.
      for (let i = 0; i < BLOK_POEM_IDS.length; i += 1) {
        const card = cards.nth(i);
        const canonicalWords = await card.locator('[data-poem-canonical-word]').count();
        expect(canonicalWords, `canonical words in Blok poem ${i + 1}`).toBeGreaterThan(0);
        await expect(card.locator('[data-poem-visual] > div > span')).toHaveCount(canonicalWords);
      }
      await expect(guide).toBeVisible();
      await expect(guide.getByRole('heading', { name: 'Навигация по лирике' })).toHaveCSS('color', 'rgb(234, 211, 148)');
      // Capture evidence before later assertions or the full browser matrix can
      // interrupt the run. The same four screenshots remain in the core QA.
      if (testInfo.project.name === 'chromium-core') {
        mkdirSync('qa-artifacts', { recursive: true });
        await page.evaluate(() => document.fonts.ready);
        await guide.screenshot({ path: `qa-artifacts/blok-reading-index-${width}-dark.png`, style: READING_INDEX_CAPTURE_STYLE });
        await page.evaluate(() => document.documentElement.classList.add('theme-light'));
        await guide.screenshot({ path: `qa-artifacts/blok-reading-index-${width}-light.png`, style: READING_INDEX_CAPTURE_STYLE });
        await page.evaluate(() => document.documentElement.classList.remove('theme-light'));
      }
      await expect(guide).toHaveAttribute('id', 'blok-contents');
      const earlyLink = page.getByRole('link', { name: 'К оглавлению стихов' });
      await expect(earlyLink).toHaveAttribute('href', '#blok-contents');
      await earlyLink.click();
      await expect(page).toHaveURL(/#blok-contents$/);

      const anchors = guide.locator('a[href^="#poem-blok-"]');
      await expect(anchors).toHaveCount(BLOK_POEM_IDS.length);
      expect(await anchors.evaluateAll(elements => elements.map(el => el.getAttribute('href')))).toEqual(BLOK_POEM_IDS.map(id => '#poem-' + id));
      await expect(guide).toHaveClass(/poet-reading-index/);
      await expect(guide.locator('ol > li')).toHaveCount(BLOK_POEM_IDS.length);
      await expect(guide.locator('[data-poem-cycle]')).toHaveCount(18);
      await expect(guide.locator('[data-poem-cycle]').first()).toHaveText('Пляски смерти · II');
      await expect(guide.locator('[data-poem-cycle]').first()).toHaveCSS('font-size', '12px');
      if (width === 390) await expect(guide.locator('[data-poem-cycle]').first()).toBeVisible();
      await expect(anchors.first()).toHaveCSS('display', 'grid');
      await expect(anchors.first()).not.toHaveClass(/theme-elevated-surface/);
      await expect(anchors.first()).toHaveCSS('border-color', 'rgba(212, 175, 55, 0.22)');
      await expect(anchors.last()).toHaveAttribute('href', BLOK_LAST_ANCHOR);
      await expect(cards.locator('a', { hasText: 'Источник текста' })).toHaveCount(BLOK_POEM_IDS.length);
      for (const [id, lines, url] of [['blok-12', 44, 'https://ilibrary.ru/text/5113/p.1/index.html'], ['blok-13', 24, 'https://djvu.online/jpg1/d/o/Z/doZyyXDXLRrt9/220.webp'], ['blok-14', 28, 'https://ilibrary.ru/text/1995/p.1/index.html'], ['blok-15', 16, 'https://www.culture.ru/poems/2875/staryi-god-unosit-sny'], ['blok-16', 32, 'https://rvb.ru/20vek/blok/pss20/vol2/text/0460.html'], ['blok-17', 46, 'https://rvb.ru/20vek/blok/pss20/vol2/text/0464.html'], ['blok-18', 27, 'https://rvb.ru/20vek/blok/pss20/vol2/text/0465.html'], ['blok-19', 46, 'https://rvb.ru/20vek/blok/pss20/vol2/text/0473.html'], ['blok-20', 15, 'https://rvb.ru/20vek/blok/pss20/vol2/text/0477.html'], ['blok-21', 28, 'https://rvb.ru/20vek/blok/pss20/vol2/text/0489.html']]) {
        const card = page.locator('#poem-' + id);
        const canonicalText = (await card.locator('[data-poem-canonical]').textContent()).split('\n').filter(line => line.trim());
        if (id === 'blok-19') {
          expect(canonicalText.filter(line => /^(Он|Она)$/.test(line.trim()))).toHaveLength(11);
          expect(canonicalText.filter(line => /^\(.*\)$/.test(line.trim()))).toHaveLength(2);
          expect(canonicalText.filter(line => !/^(Он|Она|\(.*\))$/.test(line.trim()))).toHaveLength(lines);
          await expect(card.locator('[data-poem-canonical]')).toContainText('ветер встречный!');
        } else expect(canonicalText).toHaveLength(lines);
        await expect(card.getByRole('link', {name: 'Источник текста'})).toHaveAttribute('href', url);
      }
      await expect(cards.locator('a[href^="/music/blok-"]')).toHaveCount(8);
      // Literary cycle I–V remains consecutive while only two parts have linked music.
      const kulikovoIds = ['blok-6', 'blok-7', 'blok-9', 'blok-10', 'blok-11'];
      for (const [offset, id] of kulikovoIds.entries()) {
        await expect(anchors.nth(5 + offset)).toHaveAttribute('href', `#poem-${id}`);
      }
      await expect(page.locator('#poem-blok-9')).toContainText('В ночь, когда Мамай залег с ордою');
      await expect(page.locator('#poem-blok-10')).toContainText('Опять с вековою тоскою');
      await expect(page.locator('#poem-blok-11')).toContainText('Вл. Соловьев');
      const finalCard = page.locator('#poem-blok-11');
      await expect(finalCard.getByRole('link', { name: 'К оглавлению', includeHidden: true })).toHaveAttribute('href', '#blok-contents');
      const epigraph = finalCard.locator('[data-poem-epigraph]');
      await expect(epigraph).toBeVisible();
      await expect(epigraph).toHaveAttribute('aria-label', 'Эпиграф к стихотворению');
      await expect(epigraph.locator('blockquote')).toHaveText('И мглою бед неотразимых Грядущий день заволокло.');
      await expect(epigraph.locator('figcaption')).toContainText('Вл. Соловьев');
      const canonical = finalCard.locator('[data-poem-canonical]');
      const canonicalText = await canonical.textContent();
      expect(canonicalText.split('\n').filter((line) => line.trim().length > 0)).toHaveLength(16);
      await expect(canonical).not.toContainText('Вл. Соловьев');
      await expect(canonical).not.toContainText('И мглою бед неотразимых');
      await expect(canonical).toContainText('Опять над полем Куликовым');
      expect(await epigraph.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
      if (testInfo.project.name === 'chromium-core') {
        mkdirSync('qa-artifacts', { recursive: true });
        await page.evaluate(() => document.fonts.ready);
        await epigraph.screenshot({
          path: `qa-artifacts/blok-epigraph-${width}-dark.png`,
          style: READING_INDEX_CAPTURE_STYLE,
        });
        await page.evaluate(() => document.documentElement.classList.add('theme-light'));
        await epigraph.screenshot({
          path: `qa-artifacts/blok-epigraph-${width}-light.png`,
          style: READING_INDEX_CAPTURE_STYLE,
        });
        await page.evaluate(() => document.documentElement.classList.remove('theme-light'));
      }
      await expect(page.locator('#poem-blok-11')).toContainText('Теперь твой час настал. — Молись!');

      const columnCount = await guide.locator('.grid').first().evaluate((element) =>
        getComputedStyle(element).gridTemplateColumns.trim().split(/\s+/u).filter(Boolean).length,
      );
      expect(columnCount).toBe(width < 640 ? 1 : 2);

      const box = await guide.boundingBox();
      expect(box).not.toBeNull();
      expect(box.width).toBeLessThanOrEqual(width);
      const overflow = await guide.evaluate((node) => node.scrollWidth - node.clientWidth);
      expect(overflow).toBeLessThanOrEqual(1);
      await anchors.last().focus();
      await expect(anchors.last()).toBeFocused();
      if (width < 768) await assertReachableBeyondDock(anchors.last());

      if (testInfo.project.name === 'chromium-core') {
        mkdirSync('qa-artifacts', { recursive: true });
        await guide.screenshot({ path: `qa-artifacts/blok-reading-index-${width}-dark.png`, style: READING_INDEX_CAPTURE_STYLE });
        await page.evaluate(() => document.documentElement.classList.add('theme-light'));
        await expect(guide.getByRole('heading', { name: 'Навигация по лирике' })).toHaveCSS('color', 'rgb(119, 86, 23)');
        await expect(anchors.first()).toHaveCSS('border-color', width < 640
          ? 'rgba(119, 86, 23, 0.22)'
          : 'rgba(119, 86, 23, 0.3)');
        const firstCard = cards.first();
        const analysisSurface = firstCard.getByText('Литературный анализ').locator('xpath=..');
        await expect(analysisSurface).toHaveCSS('background-color', 'rgb(244, 236, 219)');
        const archiveButton = firstCard.getByRole('button', { name: /Добавить .* в архив/ });
        await expect(archiveButton).toHaveCSS('background-color', 'rgb(244, 236, 219)');
        await guide.screenshot({ path: `qa-artifacts/blok-reading-index-${width}-light.png`, style: READING_INDEX_CAPTURE_STYLE });
        await page.evaluate(() => document.documentElement.classList.remove('theme-light'));
      }
    });
  }


  test('failed full-corpus request openly labels the legacy fallback', async ({ page }) => {
    await page.route('**/data/poets/alexander-pushkin.json*', (route) => route.abort('failed'));
    await page.goto(`${BASE_URL}/poets/alexander-pushkin`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('status').filter({ hasText: 'Не удалось загрузить полный корпус стихов' })).toBeVisible();
    const nav = page.getByRole('navigation', { name: 'Навигация по лирике' });
    await expect(nav.locator('ol > li > a[href^="#poem-"]')).toHaveCount(3);
    await expect(page.locator('div[id^="poem-pushkin-"]')).toHaveCount(3);
    await expect(page.getByText('Показана резервная подборка.')).toBeVisible();
  });

  const expandedPoets = [
      ['alexander-pushkin', 10],
      ['mikhail-lermontov', 17],
      ['sergei-yesenin', 19],
      ['fyodor-tyutchev', 11],
    ];
  // Keep every author, viewport, and editorial assertion, but give each
  // independent visit its own 45-second Playwright budget. In particular,
  // WebKit must not spend the Pushkin/Lermontov/Yesenin budget before Tyutchev.
  for (const [poetId, expectedCount] of expandedPoets) {
    for (const width of [390, 1440]) {
      test(`Expanded classics preserve full canonical contents: ${poetId} at ${width}px`, async ({ page }, testInfo) => {
        test.skip(width === 1440 && testInfo.project.name !== 'chromium-core', 'Desktop layout is covered by chromium-core');
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${BASE_URL}/poets/${poetId}`, { waitUntil: 'domcontentloaded' });
        const nav = page.getByRole('navigation', { name: 'Навигация по лирике' });
        const entries = nav.locator('ol > li > a[href^="#poem-"]');
        const cards = page.locator('div[id^="poem-"]');
        await expect(nav).toBeVisible();
        await expect(nav).toHaveClass(/poet-reading-index/);
        // The small runtime fallback holds only legacy works. Require the
        // full route-specific JSON to hydrate before testing navigation.
        await expect(cards).toHaveCount(expectedCount);
        await expect(entries).toHaveCount(expectedCount);
        if (poetId === 'mikhail-lermontov') {
          const musicLink = page.locator('#poem-lermontov-10 a[href="/music/lermontov-kogda-volnuetsya-zhelteyushchaya-niva/"]');
          await expect(musicLink).toHaveCount(1);
          await expect(musicLink).toBeVisible();
          await expect(musicLink).toContainText('Когда волнуется желтеющая нива');
        }
        if (poetId === 'alexander-pushkin') {
          // The three legacy fallback poems must now carry an academic text witness and editorial history.
          await expect(page.locator('[data-poem-textual-note]')).toHaveCount(10);
          for (const poemId of ['pushkin-1', 'pushkin-2', 'pushkin-3']) {
            await expect(page.locator('#poem-' + poemId + ' [data-poem-textual-note]')).toBeVisible();
            await expect(page.locator('#poem-' + poemId + ' [data-poem-textual-note] a'))
              .toHaveAttribute('href', 'https://feb-web.ru/feb/pushkin/texts/push17/vol03/y32-b23-.htm?cmd=p');
          }
          // Independently count the canonical verse lines, not just numbers stated in prose notes.
          for (const [poemId, expectedLines] of [['pushkin-1', 30], ['pushkin-2', 8], ['pushkin-3', 21]]) {
            const canonicalText = page.locator('#poem-' + poemId + ' [data-poem-canonical]');
            await expect.poll(() => canonicalText.evaluate((node) => (node.textContent || '')
              .split('\n').filter((line) => line.trim()).length)).toBe(expectedLines);
            await expect(canonicalText).not.toContainText('<...>');
          }
          await expect(page.locator('#poem-pushkin-1 [data-poem-canonical]')).toContainText('Глаголом жги сердца людей');
          await expect(page.locator('#poem-pushkin-2 [data-poem-canonical]')).toContainText('То робостью, то ревностью томим');
          await expect(page.locator('#poem-pushkin-3 [data-poem-canonical]')).toContainText('Exegi monumentum.');
          await expect(page.locator('#poem-pushkin-3 [data-poem-canonical]')).toContainText('Александрийского столпа.');
          await expect(page.locator('#poem-pushkin-3 [data-poem-canonical]')).not.toContainText('Наполеонова столпа');
          await expect(page.locator('#poem-pushkin-1 [data-poem-textual-note]')).toContainText('30/30');
          await expect(page.locator('#poem-pushkin-1 [data-poem-year-note]')).toContainText('1827');
          await expect(page.locator('#poem-pushkin-2 [data-poem-textual-note]')).toContainText('8/8');
          await expect(page.locator('#poem-pushkin-2 [data-poem-textual-note]')).toContainText('1832');
          await expect(page.locator('#poem-pushkin-3 [data-poem-textual-note]')).toContainText('20/20');
          await expect(page.locator('#poem-pushkin-3 [data-poem-textual-note]')).toContainText('Наполеонова столпа');
          await expect(page.locator('#poem-pushkin-3 [data-poem-year-note]')).toContainText('1841');
          await expect(page.locator('#poem-pushkin-4 [data-poem-textual-note]')).toContainText('VERIFIED');
          await expect(page.locator('#poem-pushkin-4 [data-poem-textual-note]')).toContainText('30/30');
          await expect(page.locator('#poem-pushkin-4 [data-poem-textual-note]')).toContainText('PA9–PA10');
          await expect(page.locator('#poem-pushkin-4 [data-poem-textual-note]')).toContainText('Звѣздою Сѣверной');
          await expect(page.locator('#poem-pushkin-4 [data-poem-textual-note] a')).toHaveAttribute('href', 'https://books.google.ru/books?id=t_XmCicRuMYC&pg=PA9');
          await expect(page.locator('#poem-pushkin-9 [data-poem-textual-note]')).toContainText('VERIFIED');
          await expect(page.locator('#poem-pushkin-9 [data-poem-textual-note]')).toContainText('8/8');
          await expect(page.locator('#poem-pushkin-9 [data-poem-textual-note]')).toContainText('PA37');
          await expect(page.locator('#poem-pushkin-9 [data-poem-textual-note]')).toContainText('Стихи въ Альбомъ');
          await expect(page.locator('#poem-pushkin-9 [data-poem-textual-note] a')).toHaveAttribute('href', 'https://books.google.ru/books?id=8aFoAAAAcAAJ&pg=PA37');
          if (width !== 390) await assertPushkinNoteDisclosures(page, width);
          await expect(page.locator('#poem-pushkin-10 [data-poem-textual-note]')).toContainText('VERIFIED');
          await expect(page.locator('#poem-pushkin-10 [data-poem-textual-note]')).toContainText('16/16');
          await expect(page.locator('#poem-pushkin-10 [data-poem-textual-note]')).toContainText('DJVU-страница 28');
          await expect(page.locator('#poem-pushkin-10 [data-poem-textual-note]')).toContainText('ВЪ СИБИРЬ');
          await expect(page.locator('#poem-pushkin-10 [data-poem-textual-note] a')).toHaveAttribute('href', "https://commons.wikimedia.org/wiki/File:%D0%9F%D0%BE%D0%BB%D1%8F%D1%80%D0%BD%D0%B0%D1%8F_%D0%B7%D0%B2%D0%B5%D0%B7%D0%B4%D0%B0_%D0%BD%D0%B0_1856_%D0%9A%D0%BD%D0%B8%D0%B6%D0%BA%D0%B0_2_1856.djvu");
          await expect(page.locator('#poem-pushkin-5 [data-poem-textual-note]')).toContainText('VERIFIED');
          await expect(page.locator('#poem-pushkin-5 [data-poem-textual-note]')).toContainText('36/36');
          await expect(page.locator('#poem-pushkin-5 [data-poem-textual-note]')).toContainText('PDF-страницы 426–428');
          await expect(page.locator('#poem-pushkin-5 [data-poem-textual-note]')).toContainText('день зноя');
          await expect(page.locator('#poem-pushkin-5 [data-poem-textual-note] a')).toHaveAttribute('href', "https://www.shamardanov.ru/severnye-czvety-za-1825-1831-gg-skachat-pdf.html");
          await expect(page.locator('#poem-pushkin-8 [data-poem-textual-note]')).toContainText('VERIFIED');
          await expect(page.locator('#poem-pushkin-8 [data-poem-textual-note]')).toContainText('32/32');
          await expect(page.locator('#poem-pushkin-8 [data-poem-textual-note]')).toContainText('PDF-страницы 313–314');
          await expect(page.locator('#poem-pushkin-8 [data-poem-textual-note]')).toContainText('запоздалой');
          await expect(page.locator('#poem-pushkin-8 [data-poem-textual-note] a')).toHaveAttribute('href', "https://www.shamardanov.ru/severnye-czvety-za-1825-1831-gg-skachat-pdf.html");
          await expect(page.locator('#poem-pushkin-6 [data-poem-textual-note]')).toContainText('VERIFIED');
          await expect(page.locator('#poem-pushkin-6 [data-poem-textual-note]')).toContainText('24/24');
          await expect(page.locator('#poem-pushkin-6 [data-poem-textual-note]')).toContainText('PDF-страницы 368–369');
          await expect(page.locator('#poem-pushkin-6 [data-poem-textual-note]')).toContainText('Душе настало пробужденье');
          await expect(page.locator('#poem-pushkin-6 [data-poem-textual-note] a')).toHaveAttribute('href', "https://commons.wikimedia.org/wiki/File:%D0%A1%D0%B5%D0%B2%D0%B5%D1%80%D0%BD%D1%8B%D0%B5_%D1%86%D0%B2%D0%B5%D1%82%D1%8B_%D0%BD%D0%B0_1827_%D0%B3%D0%BE%D0%B4_1827.pdf");
          const morning = page.locator('#poem-pushkin-4');
          await expect(morning.getByText('Литературный анализ')).toBeVisible();
          await expect(morning.getByText('Духовный подтекст')).toHaveCount(0);
          const analysisGrid = morning.locator('[data-poem-analysis-grid]');
          const actualColumns = await analysisGrid.evaluate((element) => getComputedStyle(element).gridTemplateColumns.trim().split(/\s+/u).filter(Boolean).length);
          expect(actualColumns, 'single analysis panel must fill the poem card').toBe(1);
        }
        if (poetId === 'mikhail-lermontov') {
          await expect(page.locator('[data-poem-textual-note]')).toHaveCount(17);
          for (const [offset, [count, source, witness]] of [[42,"https://rvb.ru/19vek/lermontov/ss4/vol1/poems/380.html","https://feb-web.ru/feb/lermont/texts/lerm06/vol02/le2-1362.htm?cmd=p"],[16,"https://rvb.ru/19vek/lermontov/ss4/vol1/poems/400.html","https://feb-web.ru/feb/lermont/texts/lerm06/vol02/le2-185-.htm?cmd=p"],[8,"https://rvb.ru/19vek/lermontov/ss4/vol1/poems/244-260.html","https://djvu.online/file/3wV8JAwd38jdw"],[8,"https://rvb.ru/19vek/lermontov/ss4/vol1/poems/244-260.html","https://djvu.online/file/3wV8JAwd38jdw"],[16,"https://rvb.ru/19vek/lermontov/ss4/vol1/poems/244-260.html","https://djvu.online/file/3wV8JAwd38jdw"],[12,"https://rvb.ru/19vek/lermontov/ss4/vol1/poems/244-260.html","https://djvu.online/file/3wV8JAwd38jdw"]].entries()) {
            const card = page.locator('#poem-lermontov-' + (12 + offset));
            await expect(card).toHaveCount(1);
            expect((await card.locator('[data-poem-canonical]').textContent()).split('\n').filter(line => line.trim())).toHaveLength(count);
            await expect(card.getByRole('link', {name:'Источник текста'})).toHaveAttribute('href', source);
            await expect(card.locator('[data-poem-textual-note] a')).toHaveAttribute('href', witness);
          }
          for (const [number, count, critical] of [
            [1, 12, 'Теснится ль в сердце грусть:'],
            [2, 28, 'И правды чистыя ученья:'],
            [3, 12, 'И мачта гнется и скрыпит...'],
            [4, 20, 'Ночь тиха. Пустыня внемлет Богу,'],
          ]) {
            const id = 'lermontov-' + number;
            const canonicalText = page.locator('#poem-' + id + ' [data-poem-canonical]');
            await expect.poll(() => canonicalText.evaluate((node) =>
              (node.textContent || '').split('\n').filter((line) => line.trim()).length
            )).toBe(count);
            await expect(canonicalText).toContainText(critical);
            await expect(canonicalText).not.toContainText('<...>');
            const note = page.locator('#poem-' + id + ' [data-poem-textual-note]');
            await expect(note).toContainText(count + '/' + count);
            await expect(page.locator('#poem-' + id + ' [data-poem-year-note]')).toBeVisible();
            await expect(page.locator('#poem-' + id + ' a[href^="https://rvb.ru/19vek/lermontov/ss4/vol1/poems/"]')).toHaveCount(1);
            await expect(note.locator('a[href^="https://rvb.ru/19vek/lermontov/ss4/vol1/notes/"]')).toHaveCount(1);
            if (width !== 390) await assertLermontovNoteDisclosure(note);
          }
          await expect(page.locator('#poem-lermontov-2 [data-poem-textual-note]')).toContainText('чистой правды');
          await expect(page.locator('#poem-lermontov-3 [data-poem-textual-note]')).toContainText('17 лет');
          await expect(page.locator('#poem-lermontov-4 [data-poem-canonical]')).toContainText('в сияньи голубом');
          await expect(page.locator('#poem-lermontov-5 [data-poem-textual-note]')).toContainText('98/98');
          await expect(page.locator('#poem-lermontov-5 [data-poem-textual-note]')).toContainText('бусурманы');
          await expect(page.locator('#poem-lermontov-5 [data-poem-textual-note]')).toContainText('две разные строки одного стихотворения');
          await expect(page.locator('#poem-lermontov-5 [data-poem-textual-note] a')).toHaveAttribute('href', 'https://commons.wikimedia.org/wiki/File:%D0%A1%D0%BE%D0%B2%D1%80%D0%B5%D0%BC%D0%B5%D0%BD%D0%BD%D0%B8%D0%BA_1837_06.pdf');
          await expect(page.locator('#poem-lermontov-11 [data-poem-textual-note]')).toContainText('72/72');
          await expect(page.locator('#poem-lermontov-11 [data-poem-textual-note]')).toContainText('так долго гнали');
          await expect(page.locator('#poem-lermontov-11 [data-poem-textual-note]')).toContainText('Земли чужой закон и нравы');
          await expect(page.locator('#poem-lermontov-11 [data-poem-textual-note]')).toContainText('56 и добавленные 16');
          await expect(page.locator('#poem-lermontov-11 [data-poem-textual-note] a')).toHaveAttribute('href', 'https://commons.wikimedia.org/wiki/File:%D0%9B%D0%B5%D1%80%D0%BC%D0%BE%D0%BD%D1%82%D0%BE%D0%B2_%D0%9C._%D0%AE._%D0%A1%D0%BE%D1%87%D0%B8%D0%BD%D0%B5%D0%BD%D0%B8%D1%8F_(%D0%9F%D0%BE%D0%B4_%D1%80%D0%B5%D0%B4._%D0%9F._%D0%90._%D0%92%D0%B8%D1%81%D0%BA%D0%BE%D0%B2%D0%B0%D1%82%D0%BE%D0%B2%D0%B0_1889-1991)._%D0%A2%D0%BE%D0%BC_1.pdf');
          await expect(page.locator('#poem-lermontov-6 [data-poem-textual-note]')).toContainText('26/26');
          await expect(page.locator('#poem-lermontov-6 [data-poem-textual-note] a')).toHaveAttribute('href', 'https://djvu.online/jpg1/X/C/3/XC3Xv3h3tt4Ak/070.webp');
          await expect(page.locator('#poem-lermontov-7 [data-poem-textual-note]')).toContainText('44/44');
          await expect(page.locator('#poem-lermontov-7 [data-poem-textual-note]')).toContainText('угловых скобок');
          await expect(page.locator('#poem-lermontov-7 [data-poem-textual-note] a')).toHaveAttribute('href', 'https://djvu.online/jpg1/X/C/3/XC3Xv3h3tt4Ak/033.webp');
          await expect(page.locator('#poem-lermontov-8 [data-poem-textual-note]')).toContainText('12/12');
          await expect(page.locator('#poem-lermontov-8 [data-poem-textual-note] a')).toHaveAttribute('href', 'https://djvu.online/jpg1/X/C/3/XC3Xv3h3tt4Ak/060.webp');
          await expect(page.locator('#poem-lermontov-9 [data-poem-textual-note]')).toContainText('8/8');
          await expect(page.locator('#poem-lermontov-9 [data-poem-textual-note] a')).toHaveAttribute('href', 'https://djvu.online/jpg1/X/C/3/XC3Xv3h3tt4Ak/077.webp');
          await expect(page.locator('#poem-lermontov-10 [data-poem-textual-note]')).toContainText('16/16');
          await expect(page.locator('#poem-lermontov-10 [data-poem-textual-note]')).toContainText('«бога»');
          await expect(page.locator('#poem-lermontov-10 [data-poem-textual-note] a')).toHaveAttribute('href', 'https://djvu.online/jpg1/X/C/3/XC3Xv3h3tt4Ak/021.webp');
        }
        if (poetId === 'mikhail-lermontov' && width >= 640) {
          const panels = page.locator('#poem-lermontov-5 [data-poem-analysis-grid]');
          const actualColumns = await panels.evaluate((element) => getComputedStyle(element).gridTemplateColumns.trim().split(/\s+/u).filter(Boolean).length);
          expect(actualColumns, 'genuine biblical commentary still uses two panels').toBe(2);
        }
        if (poetId === 'alexander-pushkin') {
          await expect(page.locator('#poem-pushkin-7 [data-poem-year-note]')).toContainText('традиционная датировка');
          await expect(entries.filter({ hasText: 'К Чаадаеву' }).locator('[data-poem-year-note]')).toContainText('обсуждается 1820');
          await expect(page.locator('#poem-pushkin-7 [data-poem-textual-note]')).toContainText('VERIFIED');
          await expect(page.locator('#poem-pushkin-7 [data-poem-textual-note]')).toContainText('21/21');
          await expect(page.locator('#poem-pushkin-7 [data-poem-textual-note]')).toContainText('гордой');
          await expect(page.locator('#poem-pushkin-7 [data-poem-textual-note]')).toContainText('Напишет');
          await expect(page.locator('#poem-pushkin-7 [data-poem-textual-note]')).toContainText('PDF-страница 44');
          await expect(page.locator('#poem-pushkin-7 [data-poem-textual-note] a')).toHaveAttribute('href', 'https://commons.wikimedia.org/wiki/File:%D0%A1%D0%BE%D1%87%D0%B8%D0%BD%D0%B5%D0%BD%D0%B8%D1%8F_%D0%9F%D1%83%D1%88%D0%BA%D0%B8%D0%BD%D0%B0_%D0%A2%D0%BE%D0%BC_2_1818-1820_1905.pdf');
        }
        if (poetId === 'sergei-yesenin') {
          for (const [offset, [count, source, witness]] of [[8,"https://rvb.ru/20vek/esenin/pss7/vol1/poems/158.html","https://djvu.online/file/vz2dupX7YPiEG"],[28,"https://rvb.ru/20vek/esenin/pss7/vol1/poems/156.html","https://djvu.online/file/vz2dupX7YPiEG"],[28,"https://rvb.ru/20vek/esenin/pss7/vol1/poems/157.html","https://djvu.online/file/vz2dupX7YPiEG"],[16,"https://rvb.ru/20vek/esenin/pss7/vol1/poems/072.html","https://djvu.online/file/vz2dupX7YPiEG"],[20,"https://rvb.ru/20vek/esenin/pss7/vol1/poems/165.html","https://djvu.online/file/vz2dupX7YPiEG"],[16,"https://rvb.ru/20vek/esenin/pss7/vol4/poems/253.html","https://djvu.online/file/MimaUmviIKL2g"],[28,"https://rvb.ru/20vek/esenin/pss7/vol1/poems/166.html","https://djvu.online/file/vz2dupX7YPiEG"],[28,"https://rvb.ru/20vek/esenin/pss7/vol1/poems/097.html","https://djvu.online/file/vz2dupX7YPiEG"],[36,"https://rvb.ru/20vek/esenin/pss7/vol1/poems/091.html","https://djvu.online/file/vz2dupX7YPiEG"]].entries()) {
            const card = page.locator('#poem-yesenin-' + (11 + offset));
            await expect(card).toHaveCount(1);
            expect((await card.locator('[data-poem-canonical]').textContent()).split('\n').filter(line => line.trim())).toHaveLength(count);
            await expect(card.locator('a[href="'+source+'"]')).toHaveCount(1);
            await expect(card.locator('[data-poem-textual-note] a')).toHaveAttribute('href', witness);
          }
          for (const [number, expectedLines, critical, sourceUrl, noteUrl] of [[1,20,"Жизнь моя! иль ты приснилась мне?","https://rvb.ru/20vek/esenin/pss7/vol1/poems/096.html","https://rvb.ru/20vek/esenin/pss7/vol1/notes/096.html"],[2,36,"Не волнуй того, что не сбылось,—","https://rvb.ru/20vek/esenin/pss7/vol1/poems/104.html","https://rvb.ru/20vek/esenin/pss7/vol1/notes/104.html"],[3,20,"Звонно чахнут тополя.","https://rvb.ru/20vek/esenin/pss7/vol1/poems/028.html","https://rvb.ru/20vek/esenin/pss7/vol1/notes/028.html"]]) {
            const card = page.locator('#poem-yesenin-' + number);
            const canonical = card.locator('[data-poem-canonical]');
            await expect.poll(() => canonical.evaluate((node) =>
              (node.textContent || '').split('\n').filter((line) => line.trim()).length
            )).toBe(expectedLines);
            await expect(canonical).toContainText(critical);
            await expect(card.locator('[data-poem-textual-note]')).toContainText(expectedLines + '/' + expectedLines);
            await expect(card.locator('[data-poem-year-note]')).toBeVisible();
            await expect(card.locator('[data-poem-textual-note] a')).toHaveAttribute('href', noteUrl);
            await expect(card.locator('a[href="' + sourceUrl + '"]')).toHaveCount(1);
          }
          await expect(page.locator('#poem-yesenin-3 [data-poem-textual-note]')).toContainText('Кротко чахнут тополя');
          await expect(page.locator('#poem-yesenin-1 [data-poem-textual-note]')).toContainText('Сергею Клычкову');
          await expect(page.locator('#poem-yesenin-8 [data-poem-year-note]')).toContainText('авторская датировка');
          await expect(page.getByRole('heading', { name: 'Источники и редакции текстов' })).toBeVisible();
          await expect(page.getByRole('link', { name: /Летопись жизни и творчества\. Том 5, книга 1/ })).toBeVisible();
          await expect(page.locator('[data-poem-textual-note]')).toHaveCount(19);
          await expect(page.locator('#poem-yesenin-8 [data-poem-textual-note]')).toContainText('Песня о собаке');
          await expect(page.locator('#poem-yesenin-6 [data-poem-textual-note]')).toContainText('16/16');
          await expect(page.locator('#poem-yesenin-6 [data-poem-textual-note]')).toContainText('вернусь!');
          await expect(page.locator('#poem-yesenin-6 [data-poem-textual-note] a')).toHaveAttribute('href', 'https://djvu.online/jpg2/v/z/2/vz2dupX7YPiEG/138.webp');
          await expect(page.locator('#poem-yesenin-8 [data-poem-textual-note]')).toContainText('28/28');
          await expect(page.locator('#poem-yesenin-8 [data-poem-textual-note]')).toContainText('OCR');
          await expect(page.locator('#poem-yesenin-8 [data-poem-textual-note] a')).toHaveAttribute('href', 'https://djvu.online/file/vz2dupX7YPiEG');
          await expect(page.locator('#poem-yesenin-4 [data-poem-textual-note]')).toContainText('24/24');
          await expect(page.locator('#poem-yesenin-4 [data-poem-textual-note]')).toContainText('вновь покинет дом');
          await expect(page.locator('#poem-yesenin-4 [data-poem-textual-note] a')).toHaveAttribute('href', 'https://magzdb.ru/num/4105742');
          await expect(page.locator('#poem-yesenin-5 [data-poem-textual-note]')).toContainText('25/25');
          await expect(page.locator('#poem-yesenin-5 [data-poem-textual-note]')).toContainText('Потому, что');
          await expect(page.locator('#poem-yesenin-5 [data-poem-textual-note] a')).toHaveAttribute('href', 'https://djvu.online/jpg2/v/z/2/vz2dupX7YPiEG/231.webp');
          await expect(page.locator('#poem-yesenin-7 [data-poem-textual-note]')).toContainText('14/14');
          await expect(page.locator('#poem-yesenin-7 [data-poem-textual-note] a')).toHaveAttribute('href', 'https://djvu.online/jpg1/M/i/m/MimaUmviIKL2g/247.webp');
          await expect(page.locator('#poem-yesenin-10 [data-poem-textual-note]')).toContainText('99/99');
          await expect(page.locator('#poem-yesenin-10 [data-poem-textual-note]')).toContainText('Но зрело знающий работу');
          await expect(page.locator('#poem-yesenin-10 [data-poem-textual-note] a')).toHaveAttribute('href', 'https://djvu.online/jpg1/M/i/m/MimaUmviIKL2g/174.webp');
          await expect(page.locator('#poem-yesenin-10 [data-poem-textual-note]')).toContainText('Незрело знающий работу');
          await expect(page.locator('#poem-yesenin-9 [data-poem-year-note]')).toContainText('Мирка');
          await expect(page.locator('#poem-yesenin-9 [data-poem-textual-note]')).toContainText('все 16 стиховых строк');
          await expect(page.locator('#poem-yesenin-9 [data-poem-textual-note]')).toContainText('без запятой');
          await expect(page.locator('#poem-yesenin-9 [data-poem-textual-note]')).toContainText('С. Кошечкин');
          await expect(page.locator('#poem-yesenin-9 [data-poem-textual-note] a')).toHaveAttribute('href', 'https://sytin-and-esenin.ru/images/blocks/2.23.24.jpg');
          await expect(page.locator('[data-poem-textual-note] a')).toHaveCount(19);
        }
        if (poetId === 'fyodor-tyutchev') {
          await expect(page.locator('[data-poem-textual-note]')).toHaveCount(11);
          for (const [number, expectedLines, sourceUrl, noteUrl] of [[1,18,"https://rvb.ru/19vek/tyutchev/bp/poems/073.html","https://rvb.ru/19vek/tyutchev/bp/notes/notes.html"],[2,12,"https://feb-web.ru/feb/tyutchev/texts/pss06/tu2/tu2-040-.htm?cmd=p","https://feb-web.ru/feb/tyutchev/texts/pss06/tu2/tu2-333-.htm?cmd=p"],[3,4,"https://rvb.ru/19vek/tyutchev/bp/poems/292.html","https://rvb.ru/19vek/tyutchev/bp/notes/notes.html"],[4,20,"https://feb-web.ru/feb/tyutchev/texts/pss06/tu2/tu2-219-.htm?cmd=p","https://rvb.ru/19vek/tyutchev/bp/notes/notes.html"]]) {
            const card = page.locator('#poem-tyutchev-' + number);
            const canonical = card.locator('[data-poem-canonical]');
            await expect.poll(() => canonical.evaluate((node) =>
              (node.textContent || '').split('\n').filter((line) => line.trim()).length
            )).toBe(expectedLines);
            await expect(card.locator('[data-poem-year-note]')).toBeVisible();
            await expect(card.locator('[data-poem-textual-note]')).toContainText(expectedLines + '/' + expectedLines);
            await expect(card.locator('[data-poem-textual-note] a')).toHaveAttribute('href', noteUrl);
            await expect(card.locator('a[href="' + sourceUrl + '"]')).toHaveCount(1);
          }
          await expect(page.locator('#poem-tyutchev-1 [data-poem-year-label]')).toContainText('конец 1820-х');
          await expect(entries.filter({hasText: 'Silentium!'}).locator('[data-poem-year-label]')).toContainText('конец 1820-х');
          await expect(page.locator('#poem-tyutchev-4 [data-poem-canonical]')).toContainText('Я встретил вас — и все былое');
          await expect(page.locator('#poem-tyutchev-4 [data-poem-canonical]')).toContainText('И что-то встрепенется в нас');
          await expect(page.locator('#poem-tyutchev-4 [data-poem-textual-note]')).toContainText('Клотильду Ботмер');
          const fullTyutchevPoem = page.locator('#poem-tyutchev-5 [data-poem-canonical]');
          await expect.poll(() => fullTyutchevPoem.evaluate((el) => (el.textContent || '').split('\n').filter((line) => line.trim()).length)).toBe(40);
          await expect(fullTyutchevPoem).toContainText('Как в буйной слепоте страстей');
          await expect(fullTyutchevPoem).toContainText('Горючей влагою своей');
          await expect(fullTyutchevPoem).toContainText('Ее волшебный взор, и речи');
          await expect(fullTyutchevPoem).toContainText('Боль, злую боль ожесточенья');
          await expect(fullTyutchevPoem).not.toContainText('<...>');
          await expect(page.locator('#poem-tyutchev-5 [data-poem-excerpt-notice]')).toHaveCount(0);
          await expect(page.locator('#poem-tyutchev-5 [data-poem-textual-note]')).toContainText('40/40');
          await expect(page.locator('#poem-tyutchev-5 [data-poem-textual-note] a')).toHaveAttribute('href', 'https://feb-web.ru/feb/tyutchev/texts/pss06/tu2/tu2-333-.htm?cmd=p');
          await expect(page.locator('#poem-tyutchev-11 [data-poem-year-label]')).toHaveText('1830-е годы');
          await expect(page.locator('a[href="#poem-tyutchev-11"] [data-poem-year-label]')).toHaveText('1830-е годы');
          await expect(page.locator('#poem-tyutchev-11 [data-poem-year-note]')).toContainText('не позднее апреля 1836');
          await expect(page.locator('#poem-tyutchev-11 [data-poem-textual-note]')).toContainText('ЦГАЛИ (505/19, л. 5)');
          await expect(page.locator('#poem-tyutchev-11 [data-poem-textual-note]')).toContainText('между 1834 годом и апрелем 1836');
          await expect(page.locator('#poem-tyutchev-8 [data-poem-textual-note]')).toContainText('VERIFIED');
          await expect(page.locator('#poem-tyutchev-8 [data-poem-textual-note]')).toContainText('4/4');
          await expect(page.locator('#poem-tyutchev-8 [data-poem-textual-note]')).toContainText('РГАЛИ');
          await expect(page.locator('#poem-tyutchev-8 [data-poem-textual-note]')).toContainText('1903');
          await expect(page.locator('#poem-tyutchev-8 [data-poem-textual-note]')).toContainText('НЕ был прочитан');
          await expect(page.locator('#poem-tyutchev-8 [data-poem-textual-note] a')).toHaveAttribute('href', "https://godliteratury.ru/articles/2015/03/10/stroki-dnya-tyutchev-2");
          await expect(page.locator('#poem-tyutchev-6 [data-poem-textual-note]')).toContainText('VERIFIED');
          await expect(page.locator('#poem-tyutchev-6 [data-poem-textual-note]')).toContainText('16/16');
          await expect(page.locator('#poem-tyutchev-6 [data-poem-textual-note]')).toContainText('PDF-страница 202');
          await expect(page.locator('#poem-tyutchev-6 [data-poem-textual-note]')).toContainText('Галатее');
          await expect(page.locator('#poem-tyutchev-6 [data-poem-textual-note] a')).toHaveAttribute('href', "https://commons.wikimedia.org/wiki/File:Sovremennik_1854_03-04.pdf");
          await expect(page.locator('#poem-tyutchev-9 [data-poem-textual-note]')).toContainText('VERIFIED');
          await expect(page.locator('#poem-tyutchev-9 [data-poem-textual-note]')).toContainText('16/16');
          await expect(page.locator('#poem-tyutchev-9 [data-poem-textual-note]')).toContainText('PDF-страница 333');
          await expect(page.locator('#poem-tyutchev-9 [data-poem-textual-note]')).toContainText('Т—');
          await expect(page.locator('#poem-tyutchev-9 [data-poem-textual-note] a')).toHaveAttribute('href', "https://commons.wikimedia.org/wiki/File:%D0%A1%D0%BE%D0%B2%D1%80%D0%B5%D0%BC%D0%B5%D0%BD%D0%BD%D0%B8%D0%BA_1839_14.pdf");
          await expect(page.locator('#poem-tyutchev-11 [data-poem-textual-note]')).toContainText('VERIFIED');
          await expect(page.locator('#poem-tyutchev-11 [data-poem-textual-note]')).toContainText('20/20');
          await expect(page.locator('#poem-tyutchev-11 [data-poem-textual-note]')).toContainText('PDF-страницы 128–129');
          await expect(page.locator('#poem-tyutchev-11 [data-poem-textual-note]')).toContainText('Весна');
          await expect(page.locator('#poem-tyutchev-11 [data-poem-textual-note] a')).toHaveAttribute('href', "https://commons.wikimedia.org/wiki/File:039_tom_Russkiy_arhiv_1879_vip_5-8.pdf");
          await expect(page.locator('#poem-tyutchev-10 [data-poem-textual-note]')).toContainText('VERIFIED');
          await expect(page.locator('#poem-tyutchev-10 [data-poem-textual-note]')).toContainText('12/12');
          await expect(page.locator('#poem-tyutchev-10 [data-poem-textual-note]')).toContainText('PDF-страница 147');
          await expect(page.locator('#poem-tyutchev-10 [data-poem-textual-note]')).toContainText('Край ты Русского народа');
          await expect(page.locator('#poem-tyutchev-10 [data-poem-textual-note] a')).toHaveAttribute('href', "https://commons.wikimedia.org/wiki/File:%D0%A0%D1%83%D1%81%D1%81%D0%BA%D0%B0%D1%8F_%D0%B1%D0%B5%D1%81%D0%B5%D0%B4%D0%B0_1857_%D0%9A%D0%BD%D0%B8%D0%B3%D0%B0_%D1%85%D1%85.pdf");
          await expect(page.locator('#poem-tyutchev-7 [data-poem-textual-note]')).toContainText('VERIFIED');
          await expect(page.locator('#poem-tyutchev-7 [data-poem-textual-note]')).toContainText('12/12');
          await expect(page.locator('#poem-tyutchev-7 [data-poem-textual-note]')).toContainText('страница PDF 7');
          await expect(page.locator('#poem-tyutchev-7 [data-poem-textual-note]')).toContainText('Прозрачный воздух, день хрустальный');
          await expect(page.locator('#poem-tyutchev-7 [data-poem-textual-note] a')).toHaveAttribute('href', "https://commons.wikimedia.org/wiki/File:%D0%A0%D1%83%D1%81%D1%81%D0%BA%D0%B0%D1%8F_%D0%B1%D0%B5%D1%81%D0%B5%D0%B4%D0%B0_1858_%D0%9A%D0%BD%D0%B8%D0%B3%D0%B0_10.pdf");
          const storm = page.locator('#poem-tyutchev-6');
          await expect(storm).toContainText('1828');
          await expect(storm).toContainText('редакция 1854 г.');
          await expect(entries.filter({ hasText: 'Весенняя гроза' })).toContainText('редакция 1854 г.');
        }
        if (poetId === 'sergei-yesenin') {
          await expect(entries.filter({ hasText: 'Шаганэ' }).locator('[data-poem-cycle]')).toHaveText('Персидские мотивы');
          const letterText = page.locator('#poem-yesenin-10 [data-poem-canonical]');
          await expect.poll(() => letterText.evaluate((element) => element.textContent.includes('Что я в сплошном дыму,\nВ разворочённом бурей быте'))).toBe(true);
        }
        // Canonical titles may already include guillemets. Card headings must not double them.
        for (const title of await cards.locator('h3').allTextContents()) {
          expect(title).not.toMatch(/««|»»/u);
        }
        if (width !== 390 || !['mikhail-lermontov', 'alexander-pushkin'].includes(poetId)) {
          await expectExpandedContentsNavigation(page, testInfo, poetId, width, nav, entries, cards);
        }
      });
    }
  }


  async function assertPushkinNoteDisclosures(page, width) {
    for (const poemId of ['pushkin-1', 'pushkin-2', 'pushkin-3', 'pushkin-4', 'pushkin-9']) {
      const note = page.locator('#poem-' + poemId + ' [data-poem-textual-note]');
      const disclosure = note.locator('details');
      await expect(disclosure).not.toHaveAttribute('open', '');
      await note.locator('summary').click();
      await expect(disclosure).toHaveAttribute('open', '');
      const overflow = await note.evaluate((node) => node.scrollWidth - node.clientWidth);
      expect(overflow, 'Textual note must wrap hashes and long URLs at width ' + width).toBeLessThanOrEqual(1);
      await note.locator('summary').click();
      await expect(disclosure).not.toHaveAttribute('open', '');
    }
  }

  // Match the existing independent Lermontov navigation witness. Keep the
  // five real Pushkin disclosure interactions, overflow and navigation gates
  // together, without spending their 45s budget on static editorial checks.
  test('Expanded classics preserve full canonical contents: alexander-pushkin at 390px navigation after note interaction', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 900 });
    await page.goto(BASE_URL + '/poets/alexander-pushkin', { waitUntil: 'domcontentloaded' });
    const nav = page.getByRole('navigation', { name: '\u041d\u0430\u0432\u0438\u0433\u0430\u0446\u0438\u044f \u043f\u043e \u043b\u0438\u0440\u0438\u043a\u0435' });
    const entries = nav.locator('ol > li > a[href^="#poem-"]');
    const cards = page.locator('div[id^="poem-"]');
    await expect(nav).toBeVisible();
    await expect(nav).toHaveClass(/poet-reading-index/);
    await expect(cards).toHaveCount(10);
    await expect(entries).toHaveCount(10);
    await expect(page.locator('[data-poem-textual-note]')).toHaveCount(10);
    await assertPushkinNoteDisclosures(page, 390);
    await expectExpandedContentsNavigation(page, testInfo, 'alexander-pushkin', 390, nav, entries, cards);
  });

  async function expectExpandedContentsNavigation(page, testInfo, poetId, width, nav, entries, cards) {
    await expect(nav).toHaveAttribute('id', 'poem-contents');
    // Native/WebKit fragment focus must not depend on a transient tabindex
    // added and then removed by the shared scroll coordinator.
    await expect(nav).toHaveAttribute('tabindex', '-1');
    if (width >= 640) await expect(nav.locator('.poet-reading-count')).toBeHidden();
    else await expect(nav.locator('.poet-reading-count')).toBeVisible();
    const jump = page.getByRole('link', { name: 'К оглавлению стихов' });
    await expect(jump).toHaveAttribute('href', '#poem-contents');
    const columns = await nav.locator('ol').evaluate((node) => getComputedStyle(node).gridTemplateColumns.trim().split(/\s+/u).filter(Boolean).length);
    expect(columns).toBe(width >= 640 ? 2 : 1);
    expect(await nav.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
    await jump.click();
    await expect(page).toHaveURL(/#poem-contents$/);
    // Hash navigation moves focus onto the section after two frames.
    // Verify it settled before explicitly focusing an entry; otherwise
    // the scheduled focus and this assertion race one another.
    await expect(nav).toBeFocused();
    await entries.last().focus();
    await expect(entries.last()).toBeFocused();
    if (width < 768) await assertReachableBeyondDock(entries.last());
    if (testInfo.project.name === 'chromium-core') {
      mkdirSync('qa-artifacts', { recursive: true });
      await page.evaluate(() => document.fonts.ready);
      await nav.screenshot({
        path: `qa-artifacts/poet-reading-index-${poetId}-${width}-dark.png`,
        style: READING_INDEX_CAPTURE_STYLE,
      });
      await page.evaluate(() => document.documentElement.classList.add('theme-light'));
      await expect(nav.getByRole('heading', { name: 'Навигация по лирике' })).toHaveCSS('color', 'rgb(119, 86, 23)');
      await nav.screenshot({
        path: `qa-artifacts/poet-reading-index-${poetId}-${width}-light.png`,
        style: READING_INDEX_CAPTURE_STYLE,
      });
      const analysis = cards.first().getByText('Литературный анализ');
      if (await analysis.count()) await expect(analysis.locator('xpath=..')).toHaveCSS('background-color', 'rgb(244, 236, 219)');
      await page.evaluate(() => document.documentElement.classList.remove('theme-light'));
    }
  }

  async function assertLermontovNoteDisclosure(note) {
    const disclosure = note.locator('details');
    await note.locator('summary').click();
    await expect(disclosure).toHaveAttribute('open', '');
    expect(await note.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
    await note.locator('summary').click();
    await expect(disclosure).not.toHaveAttribute('open', '');
  }

  // Static source verification and independent real disclosure interactions
  // each have the original test budget on mobile; desktop coverage stays intact.
  test('Expanded classics preserve full canonical contents: mikhail-lermontov at 390px note disclosures', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 900 });
    await page.goto(BASE_URL + '/poets/mikhail-lermontov', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('div[id^="poem-"]')).toHaveCount(17);
    await expect(page.locator('[data-poem-textual-note]')).toHaveCount(17);
    for (const number of [1, 2, 3, 4]) {
      const note = page.locator('#poem-lermontov-' + number + ' [data-poem-textual-note]');
      await assertLermontovNoteDisclosure(note);
    }
  });

  // The trace on f78c0367 reached the real jump click only near the 45s
  // deadline after the lengthy editorial checks. Keep every content
  // assertion, and exercise the navigation after actual note interaction
  // in an independent visit with the original per-test timeout.
  test('Expanded classics preserve full canonical contents: mikhail-lermontov at 390px navigation after note interaction', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 900 });
    await page.goto(BASE_URL + '/poets/mikhail-lermontov', { waitUntil: 'domcontentloaded' });
    const nav = page.getByRole('navigation', { name: '\u041d\u0430\u0432\u0438\u0433\u0430\u0446\u0438\u044f \u043f\u043e \u043b\u0438\u0440\u0438\u043a\u0435' });
    const entries = nav.locator('ol > li > a[href^="#poem-"]');
    const cards = page.locator('div[id^="poem-"]');
    await expect(nav).toBeVisible();
    await expect(nav).toHaveClass(/poet-reading-index/);
    await expect(cards).toHaveCount(17);
    await expect(entries).toHaveCount(17);
    const note = page.locator('#poem-lermontov-4 [data-poem-textual-note]');
    const disclosure = note.locator('details');
    await note.locator('summary').click();
    await expect(disclosure).toHaveAttribute('open', '');
    await note.locator('summary').click();
    await expect(disclosure).not.toHaveAttribute('open', '');
    await expectExpandedContentsNavigation(page, testInfo, 'mikhail-lermontov', 390, nav, entries, cards);
  });

  // Keep the focus/resize runtime witness independent from the lengthy
  // canonical-corpus editorial audit, with the same per-test timeout.
  test('Lermontov mobile contents retains focused entry after late resize', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 900 });
    await page.goto(`${BASE_URL}/poets/mikhail-lermontov`, { waitUntil: 'domcontentloaded' });
    const nav = page.getByRole('navigation', { name: 'Навигация по лирике' });
    const entries = nav.locator('ol > li > a[href^="#poem-"]');
    await expect(nav).toBeVisible();
    await expect(nav).toHaveClass(/poet-reading-index/);
    await expect(page.locator('div[id^="poem-"]')).toHaveCount(17);
    await expect(entries).toHaveCount(17);
    const jump = page.getByRole('link', { name: 'К оглавлению стихов' });
    await expect(jump).toHaveAttribute('href', '#poem-contents');
    await jump.click();
    await expect(page).toHaveURL(/#poem-contents$/);
    await expect(nav).toBeFocused();
    await entries.last().focus();
    await expect(entries.last()).toBeFocused();
    await assertReachableBeyondDock(entries.last());
    // A late document resize must not reclaim the viewport from a
    // focused entry after the contents anchor has already arrived.
    const witness = await entries.last().evaluate(async node => {
      const probe = document.createElement('div');
      probe.style.height = '200px';
      document.body.appendChild(probe);
      try {
        await new Promise(resolve => requestAnimationFrame(() =>
          requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const rect = node.getBoundingClientRect();
        const dock = document.querySelector('.mobile-dock')?.getBoundingClientRect();
        return {
          focused: document.activeElement === node,
          top: rect.top, bottom: rect.bottom, height: innerHeight,
          clear: !dock || dock.top >= innerHeight || dock.bottom <= 0 ||
            rect.bottom < dock.top - 2 || rect.top > dock.bottom + 2,
        };
      } finally { probe.remove(); }
    });
    expect(witness.focused).toBe(true);
    expect(witness.top).toBeGreaterThanOrEqual(-1);
    expect(witness.bottom).toBeLessThanOrEqual(witness.height + 1);
    expect(witness.clear).toBe(true);
  });

  test('mobile twenty-work contents remains a compact, fully addressable index', async ({ page }, testInfo) => {
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`${BASE_URL}/poets/fyodor-tyutchev`, { waitUntil: 'domcontentloaded' });
      const nav = page.getByRole('navigation', { name: 'Навигация по лирике' });
      const entries = nav.locator('ol > li > a[href^="#poem-"]');
      await expect(entries).toHaveCount(11);
      // Stress only the layout, without fabricating published poems in source.
      await nav.evaluate((node) => {
        const list = node.querySelector('ol');
        const originals = Array.from(list.children);
        for (let index = 0; index < 9; index += 1) {
          const clone = originals[index].cloneNode(true);
          clone.querySelector('a').setAttribute('href', `#poem-layout-only-${index}`);
          list.appendChild(clone);
        }
      });
      await expect(nav.locator('ol > li')).toHaveCount(20);
      // Stress fixtures must not rewrite the React-owned real catalog counter.
      await expect(nav.locator('.poet-reading-count')).toContainText('11');
      const historicalDate = nav.locator('ol > li').first().locator('[data-poem-year-label]');
      const secondLink = nav.locator('ol > li > a').nth(1);
      await expect(secondLink).toHaveAttribute('data-poem-date-wrap', 'false');
      await expect(nav.locator('ol > li > a').first()).toHaveAttribute('data-poem-date-wrap', 'true');
      await expect(nav.locator('.poet-reading-count')).toBeVisible();
      await expect(nav.locator('.poet-reading-count')).toContainText('11');
      await expect(historicalDate).toHaveCSS('white-space', 'normal');
      await expect(historicalDate).toContainText('конец 1820-х — начало 1830-х гг.');
      const geometry = await nav.evaluate((node) => {
        const columns = getComputedStyle(node.querySelector('ol')).gridTemplateColumns.trim().split(/\s+/u).length;
        const links = Array.from(node.querySelectorAll('ol > li > a'));
        const years = Array.from(node.querySelectorAll('[data-poem-year-note]'));
        return {
          height: node.getBoundingClientRect().height,
          width: node.getBoundingClientRect().width,
          scrollOverflow: node.scrollWidth - node.clientWidth,
          documentOverflow: document.documentElement.scrollWidth - innerWidth,
          columns,
          minTouchHeight: Math.min(...links.map((link) => link.getBoundingClientRect().height)),
          minTitleFontSize: Math.min(...links.map((link) => parseFloat(getComputedStyle(link.firstElementChild).fontSize))),
          sourceNotesVisuallyHidden: years.every((note) => getComputedStyle(note).display === 'none'),
          titlesUnbroken: links.every((link) => getComputedStyle(link.firstElementChild).wordBreak === 'normal' && getComputedStyle(link.firstElementChild).hyphens === 'none'),
          datesNotTruncated: Array.from(node.querySelectorAll('[data-poem-year-label]')).every(
            (label) => getComputedStyle(label).textOverflow !== 'ellipsis'),
        };
      });
      expect(geometry.columns).toBe(1);
      expect(geometry.minTouchHeight).toBeGreaterThanOrEqual(44);
      await expect(secondLink.locator('[data-poem-year-label]')).toHaveCSS('grid-column-start', '3');
      await expect(historicalDate).toHaveCSS('grid-column-start', '2');
      expect(geometry.minTitleFontSize).toBeGreaterThanOrEqual(14);
      expect(geometry.sourceNotesVisuallyHidden).toBe(true);
      expect(geometry.titlesUnbroken).toBe(true);
      expect(geometry.datesNotTruncated).toBe(true);
      expect(geometry.scrollOverflow).toBeLessThanOrEqual(1);
      expect(geometry.documentOverflow).toBeLessThanOrEqual(1);
      if (width === 390) expect(geometry.height, '20 works must not recreate a multi-screen card stack').toBeLessThan(1100);
      await nav.locator('ol > li > a').last().focus();
      await expect(nav.locator('ol > li > a').last()).toBeFocused();
      if (width === 390 && testInfo.project.name === 'chromium-core') {
        mkdirSync('qa-artifacts', { recursive: true });
        await page.evaluate(() => document.fonts.ready);
        await nav.screenshot({ path: 'qa-artifacts/poet-reading-index-20-390-dark.png', style: READING_INDEX_CAPTURE_STYLE });
        await page.evaluate(() => document.documentElement.classList.add('theme-light'));
        await nav.screenshot({ path: 'qa-artifacts/poet-reading-index-20-390-light.png', style: READING_INDEX_CAPTURE_STYLE });
      }
    }
  });


  test('mobile contents marks the chosen poem and supports returning from its card', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 900 });
    await page.goto(`${BASE_URL}/poets/fyodor-tyutchev`, { waitUntil: 'domcontentloaded' });
    const nav = page.getByRole('navigation', { name: 'Навигация по лирике' });
    const first = nav.locator('a[href="#poem-tyutchev-1"]');
    const second = nav.locator('a[href="#poem-tyutchev-2"]');
    await expect(first).not.toHaveAttribute('aria-current', 'location');
    await first.click();
    await expect(page).toHaveURL(/#poem-tyutchev-1$/);
    await expect(first).toHaveAttribute('aria-current', 'location');
    await expect(second).not.toHaveAttribute('aria-current', 'location');
    // The gold rail must join the highlighted surface, not float outside it.
    // Separately keep breathing room before 03 without shifting the title
    // compared with unselected rows.
    const accentMetrics = await first.evaluate((link) => {
      const box = link.getBoundingClientRect();
      const style = getComputedStyle(link);
      const rail = getComputedStyle(link, '::after');
      const firstTitle = link.firstElementChild?.getBoundingClientRect();
      const nearestOther = link.closest('li')?.nextElementSibling?.querySelector('a > div:first-child')?.getBoundingClientRect();
      const railLeft = box.left + Number.parseFloat(rail.left);
      const railRight = railLeft + Number.parseFloat(rail.width);
      return {
        rendered: rail.content !== 'none' && rail.content !== 'normal',
        railToBackgroundEdge: railLeft - box.left,
        numeralGap: box.left + Number.parseFloat(style.paddingLeft) - railRight,
        titleAlignment: firstTitle && nearestOther ? firstTitle.left - nearestOther.left : NaN,
        overflow: link.closest('nav').scrollWidth - link.closest('nav').clientWidth,
        accentColor: rail.backgroundColor,
      };
    });
    expect(accentMetrics.rendered).toBe(true);
    expect(Math.abs(accentMetrics.railToBackgroundEdge)).toBeLessThanOrEqual(0.5);
    expect(accentMetrics.numeralGap).toBeGreaterThanOrEqual(9);
    expect(accentMetrics.numeralGap).toBeLessThanOrEqual(13);
    expect(Math.abs(accentMetrics.titleAlignment)).toBeLessThanOrEqual(1);
    expect(accentMetrics.overflow).toBeLessThanOrEqual(1);
    await page.evaluate(() => document.documentElement.classList.add('theme-light'));
    await expect(first).toHaveAttribute('aria-current', 'location');
    const lightAccent = await first.evaluate((link) => getComputedStyle(link, '::after').backgroundColor);
    expect(lightAccent).not.toBe(accentMetrics.accentColor);
    await page.evaluate(() => document.documentElement.classList.remove('theme-light'));
    const accessibleName = await first.ariaSnapshot();
    expect(accessibleName).toContain('Silentium!');
    expect(accessibleName).not.toContain('Точная дата не установлена');
    const last = nav.locator('ol > li > a').last();
    await expect(last).toHaveCSS('border-bottom-color', 'rgba(0, 0, 0, 0)');
    await page.evaluate(() => document.documentElement.classList.add('theme-light'));
    await expect(last).toHaveCSS('border-bottom-color', 'rgba(0, 0, 0, 0)');
    await page.evaluate(() => document.documentElement.classList.remove('theme-light'));
    const returnLink = page.locator('#poem-tyutchev-1').getByRole('link', { name: 'К оглавлению' });
    await expect(returnLink).toHaveAttribute('href', '#poem-contents');
    await returnLink.click();
    await expect(page).toHaveURL(/#poem-contents$/);
    await expect(nav).toBeVisible();
    await expect(first).not.toHaveAttribute('aria-current', 'location');
    await expect(first).toHaveAttribute('data-last-visited', 'true');
    await second.click();
    await expect(page).toHaveURL(/#poem-tyutchev-2$/);
    await expect(second).toHaveAttribute('aria-current', 'location');
    await expect(second).not.toHaveAttribute('data-last-visited', 'true');
    await expect(first).not.toHaveAttribute('aria-current', 'location');
    if (await page.evaluate(() => matchMedia('(hover: none)').matches)) {
      // Touch browsers can retain a synthetic :hover after moving selection.
      // Only the current poem may keep a painted gold rail.
      await expect(first).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      await expect.poll(() => first.evaluate((node) =>
        getComputedStyle(node, '::after').content)).toBe('none');
      await expect.poll(() => second.evaluate((node) =>
        getComputedStyle(node, '::after').content)).not.toBe('none');
    }
    expect(await nav.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  });

  test('mobile selection rail meets its highlight and numeral stays readable at 320px', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 900 });
    await page.goto(`${BASE_URL}/poets/fyodor-tyutchev#poem-tyutchev-3`, { waitUntil: 'domcontentloaded' });
    const nav = page.getByRole('navigation', { name: 'Навигация по лирике' });
    const entry = nav.locator('a[href="#poem-tyutchev-3"]');
    await expect(entry).toHaveAttribute('aria-current', 'location');
    for (const light of [false, true]) {
      await page.evaluate((on) => {
        document.documentElement.classList.toggle('theme-light', on);
        document.documentElement.classList.toggle('theme-dark', !on);
      }, light);
      // Theme class updates may race the site's theme synchronizer in
      // WebKit: prove the final painted surface, not a pre-paint sample.
      // Retain the hard failure for any persistently transparent selection.
      const expectedSelectedBg = light
        ? 'rgba(119, 86, 23, 0.075)'
        : 'rgba(212, 175, 55, 0.075)';
      await expect(entry).toHaveCSS('background-color', expectedSelectedBg);
      const geometry = await entry.evaluate((link) => {
        const style = getComputedStyle(link);
        const accent = getComputedStyle(link, '::after');
        return {
          railLeft: Number.parseFloat(accent.left),
          gap: Number.parseFloat(style.paddingLeft) - Number.parseFloat(accent.left) - Number.parseFloat(accent.width),
          overflow: link.closest('nav').scrollWidth - link.closest('nav').clientWidth,
          background: style.backgroundColor,
        };
      });
      expect(Math.abs(geometry.railLeft)).toBeLessThanOrEqual(0.5);
      expect(geometry.gap).toBeGreaterThanOrEqual(9);
      expect(geometry.gap).toBeLessThanOrEqual(13);
      expect(geometry.overflow).toBeLessThanOrEqual(1);
      expect(geometry.background, `Selected mobile rail must remain painted at 320px in ${light ? 'light' : 'dark'} mode`)
        .toBe(expectedSelectedBg);
    }
  });

  test('Blok epigraph reserves its reading space before the lazy chunk arrives', async ({ page }) => {
    // Use one navigation per isolated Playwright page: later visits can reuse
    // the already-fetched dynamic module and bypass the intentional route gate.
    const widths = [390];
    for (const width of widths) {
      await page.setViewportSize({ width, height: 900 });
      let unblockChunk = () => {};
      const chunkGate = new Promise((resolve) => { unblockChunk = resolve; });
      let intercepted = 0;
      await page.route('**/assets/PoemEpigraph-*.js', async (route) => {
        intercepted += 1;
        await chunkGate;
        await route.continue();
      });
      try {
        await page.goto(`${BASE_URL}/poets/alexander-blok#poem-blok-11`, { waitUntil: 'domcontentloaded' });
        const card = page.locator('#poem-blok-11');
        const body = card.locator('[data-poem-text]');
        await expect(body).toBeVisible();
        await expect.poll(() => intercepted, { timeout: 10_000 }).toBe(1);
        const relativeTop = () => body.evaluate((node) => {
          const card = node.closest('#poem-blok-11');
          return node.getBoundingClientRect().top - card.getBoundingClientRect().top;
        });
        const before = await relativeTop();
        await expect(card.locator('[data-poem-epigraph]')).toHaveCount(0);
        unblockChunk();
        await expect(card.locator('[data-poem-epigraph]')).toBeVisible();
        const after = await relativeTop();
        expect(Math.abs(after - before), `delayed epigraph shifted Blok verse at ${width}px`).toBeLessThanOrEqual(2);
      } finally {
        unblockChunk();
        await page.unroute('**/assets/PoemEpigraph-*.js');
      }
    }
  });

  async function openPoemSearch(page) {
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
    // Exercise the real control: a synthetic window event on DOMContentLoaded
    // can precede CommandPalette's effect subscription in mobile WebKit.
    const mobileSearch = page.getByRole('button', { name: 'Открыть поиск и все разделы' });
    const desktopSearch = page.getByRole('button', { name: 'Открыть поиск — Ctrl K' });
    // WebKit can expose neither control immediately after domcontentloaded.
    // Wait for the real responsive search trigger before choosing a branch;
    // isVisible() alone is an instantaneous probe, not a hydration wait.
    await expect.poll(async () =>
      (await mobileSearch.isVisible()) || (await desktopSearch.isVisible()),
    ).toBe(true);
    if (await mobileSearch.isVisible()) {
      await mobileSearch.click();
    } else {
      await desktopSearch.click();
    }
    const input = page.getByRole('combobox', { name: 'Поисковый запрос' });
    await expect(input).toBeVisible();
    await expect(page.locator('html')).toHaveClass(/overlay-open/);
    await expect(input).toBeFocused();
    return input;
  }

  test('Blok supplementary poem titles remain globally searchable with exact deep links', async ({ page }) => {
    const input = await openPoemSearch(page);
    for (const [query, title] of [
      ['В ночь, когда Мамай', 'На поле Куликовом — III'],
      ['Опять с вековою тоскою', 'На поле Куликовом — IV'],
      ['Опять над полем Куликовым', 'На поле Куликовом — V'],
    ]) {
      await input.fill(query);
      await expect(page.getByRole('option').filter({ hasText: title })).toBeVisible();
    }
    const result = page.getByRole('option').filter({ hasText: 'На поле Куликовом — V' });
    await result.click();
    await expect(page).toHaveURL(/\/poets\/alexander-blok#poem-blok-11$/);
    await expect(page.locator('#poem-blok-11')).toBeVisible();
  });

  test.describe('winter collection command navigation', () => {
    // New winter texts must be discoverable before their full author JSON has loaded.
    // Use the canonical command option ID, not an ambiguous title match.
    for (const [poetId, poemId, query, firstLine, source] of [
      ["alexander-blok","blok-21","Вот явилась. Заслонила","Вот явилась. Заслонила","https://rvb.ru/20vek/blok/pss20/vol2/text/0489.html"],
      ["mikhail-lermontov","lermontov-13","Из-под таинственной холодной полумаски","Из-под таинственной холодной полумаски","https://rvb.ru/19vek/lermontov/ss4/vol1/poems/400.html"],
      ["sergei-yesenin","yesenin-15","Свищет ветер, серебряный ветер","Свищет ветер, серебряный ветер,","https://rvb.ru/20vek/esenin/pss7/vol1/poems/165.html"],
    ]) {
      test(`Winter collection search resolves ${poemId} to the canonical card`, async ({ page }) => {
        // Observe trusted events; do not dispatch an action or alter its target.
        // This separates a lost native click from a lost router handoff.
        await page.addInitScript(() => {
          const events = [];
          window.__tlpQaCommandEvents = events;
          const record = (event) => {
            if (!(event.target instanceof Element)) return;
            const option = event.target.closest('[id^="command-option-"]');
            const dialog = event.target.closest('[role="dialog"][aria-label="Поиск по сайту"]');
            if (!dialog && !option) return;
            const hit = 'clientX' in event ? document.elementFromPoint(event.clientX, event.clientY) : null;
            events.push({
              type: event.type, trusted: event.isTrusted, time: performance.now(),
              option: option?.id ?? null, target: event.target.tagName,
              hitOption: hit?.closest('[id^="command-option-"]')?.id ?? null,
              active: document.activeElement?.getAttribute('role'),
              url: location.href,
            });
            if (events.length > 40) events.shift();
          };
          for (const type of ['pointerdown', 'pointerup', 'pointercancel', 'click', 'focusin']) {
            document.addEventListener(type, record, { capture: true, passive: true });
          }
        });
        const input = await openPoemSearch(page);
        await input.fill(query);
        const option = page.locator('#command-option-poem-' + poetId + '-' + poemId);
        await expect(option).toHaveAttribute('role', 'option');
        await expect(option).toBeVisible();
        await option.click();
        await expect(page).toHaveURL(new RegExp('/poets/' + poetId + '/?#poem-' + poemId + '$'));
        const card = page.locator('#poem-' + poemId);
        await expect(card).toHaveCount(1);
        await expect(card).toBeVisible();
        await expect(card.locator('[data-poem-canonical]')).toContainText(firstLine);
        await expect(card.getByRole('link', { name: 'Источник текста' })).toHaveAttribute('href', source);
      });
    }
  });

  test('Bryusov 1906/1913 full-text editions preserve 12, 20 and 28 lines without clipping', async ({ page }, testInfo) => {
    const widths = testInfo.project.name === 'chromium-core' ? [390, 1440] : [390];
    for (const width of widths) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(BASE_URL + '/poets/valery-bryusov', { waitUntil: 'domcontentloaded' });
      const cases = [
        ['bryusov-yunomu-poetu-fragment', 'Юному поэту', 12, 'Юноша бледный со взором горящим,', 'Зная, что в мире оставлю поэта.'],
        ['bryusov-tvorchestvo-fragment', 'Творчество', 20, 'Тень несозданных созданий', 'На эмалевой стене.'],
        ['bryusov-gryadushchie-gunny', 'Грядущие гунны', 28, 'Где вы, грядущие гунны,', 'Встречаю приветственным гимном.'],
      ];
      const nav = page.getByRole('navigation', { name: 'Навигация по лирике' });
      await expect(nav.locator('a[href^="#poem-bryusov-"]')).toHaveCount(cases.length);
      for (const [id, title, lines, first, last] of cases) {
        const card = page.locator('#poem-' + id);
        await expect(card).toBeVisible();
        const poemHeading = card.getByRole('heading', { level: 3, name: `«${title}»`, exact: true });
        await expect(poemHeading).toBeVisible();
        await expect(poemHeading).not.toContainText('фрагмент');
        const text = await card.locator('[data-poem-canonical]').textContent();
        const verseLines = text.split('\n').filter((line) => line.trim().length > 0);
        expect(verseLines).toHaveLength(lines);
        expect(verseLines[0]).toBe(first);
        expect(verseLines.at(-1)).toBe(last);
        await expect(card.locator('a', { hasText: 'Источник текста' })).toHaveAttribute('href', /ru\.wikisource\.org/);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
      if (testInfo.project.name === 'chromium-core') {
        mkdirSync('qa-artifacts', { recursive: true });
        await page.evaluate(() => document.fonts.ready);
        const card = page.locator('#poem-bryusov-yunomu-poetu-fragment');
        await card.screenshot({ path: 'qa-artifacts/bryusov-fulltext-' + width + '-dark.png', style: READING_INDEX_CAPTURE_STYLE });
        await page.evaluate(() => document.documentElement.classList.add('theme-light'));
        await card.screenshot({ path: 'qa-artifacts/bryusov-fulltext-' + width + '-light.png', style: READING_INDEX_CAPTURE_STYLE });
        await page.evaluate(() => document.documentElement.classList.remove('theme-light'));
      }
    }
  });

  test('shared chrome stays accessible after same-page poetry fragment navigation', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${BASE_URL}/poets/alexander-pushkin`, { waitUntil: 'domcontentloaded' });
    const dock = page.locator('.mobile-dock');
    await expect(dock).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, 700));
    await expect.poll(() => page.evaluate(() => document.documentElement.classList.contains('chrome-hidden'))).toBe(true);
    await expect(dock).toHaveAttribute('aria-hidden', 'true');
    const last = page.getByRole('navigation', { name: 'Навигация по лирике' }).locator('a[href^="#poem-"]').last();
    await last.click();
    await expect(page).toHaveURL(/#poem-/);
    await expect.poll(() => page.evaluate(() => {
      const hidden = document.documentElement.classList.contains('chrome-hidden');
      const mobileDock = document.querySelector('.mobile-dock');
      return !!mobileDock && mobileDock.inert === hidden && (mobileDock.getAttribute('aria-hidden') === 'true') === hidden;
    })).toBe(true);
  });

});

test('poet dossier outbound links retain readable CTA contrast in both themes', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${BASE_URL}/poets/alexander-pushkin`, { waitUntil: 'domcontentloaded' });
  const dossier = page.locator('aside[aria-label="Навигация и сведения о поэте"]');
  for (const theme of ['dark', 'light']) {
    await page.evaluate((value) => localStorage.setItem('tlp-theme-mode', value), theme);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe(theme);
    for (const name of ['Канал YouTube', 'Смотреть Rutube']) {
      const link = dossier.getByRole('link', { name });
      await expect(link).toHaveAttribute('target', '_blank');
      await expect(link).toHaveAttribute('rel', /noopener noreferrer/);
      const label = link.locator('span.relative');
      const ratio = await contrastRatio(label);
      expect(ratio, `${theme} ${name} must meet 4.5:1 for small text`).toBeGreaterThanOrEqual(4.5);
      const fontSize = await label.evaluate((node) => parseFloat(getComputedStyle(node).fontSize));
      expect(fontSize, `${theme} ${name} must not use tiny 10px lettering`).toBeGreaterThanOrEqual(12);
      const overflow = await link.evaluate((node) => node.scrollWidth - node.clientWidth);
      expect(overflow, `${theme} ${name} must fit in 390px dossier`).toBeLessThanOrEqual(1);
    }
  }
});

test('mobile catalogue shows a named author before the dock and links the filtered list', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(BASE_URL + '/poets', { waitUntil: 'domcontentloaded' });
  const heading = page.locator('main a[href^="/poets/"] h2').first();
  const summary = page.locator('summary').filter({ hasText: 'Поэты по алфавиту' });
  await expect(heading).toBeVisible();
  await expect(summary).toBeVisible();
  await expect.poll(() => heading.evaluate(element => {
    const rect = element.getBoundingClientRect();
    const dock = document.querySelector('.mobile-dock')?.getBoundingClientRect();
    return rect.top > 0 && rect.bottom <= (dock?.top ?? innerHeight);
  })).toBe(true);
  const theme = page.getByRole('combobox', { name: 'Темы и эпохи' });
  await theme.selectOption({ label: 'Серебряный век' });
  await page.getByRole('textbox', { name: 'Поиск поэтов' }).fill('Блок');
  await summary.click();
  const links = page.getByRole('navigation', { name: 'Поэты по алфавиту' }).getByRole('link');
  await expect(links).toHaveCount(1);
  await expect(links).toHaveAttribute('href', '/poets/alexander-blok');
  await summary.click();
  await expect(links).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
});

test('surname directory uses the filtered catalogue and Back restores the query', async ({ page }) => {
  await page.setViewportSize({ width: 1365, height: 900 });
  await page.goto(BASE_URL + '/poets', { waitUntil: 'domcontentloaded' });
  const directory = page.getByRole('navigation', { name: 'Поэты по алфавиту' });
  const search = page.getByRole('textbox', { name: 'Поиск поэтов' });
  await expect(directory).toBeVisible();
  const names = await directory.locator('a span:first-child').allTextContents();
  expect(names.length).toBeGreaterThan(10);
  expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, 'ru')));
  const sort = page.getByRole('combobox', { name: 'Порядок карточек' });
  const firstCard = page.locator('main a[href^="/poets/"]:has(h2)').first();
  await expect(firstCard).toBeInViewport({ ratio: 0.1 });
  await sort.selectOption('surname');
  await expect(firstCard).toHaveAttribute('href', '/poets/anna-akhmatova');
  await search.fill('Федор');
  await expect(directory.getByRole('link', { name: /Тютчев Фёдор/ })).toHaveCount(1);
  await search.fill('  Есенин   Сергей ');
  await expect(directory.getByRole('link')).toHaveCount(1);
  await expect(search).toBeFocused();
  await directory.getByRole('link').click();
  await expect(page).toHaveURL(BASE_URL + '/poets/sergei-yesenin');
  await expect(page.locator('.poet-hero-surface')).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(BASE_URL + '/poets');
  await expect(search).toHaveValue('  Есенин   Сергей ');
  await expect(directory.getByRole('link')).toHaveCount(1);
  await expect(sort).toHaveValue('surname');
  await search.fill('xyz000');
  await expect(directory).toHaveCount(0);
  await expect(search).toBeFocused();
  await page.getByRole('button', { name: 'Сбросить фильтры' }).click();
  await expect(search).toHaveValue('');
  await expect(search).toBeFocused();
  await expect(directory.getByRole('link')).toHaveCount(names.length);
});

for (const width of [390, 1365]) {
  test('poet outline tracks real sections, keeps old verse links and yields to history at ' + width, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width, height: 844 });
    const mobile = width === 390;
    const url = BASE_URL + '/poets/alexander-blok';
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#poem-blok-1')).toBeAttached();
    const hero = page.locator('.poet-hero-surface');
    await hero.getByText('Оглавление', { exact: true }).filter({ visible: true }).click();
    const nav = page.getByRole('navigation', { name: 'Разделы страницы поэта' });
    await expect(nav).toBeVisible();
    await expect(page.locator('a[href="#memory-places"]')).toHaveCount(1);
    await expect(page.locator('#memory-places article').first()).toBeAttached();
    await expect(page.locator('#memory-places h2#memory-places-heading')).toBeAttached();
    await expect(nav.getByRole('link', { name: /Места памяти/ })).toHaveAttribute('href', '#memory-places-heading');
    const rows = nav.locator('a');
    const order = await rows.evaluateAll(links => links.map(link => {
      const match = document.querySelectorAll(link.hash);
      if (match.length !== 1) return -1;
      return match[0].getBoundingClientRect().top + scrollY;
    }));
    expect(order.length).toBeGreaterThan(4);
    expect(order).not.toContain(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    const bio = page.locator('#poet-biography');
    await nav.getByRole('link', { name: /Биография/ }).click();
    await expect(page).toHaveURL(url + '#poet-biography');
    await expect(bio).toBeInViewport({ ratio: 0.99 });
    await expect(bio).toBeFocused();
    const chip = page.locator('[data-poet-chip] > button');
    if (mobile) {
      await expect(nav).toBeHidden();
      await expect(chip).toContainText('Биография');
      await expect.poll(() => page.evaluate(() => {
        const chip = document.querySelector('[data-poet-chip] button')?.getBoundingClientRect();
        const picker = document.querySelector('[data-poem-picker] summary')?.getBoundingClientRect();
        const top = document.querySelector('.scroll-top-btn')?.getBoundingClientRect();
        return Boolean(chip && picker && top && picker.width >= 48 && picker.height >= 48 &&
          picker.left - chip.right >= 8 && picker.right <= innerWidth &&
          Math.abs(chip.top - picker.top) <= 2 && top.top - picker.bottom >= 8);
      }), { message: 'Poem shortcut should sit beside the outline and above the biography' }).toBe(true);
      await expect.poll(() => bio.evaluate(heading => heading.getBoundingClientRect().top -
        document.querySelector('[data-poet-chip]').getBoundingClientRect().bottom)).toBeGreaterThanOrEqual(0);
      await chip.click();
      await page.keyboard.press('Escape');
      await expect(nav).toBeHidden();
      await chip.click();
    }
    await expect(nav.locator('a[aria-current="location"]')).toHaveAttribute('href', '#poet-biography');
    await nav.getByRole('link', { name: /Стихотворения/ }).click();
    await expect(page).toHaveURL(url + '#poet-lyrics');
    await expect(page.locator('#poet-lyrics')).toBeInViewport();
    await expect(page.locator('#blok-contents a[href="#poem-blok-1"]')).toHaveCount(1);
    await page.goBack();
    await expect(page).toHaveURL(url + '#poet-biography');
    await expect(bio).toBeInViewport();
    if (mobile) {
      await chip.click();
      await page.setViewportSize({ width: 1280, height: 844 });
      await expect(page.locator('#poet-toc-popover')).toBeHidden();
    }
    await expect(nav).toHaveCount(1);
    await expect(nav.locator('a[aria-current="location"]')).toHaveAttribute('href', '#poet-biography');
    await expect(page.locator('main')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  });
}
