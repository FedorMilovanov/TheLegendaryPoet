import { anchorScrollOffset, isSmoothScrollPaused } from './smoothScroll';

/** Use the current Reader's chapter line, including short mobile chrome. */
export function readingLine(flow?: HTMLElement) {
  const heading = flow?.dataset.readingFlow === 'essay' ? flow.querySelector<HTMLElement>('h2[id]') : null;
  return Math.max(window.innerHeight * 0.34, heading ? anchorScrollOffset(heading) + 8 : 0);
}

interface ReadingBookmark {
  flow: string;
  edition?: string;
  passage: number;
  fraction: number;
  gap: number;
}

export interface PagePosition {
  x: number;
  y: number;
  reading?: ReadingBookmark;
}

const readingFlows = (pathname: string) => {
  const route = pathname.replace(/\/$/, '');
  return Array.from(document.querySelectorAll<HTMLElement>('[data-reading-flow]')).filter(
    flow => flow.closest('[data-reading-route]')?.getAttribute('data-reading-route') === route,
  );
};

/** Measure only on departure/lock, not on every scroll. Store layout values
 * and a passage address, never DOM nodes from an unmounted article. */
function captureReadingBookmark(y: number, pathname: string): ReadingBookmark | undefined {
  if (y <= 0) return;
  for (const flow of readingFlows(pathname)) {
    const line = readingLine(flow);
    const bounds = flow.getBoundingClientRect();
    if (!bounds.width || bounds.top > line || bounds.bottom < line) continue;
    // A floated photo and the prose beside it can both cross the line. Use
    // the middle of the reading column to disambiguate, not DOM order.
    const center = bounds.left + bounds.width / 2;
    let closest: { passage: number; fraction: number; gap: number; inlineGap: number } | undefined;
    for (let passage = 0; passage < flow.children.length; passage++) {
      const block = flow.children[passage] as HTMLElement;
      const rect = block.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      const shift = readingBlockShift(block);
      const top = rect.top + shift;
      const point = Math.min(rect.bottom + shift, Math.max(top, line));
      const gap = line - point;
      const inlineGap = Math.max(0, rect.left - center, center - rect.right);
      if (!closest || Math.abs(gap) < Math.abs(closest.gap) ||
          (Math.abs(gap) === Math.abs(closest.gap) && inlineGap < closest.inlineGap)) {
        closest = { passage, fraction: (point - top) / rect.height, gap, inlineGap };
      }
      if (!gap && !inlineGap) break;
    }
    if (closest) return {
      flow: flow.dataset.readingFlow!, edition: flow.dataset.readingEdition, passage: closest.passage, fraction: closest.fraction, gap: closest.gap,
    };
  }
}

export function capturePagePosition(pathname: string): PagePosition {
  return { x: window.scrollX, y: window.scrollY, reading: captureReadingBookmark(window.scrollY, pathname) };
}

/** Essay reveals animate the ink, not the final reading position. Used by
 * both return bookmarks and incoming quotes; do not wait out the animation. */
export function readingBlockShift(block: HTMLElement | null) {
  const flow = block?.parentElement;
  return block && flow?.dataset.readingFlow === 'essay' && block.offsetParent === flow
    ? flow.getBoundingClientRect().top + flow.clientTop + block.offsetTop - block.getBoundingClientRect().top : 0;
}

/** Call only on the matching page, after restoring the body's normal layout. */
export function resolvePagePosition(saved: PagePosition, pathname: string): { y: number; passage?: HTMLElement } {
  const mark = saved.reading;
  if (mark) {
    const flow = readingFlows(pathname).find(candidate => candidate.dataset.readingFlow === mark.flow && candidate.dataset.readingEdition === mark.edition);
    const passage = flow?.children[mark.passage] as HTMLElement | undefined;
    if (flow && passage?.isConnected) {
      // Equal overall flow bounds do not imply equal passage geometry or viewport.
      const rect = passage.getBoundingClientRect();
      if (rect.width && rect.height) {
        return { y: Math.max(0, window.scrollY + rect.top + readingBlockShift(passage) + mark.fraction * rect.height + mark.gap - readingLine(flow)), passage };
      }
    }
  }
  return { y: saved.y };
}

/** A settled semantic sample belongs to one painted history entry. Ordinary
 * scroll events update only numbers; a moved pixel invalidates the old mark. */
export function createReadingDepartureSampler(ownsEntry: () => boolean, pathname: string) {
  let x = window.scrollX;
  let y = window.scrollY;
  let settled: PagePosition | undefined;
  const canSample = () => ownsEntry() && !isSmoothScrollPaused();
  const remember = () => {
    if (!canSample()) return;
    if (x !== window.scrollX || y !== window.scrollY) settled = undefined;
    x = window.scrollX;
    y = window.scrollY;
  };
  const capture = () => {
    if (!canSample()) return;
    remember();
    settled = capturePagePosition(pathname);
  };
  return { remember, capture, position: (): PagePosition => settled ?? { x, y } };
}
