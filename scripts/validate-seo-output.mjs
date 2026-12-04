import fs from 'node:fs';
import path from 'node:path';
import { poemOutputErrors } from './lib/poem-output-contract.mjs';

const DIST = path.resolve('dist');
const SITE_URL = 'https://thelegendarypoet.ru';
const failures = [];

function expect(condition, message) {
  if (!condition) failures.push(message);
}

function canonicalPublicPath(pathname) {
  if (pathname === '/') return '/';
  return pathname.endsWith('/') ? pathname : `${pathname}/`;
}

function read(relativePath) {
  const file = path.join(DIST, relativePath);
  expect(fs.existsSync(file), `missing dist/${relativePath}`);
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
}

function htmlForPath(pathname) {
  if (pathname === '/') return read('index.html');
  return read(path.join(pathname.replace(/^\//, ''), 'index.html'));
}

const sitemap = read('sitemap.xml');
const feed = read('feed.xml');
const robots = read('robots.txt');
const rootHtml = read('index.html');
const notFoundHtml = read('404.html');
const routeContract = JSON.parse(fs.readFileSync(path.resolve('src/routes/route-contract.json'), 'utf8'));

expect(sitemap.includes('xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"'), 'sitemap must declare the image namespace');
expect(sitemap.includes('<lastmod>'), 'sitemap must include truthful lastmod values');
expect(!sitemap.includes('<priority>') && !sitemap.includes('<changefreq>'), 'sitemap must not emit ignored priority/changefreq hints');
expect(feed.includes('xmlns="http://www.w3.org/2005/Atom"'), 'feed.xml must be an Atom feed');
expect(feed.includes(`rel="self" type="application/atom+xml" href="${SITE_URL}/feed.xml"`), 'feed must expose its canonical self URL');
expect(robots.includes(`Sitemap: ${SITE_URL}/sitemap.xml`), 'robots.txt must advertise the canonical sitemap');
expect(rootHtml.includes('rel="alternate" type="application/atom+xml"'), 'root HTML must advertise feed.xml');
expect(rootHtml.includes('name="google-site-verification"'), 'production HTML must include Google ownership verification');
expect(rootHtml.includes('name="yandex-verification"'), 'production HTML must include Yandex ownership verification');
const expectedHomeTitle = 'THE LEGENDARY POET — Поэзия, анализ, история';
expect(rootHtml.includes(`<title>${expectedHomeTitle}</title>`), 'root title must use the canonical em-dash brand separator');
expect(rootHtml.includes(`<meta property="og:title" content="${expectedHomeTitle}" />`), 'root Open Graph title must match the canonical homepage title');
expect(rootHtml.includes(`<meta name="twitter:title" content="${expectedHomeTitle}" />`), 'root Twitter title must match the canonical homepage title');

const feedEntryUrls = [...feed.matchAll(/<entry>[\s\S]*?<id>(https:\/\/thelegendarypoet\.ru\/(?:essays|music)\/[^<]+)<\/id>[\s\S]*?<\/entry>/g)]
  .map((match) => match[1]);
for (const urlString of feedEntryUrls) {
  expect(new URL(urlString).pathname.endsWith('/'), `feed entry URL must already be terminal: ${urlString}`);
}

const urls = [...sitemap.matchAll(/<loc>(https:\/\/thelegendarypoet\.ru[^<]*)<\/loc>/g)]
  .map((match) => match[1])
  .filter((url) => !/\.(?:jpg|jpeg|png|webp|svg)$/i.test(new URL(url).pathname));
const uniqueUrls = new Set(urls);
expect(urls.length > 10, 'sitemap must contain the public content surface');
expect(uniqueUrls.size === urls.length, 'sitemap URLs must be unique');

for (const urlString of uniqueUrls) {
  const url = new URL(urlString);
  expect(url.origin === SITE_URL, `non-canonical sitemap origin: ${urlString}`);
  expect(!url.pathname.endsWith('.html'), `HTML duplicate leaked into sitemap: ${url.pathname}`);
  expect(!url.search && !url.hash, `sitemap URL must not contain query/hash: ${urlString}`);
  expect(url.pathname === '/' || url.pathname.endsWith('/'), `sitemap URL must already be terminal: ${urlString}`);

  const html = htmlForPath(url.pathname);
  expect(html.includes(`<link rel="canonical" href="${urlString}" />`), `canonical mismatch for ${url.pathname}`);
  expect(html.includes(`<meta property="og:url" content="${urlString}" />`), `og:url mismatch for ${url.pathname}`);
  expect(!/<meta name="robots" content="[^"]*noindex/i.test(html), `sitemap route is noindex: ${url.pathname}`);
  const jsonLdMatch = html.match(/<script id="route-jsonld" type="application\/ld\+json">([\s\S]*?)<\/script>/);
  if (url.pathname === '/') {
    expect(html.includes('type="application/ld+json"'), 'root document must retain bootstrap structured data before hydration');
  } else {
    expect(Boolean(jsonLdMatch), `route structured data missing for ${url.pathname}`);
  }
  if (jsonLdMatch) {
    try {
      const jsonLd = JSON.parse(jsonLdMatch[1]);
      const graph = Array.isArray(jsonLd?.['@graph']) ? jsonLd['@graph'] : [];
      const webPage = graph.find((node) => node?.['@type'] === 'WebPage');
      expect(webPage?.url === urlString, `JSON-LD WebPage.url mismatch for ${url.pathname}`);
      expect(webPage?.['@id'] === `${urlString}#webpage`, `JSON-LD WebPage @id mismatch for ${url.pathname}`);
    } catch (error) {
      expect(false, `invalid route JSON-LD for ${url.pathname}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

for (const { from, to } of routeContract.redirects) {
  const aliasHtml = htmlForPath(from);
  const publicTarget = canonicalPublicPath(to);
  const canonicalTarget = `${SITE_URL}${publicTarget}`;
  expect(!uniqueUrls.has(`${SITE_URL}${from}`), `legacy alias leaked into sitemap: ${from}`);
  expect(aliasHtml.includes(`data-legacy-alias="${from}"`), `legacy alias marker missing for ${from}`);
  expect(aliasHtml.includes('<meta name="robots" content="noindex,follow" />'), `legacy alias must be noindex,follow: ${from}`);
  expect(aliasHtml.includes('<meta name="googlebot" content="noindex,follow" />'), `legacy alias googlebot policy mismatch: ${from}`);
  expect(aliasHtml.includes(`<meta name="tlp-legacy-alias-target" content="${publicTarget}" />`), `legacy alias target marker mismatch: ${from}`);
  expect(aliasHtml.includes(`<link rel="canonical" href="${canonicalTarget}" />`), `legacy alias canonical target mismatch: ${from}`);
  expect(aliasHtml.includes(`<meta http-equiv="refresh" content="0;url=${publicTarget}" />`), `legacy alias refresh target mismatch: ${from}`);
  expect(aliasHtml.includes(`window.location.replace(${JSON.stringify(publicTarget)})`), `legacy alias script target mismatch: ${from}`);
  expect(aliasHtml.includes(`<a href="${publicTarget}">Перейти к актуальной странице</a>`), `legacy alias fallback link missing: ${from}`);
}

function collectFiles(dir, predicate, relative = '') {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = path.join(relative, entry.name);
    if (entry.isDirectory()) results.push(...collectFiles(path.join(dir, entry.name), predicate, rel));
    else if (predicate(entry.name)) results.push(rel.replace(/\\/g, '/'));
  }
  return results;
}

const htmlFiles = collectFiles(DIST, name => name.endsWith('.html'));
const allowedRootHtml = /^(?:index|404|yandex_[a-z0-9_-]+)\.html$/i;
const duplicateRouteFiles = htmlFiles.filter((file) => !file.endsWith('/index.html') && !allowedRootHtml.test(file));
expect(duplicateRouteFiles.length === 0, `duplicate route HTML files found: ${duplicateRouteFiles.join(', ')}`);

// The deployment gate verifies actual emitted content and route admission,
// including a clean zero-approved baseline. Payloads are generated by prebuild.
const poemIndex = JSON.parse(fs.readFileSync(path.resolve('src/data/runtime/poemPages.generated.json'), 'utf8'));
const poemPolicy = JSON.parse(fs.readFileSync(path.resolve('src/data/poem-route-policy.json'), 'utf8'));
const manifest = JSON.parse(read('discovery-manifest.json'));
const payloadRoot = path.join(DIST, 'data/poem-pages');
const payloadFiles = fs.existsSync(payloadRoot) ? collectFiles(payloadRoot, () => true) : [];
failures.push(...poemOutputErrors({
  index: poemIndex, policy: poemPolicy, sitemapPaths: urls.map(url => new URL(url).pathname),
  manifestEntries: manifest.canonicalUrls, htmlFiles, payloadFiles, read,
  readGenerated: file => fs.readFileSync(path.resolve('public', file), 'utf8'),
}));

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#x27;');
}

const memoryRoot = path.resolve('public/data/memory-places');
const memoryFiles = fs.readdirSync(memoryRoot).filter(file => file.endsWith('.json')).sort();
const sitemapUrlBlocks = [...sitemap.matchAll(/<url>([\s\S]*?)<\/url>/g)].map(match => match[1]);
const authorPhotoSources = new Set();
let authorExhibitCount = 0;
let authorPhotoCount = 0;

for (const file of memoryFiles) {
  const poetId = file.replace(/\.json$/, '');
  const places = JSON.parse(fs.readFileSync(path.join(memoryRoot, file), 'utf8'));
  const routePath = '/poets/' + poetId + '/';
  const routeUrl = SITE_URL + routePath;
  const authorHtml = htmlForPath(routePath);
  const expectedPhotos = places.flatMap(place => place.photos || []);
  const figures = [...authorHtml.matchAll(/<figure\b[^>]*data-memory-photo="([^"]+)"/g)];
  const sitemapBlock = sitemapUrlBlocks.find(block => block.includes('<loc>' + routeUrl + '</loc>'));
  const sitemapImages = sitemapBlock
    ? [...sitemapBlock.matchAll(/<image:loc>([^<]+)<\/image:loc>/g)].map(match => match[1])
    : [];
  const manifestEntry = manifest.canonicalUrls.find(entry => entry.path === routePath);
  const manifestImages = manifestEntry?.images || [];

  expect(authorHtml.includes('data-poet-static-path="/poets/' + poetId + '"'), 'static author path marker missing: ' + poetId);
  expect(authorHtml.includes('data-poet-static-id="' + poetId + '"'), 'static author id marker missing: ' + poetId);
  expect(/<h1[^>]*>[^<]+<\/h1>/.test(authorHtml), 'static author H1 missing: ' + poetId);
  expect(authorHtml.includes('data-poet-short-bio'), 'static author short biography missing: ' + poetId);
  expect(authorHtml.includes('data-poet-full-bio'), 'static author full biography missing: ' + poetId);
  expect(authorHtml.includes('data-poet-poems'), 'static author poem-title index missing: ' + poetId);
  expect(!authorHtml.includes('data-poem-canonical'), 'unapproved poem body leaked into static author HTML: ' + poetId);
  expect(!authorHtml.includes('data-poem-reading-page'), 'standalone poem body leaked into static author HTML: ' + poetId);
  expect((authorHtml.match(/data-memory-place="/g) || []).length === places.length, 'Memory Places exhibit count mismatch: ' + poetId);
  expect(figures.length === expectedPhotos.length, 'Memory Places photo count mismatch: ' + poetId);

  for (const photo of expectedPhotos) {
    const source = escapeHtml(photo.src);
    expect(authorHtml.includes('data-memory-photo="' + source + '"'), 'static author photo marker missing: ' + poetId + ' ' + photo.src);
    expect(authorHtml.includes('src="' + source + '"'), 'static author image src missing: ' + poetId + ' ' + photo.src);
    expect(authorHtml.includes('data-memory-photo-credit="' + escapeHtml(photo.credit) + '"'), 'photo credit metadata missing: ' + poetId + ' ' + photo.src);
    expect(authorHtml.includes('data-memory-photo-source="' + escapeHtml(photo.source) + '"'), 'photo source metadata missing: ' + poetId + ' ' + photo.src);
    expect(authorHtml.includes('data-memory-photo-license="' + escapeHtml(photo.license) + '"'), 'photo license metadata missing: ' + poetId + ' ' + photo.src);
    expect(authorHtml.includes('data-memory-photo-license-url="' + escapeHtml(photo.licenseUrl) + '"'), 'photo license URL missing: ' + poetId + ' ' + photo.src);
    expect(authorHtml.includes(escapeHtml(photo.caption)), 'photo caption missing: ' + poetId + ' ' + photo.src);
    expect(!photo.preview || !authorHtml.includes(escapeHtml(photo.preview.src)), 'derivative preview must not be emitted as an additional author photo: ' + poetId);
    expect(!authorPhotoSources.has(photo.src), 'duplicate original author photo source: ' + photo.src);
    authorPhotoSources.add(photo.src);
  }

  expect(Boolean(sitemapBlock), 'author sitemap block missing: ' + poetId);
  expect(sitemapImages.length === expectedPhotos.length + 1, 'author sitemap image count mismatch: ' + poetId);
  expect(manifestImages.length === expectedPhotos.length + 1, 'author discovery-manifest image count mismatch: ' + poetId);
  expect(manifestEntry?.image?.loc === manifestImages[0]?.loc, 'author primary image must match first multi-image record: ' + poetId);

  for (const photo of expectedPhotos) {
    const absolute = SITE_URL + photo.src;
    expect(sitemapImages.includes(absolute), 'Memory Places photo absent from sitemap: ' + poetId + ' ' + photo.src);
    expect(manifestImages.some(image => image.loc === photo.src), 'Memory Places photo absent from discovery manifest: ' + poetId + ' ' + photo.src);
  }

  authorExhibitCount += places.length;
  authorPhotoCount += expectedPhotos.length;
}

expect(memoryFiles.length === 16, 'expected 16 author Memory Places JSON files, found ' + memoryFiles.length);
expect(authorExhibitCount === 16, 'expected 16 visible Memory Places exhibits, found ' + authorExhibitCount);
expect(authorPhotoCount === 29, 'expected 29 original Memory Places photos, found ' + authorPhotoCount);
expect(authorPhotoSources.size === 29, 'expected 29 unique original Memory Places sources, found ' + authorPhotoSources.size);

expect(/<meta name="robots" content="noindex,follow"\s*\/?>/.test(notFoundHtml), '404.html must be noindex,follow');
expect(notFoundHtml.includes('<title>Страница не найдена — THE LEGENDARY POET</title>'), '404.html must have a dedicated title');
expect(!notFoundHtml.includes('rel="canonical"'), '404.html must not canonicalize errors to the homepage');
expect(!notFoundHtml.includes('property="og:url"'), '404.html must not expose an og:url');
expect(!notFoundHtml.includes('id="route-jsonld"'), '404.html must not expose route-level structured data');

if (failures.length) {
  console.error('\nSEO output validation failed:');
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}

console.log(`SEO output validation passed: ${uniqueUrls.size} canonical URLs, ${routeContract.redirects.length} materialized legacy aliases, ${htmlFiles.length} HTML documents, Atom feed and noindex 404 verified.`);
