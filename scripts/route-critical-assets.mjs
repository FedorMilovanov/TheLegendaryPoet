// Exact critical requests for one prerendered document.
//
// The application is client-rendered and every page is a lazy route. Without
// these links the browser learns about the route chunk only after the entry
// bundle has been downloaded and executed, and about the hero image only after
// the route chunk has rendered. Both facts are already known at build time, so
// the document states them. Nothing here is guessed: chunks come from the Vite
// manifest, and the hero image is the one the page component renders.

const MARKER = 'data-route-critical';

export function findEntryKey(manifest) {
  const entries = Object.keys(manifest).filter((key) => manifest[key].isEntry === true);
  if (entries.length !== 1) throw new Error(`route-critical: expected one entry in the manifest, found ${entries.length}`);
  return entries[0];
}

/** Static import closure in dependency-first discovery order. */
function staticClosure(manifest, startKey) {
  const seen = new Set();
  const queue = [startKey];
  while (queue.length) {
    const key = queue.shift();
    if (seen.has(key)) continue;
    const chunk = manifest[key];
    if (!chunk) throw new Error(`route-critical: manifest has no chunk "${key}"`);
    seen.add(key);
    queue.push(...(chunk.imports ?? []));
  }
  return seen;
}

/** Separate chunks a page waits for through its `loadData` export. */
const REQUIRED_WITH_PAGE = {
  'src/pages/PoetDetailPage.tsx': ['src/components/poet-detail/PoemCard.tsx'],
};

/** Chunks and styles the route needs that the entry document does not already load. */
export function collectRouteAssets(manifest, routeModule) {
  const routeKey = Object.keys(manifest).find((key) => key === routeModule || manifest[key].src === routeModule);
  if (!routeKey) throw new Error(`route-critical: route module is absent from the manifest: ${routeModule}`);
  const eager = staticClosure(manifest, findEntryKey(manifest));
  const eagerCss = new Set([...eager].flatMap((key) => manifest[key].css ?? []));
  const required = [routeKey, ...(REQUIRED_WITH_PAGE[routeModule] ?? [])];
  const keys = [...new Set(required.flatMap((key) => [...staticClosure(manifest, key)]))].filter((key) => !eager.has(key));
  return {
    js: [...new Set(keys.map((key) => manifest[key].file))],
    css: [...new Set(keys.flatMap((key) => manifest[key].css ?? []))].filter((file) => !eagerCss.has(file)),
  };
}

/** Public base the build was produced for, read from the emitted entry script. */
export function publicBase(template, manifest) {
  const file = manifest[findEntryKey(manifest)].file;
  const source = [...template.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)].map((match) => match[1]).find((src) => src.endsWith(file));
  if (!source) throw new Error(`route-critical: built template does not load the manifest entry ${file}`);
  return source.slice(0, -file.length);
}

/** Prerender can run repeatedly over one dist, and the home document is also the template. */
export function stripRouteCritical(html) {
  return html.replace(new RegExp(`\\s*<link\\b[^>]*\\s${MARKER}\\s*/?>`, 'g'), '');
}

function attribute(value) {
  return String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

export function injectRouteCritical(html, { manifest, routeModule, heroImage }) {
  const base = publicBase(html, manifest);
  const { js, css } = collectRouteAssets(manifest, routeModule);
  const links = [
    // `crossorigin` has to match the request Vite issues for the same file;
    // otherwise the browser would download it a second time.
    ...css.map((file) => `<link rel="preload" as="style" crossorigin href="${attribute(base + file)}" ${MARKER} />`),
    ...js.map((file) => `<link rel="modulepreload" crossorigin href="${attribute(base + file)}" ${MARKER} />`),
  ];
  // High, and declared last: the image queues behind the scripts that paint it,
  // but ahead of the cards and decoration requested once the page has rendered.
  if (heroImage && !/^(?:https?:)?\/\//i.test(heroImage)) {
    links.push(`<link rel="preload" as="image" fetchpriority="high" href="${attribute(base + heroImage.replace(/^\//, ''))}" ${MARKER} />`);
  }
  if (!links.length) return html;
  return html.replace('</head>', `    ${links.join('\n    ')}\n  </head>`);
}
