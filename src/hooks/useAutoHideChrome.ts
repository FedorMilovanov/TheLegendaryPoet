import { useEffect } from 'react';
import { useLocation } from 'react-router';
import { focusProgrammatically } from '../utils/focusRuntime';
import { createIsolationScope } from '../utils/accessibilityIsolation';

/**
 * Universal "reading mode" chrome auto-hide (the Medium / iOS-Safari pattern).
 *
 * Mounted ONCE at the app root. Watches scroll direction and toggles a single
 * `chrome-hidden` class on <html>; fixed UI elements (header, mobile dock,
 * reading-progress bar, scroll-top button) each opt in via CSS. Scrolling down
 * past the threshold tucks the chrome away so long reads are immersive;
 * any upward scroll — or nearing the top — brings it back instantly.
 *
 * Deliberately CSS-driven: adding a new fixed element later means one CSS
 * rule, not another scroll listener.
 */
const SHOW_AT_TOP = 96; // always show chrome within this distance from the top
const HIDE_AFTER = 240; // never hide until scrolled at least this far
const DELTA = 8; // ignore sub-pixel/jitter scrolls

export function useAutoHideChrome() {
  const { pathname } = useLocation();

  useEffect(() => {
    const root = document.documentElement;
    let lastY = window.scrollY;
    let hidden = false;
    let preserveChromeForAnchor = false;
    let ticking = false;
    let pendingFrame: number | null = null;
    const chromeIsolation = createIsolationScope();

    const chromeElements = () => [
      ...document.querySelectorAll<HTMLElement>('.site-header, .mobile-dock, .palette-fab'),
    ];

    const syncChromeAccessibility = (nextHidden: boolean) => {
      const elements = chromeElements();
      if (nextHidden) {
        const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        if (active && elements.some((element) => element.contains(active))) {
          focusProgrammatically(document.getElementById('main-content'));
        }
        chromeIsolation.sync(elements);
        return;
      }
      chromeIsolation.clear();
    };

    const apply = (next: boolean) => {
      if (next !== hidden) {
        hidden = next;
        syncChromeAccessibility(hidden);
      }
      root.classList.toggle('chrome-hidden', hidden);
    };

    const revealOnNavigation = () => apply(false);
    // Hash jumps are deliberate programmatic navigation, not reading gestures.
    // Keep chrome visible until the next real input, then resume normal auto-hide.
    const preserveChromeForAnchorNavigation = () => {
      preserveChromeForAnchor = true;
      lastY = window.scrollY;
      apply(false);
    };
    const releaseAnchorChrome = () => {
      if (!preserveChromeForAnchor) return;
      preserveChromeForAnchor = false;
      lastY = window.scrollY;
    };
    const resumeAtRestoredPosition = () => { lastY = window.scrollY; };

    const onScroll = () => {
      if (ticking) return;
      ticking = true;
      pendingFrame = requestAnimationFrame(() => {
        pendingFrame = null;
        ticking = false;
        // A fixed-body modal can temporarily report scrollY=0. It is not a reader gesture.
        if (root.classList.contains('overlay-open')) return;
        const y = window.scrollY;
        if (preserveChromeForAnchor) {
          lastY = y;
          return;
        }
        const diff = y - lastY;
        // Returning to the top is an invariant, not a thresholded scroll gesture:
        // WebKit may coalesce small final scroll events below DELTA.
        if (y <= SHOW_AT_TOP) {
          apply(false);
          lastY = y;
        } else if (Math.abs(diff) >= DELTA) {
          if (diff > 0 && y > HIDE_AFTER) apply(true);
          else if (diff < 0) apply(false);
          lastY = y;
        }
      });
    };

    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('tlp-reveal-chrome', revealOnNavigation);
    window.addEventListener('tlp-anchor-navigation', preserveChromeForAnchorNavigation);
    window.addEventListener('wheel', releaseAnchorChrome, { passive: true });
    window.addEventListener('touchstart', releaseAnchorChrome, { passive: true });
    window.addEventListener('pointerdown', releaseAnchorChrome, { passive: true });
    window.addEventListener('keydown', releaseAnchorChrome);
    window.addEventListener('tlp-scroll-resumed', resumeAtRestoredPosition);
    return () => {
      // A frame queued before route unmount must not restore stale chrome state.
      if (pendingFrame !== null) cancelAnimationFrame(pendingFrame);
      pendingFrame = null;
      ticking = false;
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('tlp-reveal-chrome', revealOnNavigation);
      window.removeEventListener('tlp-anchor-navigation', preserveChromeForAnchorNavigation);
      window.removeEventListener('wheel', releaseAnchorChrome);
      window.removeEventListener('touchstart', releaseAnchorChrome);
      window.removeEventListener('pointerdown', releaseAnchorChrome);
      window.removeEventListener('keydown', releaseAnchorChrome);
      window.removeEventListener('tlp-scroll-resumed', resumeAtRestoredPosition);
      root.classList.remove('chrome-hidden');
      syncChromeAccessibility(false);
    };
  }, [pathname]);
}
