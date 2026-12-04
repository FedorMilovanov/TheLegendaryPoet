import { musicPageTitle, musicPageDescription } from '../src/data/poetryCollections.ts';
// Prerender route-specific HTML so crawlers and unfurl bots receive complete
// metadata in the first 200 response without executing JavaScript.
import fs from 'node:fs';
import path from 'node:path';
import { getAllEssays } from '../src/data/essays/index.ts';
import { allMusicTracks, musicTracks, poets } from '../src/data/poets.ts';
import { siteConfig } from '../src/config/site.ts';
import { canonicalRoutePath, canonicalRouteUrl } from '../src/routes/publicUrl.ts';
import { poets as canonicalPoets } from '../src/data/library/index.ts';
import { buildPoemRouteCatalog } from './lib/poem-discovery.mjs';
import { buildPoemPageModel } from '../src/lib/poemPageModel.ts';
import { assertPoemStaticAdmission, renderPoemStaticBody } from './lib/poem-static-document.tsx';
import { renderAuthorStaticBody } from './lib/poet-static-document.tsx';
import {
  buildArticlePageSchema,
  buildMusicPageSchema,
  buildPoetPageSchema,
  buildWebPageSchema,
} from '../src/lib/seoSchema.ts';

const SITE_URL = siteConfig.url;
const DIST = path.resolve('dist');
const PUBLIC = path.resolve('public');
const DEFAULT_OG_IMAGE = `${SITE_URL}/og-image.jpg`;
const discoveryPolicy = JSON.parse(fs.readFileSync(path.resolve('src/routes/discovery-policy.json'), 'utf8'));
const routeContract = JSON.parse(fs.readFileSync(path.resolve('src/routes/route-contract.json'), 'utf8'));
const template = fs.readFileSync(path.join(DIST, 'index.html'), 'utf8');

function policyFor(state) {
  const policy = discoveryPolicy.states[state];
  if (!policy) throw new Error(`Unknown discovery state: ${state}`);
  return policy;
}

function stateForStaticPath(routePath) {
  const route = routeContract.routes.find((candidate) => candidate.path === routePath);
  if (!route) throw new Error(`No route-contract entry for prerendered static path: ${routePath}`);
  return route.discoveryState;
}

function absUrl(pathOrUrl) {
  if (!pathOrUrl || pathOrUrl === '/og-image.jpg') return DEFAULT_OG_IMAGE;
  if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl;
  const publicPath = path.resolve(PUBLIC, pathOrUrl.replace(/^\//, ''));
  if (!fs.existsSync(publicPath)) {
    console.warn(`prerender: missing image ${pathOrUrl}; using default OG image`);
    return DEFAULT_OG_IMAGE;
  }
  return `${SITE_URL}${pathOrUrl.startsWith('/') ? '' : '/'}${pathOrUrl}`;
}

function imageMime(url) {
  const pathname = url.split(/[?#]/, 1)[0].toLowerCase();
  if (pathname.endsWith('.png')) return 'image/png';
  if (pathname.endsWith('.webp')) return 'image/webp';
  if (pathname.endsWith('.svg')) return 'image/svg+xml';
  return 'image/jpeg';
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function jsonForHtml(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

function replaceMeta(html, selector, value) {
  const escaped = escapeHtml(value);
  const expression = selector.kind === 'property'
    ? new RegExp(`<meta property="${selector.key}" content="[^"]*"\\s*\\/?>`)
    : new RegExp(`<meta name="${selector.key}" content="[^"]*"\\s*\\/?>`);
  const tag = selector.kind === 'property'
    ? `<meta property="${selector.key}" content="${escaped}" />`
    : `<meta name="${selector.key}" content="${escaped}" />`;
  return expression.test(html) ? html.replace(expression, tag) : html.replace('</head>', `    ${tag}\n  </head>`);
}

function renderPage({
  title,
  description,
  routePath,
  image,
  imageAlt,
  type = 'website',
  publishedTime,
  modifiedTime,
  author,
  discoveryState = 'ready',
  robots,
  jsonLd,
}) {
  const policy = policyFor(discoveryState);
  const robotsValue = robots || policy.robots;
  const url = canonicalRouteUrl(SITE_URL, routePath);
  const img = absUrl(image);
  const resolvedImageAlt = imageAlt || title;
  let html = template;

  html = html.replace(/<title>.*?<\/title>/, `<title>${escapeHtml(title)}</title>`);
  html = replaceMeta(html, { kind: 'name', key: 'description' }, description);
  html = replaceMeta(html, { kind: 'name', key: 'robots' }, robotsValue);
  html = replaceMeta(html, { kind: 'name', key: 'googlebot' }, robotsValue);
  if (policy.canonical === 'self') html = html.replace(/<link rel="canonical" href="[^"]*"\s*\/?>/, `<link rel="canonical" href="${escapeHtml(url)}" />`);
  else html = html.replace(/\s*<link rel="canonical" href="[^"]*"\s*\/?>/, '');
  html = replaceMeta(html, { kind: 'property', key: 'og:type' }, type);
  html = replaceMeta(html, { kind: 'property', key: 'og:title' }, title);
  html = replaceMeta(html, { kind: 'property', key: 'og:description' }, description);
  if (policy.ogUrl === 'self') html = replaceMeta(html, { kind: 'property', key: 'og:url' }, url);
  else html = html.replace(/\s*<meta property="og:url" content="[^"]*"\s*\/?>/, '');
  html = replaceMeta(html, { kind: 'property', key: 'og:image' }, img);
  html = replaceMeta(html, { kind: 'property', key: 'og:image:secure_url' }, img);
  html = replaceMeta(html, { kind: 'property', key: 'og:image:type' }, imageMime(img));
  html = replaceMeta(html, { kind: 'property', key: 'og:image:alt' }, resolvedImageAlt);
  html = replaceMeta(html, { kind: 'name', key: 'twitter:card' }, 'summary_large_image');
  html = replaceMeta(html, { kind: 'name', key: 'twitter:title' }, title);
  html = replaceMeta(html, { kind: 'name', key: 'twitter:description' }, description);
  html = replaceMeta(html, { kind: 'name', key: 'twitter:image' }, img);
  html = replaceMeta(html, { kind: 'name', key: 'twitter:image:alt' }, resolvedImageAlt);

  // Width and height on the root social image must not be copied to portraits or
  // other route-specific artwork with different dimensions.
  if (img !== DEFAULT_OG_IMAGE) {
    html = html
      .replace(/\s*<meta property="og:image:width" content="[^"]*"\s*\/?>/, '')
      .replace(/\s*<meta property="og:image:height" content="[^"]*"\s*\/?>/, '');
  }

  const extraHead = [];
  if (type === 'article') {
    if (publishedTime) extraHead.push(`<meta property="article:published_time" content="${escapeHtml(publishedTime)}" />`);
    if (modifiedTime) extraHead.push(`<meta property="article:modified_time" content="${escapeHtml(modifiedTime)}" />`);
    if (author) extraHead.push(`<meta property="article:author" content="${escapeHtml(author)}" />`);
  }
  if (policy.schema && jsonLd) extraHead.push(`<script id="route-jsonld" type="application/ld+json">${jsonForHtml(jsonLd)}</script>`);
  if (extraHead.length) html = html.replace('</head>', `    ${extraHead.join('\n    ')}\n  </head>`);
  return html;
}

function writeRoute(routePath, html) {
  const rel = routePath.replace(/^\//, '');
  if (!rel || rel.includes('..') || rel.endsWith('.html')) throw new Error(`Invalid prerender route: ${routePath}`);
  const outDir = path.join(DIST, rel);
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'index.html'), html);
}

function writeNotFound() {
  const policy = policyFor('not-found');
  const title = policy.title;
  const description = policy.description;
  let html = template;
  html = html.replace(/<title>.*?<\/title>/, `<title>${title}</title>`);
  html = replaceMeta(html, { kind: 'name', key: 'description' }, description);
  html = replaceMeta(html, { kind: 'name', key: 'robots' }, policy.robots);
  html = replaceMeta(html, { kind: 'name', key: 'googlebot' }, policy.robots);
  html = replaceMeta(html, { kind: 'property', key: 'og:title' }, title);
  html = replaceMeta(html, { kind: 'property', key: 'og:description' }, description);
  html = replaceMeta(html, { kind: 'name', key: 'twitter:title' }, title);
  html = replaceMeta(html, { kind: 'name', key: 'twitter:description' }, description);
  html = html
    .replace(/\s*<link rel="canonical" href="[^"]*"\s*\/?>/, '')
    .replace(/\s*<meta property="og:url" content="[^"]*"\s*\/?>/, '')
    .replace(/\s*<script id="route-jsonld" type="application\/ld\+json">[\s\S]*?<\/script>/, '');
  fs.writeFileSync(path.join(DIST, '404.html'), html);
}

function pageBreadcrumbs(sectionName, sectionPath, currentName, currentPath) {
  return [
    { name: 'Главная', path: '/' },
    ...(sectionPath ? [{ name: sectionName, path: sectionPath }] : []),
    { name: currentName, path: currentPath },
  ];
}

async function main() {
  let count = 0;
  const essays = getAllEssays();

  for (const essay of essays) {
    const routePath = `/essays/${essay.slug}`;
    const poet = essay.poetId ? poets.find((candidate) => candidate.id === essay.poetId) : undefined;
    const title = `${essay.title} — THE LEGENDARY POET`;
    const breadcrumbs = pageBreadcrumbs('Статьи', '/articles', essay.title, routePath);
    writeRoute(routePath, renderPage({
      title,
      description: essay.excerpt,
      routePath,
      image: essay.cover,
      imageAlt: essay.coverAlt || essay.title,
      type: 'article',
      publishedTime: essay.date,
      modifiedTime: essay.dateModified || essay.date,
      author: essay.author,
      jsonLd: buildArticlePageSchema({
        title: essay.title,
        description: essay.excerpt,
        routePath,
        path: routePath,
        image: essay.cover,
        author: essay.author,
        tags: essay.tags,
        datePublished: essay.date,
        dateModified: essay.dateModified || essay.date,
        breadcrumbs,
        poet: poet ? { id: poet.id, name: poet.fullName || poet.name } : undefined,
      }),
    }));
    count++;
  }

  const poemPolicy = JSON.parse(fs.readFileSync(path.resolve('src/data/poem-route-policy.json'), 'utf8'));
  const poemCatalog = buildPoemRouteCatalog(canonicalPoets, poemPolicy, canonicalRoutePath);
  const poemPages = poemCatalog.filter(row => row.eligible).map(row => {
    const page = buildPoemPageModel(row, poemCatalog, allMusicTracks);
    if (!page) throw new Error('Eligible poem has no reading model: ' + row.poemId);
    return page;
  });
  const inventory = JSON.parse(fs.readFileSync(path.join(PUBLIC, 'discovery-manifest.json'), 'utf8'));
  assertPoemStaticAdmission(poemPages, routeContract.routes, inventory.canonicalUrls);
  const poemIndex = JSON.parse(fs.readFileSync(path.resolve('src/data/runtime/poemPages.generated.json'), 'utf8'));
  if (poemIndex.schemaVersion !== 1 || Object.keys(poemIndex.pages).length !== poemPages.length
      || poemPages.some(page => poemIndex.pages[page.path] !== page.poemId)) {
    throw new Error('Author links and standalone browser index differ');
  }

  const memoryPhotoSources = new Set();
  let memoryPlaceCount = 0;
  let memoryPhotoCount = 0;

  for (const poet of poets) {
    const routePath = `/poets/${poet.id}`;
    const title = `${poet.name} — биография, стихи и анализ — THE LEGENDARY POET`;
    const breadcrumbs = pageBreadcrumbs('Поэты', '/poets', poet.name, routePath);
    const head = renderPage({
      title,
      description: poet.shortBio,
      routePath,
      image: poet.photo,
      imageAlt: `Портрет: ${poet.fullName || poet.name}`,
      jsonLd: buildPoetPageSchema({
        title,
        description: poet.shortBio,
        path: routePath,
        image: poet.photo,
        breadcrumbs,
        poet,
      }),
    });
    const canonicalPoet = canonicalPoets.find(item => item.id === poet.id);
    if (!canonicalPoet) throw new Error('Missing canonical author: ' + poet.id);
    const memoryPath = path.join(PUBLIC, 'data', 'memory-places', `${poet.id}.json`);
    if (!fs.existsSync(memoryPath)) throw new Error('Missing canonical Memory Places payload: ' + poet.id);
    const memoryPlaces = JSON.parse(fs.readFileSync(memoryPath, 'utf8'));
    if (!Array.isArray(memoryPlaces) || memoryPlaces.length === 0) throw new Error('Empty Memory Places payload: ' + poet.id);
    for (const place of memoryPlaces) {
      if (place.poetId !== poet.id || !Array.isArray(place.photos) || place.photos.length === 0) {
        throw new Error('Invalid author-scoped Memory Places record: ' + poet.id);
      }
      memoryPlaceCount++;
      for (const photo of place.photos) {
        if (memoryPhotoSources.has(photo.src)) throw new Error('Duplicate original Memory Places image source: ' + photo.src);
        memoryPhotoSources.add(photo.src);
        memoryPhotoCount++;
      }
    }
    writeRoute(routePath, renderAuthorStaticBody(head, canonicalPoet, memoryPlaces, poemIndex));
    count++;
  }

  if (poets.length !== 16 || memoryPlaceCount !== 16 || memoryPhotoCount !== 29 || memoryPhotoSources.size !== 29) {
    throw new Error(`Author first-response inventory mismatch: ${poets.length} authors, ${memoryPlaceCount} exhibits, ${memoryPhotoCount} original photos`);
  }

  for (const page of poemPages) {
    const head = renderPage({
      title: page.title, description: page.description, routePath: page.path,
      image: page.image, imageAlt: 'Портрет: ' + page.authorName, jsonLd: page.schema,
    });
    writeRoute(page.path, renderPoemStaticBody(head, page));
    count++;
  }

  for (const track of allMusicTracks) {
    const routePath = `/music/${track.id}`;
    const imagePath = track.wideCoverUrl || track.coverUrl;
    const title = `${track.title} — ${track.poet} — THE LEGENDARY POET`;
    const description = track.description || 'Музыкальная публикация проекта THE LEGENDARY POET.';
    const breadcrumbs = pageBreadcrumbs('Музыка', '/music', track.title, routePath);
    writeRoute(routePath, renderPage({
      title,
      description,
      routePath,
      image: imagePath,
      imageAlt: `Обложка: ${track.title} — ${track.poet}`,
      type: track.availability === 'published' ? 'music.song' : 'website',
      discoveryState: track.availability === 'published' ? 'ready' : 'noindex',
      jsonLd: buildMusicPageSchema({ title, description, path: routePath, image: imagePath, breadcrumbs, track }),
    }));
    count++;
  }

  const featuredTrack = musicTracks.find((track) => track.featured) || musicTracks[0];
  const staticPages = [
    {
      routePath: '/poets',
      title: 'Русские поэты: биографии, стихи и анализ — THE LEGENDARY POET',
      description: 'Каталог русских поэтов: биографии, стихотворения, исторический контекст и литературный анализ от Пушкина и Лермонтова до Блока, Есенина и Маяковского.',
    },
    {
      routePath: '/ratings',
      title: 'Рейтинг русских поэтов — THE LEGENDARY POET',
      description: 'Сводный читательский рейтинг русских поэтов: оценки, комментарии и прозрачная методика.',
    },
    {
      routePath: '/articles',
      title: 'Исследования и большие статьи о поэтах — THE LEGENDARY POET',
      description: 'Документальные биографии и исследования русской поэзии с открытой библиографией, проверенными формулировками и редакционными иллюстрациями.',
    },
    {
      routePath: '/music',
      title: musicPageTitle,
      description: musicPageDescription,
      image: featuredTrack?.wideCoverUrl || featuredTrack?.coverUrl,
    },
    {
      routePath: '/about',
      title: 'О проекте — THE LEGENDARY POET',
      description: 'THE LEGENDARY POET — независимый редакторский проект о русской поэзии, истории и культуре с осторожным христианским анализом.',
    },
    {
      routePath: '/editorial-policy',
      title: 'Редакционная политика и исправления — THE LEGENDARY POET',
      description: 'Как THE LEGENDARY POET проверяет факты, оформляет источники, обозначает реконструкции и исправляет ошибки.',
    },
    {
      routePath: '/privacy',
      title: 'Политика конфиденциальности — THE LEGENDARY POET',
      description: 'Какие технические данные использует THE LEGENDARY POET, как работает аналитика и как управлять согласием.',
    },
    {
      routePath: '/hall',
      title: 'Зал Поэтов — в разработке — THE LEGENDARY POET',
      description: 'Иммерсивный Зал Русской Поэзии сейчас в разработке.',
      robots: 'noindex,follow',
    },
    {
      routePath: '/archive',
      title: 'Мой архив — THE LEGENDARY POET',
      description: 'Личная коллекция сохранённых стихотворений и музыкальных сессий.',
      robots: 'noindex,nofollow',
    },
  ];

  for (const page of staticPages) {
    const breadcrumbs = pageBreadcrumbs('', '', page.title.split(' — ')[0], page.routePath);
    writeRoute(page.routePath, renderPage({
      ...page,
      discoveryState: stateForStaticPath(page.routePath),
      jsonLd: buildWebPageSchema({
        title: page.title,
        description: page.description,
        path: page.routePath,
        image: page.image,
        breadcrumbs,
      }),
    }));
    count++;
  }

  writeNotFound();
  console.log(`prerender: wrote ${count} canonical route documents plus a dedicated noindex 404`);
}

main();
