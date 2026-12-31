import { useEffect, useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router';
import { scheduleProgrammaticFocus } from '../utils/focusRuntime';
import { anchorScrollOffset, decodeHash, isSmoothScrollPaused, registerBeforeScrollPause } from '../utils/smoothScroll';
import { paintPassage, resolvePassage } from '../utils/sharedPassage';
import { createReadingDepartureSampler, readingBlockShift, readingLine, resolvePagePosition, type PagePosition } from '../utils/readingBookmark';

const HASH_OBSERVER_TIMEOUT_MS = 15_000;

function prefersReducedMotion() {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

/**
 * Owns route restoration and anchor geometry while leaving ordinary wheel,
 * trackpad and touch scrolling entirely to the browser. Native scrolling keeps
 * moving even when React or image decoding briefly occupies the main thread;
 * a global JavaScript interpolation loop cannot provide that guarantee.
 */
const SmoothScroll = ({ children }: { children: React.ReactNode }) => {
  const location = useLocation();
  const navigationType = useNavigationType();
  // Native fragment entries may share React Router's fallback "default" key.
  const nativeAnchorClickRef = useRef(false);
  const syntheticPopstateRef = useRef(false);
  const popstateKeyRef = useRef<string | null>(null);
  const historyIndexRef = useRef(typeof window.history.state?.idx === 'number' ? window.history.state.idx : 0);
  const stateKey = typeof window.history.state?.key === 'string' ? window.history.state.key : location.key;
  const activeHash = location.hash;
  const activeEntryKeyRef = useRef(stateKey);
  const entry = JSON.stringify([stateKey, location.pathname, location.search, activeHash]);
  const positionsRef = useRef(new Map<string, PagePosition>());
  const unrestoredEntryRef = useRef<string | null>(null);
  const previousRouteRef = useRef(`${location.pathname}${activeHash}`);
  const firstRouteRef = useRef(true);
  const ownsEntry = () => window.location.pathname === location.pathname &&
    window.location.search === location.search && window.location.hash === activeHash &&
    (window.history.state?.key ?? 'default') === stateKey;

  useEffect(() => {
    const previousRestoration = window.history.scrollRestoration;
    window.history.scrollRestoration = 'manual';

    const scrollTop = () => {
      window.scrollTo({
        top: 0,
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      });
    };

    window.addEventListener('tlp-scroll-top', scrollTop);
    return () => {
      window.removeEventListener('tlp-scroll-top', scrollTop);
      window.history.scrollRestoration = previousRestoration;
    };
  }, []);

  useLayoutEffect(() => {
    // Sample the active entry while it is still painted. Reading scrollY in
    // a passive cleanup can capture the next page's clamped height or the
    // fixed-body scroll of an overlay instead of the departing position.
    const sampler = createReadingDepartureSampler(
      () => ownsEntry() && unrestoredEntryRef.current !== entry, location.pathname,
    );
    const { remember, capture, position } = sampler;
    const departure = () => unrestoredEntryRef.current === entry
      ? positionsRef.current.get(entry) ?? position() : position();
    if (typeof window.history.state?.idx === 'number') historyIndexRef.current = window.history.state.idx;
    activeEntryKeyRef.current = stateKey;
    const rememberClick = (event: MouseEvent) => {
      remember();
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey ||
          !(event.target instanceof Element)) return;
      const link = event.target.closest<HTMLAnchorElement>('a[href]');
      if (!link || link.origin !== window.location.origin || (link.target && link.target !== '_self') || link.hasAttribute('download')) return;
      capture();
      if (!link.getAttribute('href')?.startsWith('#') || link.hash === (window.location?.hash ?? activeHash)) return;
      nativeAnchorClickRef.current = true;
      popstateKeyRef.current = null;
      positionsRef.current.set(entry, departure());
      unrestoredEntryRef.current = entry;
    };
    const assignEntryKey = (state: Record<string, unknown>) => {
      const key = window.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
      const idx = historyIndexRef.current + 1;
      window.history.replaceState({ ...state, key, idx }, '', window.location?.href);
      historyIndexRef.current = idx;
      activeEntryKeyRef.current = key;
      return key;
    };
    const syncRouter = () => {
      // The anchor already pushed a native entry; notify BrowserRouter of its new key and hash.
      syntheticPopstateRef.current = true;
      window.dispatchEvent(new Event('popstate'));
    };
    const onPopState = () => {
      if (syntheticPopstateRef.current) {
        syntheticPopstateRef.current = false;
        return;
      }
      const state = window.history.state && typeof window.history.state === 'object'
        ? window.history.state as Record<string, unknown> : {};
      const key = typeof state.key === 'string' ? state.key : null;
      const fromNativeClick = nativeAnchorClickRef.current;
      const alreadyCommitted = key === stateKey && window.location.hash === activeHash && window.location.pathname === location.pathname;
      window.history.scrollRestoration = 'manual';
      if (typeof state.idx === 'number') historyIndexRef.current = state.idx;
      if (fromNativeClick && (window.location?.hash ?? activeHash) !== activeHash &&
          (!key || key === activeEntryKeyRef.current)) {
        popstateKeyRef.current = assignEntryKey(state);
        syncRouter();
      } else {
        // Router may have committed the destination before this listener runs.
        popstateKeyRef.current = key ?? (window.location.hash !== activeHash ? 'default' : null);
        if (key) activeEntryKeyRef.current = key;
      }
      nativeAnchorClickRef.current = false;
      if (!alreadyCommitted) {
        if (!fromNativeClick) positionsRef.current.set(entry, departure());
        unrestoredEntryRef.current = entry;
      }
    };
    const onHashChange = () => {
      const state = window.history.state && typeof window.history.state === 'object'
        ? window.history.state as Record<string, unknown> : {};
      const key = typeof state.key === 'string' ? state.key : null;
      const popped = popstateKeyRef.current;
      const wasNativeClick = nativeAnchorClickRef.current;
      const wasPop = (popped !== null && (!key || key === popped)) || (!wasNativeClick && key !== null && key === stateKey);
      const nextKey = wasPop ? key ?? popped ?? 'default' : key && key !== activeEntryKeyRef.current ? key : assignEntryKey(state);
      window.history.scrollRestoration = 'manual';
      if (typeof state.idx === 'number' && key === nextKey) historyIndexRef.current = state.idx;
      activeEntryKeyRef.current = nextKey;
      nativeAnchorClickRef.current = false;
      popstateKeyRef.current = null;
      if (!wasNativeClick && !wasPop && popped === null) {
        positionsRef.current.set(entry, departure());
        unrestoredEntryRef.current = entry;
      }
      if (!wasPop) syncRouter();
    };
    const navigation = (window as Window & { navigation?: EventTarget }).navigation;
    const onScrollEnd = (event: Event) => { if (event.target === document) capture(); };
    navigation?.addEventListener('navigate', capture);
    document.addEventListener('scrollend', onScrollEnd);
    // An overlay restores raw pixels first. When its lifetime includes
    // reflow, only the original history entry may restore the reading line.
    let covered: PagePosition | undefined;
    let coveredWidth = 0;
    let stopSettling: (() => void) | undefined;
    const unregisterBeforePause = registerBeforeScrollPause(() => {
      stopSettling?.();
      coveredWidth = window.innerWidth;
      if (!ownsEntry() || unrestoredEntryRef.current === entry) return;
      capture();
      covered = position();
    });
    const restoreCoveredReading = () => {
      const saved = covered;
      covered = undefined;
      if (!saved?.reading || !ownsEntry() || unrestoredEntryRef.current === entry || isSmoothScrollPaused()) return;
      const resolved = resolvePagePosition(saved, location.pathname);
      if (!resolved.passage) return;
      if (Math.abs(resolved.y - window.scrollY) >= 1) {
        window.scrollTo({ left: saved.x, top: resolved.y, behavior: 'instant' });
      }
      // A width change while the body was fixed can deliver a second, native
      // scroll to the locked body's origin *after* the first scrollend. Cover
      // only that one rollback. Ordinary movement and fresh input always win.
      if (coveredWidth === window.innerWidth || resolved.y < window.innerHeight) return;
      const controller = new AbortController();
      const { signal } = controller;
      const cancel = () => controller.abort();
      stopSettling = cancel;
      const deadline = window.setTimeout(cancel, 1500);
      signal.addEventListener('abort', () => {
        window.clearTimeout(deadline);
        stopSettling = undefined;
      }, { once: true });
      for (const type of ['pointerdown', 'touchstart', 'wheel', 'keydown', 'focusin', 'popstate', 'hashchange', 'tlp-scroll-top']) {
        window.addEventListener(type, cancel, { signal, capture: true, passive: true });
      }
      window.addEventListener('scroll', () => {
        if (Math.abs(window.scrollY - resolved.y) < 2) return;
        cancel();
        if (window.scrollY > 1 || !ownsEntry() || isSmoothScrollPaused()) return;
        const target = resolvePagePosition(saved, location.pathname);
        if (target.passage === resolved.passage) {
          window.scrollTo({ left: saved.x, top: target.y, behavior: 'instant' });
        }
      }, { passive: true, signal });
    };
    window.addEventListener('tlp-scroll-resumed', restoreCoveredReading);
    window.addEventListener('scroll', remember, { passive: true });
    window.addEventListener('click', rememberClick, { capture: true });
    window.addEventListener('keydown', remember, { capture: true });
    window.addEventListener('popstate', onPopState);
    window.addEventListener('hashchange', onHashChange);
    return () => {
      navigation?.removeEventListener('navigate', capture);
      document.removeEventListener('scrollend', onScrollEnd);
      stopSettling?.();
      unregisterBeforePause();
      window.removeEventListener('tlp-scroll-resumed', restoreCoveredReading);
      window.removeEventListener('scroll', remember);
      window.removeEventListener('click', rememberClick, { capture: true });
      window.removeEventListener('keydown', remember, { capture: true });
      window.removeEventListener('popstate', onPopState);
      window.removeEventListener('hashchange', onHashChange);
      // A short loading outlet must not overwrite an unfinished POP target.
      const departing = departure();
      positionsRef.current.delete(entry);
      positionsRef.current.set(entry, departing);
      if (positionsRef.current.size > 80) {
        const oldest = positionsRef.current.keys().next().value as string | undefined;
        if (oldest) positionsRef.current.delete(oldest);
      }
    };
  }, [entry]);

  useEffect(() => {
    const routeIdentity = `${location.pathname}${activeHash}`;
    const firstRoute = firstRouteRef.current;
    const savedPosition = !firstRoute && navigationType === 'POP' ? positionsRef.current.get(entry) : undefined;
    const savedY = savedPosition?.y;
    unrestoredEntryRef.current = savedY !== undefined ? entry : null;
    const sameRoute = previousRouteRef.current === routeIdentity;
    if (!firstRoute && sameRoute && savedY === undefined) return;
    previousRouteRef.current = routeIdentity;
    // A visited history entry owns its later reading position even when it
    // originally arrived through a hash. Fresh entries still honor anchors.
    const useHash = Boolean(activeHash) && savedY === undefined;
    // The chrome hook owns visible and inert/aria-hidden state together.
    // Directly removing this class left an inaccessible dock after hash jumps.
    window.dispatchEvent(new Event('tlp-reveal-chrome'));

    let cancelled = false;
    let observer: MutationObserver | null = null;
    let timeoutId = 0;
    let cancelHashFocus: (() => void) | null = null;
    let layoutFrame = 0;
    let layoutTimeoutId = 0;
    let layoutObserver: ResizeObserver | null = null;
    let lastAnchorScrollY: number | null = null;
    let readerInteractedWithHash = false;
    let historyPending = savedY !== undefined;
    let semanticPlaced = false;
    let hashDeferredByPause = false;
    let topDeferredByPause = false;
    let hashExpired = false;
    let passage: ReturnType<typeof resolvePassage>;
    let clearPassage: (() => void) | undefined;

    // Native scroll anchoring and layout shifts may change scrollY without
    // any reader action. Only genuine input may claim ownership of a hash jump.
    const onReaderGesture = () => {
      // Gestures in a modal belong to that modal, not the covered reader.
      if (isSmoothScrollPaused()) return;
      readerInteractedWithHash = true;
      historyPending = false;
      unrestoredEntryRef.current = null;
      hashDeferredByPause = false;
      topDeferredByPause = false;
      cancelHashFocus?.();
      cancelHashFocus = null;
      stopHashObserver();
      layoutObserver?.disconnect();
    };
    const onReaderFocus = (event: FocusEvent) => {
      if (savedPosition?.reading && historyPending && ownsEntry()) {
        // Route-settled landmark focus is part of navigation, not a reader
        // claim. A real focused control must retire semantic placement.
        const target = event.target;
        if (target && target !== document.body && target !== document.documentElement &&
            target !== document.getElementById('main-content')) onReaderGesture();
        return;
      }
      // Assistive technology and native focus changes can move the reader
      // without a pointer or key event. Do not re-anchor over that focus.
      if (lastAnchorScrollY !== null && event.target !== document.body &&
          event.target !== (passage?.focus ?? document.getElementById(decodeHash(activeHash)))) onReaderGesture();
    };
    const onReaderKey = (event: KeyboardEvent) => {
      if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ', 'Tab'].includes(event.key)) {
        onReaderGesture();
      }
    };
    if (useHash || savedY !== undefined || !firstRoute) {
      window.addEventListener('wheel', onReaderGesture, { passive: true });
      window.addEventListener('touchstart', onReaderGesture, { passive: true });
      window.addEventListener('pointerdown', onReaderGesture, { passive: true });
      window.addEventListener('keydown', onReaderKey);
      if (useHash || savedPosition?.reading) window.addEventListener('focusin', onReaderFocus);
    }

    const scrollToNumber = (top: number) => {
      const safeTop = Math.max(0, Number.isFinite(top) ? top : 0);
      window.scrollTo({ top: safeTop, behavior: 'auto' });
    };

    const restoreHistory = () => {
      if (!savedPosition || !historyPending || cancelled || readerInteractedWithHash ||
          !ownsEntry() || isSmoothScrollPaused()) return false;
      const resolved = resolvePagePosition(savedPosition, location.pathname);
      // The outgoing animated route or a loading shell is not the saved passage.
      if (savedPosition.reading && !resolved.passage) return false;
      if (Math.abs(window.scrollY - resolved.y) >= 1) scrollToNumber(resolved.y);
      if (Math.abs(window.scrollY - resolved.y) >= 1) return false;
      unrestoredEntryRef.current = null;
      if (savedPosition.reading) {
        semanticPlaced = true;
        // Keep the existing bounded observer for late font/media reflow.
        return false;
      }
      historyPending = false;
      layoutObserver?.disconnect();
      stopHashObserver();
      return true;
    };

    const yieldToFocusedDescendant = (target: HTMLElement) => {
      // WebKit can deliver native focus before the route effect subscribes,
      // or before its first placement. Recheck actual ownership at the write.
      const active = document.activeElement;
      if (active === target || !target.contains(active)) return false;
      onReaderGesture();
      return true;
    };

    const anchorPosition = (target: HTMLElement) => {
      if (!passage) return target.getBoundingClientRect().top + window.scrollY - anchorScrollOffset(target);
      const rect = Array.from(passage.range.getClientRects()).find(r => r.width && r.height);
      return rect ? rect.top + window.scrollY + readingBlockShift(passage.block) - readingLine(passage.flow) : null;
    };

    const scrollToHashTarget = (target: HTMLElement) => {
      if (yieldToFocusedDescendant(target)) return;
      window.dispatchEvent(new Event('tlp-anchor-navigation'));
      // Round toward the document start so fractional pixels cannot hide an anchor.
      const y = anchorPosition(target);
      if (y === null) return;
      if (passage) clearPassage = paintPassage(passage.range);
      const top = Math.floor(y);
      window.scrollTo({ top: Math.max(0, top), behavior: 'auto' });
      lastAnchorScrollY = window.scrollY;
      cancelHashFocus?.();
      cancelHashFocus = scheduleProgrammaticFocus(() => !isSmoothScrollPaused() && target.isConnected ? target : null);
    };

    const findAndScrollToHash = () => {
      if (!activeHash || hashExpired) return false;
      if (isSmoothScrollPaused()) { hashDeferredByPause = true; return false; }
      hashDeferredByPause = false;
      const id = decodeHash(activeHash);
      if (id.startsWith('read1.')) {
        passage = resolvePassage(id, location.pathname);
        if (!passage || anchorPosition(passage.focus) === null) return false;
      }
      const target = passage?.focus ?? (id ? document.getElementById(id) : null);
      if (!target) return false;
      scrollToHashTarget(target);
      return true;
    };

    // Reflow after async author hydration, lazy poem chunks and decoded media can
    // move an already-correct hash target. Keep one passive, event-driven owner
    // until layout settles, without an interpolation loop or reader-scroll theft.
    const alignHashAfterLayout = () => {
      if (cancelled || readerInteractedWithHash || hashExpired || lastAnchorScrollY === null || !activeHash) return;
      if (isSmoothScrollPaused()) { hashDeferredByPause = true; return; }
      hashDeferredByPause = false;
      const id = decodeHash(activeHash);
      const target = passage?.focus ?? document.getElementById(id);
      if (!target || (passage && !target.isConnected) || yieldToFocusedDescendant(target)) return;
      const y = anchorPosition(target);
      if (y === null) return;
      const delta = y - window.scrollY;
      if (delta >= 0 && delta < 1) return;
      const top = Math.max(0, Math.floor(y));
      if (top === window.scrollY) return;
      window.scrollTo({ top, behavior: 'auto' });
      lastAnchorScrollY = window.scrollY;
    };
    const scheduleHashLayoutAlignment = () => {
      if (layoutFrame || cancelled || readerInteractedWithHash || (savedY !== undefined && !historyPending)) return;
      layoutFrame = requestAnimationFrame(() => {
        layoutFrame = 0;
        if (savedY !== undefined) {
          restoreHistory();
        } else if (topDeferredByPause) {
          if (isSmoothScrollPaused()) return;
          topDeferredByPause = false;
          scrollToNumber(0);
        } else if (hashDeferredByPause && lastAnchorScrollY === null) {
          if (findAndScrollToHash()) stopHashObserver();
        } else alignHashAfterLayout();
      });
    };

    // First correction follows the full JSON commit. A bounded ResizeObserver
    // also corrects later lazy geometry changes that happen after that event.
    const onPoetCorpusHydrated = (event: Event) => {
      const poetId = (event as CustomEvent<{ poetId?: string }>).detail?.poetId;
      if ((!useHash && savedY === undefined) || !poetId || location.pathname.replace(/\/$/, '') !== `/poets/${poetId}`) return;
      scheduleHashLayoutAlignment();
    };
    window.addEventListener('tlp-poet-corpus-hydrated', onPoetCorpusHydrated);
    // A POP restore may be deferred solely by an overlay lock. Its release
    // need not change the DOM or viewport height, so observe that actual
    // ownership transition instead of hoping for an unrelated mutation.
    const onScrollResumed = () => {
      if (!isSmoothScrollPaused() && (historyPending || topDeferredByPause || (hashDeferredByPause && !hashExpired))) scheduleHashLayoutAlignment();
    };
    window.addEventListener('tlp-scroll-resumed', onScrollResumed);
    if (savedPosition?.reading) {
      window.addEventListener('resize', scheduleHashLayoutAlignment, { passive: true });
      document.fonts?.ready.then(scheduleHashLayoutAlignment);
    }

    if (useHash || savedY !== undefined) {
      if (typeof ResizeObserver !== 'undefined') {
        layoutObserver = new ResizeObserver(scheduleHashLayoutAlignment);
        layoutObserver.observe(document.body);
      }
      // The ownership deadline is independent of observer availability.
      // Corpus events and overlay releases can also schedule layout work.
      layoutTimeoutId = window.setTimeout(() => {
        layoutObserver?.disconnect();
        if (savedPosition?.reading && historyPending && !semanticPlaced && ownsEntry() && !isSmoothScrollPaused()) {
          // A removed passage may never appear. Fall back only at the deadline,
          // never treat an outgoing page's matching pixel offset as readiness.
          scrollToNumber(savedPosition.y);
        }
        stopHashObserver();
        historyPending = false;
        hashExpired = true;
        hashDeferredByPause = false;
      }, HASH_OBSERVER_TIMEOUT_MS);
    }

    const stopHashObserver = () => {
      observer?.disconnect();
      observer = null;
      if (timeoutId) {
        window.clearTimeout(timeoutId);
        timeoutId = 0;
      }
    };

    const expireHashObserver = () => {
      hashExpired = true;
      hashDeferredByPause = false;
      stopHashObserver();
    };

    const restore = () => {
      firstRouteRef.current = false;
      // The ownership deadline can fire while the first RAF is suspended.
      // Never revive expired work by registering a new observer afterwards.
      if (cancelled || readerInteractedWithHash || (useHash && hashExpired) ||
          (savedY !== undefined && !historyPending)) return;
      if (savedY !== undefined) {
        if (restoreHistory()) return;
        // A short loading shell may clamp the offset or lack the passage.
        // Retry only on actual DOM/layout changes and the existing deadline.
        observer = new MutationObserver(scheduleHashLayoutAlignment);
        observer.observe(document.body ?? document.documentElement, { childList: true, subtree: true });
        scheduleHashLayoutAlignment();
        return;
      }
      if (useHash) {
        if (findAndScrollToHash()) return;

        observer = new MutationObserver(() => {
          if (cancelled || readerInteractedWithHash) return;
          if (findAndScrollToHash()) stopHashObserver();
        });
        observer.observe(document.body ?? document.documentElement, { childList: true, subtree: true });
        // Close the race between the first lookup and observer registration: a
        // target inserted in that narrow window must still be resolved without
        // polling or waiting for an unrelated later mutation.
        if (findAndScrollToHash()) {
          stopHashObserver();
          return;
        }
        timeoutId = window.setTimeout(expireHashObserver, HASH_OBSERVER_TIMEOUT_MS);
        return;
      }

      // Initial POP has no saved in-memory position. A delayed fallback to zero
      // must not erase native reader movement made before this frame executes.
      if (firstRoute) return;
      if (isSmoothScrollPaused()) {
        topDeferredByPause = true;
        layoutTimeoutId = window.setTimeout(() => { topDeferredByPause = false; }, HASH_OBSERVER_TIMEOUT_MS);
        return;
      }
      scrollToNumber(0);
    };

    const frame = requestAnimationFrame(restore);
    return () => {
      cancelled = true;
      clearPassage?.();
      cancelAnimationFrame(frame);
      stopHashObserver();
      cancelHashFocus?.();
      window.removeEventListener('tlp-poet-corpus-hydrated', onPoetCorpusHydrated);
      window.removeEventListener('tlp-scroll-resumed', onScrollResumed);
      if (savedPosition?.reading) window.removeEventListener('resize', scheduleHashLayoutAlignment);
      layoutObserver?.disconnect();
      if (layoutTimeoutId) window.clearTimeout(layoutTimeoutId);
      if (layoutFrame) cancelAnimationFrame(layoutFrame);
      if (useHash || savedY !== undefined || !firstRoute) {
        window.removeEventListener('wheel', onReaderGesture);
        window.removeEventListener('touchstart', onReaderGesture);
        window.removeEventListener('pointerdown', onReaderGesture);
        window.removeEventListener('keydown', onReaderKey);
        if (useHash || savedPosition?.reading) window.removeEventListener('focusin', onReaderFocus);
      }
    };
  }, [entry, activeHash, location.pathname, navigationType]);

  return <>{children}</>;
};

export default SmoothScroll;