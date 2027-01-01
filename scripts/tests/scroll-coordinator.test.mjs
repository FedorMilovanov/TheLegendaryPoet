import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const source = readFileSync(new URL('../../src/components/SmoothScroll.tsx', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: {
  module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
} }).outputText;

// Load the real shared fragment decoder; only pause ownership is stubbed.
const utilitySource = readFileSync(new URL('../../src/utils/smoothScroll.ts', import.meta.url), 'utf8');
const utilityCompiled = ts.transpileModule(utilitySource, { compilerOptions: {
  module: ts.ModuleKind.CommonJS,
} }).outputText;
const passageSource = readFileSync(new URL('../../src/utils/sharedPassage.ts', import.meta.url), 'utf8');
const passageCompiled = ts.transpileModule(passageSource, { compilerOptions: {
  module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
} }).outputText;
const bookmarkSource = readFileSync(new URL('../../src/utils/readingBookmark.ts', import.meta.url), 'utf8');
const bookmarkCompiled = ts.transpileModule(bookmarkSource, { compilerOptions: {
  module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
} }).outputText;

// Execute the actual coordinator, retaining hook refs/effect cleanup and an
// explicitly delayed animation frame. No browser timing or source-string check.
function coordinator() {
  const refs = [], effects = [], frames = new Map(), calls = [], events = [], listeners = new Map();
  let anchorDocumentY = 300, anchorAvailable = true, activeObserver = null;
  let maxY = Infinity, paused = false, readingFlow = null;
  const documentListeners = new Map();
  let focusRequests = 0, focusCancels = 0;
  let refIndex = 0, effectIndex = 0, nextFrame = 0, nextTimer = 0;
  const timers = new Map(), historyWrites = [];
  let location = { key: 'first', pathname: '/essay', search: '', hash: '' }, navigation = 'POP';
  const window = {
    history: {
      scrollRestoration: 'auto',
      state: null,
      replaceState(state) { this.state = state; historyWrites.push(state); },
    },
    location: { pathname: '/essay', search: '', hash: '', href: '/essay' },
    scrollY: 0, scrollX: 0, innerHeight: 900,
    crypto: { randomUUID: () => 'new-native-key' },
    matchMedia: () => ({ matches: true }),
    addEventListener(type, callback) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(callback);
    },
    removeEventListener(type, callback) { listeners.get(type)?.delete(callback); },
    emit(type, detail) { for (const callback of listeners.get(type) ?? []) callback({ type, detail, ...detail }); },
    setTimeout(callback) { timers.set(++nextTimer, callback); return nextTimer; },
    clearTimeout(id) { timers.delete(id); },
    dispatchEvent(event) { events.push(event.type); this.emit(event.type); return true; },
    scrollTo(options) { calls.push(options.top); this.scrollY = Math.min(options.top, maxY); this.emit('scroll'); },
  };
  const descendant = {}, mainLandmark = {};
  const target = { isConnected: true, closest: () => null, contains: node => node === target || node === descendant, getBoundingClientRect: () => ({ top: anchorDocumentY - window.scrollY }) };
  const document = {
    body: {},
    activeElement: null,
    documentElement: { classList: { remove() {} } },
    getElementById: (id) => id === 'main-content' ? mainLandmark : id === 'target' && anchorAvailable ? target : null,
    querySelectorAll: selector => selector === '[data-reading-flow]' && readingFlow ? [readingFlow] : [],
    addEventListener(type, callback) {
      if (!documentListeners.has(type)) documentListeners.set(type, new Set());
      documentListeners.get(type).add(callback);
    },
    removeEventListener(type, callback) { documentListeners.get(type)?.delete(callback); },
  };
  const scrollUtilities = {};
  vm.runInNewContext(utilityCompiled, { exports: scrollUtilities, window, document });
  const utility = { ...scrollUtilities, isSmoothScrollPaused: () => paused };
  const sharedPassage = {};
  vm.runInNewContext(passageCompiled, { exports: sharedPassage, window, document });
  const bookmark = {};
  vm.runInNewContext(bookmarkCompiled, {
    exports: bookmark, window, document,
    require(name) {
      if (name === './smoothScroll') return utility;
      throw new Error('Unexpected bookmark import: ' + name);
    },
  });
  const exports = {};
  vm.runInNewContext(compiled, {
    exports, window, document,
    Event: class { constructor(type) { this.type = type; } },
    MutationObserver: class { constructor(callback) { this.callback = callback; } observe() { activeObserver = this; } disconnect() { if (activeObserver === this) activeObserver = null; } },
    requestAnimationFrame: (callback) => { frames.set(++nextFrame, callback); return nextFrame; },
    cancelAnimationFrame: (id) => frames.delete(id),
    require: (name) => {
      if (name === 'react') return {
        useRef(value) { return refs[refIndex++] ??= { current: value }; },
        useEffect: registerEffect,
        useLayoutEffect: registerEffect,
      };
      if (name.endsWith('/smoothScroll')) return utility;
      if (name.endsWith('/sharedPassage')) return sharedPassage;
      if (name.endsWith('/readingBookmark')) return bookmark;
      if (name === 'react-router') return { useLocation: () => location, useNavigationType: () => navigation };
      if (name === 'react/jsx-runtime') return { Fragment: 'fragment', jsx: (_type, props) => props.children };
      if (name.endsWith('/focusRuntime')) return { scheduleProgrammaticFocus: () => { focusRequests++; return () => { focusCancels++; }; } };
      throw new Error(`Unexpected coordinator import: ${name}`);
    },
  });
  function registerEffect(callback, deps) {
          const index = effectIndex++, previous = effects[index];
          if (previous && deps.every((dep, i) => Object.is(dep, previous.deps[i]))) return;
          previous?.cleanup?.();
          effects[index] = { callback, deps, pending: true };
  }
  return {
    window, target, descendant, mainLandmark, calls, events, historyWrites, setFocus(value) { document.activeElement = value; }, setMaxY(value) { maxY = value; }, setPaused(value) { paused = value; }, setAnchorDocumentY(value) { anchorDocumentY = value; },
    setAnchorAvailable(value) { anchorAvailable = value; }, mutate() { activeObserver?.callback(); },
    focusStats() { return { focusRequests, focusCancels }; }, hasObserver() { return Boolean(activeObserver); },
    setReadingFlow(route, top, heights) {
      if (!route) { readingFlow = null; return; }
      const rect = (y, height) => ({ top: y - window.scrollY, bottom: y + height - window.scrollY,
        left: 100, right: 800, width: 700, height });
      const flow = { dataset: { readingFlow: 'essay' }, clientTop: 0, querySelector: () => null,
        closest: () => ({ getAttribute: () => route }),
        getBoundingClientRect: () => rect(top, heights.reduce((a, b) => a + b, 0)),
        children: [] };
      let offset = 0;
      for (const height of heights) {
        const offsetTop = offset;
        flow.children.push({ isConnected: true, parentElement: flow, offsetParent: flow, offsetTop,
          getBoundingClientRect: () => rect(top + offsetTop, height) });
        offset += height;
      }
      readingFlow = flow;
    },
    settleScroll() { for (const callback of documentListeners.get('scrollend') ?? []) callback({ target: document }); },
    render(nextLocation = location, nextNavigation = navigation) {
      // Router receives the live browser location after navigation. Keep the
      // fixture address and opaque key current without inventing history writes.
      location = { search: '', ...nextLocation };
      window.location = { ...window.location, pathname: location.pathname, search: location.search,
        hash: location.hash, href: location.pathname + location.search + location.hash };
      if (window.history.state?.key !== location.key) window.history.state = { ...window.history.state, key: location.key };
      navigation = nextNavigation; refIndex = effectIndex = 0;
      exports.default({ children: null });
      for (const effect of effects) if (effect.pending) {
        effect.pending = false; effect.cleanup = effect.callback();
      }
    },
    replayEffects() {
      for (const effect of effects) effect.cleanup?.();
      for (const effect of effects) effect.cleanup = effect.callback();
    },
    frame() { const pending = [...frames.values()]; frames.clear(); for (const callback of pending) callback(); },
    expireTimers() { const pending = [...timers.values()]; timers.clear(); for (const callback of pending) callback(); },
  };
}

test('late initial POP restoration must not erase the first reader scroll', () => {
  const app = coordinator();
  app.render();
  app.window.scrollTo({ top: 957 });
  app.frame();
  assert.equal(app.window.scrollY, 957);
  assert.deepEqual(app.calls, [957]);
});

test('later PUSH resets and POP restores the saved position', () => {
  const app = coordinator();
  app.render(); app.frame();
  app.window.scrollTo({ top: 957 });
  app.render({ key: 'second', pathname: '/poets', hash: '' }, 'PUSH'); app.frame();
  assert.equal(app.window.scrollY, 0);
  app.window.scrollTo({ top: 400 });
  app.render({ key: 'first', pathname: '/essay', hash: '' }, 'POP'); app.frame();
  assert.equal(app.window.scrollY, 957);
});

test('initial hash still scrolls to its target with header clearance', () => {
  const app = coordinator();
  app.render({ key: 'first', pathname: '/essay', hash: '#target' }, 'POP'); app.frame();
  assert.equal(app.window.scrollY, 204);
});

test('fractional anchor geometry never rounds into reserved clearance', () => {
  const app = coordinator();
  app.setAnchorDocumentY(300.75);
  app.render({ key: 'poet', pathname: '/poets/a', hash: '#target' }, 'POP');
  app.frame();
  assert.equal(app.window.scrollY, 204);
  assert.equal(app.target.getBoundingClientRect().top, 96.75);
  app.setAnchorDocumentY(299.75);
  app.window.emit('tlp-poet-corpus-hydrated', { poetId: 'a' });
  app.frame();
  assert.equal(app.window.scrollY, 203);
  assert.equal(app.target.getBoundingClientRect().top, 96.75);
});

test('native fragment POP with the same fallback key does not restore the previous URL', () => {
  const app = coordinator();
  app.render({ key: 'default', pathname: '/essay', hash: '' }, 'POP'); app.frame();
  app.window.scrollTo({ top: 50 });
  app.render({ key: 'default', pathname: '/essay', hash: '#target' }, 'POP'); app.frame();
  assert.equal(app.window.scrollY, 204);
  app.window.scrollTo({ top: 400 });
  app.render({ key: 'default', pathname: '/essay', hash: '' }, 'POP'); app.frame();
  assert.equal(app.window.scrollY, 50);
});

test('initial hash survives development effect replay before its first frame', () => {
  const app = coordinator();
  app.render({ key: 'default', pathname: '/essay', hash: '#target' }, 'POP');
  app.replayEffects();
  app.frame();
  assert.equal(app.window.scrollY, 204);
});

test('encoded and malformed fragments use the real shared decoder', () => {
  const valid = coordinator();
  valid.render({ key: 'encoded', pathname: '/essay', hash: '#t%61rget' }, 'POP');
  valid.frame();
  assert.equal(valid.window.scrollY, 204);

  for (const hash of ['#source-%', '#source-%E0%A4%A', '#source-%FF']) {
    const invalid = coordinator();
    invalid.render({ key: 'malformed', pathname: '/essay', hash }, 'POP');
    assert.doesNotThrow(() => invalid.frame());
    assert.deepEqual(invalid.calls, []);
    assert.equal(invalid.focusStats().focusRequests, 0);
    invalid.expireTimers();
    assert.equal(invalid.hasObserver(), false);
  }
});

test('same-path hash transition requests the universal chrome reveal event', () => {
  const app = coordinator();
  app.render(); app.frame();
  app.render({ key: 'poem', pathname: '/essay', hash: '#target' }, 'PUSH');
  app.frame();
  assert.deepEqual(app.events.slice(-2), ['tlp-reveal-chrome', 'tlp-anchor-navigation']);
});

test('late full-corpus hydration corrects a hash without overriding reader scroll', () => {
  const app = coordinator();
  app.render({ key: 'poet', pathname: '/poets/sergei-yesenin', hash: '#target' }, 'POP');
  app.frame();
  assert.equal(app.window.scrollY, 204);
  // Full JSON inserts content above the existing fallback anchor. The
  // browser may scroll automatically to preserve visual position. That must
  // not count as a user gesture (the old scrollY-delta guard failed here).
  app.setAnchorDocumentY(364);
  app.window.scrollTo({ top: 244 });
  app.window.emit('tlp-poet-corpus-hydrated', { poetId: 'sergei-yesenin' });
  app.frame();
  assert.equal(app.window.scrollY, 268);
  // A different route must not re-anchor this page.
  app.setAnchorDocumentY(400);
  app.window.emit('tlp-poet-corpus-hydrated', { poetId: 'alexander-pushkin' });
  app.frame();
  assert.equal(app.window.scrollY, 268);
  // The reader takes ownership of scrolling only on actual user input.
  app.window.emit('wheel');
  app.window.scrollTo({ top: 320 });
  app.setAnchorDocumentY(440);
  app.window.emit('tlp-poet-corpus-hydrated', { poetId: 'sergei-yesenin' });
  app.frame();
  assert.equal(app.window.scrollY, 320);
});

test('touch input blocks post-hydration auto-scroll correction', () => {
  const app = coordinator();
  app.render({ key: 'touch-poet', pathname: '/poets/sergei-yesenin', hash: '#target' }, 'POP');
  app.frame();
  assert.equal(app.window.scrollY, 204);
  app.window.emit('touchstart');
  app.setAnchorDocumentY(500);
  app.window.emit('tlp-poet-corpus-hydrated', { poetId: 'sergei-yesenin' });
  app.frame();
  assert.equal(app.window.scrollY, 204);
});

test('reader pointer gesture before first hash frame cancels pending placement and focus', () => {
  const app = coordinator();
  app.render({ key: 'gesture', pathname: '/poets/a', hash: '#target' }, 'POP');
  app.window.emit('pointerdown'); app.frame();
  assert.deepEqual(app.calls, []);
  assert.deepEqual(app.focusStats(), { focusRequests: 0, focusCancels: 0 });
});
test('Tab after hash placement cancels the queued focus and yields layout ownership', () => {
  const app = coordinator();
  app.render({ key: 'gesture', pathname: '/poets/a', hash: '#target' }, 'POP'); app.frame();
  assert.equal(app.focusStats().focusRequests, 1);
  app.window.emit('keydown', { key: 'Tab' });
  assert.equal(app.focusStats().focusCancels, 1);
  app.setAnchorDocumentY(500);
  app.window.emit('tlp-poet-corpus-hydrated', { poetId: 'a' }); app.frame();
  assert.deepEqual(app.calls, [204]);
});
test('focus moved from a placed anchor retires layout ownership without a key or pointer event', () => {
  const app = coordinator();
  app.render({ key: 'focus', pathname: '/poets/a', hash: '#target' }, 'POP'); app.frame();
  // Focusing the arrival target itself must retain late-layout correction.
  app.window.emit('focusin', { target: app.target });
  app.setAnchorDocumentY(364);
  app.window.emit('tlp-poet-corpus-hydrated', { poetId: 'a' }); app.frame();
  assert.equal(app.window.scrollY, 268);
  // A later reader/AT focus on a different link must own the viewport.
  app.window.emit('focusin', { target: {} });
  app.window.scrollTo({ top: 700 });
  app.setAnchorDocumentY(500);
  app.window.emit('tlp-poet-corpus-hydrated', { poetId: 'a' }); app.frame();
  assert.equal(app.window.scrollY, 700);
});

test('a focused descendant owns the viewport even before native fragment placement', () => {
  const app = coordinator();
  app.render({ key: 'focus', pathname: '/poets/a', hash: '#target' }, 'POP');
  app.setFocus(app.descendant);
  app.window.scrollTo({ top: 700 });
  app.frame();
  assert.equal(app.window.scrollY, 700);
  assert.equal(app.focusStats().focusRequests, 0);
});

test('layout correction checks actual descendant focus even without a focusin event', () => {
  const app = coordinator();
  app.render({ key: 'focus', pathname: '/poets/a', hash: '#target' }, 'POP'); app.frame();
  app.setFocus(app.descendant);
  app.window.scrollTo({ top: 700 });
  app.setAnchorDocumentY(500);
  app.window.emit('tlp-poet-corpus-hydrated', { poetId: 'a' }); app.frame();
  assert.equal(app.window.scrollY, 700);
});

test('a reader wheel before lazy target arrives retires the observer and pending focus', () => {
  const app = coordinator();
  app.setAnchorAvailable(false);
  app.render({ key: 'late', pathname: '/poets/a', hash: '#target' }, 'POP'); app.frame();
  assert.equal(app.hasObserver(), true);
  app.window.emit('wheel');
  assert.equal(app.hasObserver(), false);
  app.setAnchorAvailable(true); app.mutate(); app.frame();
  assert.deepEqual(app.calls, []);
  assert.equal(app.focusStats().focusRequests, 0);
});

test('departing entry survives scroll clamping before effect cleanup', () => {
  const app = coordinator();
  app.render(); app.frame(); app.window.scrollTo({ top: 957 });
  // New shorter outlet committed before old passive cleanup; no old-page scroll event.
  app.window.scrollY = 80;
  app.render({ key: 'short', pathname: '/poets', hash: '' }, 'PUSH'); app.frame();
  app.render({ key: 'first', pathname: '/essay', hash: '' }, 'POP'); app.frame();
  assert.equal(app.window.scrollY, 957);
});
test('visited hash entry restores later reading position instead of original anchor', () => {
  const app = coordinator();
  app.render({ key: 'hash', pathname: '/essay', hash: '#target' }, 'POP'); app.frame();
  app.window.emit('wheel'); app.window.scrollTo({ top: 957 });
  app.render({ key: 'other', pathname: '/poets', hash: '' }, 'PUSH'); app.frame();
  app.render({ key: 'hash', pathname: '/essay', hash: '#target' }, 'POP'); app.frame();
  assert.equal(app.window.scrollY, 957);
  assert.equal(app.focusStats().focusRequests, 1);
});
test('same route history entries retain independent reading offsets', () => {
  const app = coordinator();
  app.render(); app.frame(); app.window.scrollTo({ top: 500 });
  app.render({ key: 'same', pathname: '/essay', hash: '' }, 'PUSH'); app.frame();
  app.window.scrollTo({ top: 900 });
  app.render({ key: 'first', pathname: '/essay', hash: '' }, 'POP'); app.frame();
  assert.equal(app.window.scrollY, 500);
});
test('short loading outlet retries saved position on actual content mutation', () => {
  const app = coordinator();
  app.render(); app.frame(); app.window.scrollTo({ top: 957 });
  app.render({ key: 'other', pathname: '/poets', hash: '' }, 'PUSH'); app.frame();
  app.setMaxY(100);
  app.render({ key: 'first', pathname: '/essay', hash: '' }, 'POP'); app.frame();
  assert.equal(app.window.scrollY, 100);
  assert.equal(app.hasObserver(), true);
  app.setMaxY(1500); app.mutate(); app.frame();
  assert.equal(app.window.scrollY, 957);
  assert.equal(app.hasObserver(), false);
});
test('reader input cancels deferred history restoration', () => {
  const app = coordinator();
  app.render(); app.frame(); app.window.scrollTo({ top: 957 });
  app.render({ key: 'other', pathname: '/poets', hash: '' }, 'PUSH'); app.frame();
  app.setMaxY(100);
  app.render({ key: 'first', pathname: '/essay', hash: '' }, 'POP'); app.frame();
  app.window.emit('wheel'); app.setMaxY(1500); app.window.scrollTo({ top: 75 });
  app.mutate(); app.frame();
  assert.equal(app.window.scrollY, 75);
});
test('fixed-body overlay scroll cannot replace saved reading offset', () => {
  const app = coordinator();
  app.render(); app.frame(); app.window.scrollTo({ top: 957 });
  app.setPaused(true); app.window.scrollTo({ top: 0 });
  app.render({ key: 'other', pathname: '/poets', hash: '' }, 'PUSH'); app.frame();
  app.setPaused(false);
  app.render({ key: 'first', pathname: '/essay', hash: '' }, 'POP'); app.frame();
  assert.equal(app.window.scrollY, 957);
});

test('completed history restore cannot be replayed by a later corpus event', () => {
  const app = coordinator();
  const poet = { key: 'poet', pathname: '/poets/sergei-yesenin/', hash: '' };
  app.render(poet, 'POP'); app.frame(); app.window.scrollTo({ top: 957 });
  app.render({ key: 'other', pathname: '/essays', hash: '' }, 'PUSH'); app.frame();
  app.render(poet, 'POP'); app.frame();
  assert.equal(app.window.scrollY, 957);
  app.window.scrollTo({ top: 1200 });
  app.window.emit('tlp-poet-corpus-hydrated', { poetId: 'sergei-yesenin' }); app.frame();
  assert.equal(app.window.scrollY, 1200);
});
test('expired history restore cannot be replayed by a late corpus event', () => {
  const app = coordinator();
  const poet = { key: 'poet', pathname: '/poets/sergei-yesenin/', hash: '' };
  app.render(poet, 'POP'); app.frame(); app.window.scrollTo({ top: 957 });
  app.render({ key: 'other', pathname: '/essays', hash: '' }, 'PUSH'); app.frame();
  app.setMaxY(100); app.render(poet, 'POP'); app.frame();
  app.expireTimers(); app.setMaxY(1500);
  app.window.emit('tlp-poet-corpus-hydrated', { poetId: 'sergei-yesenin' }); app.frame();
  assert.equal(app.window.scrollY, 100);
  assert.equal(app.hasObserver(), false);
});

test('pending POP restoration resumes on final overlay release without any DOM mutation', () => {
  const app = coordinator();
  app.render(); app.frame(); app.window.scrollTo({ top: 957 });
  app.render({ key: 'other', pathname: '/poets', hash: '' }, 'PUSH'); app.frame();
  app.setPaused(true);
  app.render({ key: 'first', pathname: '/essay', hash: '' }, 'POP'); app.frame();
  assert.equal(app.window.scrollY, 0);
  assert.equal(app.hasObserver(), true);
  // A nested modal's user gesture is not a gesture in the covered reader.
  app.window.emit('pointerdown');
  app.window.emit('tlp-scroll-resumed'); app.frame();
  assert.equal(app.window.scrollY, 0);
  app.setPaused(false);
  app.window.emit('tlp-scroll-resumed'); app.frame();
  assert.equal(app.window.scrollY, 957);
  assert.equal(app.hasObserver(), false);
  app.window.scrollTo({ top: 1200 });
  app.window.emit('tlp-scroll-resumed'); app.frame();
  assert.equal(app.window.scrollY, 1200);
});

test('expired POP cannot be restored by a late overlay release', () => {
  const app = coordinator();
  app.render(); app.frame(); app.window.scrollTo({ top: 957 });
  app.render({ key: 'other', pathname: '/poets', hash: '' }, 'PUSH'); app.frame();
  app.setPaused(true);
  app.render({ key: 'first', pathname: '/essay', hash: '' }, 'POP'); app.frame();
  app.expireTimers();
  app.setPaused(false);
  app.window.emit('tlp-scroll-resumed'); app.frame();
  assert.equal(app.window.scrollY, 0);
  assert.equal(app.hasObserver(), false);
});

test('only the last nested pause owner emits a resume event; release is idempotent', () => {
  const code = utilityCompiled;
  const exports = {}, events = [];
  vm.runInNewContext(code, {
    exports, Event: class { constructor(type) { this.type = type; } },
    window: { dispatchEvent(event) { events.push(event.type); } },
  });
  const releaseA = exports.pauseSmoothScroll('a');
  const releaseB = exports.pauseSmoothScroll('b');
  assert.equal(exports.isSmoothScrollPaused(), true);
  releaseA(); releaseA();
  assert.deepEqual(events, []);
  releaseB(); releaseB();
  assert.equal(exports.isSmoothScrollPaused(), false);
  assert.deepEqual(events, ['tlp-scroll-resumed']);
});


test('ordinary anchor defers behind a modal and resumes only on final release', () => {
  const app = coordinator();
  app.setPaused(true);
  app.render({ key: 'hash', pathname: '/essay', hash: '#target' }, 'POP'); app.frame();
  assert.deepEqual(app.calls, []);
  assert.equal(app.focusStats().focusRequests, 0);
  app.window.emit('pointerdown'); app.window.emit('tlp-scroll-resumed'); app.frame();
  assert.deepEqual(app.calls, []);
  app.setPaused(false); app.window.emit('tlp-scroll-resumed'); app.frame();
  assert.equal(app.window.scrollY, 204);
  assert.equal(app.focusStats().focusRequests, 1);
  assert.equal(app.hasObserver(), false);
  app.window.scrollTo({ top: 500 }); app.window.emit('tlp-scroll-resumed'); app.frame();
  assert.equal(app.window.scrollY, 500);
});
test('anchor layout correction waits for modal release instead of moving a locked reader', () => {
  const app = coordinator();
  app.render({ key: 'poet', pathname: '/poets/a', hash: '#target' }, 'POP'); app.frame();
  app.setPaused(true); app.setAnchorDocumentY(500);
  app.window.emit('tlp-poet-corpus-hydrated', { poetId: 'a' }); app.frame();
  assert.deepEqual(app.calls, [204]);
  app.setPaused(false); app.window.emit('tlp-scroll-resumed'); app.frame();
  assert.equal(app.window.scrollY, 404);
});
test('expired locked anchor cannot move the reader after late release', () => {
  const app = coordinator(); app.setPaused(true);
  app.render({ key: 'hash', pathname: '/essay', hash: '#target' }, 'POP'); app.frame();
  app.expireTimers(); app.setPaused(false); app.window.emit('tlp-scroll-resumed'); app.frame();
  assert.deepEqual(app.calls, []);
  assert.equal(app.hasObserver(), false);
});


test('already placed anchor expires even without ResizeObserver', () => {
  const app = coordinator();
  app.render({ key: 'poet', pathname: '/poets/a', hash: '#target' }, 'POP'); app.frame();
  assert.equal(app.window.scrollY, 204);
  app.expireTimers();
  app.window.scrollTo({ top: 700 }); app.setAnchorDocumentY(500);
  app.window.emit('tlp-poet-corpus-hydrated', { poetId: 'a' }); app.frame();
  assert.equal(app.window.scrollY, 700);
});
test('deferred layout correction cannot outlive deadline without ResizeObserver', () => {
  const app = coordinator();
  app.render({ key: 'poet', pathname: '/poets/a', hash: '#target' }, 'POP'); app.frame();
  app.setPaused(true); app.setAnchorDocumentY(500);
  app.window.emit('tlp-poet-corpus-hydrated', { poetId: 'a' }); app.frame();
  assert.equal(app.window.scrollY, 204);
  app.expireTimers(); app.setPaused(false);
  app.window.emit('tlp-scroll-resumed'); app.frame();
  assert.equal(app.window.scrollY, 204);
});

test('uncompleted POP retains the original reading offset on a later revisit', () => {
  const app = coordinator();
  app.render(); app.frame(); app.window.scrollTo({ top: 957 });
  app.render({ key: 'other', pathname: '/poets', hash: '' }, 'PUSH'); app.frame();
  app.setMaxY(100);
  app.render({ key: 'first', pathname: '/essay', hash: '' }, 'POP'); app.frame();
  assert.equal(app.window.scrollY, 100);
  app.render({ key: 'third', pathname: '/music', hash: '' }, 'PUSH'); app.frame();
  app.setMaxY(1500);
  app.render({ key: 'first', pathname: '/essay', hash: '' }, 'POP'); app.frame();
  assert.equal(app.window.scrollY, 957);
});
test('reader-owned movement replaces an unfinished POP target on revisit', () => {
  const app = coordinator();
  app.render(); app.frame(); app.window.scrollTo({ top: 957 });
  app.render({ key: 'other', pathname: '/poets', hash: '' }, 'PUSH'); app.frame();
  app.setMaxY(100);
  app.render({ key: 'first', pathname: '/essay', hash: '' }, 'POP'); app.frame();
  app.window.emit('wheel'); app.window.scrollTo({ top: 75 });
  app.render({ key: 'third', pathname: '/music', hash: '' }, 'PUSH'); app.frame();
  app.setMaxY(1500);
  app.render({ key: 'first', pathname: '/essay', hash: '' }, 'POP'); app.frame();
  assert.equal(app.window.scrollY, 75);
});

test('ordinary PUSH resets to top only after the final overlay release', () => {
  const app = coordinator();
  app.render(); app.frame(); app.window.scrollTo({ top: 957 });
  app.setPaused(true);
  app.render({ key: 'other', pathname: '/poets', hash: '' }, 'PUSH'); app.frame();
  assert.deepEqual(app.calls, [957]);
  app.window.emit('pointerdown'); app.window.emit('tlp-scroll-resumed'); app.frame();
  assert.deepEqual(app.calls, [957]);
  // The actual overlay restores its old body scroll before emitting resume.
  app.window.scrollTo({ top: 957 }); app.setPaused(false);
  app.window.emit('tlp-scroll-resumed'); app.frame();
  assert.equal(app.window.scrollY, 0);
  app.window.scrollTo({ top: 300 }); app.window.emit('tlp-scroll-resumed'); app.frame();
  assert.equal(app.window.scrollY, 300);
});
test('deferred ordinary PUSH cannot overwrite the next route or outlive its deadline', () => {
  const app = coordinator();
  app.render(); app.frame(); app.window.scrollTo({ top: 957 });
  app.setPaused(true);
  app.render({ key: 'other', pathname: '/poets', hash: '' }, 'PUSH'); app.frame();
  app.expireTimers(); app.setPaused(false);
  app.window.emit('tlp-scroll-resumed'); app.frame();
  assert.equal(app.window.scrollY, 957);
  app.setPaused(true);
  app.render({ key: 'third', pathname: '/music', hash: '' }, 'PUSH'); app.frame();
  app.render({ key: 'hash', pathname: '/essay', hash: '#target' }, 'PUSH'); app.frame();
  app.setPaused(false); app.window.emit('tlp-scroll-resumed'); app.frame();
  assert.equal(app.window.scrollY, 204);
});

for (const order of ['pop-before-render', 'pop-after-render', 'hash-after-render']) {
  test('native keyed traversal retains identity and saved reading position: ' + order, () => {
    const app = coordinator();
    const a = { key: 'A', pathname: '/essay', hash: '#target' };
    const b = { key: 'B', pathname: '/essay', hash: '#other' };
    const nativeState = (loc, idx) => {
      app.window.history.state = { key: loc.key, idx };
      app.window.location = { pathname: loc.pathname, hash: loc.hash, href: loc.pathname + loc.hash };
    };
    nativeState(b, 2);
    app.render(b); app.frame();
    app.window.scrollTo({ top: 8593 });
    nativeState(a, 3);
    app.render(a, 'PUSH'); app.frame();
    app.window.scrollTo({ top: 3418 });
    nativeState(b, 2);
    app.window.history.scrollRestoration = 'auto';
    if (order === 'pop-before-render') app.window.emit('popstate');
    app.render(b, 'POP');
    if (order === 'pop-after-render') app.window.emit('popstate');
    app.window.emit('hashchange');
    app.frame();
    assert.equal(app.window.history.state.key, 'B');
    assert.equal(app.window.history.state.idx, 2);
    assert.deepEqual(app.historyWrites, []);
    assert.equal(app.window.history.scrollRestoration, 'manual');
    assert.equal(app.window.scrollY, 8593);
  });
}


test('semantic POP waits for its own painted content and follows viewport and passage reflow', () => {
  const app = coordinator();
  app.setReadingFlow('/essay', 500, [600, 600, 600]);
  app.render(); app.frame();
  app.window.scrollTo({ top: 957 }); app.settleScroll();
  app.render({ key: 'other', pathname: '/poets', hash: '' }, 'PUSH'); app.frame();
  // Outgoing DOM may still be visible under the incoming address.
  app.setReadingFlow('/poets', 500, [600, 600, 600]);
  app.window.innerHeight = 600;
  app.render({ key: 'first', pathname: '/essay', hash: '' }, 'POP'); app.frame();
  assert.equal(app.window.scrollY, 0);
  assert.equal(app.hasObserver(), true);
  app.setReadingFlow('/essay', 700, [600, 600, 600]);
  app.mutate(); app.frame();
  assert.equal(app.window.scrollY, 1259);
  // Same total flow height, different earlier passage geometry.
  app.setReadingFlow('/essay', 700, [720, 600, 480]);
  app.mutate(); app.frame();
  assert.equal(app.window.scrollY, 1379);
  app.window.emit('wheel');
  app.window.scrollTo({ top: 1400 });
  app.setReadingFlow('/essay', 900, [720, 600, 480]);
  app.mutate(); app.frame();
  assert.equal(app.window.scrollY, 1400);
  assert.equal(app.hasObserver(), false);
});

test('missing semantic passage uses raw position only after the existing deadline', () => {
  const app = coordinator();
  app.setReadingFlow('/essay', 500, [600, 600, 600]);
  app.render(); app.frame();
  app.window.scrollTo({ top: 957 }); app.settleScroll();
  app.render({ key: 'other', pathname: '/poets', hash: '' }, 'PUSH'); app.frame();
  app.setReadingFlow(null);
  app.render({ key: 'first', pathname: '/essay', hash: '' }, 'POP'); app.frame();
  assert.equal(app.window.scrollY, 0);
  app.expireTimers();
  assert.equal(app.window.scrollY, 957);
  assert.equal(app.hasObserver(), false);
});


test('expired raw POP must not install a new observer when the first frame arrives late', () => {
  const app = coordinator();
  app.render(); app.frame(); app.window.scrollTo({ top: 957 });
  app.render({ key: 'other', pathname: '/poets', hash: '' }, 'PUSH'); app.frame();
  app.setMaxY(100);
  app.render({ key: 'first', pathname: '/essay', hash: '' }, 'POP');
  app.expireTimers();
  app.frame(); app.frame();
  assert.equal(app.hasObserver(), false);
  assert.equal(app.window.scrollY, 0);
});

test('expired fresh anchor must not recreate its mutation observer after a delayed first frame', () => {
  const app = coordinator();
  app.setAnchorAvailable(false);
  app.render({ key: 'hash', pathname: '/essay', hash: '#target' }, 'POP');
  app.expireTimers();
  app.frame();
  assert.equal(app.hasObserver(), false);
  app.setAnchorAvailable(true); app.mutate(); app.frame();
  assert.deepEqual(app.calls, []);
});

test('focus acquired by the reader during semantic POP prevents later layout correction', () => {
  const app = coordinator();
  app.setReadingFlow('/essay', 500, [600, 600, 600]);
  app.render(); app.frame(); app.window.scrollTo({ top: 957 }); app.settleScroll();
  app.render({ key: 'other', pathname: '/poets', hash: '' }, 'PUSH'); app.frame();
  app.setReadingFlow('/essay', 700, [600, 600, 600]);
  app.render({ key: 'first', pathname: '/essay', hash: '' }, 'POP'); app.frame();
  app.setFocus(app.descendant);
  app.window.emit('focusin', { target: app.descendant });
  app.window.scrollTo({ top: 1300 });
  app.setReadingFlow('/essay', 900, [600, 600, 600]);
  app.mutate(); app.frame();
  assert.equal(app.window.scrollY, 1300);
  assert.equal(app.hasObserver(), false);
});

test('focus acquired while semantic passage is absent prevents deadline fallback from stealing position', () => {
  const app = coordinator();
  app.setReadingFlow('/essay', 500, [600, 600, 600]);
  app.render(); app.frame(); app.window.scrollTo({ top: 957 }); app.settleScroll();
  app.render({ key: 'other', pathname: '/poets', hash: '' }, 'PUSH'); app.frame();
  app.setReadingFlow(null);
  app.render({ key: 'first', pathname: '/essay', hash: '' }, 'POP'); app.frame();
  app.setFocus(app.descendant);
  app.window.emit('focusin', { target: app.descendant });
  app.window.scrollTo({ top: 75 });
  app.expireTimers(); app.frame();
  assert.equal(app.window.scrollY, 75);
  assert.equal(app.hasObserver(), false);
});


test('semantic POP retains ownership after route-landmark focus and modal-owned focus', () => {
  const app = coordinator();
  app.setReadingFlow('/essay', 500, [600, 600, 600]);
  app.render(); app.frame(); app.window.scrollTo({ top: 957 }); app.settleScroll();
  app.render({ key: 'other', pathname: '/poets', hash: '' }, 'PUSH'); app.frame();
  app.setReadingFlow('/essay', 700, [600, 600, 600]);
  app.render({ key: 'first', pathname: '/essay', hash: '' }, 'POP'); app.frame();
  app.setFocus(app.mainLandmark);
  app.window.emit('focusin', { target: app.mainLandmark });
  app.setPaused(true);
  app.setFocus(app.descendant);
  app.window.emit('focusin', { target: app.descendant });
  app.setReadingFlow('/essay', 900, [600, 600, 600]);
  app.mutate(); app.frame();
  assert.equal(app.window.scrollY, 1157);
  app.setPaused(false);
  app.window.emit('tlp-scroll-resumed'); app.frame();
  assert.equal(app.window.scrollY, 1357);
  assert.equal(app.hasObserver(), true);
  app.expireTimers();
  assert.equal(app.hasObserver(), false);
});

// Run actual chrome ownership with a deliberately unavailable animation frame.
function chromeFixture(load) {
  class HTMLElement {}
  const listeners = new Map(), classes = new Set(), writes = [];
  let isolated = false, focusCount = 0, cleanup;
  const header = { contains: element => element === activeControl };
  const activeControl = new HTMLElement();
  const root = { classList: {
    contains: key => classes.has(key),
    toggle(key, value) { writes.push([key, value]); if (value) classes.add(key); else classes.delete(key); },
    remove: key => classes.delete(key),
  }};
  const document = { documentElement: root, activeElement: activeControl,
    querySelectorAll: () => [header], getElementById: () => ({}) };
  const window = { scrollY: 0,
    addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(fn); },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
  };
  const emit = type => { for (const fn of listeners.get(type) ?? []) fn(); };
  load({ window, document, HTMLElement, useEffect: fn => { cleanup = fn(); },
    useLocation: () => ({ pathname: '/' }),
    focusProgrammatically: () => { focusCount++; document.activeElement = null; },
    createIsolationScope: () => ({ sync() { isolated = true; }, clear() { isolated = false; } }),
    requestAnimationFrame: () => { throw Error('chrome state must not wait for another frame'); },
  });
  return { emit, scroll(y) { window.scrollY = y; emit('scroll'); },
    overlay(value) { if (value) classes.add('overlay-open'); else classes.delete('overlay-open'); },
    hidden: () => classes.has('chrome-hidden'), isolated: () => isolated,
    writes, focusCount: () => focusCount, cleanup: () => cleanup(),
  };
}
function assertChromeOwnership(load, assert) {
  const c = chromeFixture(load);
  c.scroll(250); assert.equal(c.hidden(), true); assert.equal(c.isolated(), true);
  assert.equal(c.focusCount(), 1);
  c.scroll(260); c.scroll(261); assert.equal(c.writes.length, 1);
  c.scroll(252); assert.equal(c.hidden(), false); assert.equal(c.isolated(), false);
  c.scroll(900); assert.equal(c.hidden(), true);
  c.overlay(true); c.scroll(0); assert.equal(c.hidden(), true);
  c.overlay(false); c.scroll(900); c.emit('tlp-scroll-resumed'); assert.equal(c.hidden(), true);
  c.emit('tlp-anchor-navigation'); assert.equal(c.hidden(), false);
  c.scroll(1200); assert.equal(c.hidden(), false);
  c.emit('pointerdown'); c.scroll(1220); assert.equal(c.hidden(), true);
  c.scroll(96); assert.equal(c.hidden(), false);
  c.scroll(600); c.cleanup(); assert.equal(c.hidden(), false); assert.equal(c.isolated(), false);
  c.scroll(900); assert.equal(c.hidden(), false);
}

test('native scroll owns chrome state even when a rendering frame is unavailable', () => {
  const chromeSource = readFileSync(new URL('../../src/hooks/useAutoHideChrome.ts', import.meta.url), 'utf8');
  const chromeCompiled = ts.transpileModule(chromeSource, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  assertChromeOwnership(ctx => {
    const exports = {};
    vm.runInNewContext(chromeCompiled, { ...ctx, exports, require(name) {
      if (name === 'react') return { useEffect: ctx.useEffect };
      if (name === 'react-router') return { useLocation: ctx.useLocation };
      if (name.endsWith('/focusRuntime')) return { focusProgrammatically: ctx.focusProgrammatically };
      if (name.endsWith('/accessibilityIsolation')) return { createIsolationScope: ctx.createIsolationScope };
      throw Error('Unexpected chrome import: ' + name);
    }});
    exports.useAutoHideChrome();
  }, assert);
});
