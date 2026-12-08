import { test, expect } from '@playwright/test';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';

const productionOrigin = 'https://thelegendarypoet.ru';
const dataDirectory = new URL('../public/data/memory-places/', import.meta.url);
const revisionSourceUrl = new URL('../src/data/runtime/memoryPlaces.generated.ts', import.meta.url);

async function readCanonicalExhibits() {
  const revisionSource = await readFile(revisionSourceUrl, 'utf8');
  const revisions = Object.fromEntries(
    [...revisionSource.matchAll(/"([^"]+)":\s*"([a-f0-9]{16})"/g)].map((match) => [match[1], match[2]]),
  );
  const files = (await readdir(dataDirectory)).filter((file) => file.endsWith('.json')).sort();
  const exhibits = [];
  for (const file of files) {
    const places = JSON.parse(await readFile(new URL(file, dataDirectory), 'utf8'));
    if (!Array.isArray(places) || places.length === 0) throw new Error('Empty canonical exhibit file: ' + file);
    const poetId = places[0].poetId;
    if (!poetId || places.some((place) => place.poetId !== poetId)) throw new Error('Mixed poet identity in ' + file);
    if (!revisions[poetId]) throw new Error('Missing generated production revision for ' + poetId);
    const expectedPlaceRecords = places.map((place) => ({
      id: place.id,
      photos: (place.photos || []).map((photo) => ({
        src: photo.src,
        previewSrc: photo.preview?.src ?? null,
        alt: photo.alt,
        caption: photo.caption,
        credit: photo.credit,
        source: photo.source,
        sourceLabel: photo.sourceLabel,
        license: photo.license,
        licenseUrl: photo.licenseUrl,
      })),
    }));
    const expectedPhotoPaths = [...new Set(expectedPlaceRecords.flatMap((place) => place.photos.flatMap((photo) => [
      photo.src,
      ...(photo.previewSrc ? [photo.previewSrc] : []),
    ])))].sort();
    exhibits.push({
      poetId,
      revision: revisions[poetId],
      placeCount: places.length,
      places,
      expectedPlaceIds: places.map((place) => place.id),
      expectedPlaceRecords,
      expectedPhotoPaths,
      expectedPhotoRecordCount: places.reduce((count, place) => count + (place.photos || []).length, 0),
    });
  }
  return exhibits;
}

test('live production Memory Places imports, hydrates and serves every canonical exhibit', async ({ browser }) => {
  test.setTimeout(300_000);
  const exhibits = await readCanonicalExhibits();
  expect(exhibits.length, 'the canonical museum inventory must cover all 16 authors').toBe(16);
  await mkdir('qa-artifacts/museum-production', { recursive: true });

  const results = [];
  for (const exhibit of exhibits) {
    const context = await browser.newContext({ locale: 'ru-RU', timezoneId: 'Europe/Paris', serviceWorkers: 'block' });
    const page = await context.newPage();
    const consoleErrors = [];
    const pageErrors = [];
    const failedRequests = [];
    const relevantResponses = [];
    const pendingResponseHeaders = [];
    let navigationStatus = null;

    await page.addInitScript(() => {
      window.__tlpMemoryDiagnostic = { unhandledRejections: [], preloadErrors: [], corpusHydratedEvents: [] };
      window.addEventListener('tlp-poet-corpus-hydrated', (event) => {
        const detail = event.detail && typeof event.detail === 'object' ? event.detail : {};
        window.__tlpMemoryDiagnostic.corpusHydratedEvents.push({
          poetId: typeof detail.poetId === 'string' ? detail.poetId : null,
        });
      });
      window.addEventListener('unhandledrejection', (event) => {
        const reason = event.reason;
        window.__tlpMemoryDiagnostic.unhandledRejections.push({
          reason: String(reason),
          stack: reason && reason.stack ? String(reason.stack) : null,
        });
      });
      window.addEventListener('vite:preloadError', (event) => {
        const error = event.payload || event.detail || event;
        window.__tlpMemoryDiagnostic.preloadErrors.push({
          reason: String(error),
          stack: error && error.stack ? String(error.stack) : null,
        });
      });
    });

    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text());
    });
    page.on('pageerror', (error) => pageErrors.push({ message: error.message, stack: error.stack || null }));
    page.on('requestfailed', (request) => {
      const url = request.url();
      if (url.startsWith(productionOrigin) || /MemoryPlaces|memory-places/i.test(url)) {
        failedRequests.push({ url, resourceType: request.resourceType(), failure: request.failure()?.errorText || null });
      }
    });
    page.on('response', (response) => {
      const url = response.url();
      if (response.status() >= 400 || /MemoryPlaces|memory-places/i.test(url)) {
        pendingResponseHeaders.push(response.allHeaders().then((headers) => {
          relevantResponses.push({
            url,
            status: response.status(),
            contentType: headers['content-type'] || null,
            cacheControl: headers['cache-control'] || null,
            age: headers.age || null,
            etag: headers.etag || null,
            lastModified: headers['last-modified'] || null,
          });
        }).catch((error) => {
          relevantResponses.push({ url, status: response.status(), headerReadError: String(error) });
        }));
      }
    });

    try {
      const navigation = await page.goto(productionOrigin + '/poets/' + exhibit.poetId + '/', {
        waitUntil: 'domcontentloaded',
        timeout: 45_000,
      });
      navigationStatus = navigation?.status() ?? null;
      await page.waitForFunction((poetId) => {
        const events = window.__tlpMemoryDiagnostic?.corpusHydratedEvents || [];
        const section = document.querySelector('#memory-places');
        return events.some((event) => event.poetId === poetId) &&
          Boolean(section?.querySelector('article.memory-exhibit')) &&
          !/Загрузка экспозиции|Не удалось загрузить экспозицию|Дополнительный раздел недоступен/.test(section?.textContent || '');
      }, exhibit.poetId, { timeout: 20_000 }).catch(() => undefined);

      const pageState = await page.evaluate(() => {
        const section = document.querySelector('#memory-places');
        const resourceUrls = performance.getEntriesByType('resource').map((entry) => entry.name);
        return {
          sectionPresent: Boolean(section),
          sectionClass: section?.className || null,
          exhibitCount: section?.querySelectorAll('.memory-exhibit').length || 0,
          articleCount: section?.querySelectorAll('article').length || 0,
          renderedPlaceIds: [...(section?.querySelectorAll('article.memory-exhibit') || [])].map((article) => article.id),
          renderedPlaceTitles: [...(section?.querySelectorAll('article.memory-exhibit .memory-title') || [])].map((title) => title.textContent?.trim() || ''),
          fallbackVisible: /Дополнительный раздел недоступен/.test(section?.textContent || ''),
          dataFailureVisible: /Не удалось загрузить экспозицию/.test(section?.textContent || ''),
          loadingVisible: /Загрузка экспозиции/.test(section?.textContent || ''),
          corpusHydratedEvents: window.__tlpMemoryDiagnostic?.corpusHydratedEvents || [],
          sectionText: (section?.innerText || '').slice(0, 1200),
          resourceUrls: resourceUrls.filter((url) => /MemoryPlaces|memory-places/i.test(url)),
          moduleScripts: [...document.scripts].map((script) => script.src).filter(Boolean),
          modulePreloads: [...document.querySelectorAll('link[rel="modulepreload"]')].map((link) => link.href),
          stylesheets: [...document.querySelectorAll('link[rel="stylesheet"]')].map((link) => link.href),
          runtimeEvents: window.__tlpMemoryDiagnostic || null,
        };
      });

      const json = await page.evaluate(async ({ poetId, revision, expectedPlaces, expectedPlaceIds, expectedPlaceRecords, expectedPhotoPaths, expectedPhotoRecordCount }) => {
        const url = '/data/memory-places/' + poetId + '.json?v=' + revision;
        try {
          const response = await fetch(url, { cache: 'no-store', credentials: 'same-origin' });
          const contentType = response.headers.get('content-type');
          const cacheControl = response.headers.get('cache-control');
          const body = response.ok ? await response.json() : null;
          const stableStringify = (value) => {
            if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
            if (value && typeof value === 'object') return '{' + Object.keys(value).sort()
              .map((key) => JSON.stringify(key) + ':' + stableStringify(value[key])).join(',') + '}';
            return JSON.stringify(value);
          };
          const fullPayloadMatch = Array.isArray(body) && stableStringify(body) === stableStringify(expectedPlaces);
          const placeIds = Array.isArray(body) ? body.map((place) => place.id) : [];
          const placeRecords = Array.isArray(body) ? body.map((place) => ({
            id: place.id,
            photos: (place.photos || []).map((photo) => ({
              src: photo.src,
              previewSrc: photo.preview?.src ?? null,
              alt: photo.alt,
              caption: photo.caption,
              credit: photo.credit,
              source: photo.source,
              sourceLabel: photo.sourceLabel,
              license: photo.license,
              licenseUrl: photo.licenseUrl,
            })),
          })) : [];
          const photos = Array.isArray(body) ? body.flatMap((place) => Array.isArray(place.photos) ? place.photos : []) : [];
          const photoPaths = [...new Set(photos.flatMap((photo) => [
            photo.src,
            ...(photo.preview?.src ? [photo.preview.src] : []),
          ]).filter((path) => typeof path === 'string' && path.length > 0))].sort();
          const placeIdsMatch = JSON.stringify(placeIds) === JSON.stringify(expectedPlaceIds);
          const photoRecordsMatch = JSON.stringify(placeRecords) === JSON.stringify(expectedPlaceRecords);
          const expectedPathSetMatch = JSON.stringify(photoPaths) === JSON.stringify(expectedPhotoPaths);
          const photoMetadataComplete = photos.length === expectedPhotoRecordCount && photos.length > 0 && photos.every((photo) =>
            ['src', 'alt', 'caption', 'credit', 'source', 'sourceLabel', 'license', 'licenseUrl']
              .every((key) => typeof photo[key] === 'string' && photo[key].trim().length > 0),
          );
          return {
            url,
            status: response.status,
            contentType,
            cacheControl,
            ok: response.ok && Array.isArray(body) && body.length === expectedPlaceIds.length &&
              fullPayloadMatch && placeIdsMatch && photoRecordsMatch && expectedPathSetMatch && photoMetadataComplete,
            exhibitCount: Array.isArray(body) ? body.length : 0,
            fullPayloadMatch,
            placeIds,
            expectedPlaceIds,
            placeIdsMatch,
            placeRecords,
            expectedPlaceRecords,
            photoPaths,
            expectedPhotoPaths,
            photoRecordsMatch,
            expectedPathSetMatch,
            photoRecordCount: photos.length,
            expectedPhotoRecordCount,
            photoMetadataComplete,
          };
        } catch (error) {
          return { url, ok: false, error: String(error), stack: error && error.stack ? String(error.stack) : null };
        }
      }, {
        poetId: exhibit.poetId,
        revision: exhibit.revision,
        expectedPlaces: exhibit.places,
        expectedPlaceIds: exhibit.expectedPlaceIds,
        expectedPlaceRecords: exhibit.expectedPlaceRecords,
        expectedPhotoPaths: exhibit.expectedPhotoPaths,
        expectedPhotoRecordCount: exhibit.expectedPhotoRecordCount,
      });

      const moduleProbe = await page.evaluate(async () => {
        const urls = performance.getEntriesByType('resource').map((entry) => entry.name);
        const moduleUrl = urls.find((url) => /\/assets\/MemoryPlaces-[^/]+\.js(?:\?|$)/i.test(url))
          || urls.find((url) => /MemoryPlaces[^/]*\.js(?:\?|$)/i.test(url));
        if (!moduleUrl) return { attempted: false, reason: 'MemoryPlaces module URL not found in resource timing' };
        let source = null;
        let sourceResponse = null;
        try {
          const response = await fetch(moduleUrl, { cache: 'no-store' });
          sourceResponse = {
            status: response.status,
            contentType: response.headers.get('content-type'),
            cacheControl: response.headers.get('cache-control'),
            age: response.headers.get('age'),
            etag: response.headers.get('etag'),
          };
          if (response.ok) source = await response.text();
        } catch (error) {
          sourceResponse = { fetchError: String(error) };
        }
        const imports = source ? [...source.matchAll(/(?:from|import)\s*(?:\(\s*)?["']([^"']+)["']/g)]
          .map((match) => match[1]).slice(0, 30) : [];
        try {
          const imported = await import(moduleUrl);
          return { attempted: true, ok: true, moduleUrl, sourceResponse, imports, exportNames: Object.keys(imported) };
        } catch (error) {
          return {
            attempted: true,
            ok: false,
            moduleUrl,
            sourceResponse,
            imports,
            error: String(error),
            stack: error && error.stack ? String(error.stack) : null,
          };
        }
      });

      const expectedRenderedIds = exhibit.expectedPlaceIds.map((id) => 'memory-' + id);
      const expectedRenderedTitles = exhibit.places.map((place) => place.title.trim());
      const renderedPlaceIdsMatch = JSON.stringify(pageState.renderedPlaceIds) === JSON.stringify(expectedRenderedIds);
      const renderedPlaceTitlesMatch = JSON.stringify(pageState.renderedPlaceTitles) === JSON.stringify(expectedRenderedTitles);
      const result = {
        poetId: exhibit.poetId,
        revision: exhibit.revision,
        navigationStatus,
        expectedPlaceCount: exhibit.placeCount,
        renderedExhibitCount: pageState.exhibitCount,
        renderedExhibitParity: pageState.exhibitCount === exhibit.placeCount &&
          pageState.articleCount === exhibit.placeCount && renderedPlaceIdsMatch && renderedPlaceTitlesMatch,
        renderedPlaceIdsMatch,
        renderedPlaceTitlesMatch,
        expectedRenderedIds,
        expectedRenderedTitles,
        hydrationEventReceived: (pageState.corpusHydratedEvents || []).some((event) => event.poetId === exhibit.poetId),
        realExhibit: pageState.exhibitCount === exhibit.placeCount &&
          pageState.articleCount === exhibit.placeCount && renderedPlaceIdsMatch && renderedPlaceTitlesMatch &&
          (pageState.corpusHydratedEvents || []).some((event) => event.poetId === exhibit.poetId) &&
          !pageState.fallbackVisible && !pageState.dataFailureVisible && !pageState.loadingVisible,
        pageState,
        json,
        moduleProbe,
        runtimeEventsAfterProbe: null,
        consoleErrors,
        pageErrors,
        failedRequests,
        relevantResponses,
      };
      const noAnalytics = page.getByRole('button', { name: 'Без аналитики', exact: true });
      if (await noAnalytics.isVisible().catch(() => false)) {
        await noAnalytics.click().catch(() => undefined);
      }
      await page.locator('#memory-places').scrollIntoViewIfNeeded().catch(() => undefined);
      await page.waitForTimeout(500);
      const sectionVisibility = await page.locator('#memory-places').evaluate((section) => {
        const rect = section.getBoundingClientRect();
        const style = getComputedStyle(section);
        return {
          width: rect.width,
          height: rect.height,
          top: rect.top,
          bottom: rect.bottom,
          display: style.display,
          visibility: style.visibility,
          opacity: style.opacity,
          visibleInViewport: rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < innerHeight &&
            style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0',
        };
      }).catch(() => ({ visibleInViewport: false }));
      const galleryInteraction = { opened: false, closed: false, error: null };
      const photoTrigger = page.locator('#memory-places .memory-photo-trigger').first();
      try {
        if (await photoTrigger.count()) {
          await photoTrigger.click({ timeout: 5_000 });
          const galleryDialog = page.getByRole('dialog', { name: 'Фотографии места памяти' });
          await galleryDialog.waitFor({ state: 'visible', timeout: 5_000 });
          galleryInteraction.opened = true;
          await page.keyboard.press('Escape');
          await galleryDialog.waitFor({ state: 'hidden', timeout: 5_000 });
          galleryInteraction.closed = true;
        } else {
          galleryInteraction.error = 'No accessible museum photo trigger found';
        }
      } catch (error) {
        galleryInteraction.error = String(error);
      }
      result.sectionVisibility = sectionVisibility;
      result.realExhibit = result.realExhibit && sectionVisibility.visibleInViewport;
      result.galleryInteraction = galleryInteraction;
      if (['mikhail-lermontov', 'sergei-yesenin'].includes(exhibit.poetId)) {
        await page.screenshot({
          path: 'qa-artifacts/museum-production/' + exhibit.poetId + '.png',
          fullPage: false,
        }).catch(() => undefined);
      }
      // Include errors and responses produced by actual gallery interaction,
      // not merely those collected before the user journey.
      result.runtimeEventsAfterProbe = await page.evaluate(() => window.__tlpMemoryDiagnostic || null);
      await Promise.all(pendingResponseHeaders);
      results.push(result);
    } catch (error) {
      await Promise.allSettled(pendingResponseHeaders);
      results.push({
        poetId: exhibit.poetId,
        revision: exhibit.revision,
        navigationStatus,
        testError: String(error),
        consoleErrors,
        pageErrors,
        failedRequests,
        relevantResponses,
      });
    } finally {
      await context.close();
    }
  }

  const expectedImagePaths = [...new Set(exhibits.flatMap((exhibit) => exhibit.expectedPhotoPaths))].sort();
  const allImagePaths = [...new Set(results.flatMap((result) => result.json?.photoPaths || []))].sort();
  const imageContext = await browser.newContext({ serviceWorkers: 'block' });
  const imagePage = await imageContext.newPage();
  let imageResults = [];
  try {
    await imagePage.goto(productionOrigin + '/poets/mikhail-lermontov/', { waitUntil: 'domcontentloaded', timeout: 45_000 });
    imageResults = await imagePage.evaluate(async (paths) => Promise.all(paths.map(async (path) => {
      const image = new Image();
      image.src = new URL(path, location.origin).href;
      try {
        await Promise.race([
          image.decode(),
          new Promise((_, reject) => setTimeout(() => reject(new Error('image decode timeout')), 12_000)),
        ]);
        return { path, ok: true, width: image.naturalWidth, height: image.naturalHeight };
      } catch (error) {
        return { path, ok: false, error: String(error) };
      }
    })), allImagePaths);
  } finally {
    await imageContext.close();
  }

  const moduleImportSuccessCount = results.filter((result) => result.moduleProbe?.ok).length;
  const sectionVisibleCount = results.filter((result) => result.sectionVisibility?.visibleInViewport).length;
  const navigationSuccessCount = results.filter((result) => result.navigationStatus === 200).length;
  const galleryInteractionCount = results.filter((result) => result.galleryInteraction?.opened && result.galleryInteraction?.closed).length;
  const loadingStateCount = results.filter((result) => result.pageState?.loadingVisible || result.pageState?.dataFailureVisible).length;
  const runtimeErrorCount = results.reduce((count, result) => count +
    (result.consoleErrors?.length || 0) +
    (result.pageErrors?.length || 0) +
    (result.failedRequests?.length || 0) +
    (result.runtimeEventsAfterProbe?.unhandledRejections?.length || 0) +
    (result.runtimeEventsAfterProbe?.preloadErrors?.length || 0), 0);
  const assetResponseIssues = results.flatMap((result) => {
    const responses = result.relevantResponses || [];
    const issues = [];
    const moduleJs = responses.filter((response) => /\/assets\/MemoryPlaces-[^/]+\.js(?:\?|$)/i.test(response.url || ''));
    const moduleCss = responses.filter((response) => /\/assets\/MemoryPlaces-[^/]+\.css(?:\?|$)/i.test(response.url || ''));
    const museumJson = responses.filter((response) => /\/data\/memory-places\/[^/]+\.json(?:\?|$)/i.test(response.url || ''));
    if (!moduleJs.some((response) => response.status === 200 && String(response.contentType || '').includes('javascript')))
      issues.push({ poetId: result.poetId, asset: 'MemoryPlaces JS', responses: moduleJs });
    if (!moduleCss.some((response) => response.status === 200 && String(response.contentType || '').startsWith('text/css')))
      issues.push({ poetId: result.poetId, asset: 'MemoryPlaces CSS', responses: moduleCss });
    if (!museumJson.some((response) => response.status === 200 && String(response.contentType || '').includes('application/json')))
      issues.push({ poetId: result.poetId, asset: 'revisioned museum JSON', responses: museumJson });
    return issues;
  });
  const report = {
    checkedAt: new Date().toISOString(),
    productionOrigin,
    authorCount: results.length,
    realExhibitCount: results.filter((result) => result.realExhibit).length,
    sectionVisibleCount,
    navigationSuccessCount,
    galleryInteractionCount,
    loadingStateCount,
    moduleImportSuccessCount,
    jsonSuccessCount: results.filter((result) => result.json?.ok).length,
    hydrationEventCount: results.filter((result) => result.hydrationEventReceived).length,
    renderedExhibitParityCount: results.filter((result) => result.renderedExhibitParity).length,
    renderedPlaceIdParityCount: results.filter((result) => result.renderedPlaceIdsMatch).length,
    renderedPlaceTitleParityCount: results.filter((result) => result.renderedPlaceTitlesMatch).length,
    placeIdParityCount: results.filter((result) => result.json?.placeIdsMatch).length,
    photoRecordParityCount: results.filter((result) => result.json?.photoRecordsMatch).length,
    photoPathParityCount: results.filter((result) => result.json?.expectedPathSetMatch).length,
    photoMetadataCompleteCount: results.filter((result) => result.json?.photoMetadataComplete).length,
    canonicalPayloadParityCount: results.filter((result) => result.json?.fullPayloadMatch).length,
    expectedImageCount: expectedImagePaths.length,
    imageCount: imageResults.length,
    imageDecodeSuccessCount: imageResults.filter((result) => result.ok).length,
    runtimeErrorCount,
    assetResponseIssues,
    results,
    imageResults,
  };
  await writeFile('qa-artifacts/museum-production/report.json', JSON.stringify(report, null, 2) + '\n');
  console.log('MUSEUM_PRODUCTION_DIAGNOSTIC=' + JSON.stringify({
    checkedAt: report.checkedAt,
    authorCount: report.authorCount,
    realExhibitCount: report.realExhibitCount,
    sectionVisibleCount: report.sectionVisibleCount,
    navigationSuccessCount: report.navigationSuccessCount,
    galleryInteractionCount: report.galleryInteractionCount,
    loadingStateCount: report.loadingStateCount,
    moduleImportSuccessCount: report.moduleImportSuccessCount,
    jsonSuccessCount: report.jsonSuccessCount,
    hydrationEventCount: report.hydrationEventCount,
    renderedExhibitParityCount: report.renderedExhibitParityCount,
    renderedPlaceIdParityCount: report.renderedPlaceIdParityCount,
    renderedPlaceTitleParityCount: report.renderedPlaceTitleParityCount,
    placeIdParityCount: report.placeIdParityCount,
    photoRecordParityCount: report.photoRecordParityCount,
    photoPathParityCount: report.photoPathParityCount,
    photoMetadataCompleteCount: report.photoMetadataCompleteCount,
    canonicalPayloadParityCount: report.canonicalPayloadParityCount,
    expectedImageCount: report.expectedImageCount,
    imageCount: report.imageCount,
    runtimeErrorCount: report.runtimeErrorCount,
    assetResponseIssues: report.assetResponseIssues,
    imageDecodeSuccessCount: report.imageDecodeSuccessCount,
    authors: results.map((result) => ({
      poetId: result.poetId,
      navigationStatus: result.navigationStatus,
      realExhibit: result.realExhibit,
      fallback: result.pageState?.fallbackVisible,
      jsonStatus: result.json?.status,
      moduleUrl: result.moduleProbe?.moduleUrl,
      moduleImportOk: result.moduleProbe?.ok,
      moduleError: result.moduleProbe?.error,
      failedRequests: result.failedRequests,
      consoleErrors: result.consoleErrors,
      pageErrors: result.pageErrors,
      sectionVisibility: result.sectionVisibility,
      galleryInteraction: result.galleryInteraction,
      preloadErrors: result.runtimeEventsAfterProbe?.preloadErrors,
      unhandledRejections: result.runtimeEventsAfterProbe?.unhandledRejections,
    })),
    failedImages: imageResults.filter((result) => !result.ok),
  }));

  expect(report.authorCount, 'the report must contain one result per canonical author').toBe(16);
  expect(results.map((result) => result.poetId), 'author results must be unique and retain canonical order').toEqual(exhibits.map((exhibit) => exhibit.poetId));
  expect(report.navigationSuccessCount, 'every canonical author route must return HTTP 200').toBe(16);
  expect(report.realExhibitCount, 'every public author page must render its real Memory Places exhibit; see museum-production/report.json').toBe(16);
  expect(report.loadingStateCount, 'no museum page may remain in loading or data-error state').toBe(0);
  expect(report.galleryInteractionCount, 'every author page gallery must open and close through real browser interaction').toBe(16);
  expect(report.expectedImageCount, 'the canonical gallery inventory must contain all 30 originals and preview derivatives').toBe(30);
  expect(report.imageCount, 'the live production JSON must expose every canonical original and preview path').toBe(report.expectedImageCount);
  expect(report.sectionVisibleCount, 'every museum exhibit must be visible in the viewport after scrolling').toBe(16);
  expect(report.moduleImportSuccessCount, 'the deployed MemoryPlaces JavaScript module must import on every author route').toBe(16);
  expect(report.jsonSuccessCount, 'all 16 revisioned museum JSON endpoints must match canonical content').toBe(16);
  expect(report.hydrationEventCount, 'every author page must dispatch its real corpus-hydrated event').toBe(16);
  expect(report.renderedExhibitParityCount, 'every author page must render the exact canonical exhibits').toBe(16);
  expect(report.renderedPlaceIdParityCount, 'rendered exhibit IDs and order must match the canonical inventory').toBe(16);
  expect(report.renderedPlaceTitleParityCount, 'rendered exhibit titles and order must match canonical content').toBe(16);
  expect(report.placeIdParityCount, 'production JSON place IDs and order must match the canonical inventory').toBe(16);
  expect(report.photoRecordParityCount, 'production photo records and per-place ordering must match canonical metadata').toBe(16);
  expect(report.photoPathParityCount, 'production photo and preview paths must match the canonical path set').toBe(16);
  expect(report.photoMetadataCompleteCount, 'every production photo must retain alt, caption, credit, source and license metadata').toBe(16);
  expect(report.canonicalPayloadParityCount, 'all live production exhibit JSON must exactly match the complete canonical payload').toBe(16);
  expect(report.imageDecodeSuccessCount, 'all production museum images and preview derivatives must decode').toBe(report.imageCount);
  expect(report.runtimeErrorCount, 'production museum routes must have no console, page, network, preload or unhandled-promise errors').toBe(0);
  expect(report.assetResponseIssues, 'the museum JavaScript, CSS and JSON must have successful HTTP and MIME responses').toEqual([]);
});
