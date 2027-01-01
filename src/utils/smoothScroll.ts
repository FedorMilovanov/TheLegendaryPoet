const FIXED_HEADER_OFFSET = 96;
const pauseTokens = new Set<symbol>();
let beforeFirstPause: (() => void) | undefined;

/** The existing route coordinator may sample the uncovered reader once. */
export function registerBeforeScrollPause(capture: () => void) {
  beforeFirstPause = capture;
  return () => { if (beforeFirstPause === capture) beforeFirstPause = undefined; };
}

// A malformed URL fragment is an unresolved target, not a reader crash.
export function decodeHash(hash: string) {
  const raw = hash.replace(/^#/, '');
  if (!raw) return '';
  try { return decodeURIComponent(raw); } catch { return raw; }
}

/**
 * Records nested overlay ownership. The overlay itself remains responsible for
 * its body lock; native document scrolling has no animation target that needs
 * to be paused or synchronised when the lock is released.
 */
export function pauseSmoothScroll(reason = 'overlay') {
  const token = Symbol(reason);
  if (pauseTokens.size === 0) beforeFirstPause?.();
  pauseTokens.add(token);
  let released = false;

  return (_restoredScrollY?: number) => {
    if (released) return;
    released = true;
    pauseTokens.delete(token);
    // The final overlay has restored its body styles and scroll offset before
    // releasing this token. Resume only after the last nested owner leaves.
    if (pauseTokens.size === 0 && typeof window !== 'undefined') {
      window.dispatchEvent(new Event('tlp-scroll-resumed'));
    }
  };
}

export function isSmoothScrollPaused() {
  return pauseTokens.size > 0;
}

/** Keep the existing default offset for every other route. The mobile essay
 * disclosure occupies its own sticky strip, so its targets need enough room
 * under both the revealed header and chapter control, even on first hash load. */
export function anchorScrollOffset(target: HTMLElement) {
  // Retain the existing alignment of poem cards. Their own heading inset
  // clears the compact control. The destinations in the outline need more.
  const overview = target.closest('#poet-overview');
  if (overview && target !== overview) {
    const chip = overview.querySelector<HTMLElement>('[data-poet-chip]');
    if (chip?.offsetHeight && (target.id === 'memory-places' || target.id === 'poem-contents' || target.id === 'blok-contents' ||
        Array.from(chip.querySelectorAll('a')).some(link => link.hash === '#' + target.id))) {
      return FIXED_HEADER_OFFSET + chip.offsetHeight;
    }
  }
  if (!target.closest('[data-essay-toc-grid]')?.querySelector<HTMLElement>('.section-chip')?.offsetHeight) return FIXED_HEADER_OFFSET;
  return Number.parseFloat(getComputedStyle(target).scrollMarginTop) || FIXED_HEADER_OFFSET;
}

export function scrollToId(id: string) {
  const el = document.getElementById(id);
  if (!el) return;
  const prefersReduced =
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const top = el.getBoundingClientRect().top + window.scrollY - anchorScrollOffset(el);

  window.scrollTo({
    top: Math.max(0, top),
    behavior: prefersReduced ? 'auto' : 'smooth',
  });
}
