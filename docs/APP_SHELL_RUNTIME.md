# Application shell, route delivery, and scroll runtime

This document defines the integration boundary for navigation, lazy pages, persistent site chrome, scroll restoration, and deployment-chunk recovery.

## Persistent shell

`SiteLayout` is a pathless parent route. It owns long-lived interface systems:

- Header and navigation;
- Command Palette;
- Mobile Dock;
- Footer;
- visual backdrop and custom cursor;
- native route/hash scroll restoration;
- scroll-to-top control.

Page modules render through the nested route outlet. Adding a page must not duplicate `SiteLayout` around the new route. Recreating the shell on every pathname resets listeners, animation state, command UI, and scroll infrastructure and makes future integrations increasingly fragile.

The audio provider remains above the router and the audio chrome remains outside page-level error boundaries. A broken article or route chunk must not stop an active MP3 or remove its controls.

## Route contract and lazy runtime

`src/routes/route-contract.json` is the single machine-readable owner of route ids, paths, page modules, explicit legacy redirects, sitemap participation, route-audit role, prefetch eligibility, and per-route build budgets. `src/routes/routeModules.ts` binds that contract to cached dynamic importers and one page component per route. `App.tsx`, sitemap generation, route QA, and build-budget validation consume the same contract instead of maintaining parallel path lists.

Each page has:

- one cached dynamic importer;
- one page component that renders at once when its module is loaded and suspends otherwise;
- one route pattern used for intent prefetch;
- one stable recovery ID.

Do not add eager page imports or manual route paths to `App.tsx`. New pages and redirects must be registered in `route-contract.json`; the runtime and validators must fail when its importer, module, sitemap, QA, or budget ownership drifts. Unknown `/articles/:id` URLs reach the normal NotFound boundary; only named historical URLs may redirect.

## First load

Each prerendered document lists its own route chunk, styles and hero image next to the entry (`scripts/route-critical-assets.mjs`, checked by `validate:seo-output`). The hero image is declared last with `fetchpriority="high"`: it queues behind the scripts, but ahead of card images that the rendered page requests. The shell paints first; `loadInitialRoute` then mounts the page once.

Do not bring `React.lazy` back for route pages. In production it suspends even for a downloaded module, and React keeps a committed fallback for about 300 ms. The same delay follows when a page suspends as a whole on its data: a page that cannot render without data exports `loadData`, which `loadInitialRoute` awaits, and data that only one section needs belongs to a `Suspense` around that section.

## Intent prefetch

Internal `Link` and `NavLink` warm a destination only after deliberate intent:

- keyboard focus;
- pointer hover;
- touch start.

Prefetch is disabled when the browser is offline, Data Saver is enabled, or the effective connection is 2G/slow-2G. Background prefetch failures are silent and never reload the page.

The route importer caches its current promise. Repeated hover or focus cannot create duplicate requests for the same chunk.

## Deployment recovery

A visitor can keep an older HTML document open while a new deployment replaces hashed JavaScript assets. Navigation can then fail with a stale chunk URL.

The render loader:

1. classifies only known dynamic-import and CSS-preload failures;
2. retries the same route once after a short delay;
3. when still online and still failing, performs one controlled document reload;
4. records the recovery attempt in session storage for 45 seconds;
5. falls through to the page error boundary instead of entering a reload loop.

A successful page load clears its recovery marker.

## Loading and page failure states

`SiteLayout`'s persistent `main` reserves at least one full viewport (`min-h-screen`, 100vh) in loading, ready and page-error states. The header is fixed, so its height is not subtracted from this in-flow reservation. Footer stays in normal flow below that first viewport and remains accessible by scrolling; it is never conditionally hidden to suppress layout shifts. This also covers short pages without per-route spacer rules.

`RouteLoadingShell` controls only its skeleton's internal layout and reduced-motion-safe animation, not the page's viewport reservation. Cold, delayed SPA and warm routes, short content and page errors are guarded in `qa/shell-noise-singleton.spec.mjs`. Reservation prevents the observed loading-to-content footer shift; it is not a guarantee against unrelated font, media or page-level CLS.

The page-scoped `ErrorBoundary` distinguishes:

- offline loading failure;
- stale or unavailable route chunk;
- a general page render error.

Recovery offers a real reload and a route back to the home page. Stack traces and implementation details are not exposed publicly.

## Focus and announcements

The main content element is programmatically focusable. After a pathname change:

- the page title is announced in a polite live region;
- focus moves to the main content without changing scroll position;
- the first document load is not interrupted.

Query-only filter changes do not steal focus.

## Scroll behavior

Ordinary wheel, trackpad and touch movement belongs to the browser on every pointer class.
The component name `SmoothScroll` is retained for route restoration, not a global interpolation engine.
The checked ownership projection below comes from `docs/project-contract.json`;
its validator enforces the actual native-scroll behavior and rejects wheel interception.

<!-- runtime-facts:scroll:start -->
| Contract field | Value |
| --- | --- |
| `runtime.scrollMode` | `native` |
| `runtime.scrollCoordinator` | `src/components/SmoothScroll.tsx` |
| `runtime.scrollUtilities` | `src/utils/smoothScroll.ts` |
| `runtime.scrollValidator` | `scripts/validate-scroll-runtime.ts` |
<!-- runtime-facts:scroll:end -->

The scroll runtime owns browser history restoration:

- PUSH navigation starts at the top;
- POP navigation restores the saved position for that history entry;
- stored positions are bounded to 80 entries;
- hash targets are retried while lazy page content mounts;
- malformed percent-encoded hashes cannot throw;
- hash navigation compensates for the fixed header and focuses the resolved target without a second scroll;
- explicit anchor/scroll-to-top commands use native browser scrolling, with animation disabled under reduced motion.

## Custom cursor

The custom cursor is enabled only for fine pointers when reduced motion and forced colors are both inactive. The native pointer is hidden only after the custom cursor has received a real position.

Pointer coordinates live in Framer Motion values rather than React state. A 120 Hz mouse must not trigger 120 React renders per second in the persistent shell.

The 3D Hall always keeps the native pointer.

## Build budgets

Vite emits `dist/.vite/manifest.json`. `validate:build-output` requires:

- exactly one HTML production entry;
- all registered pages as dynamic entries;
- at least ten distinct route chunks;
- no route chunk in the eager entry dependency graph;
- a raw entry budget of 665,000 bytes;
- route-specific raw budgets declared in `route-contract.json`;
- a raw per-JavaScript-file budget of 665,000 bytes;
- total raw JavaScript below 1,800,000 bytes;
- total raw CSS below 300,000 bytes.

Budgets are intentionally conservative ceilings, not performance targets. When a route approaches a ceiling, split the heavy feature inside that route instead of raising the limit without investigation.

## Required checks

Run after navigation or shell changes:

```bash
npm run validate:app-shell
npm run typecheck
npm run build
npm run validate:build-output
```

The complete CI additionally runs all content, music, audio-session, archive, community, literary-style, sitemap, prerender, and generated-output checks.

## Fixed chrome geometry

`index.css` owns `--tlp-header-row-height` and border-inclusive
`--tlp-header-height`; Header and reading progress consume these tokens.
The Hall viewport reserves that header height and consumes the existing dock/audio
clearance from `audio-player.css` (dock measurement still belongs to MobileDock).
Its scene uses minimum rather than fixed height: short screens retain normal
scroll access to readable content and controls instead of clipping them.
