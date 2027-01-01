import { useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { Check, Link2 } from 'lucide-react';
import { linkToPassage, privateRegion } from '../../utils/sharedPassage';

/** The Reader owns exact published passages. For other public text use
 * native text fragments. Never send both instructions for the same range:
 * a browser can scroll to a different occurrence after hydration. */
// Escape separators in the native directive.
function encodeFragmentPart(s: string): string {
  return encodeURIComponent(s).replace(/-/g, '%2D');
}

/** Build `#:~:text=` URL for the current page pointing at `text`. */
function buildFragmentUrl(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  const base = `${window.location.origin}${window.location.pathname}`;
  const words = clean.split(' ');
  if (clean.length <= 120 || words.length <= 10) {
    return `${base}#:~:text=${encodeFragmentPart(clean)}`;
  }
  // Long selections: range syntax (textStart,textEnd) keeps the URL short.
  const start = words.slice(0, 5).join(' ');
  const end = words.slice(-5).join(' ');
  return `${base}#:~:text=${encodeFragmentPart(start)},${encodeFragmentPart(end)}`;
}

function readPublicSelection(scope: HTMLElement | null) {
  const selection = document.getSelection();
  if (!scope || selection?.rangeCount !== 1 || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  const common = range.commonAncestorContainer;
  const host = common instanceof Element ? common : common.parentElement;
  if (!scope.contains(common) || host?.closest(privateRegion)) return null;
  // A range can start and end in public text but cross a local comment.
  if (common instanceof Element && Array.from(common.querySelectorAll(privateRegion)).some(node => range.intersectsNode(node))) return null;
  return selection.toString().trim() ? range : null;
}

function visibleRect(range: Range) {
  const rect = range.getBoundingClientRect();
  return rect.width && rect.height && rect.bottom > 0 && rect.top < window.innerHeight &&
    rect.right > 0 && rect.left < window.innerWidth ? rect : null;
}

function sameSelection(a: Range, b: Range | null) {
  return b !== null && a.startContainer === b.startContainer && a.startOffset === b.startOffset &&
    a.endContainer === b.endContainer && a.endOffset === b.endOffset;
}

interface ShareLineProps {
  /** The element whose text is shareable (e.g. the essay <article>). */
  scopeRef: RefObject<HTMLElement | null>;
}

export default function ShareLine({ scopeRef }: ShareLineProps) {
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const [feedback, setFeedback] = useState<'copied' | 'failed' | null>(null);
  const visibleRange = useRef<Range | null>(null);
  const copiedRange = useRef<Range | null>(null);
  const copiedTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    let raf = 0;
    let tracked: Element | null = null;
    // The selected paragraph can move without resizing the article. Keep
    // observing it after it leaves the viewport, so it can also come back.
    const intersection = new IntersectionObserver(() => schedule());

    const place = () => {
      const range = readPublicSelection(scopeRef.current);
      const common = range?.commonAncestorContainer;
      const target = common instanceof Element ? common : common?.parentElement ?? null;
      if (tracked !== target) {
        intersection.disconnect();
        tracked = target;
        if (target) intersection.observe(target);
      }
      visibleRange.current = range?.cloneRange() ?? null;
      if (copiedRange.current && !sameSelection(copiedRange.current, range)) {
        copiedRange.current = null;
        window.clearTimeout(copiedTimer.current);
        setFeedback(null);
      }
      if (!range) {
        setPos(null);
        return;
      }
      const rect = visibleRect(range);
      if (!rect) {
        visibleRange.current = null;
        setPos(null);
        return;
      }
      const chipH = 40;
      const above = rect.top > chipH + 64;
      setPos({
        top: above ? rect.top - chipH - 10 : rect.bottom + 12,
        left: Math.min(Math.max(rect.left + rect.width / 2, 90), window.innerWidth - 90),
      });
    };

    const schedule = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(place);
    };

    // Reflow can move the selection by whole screens without a scroll event.
    const resize = new ResizeObserver(schedule);
    if (scopeRef.current) resize.observe(scopeRef.current);
    window.addEventListener('tlp-poet-corpus-hydrated', schedule);
    document.fonts.addEventListener('loadingdone', schedule);
    document.addEventListener('selectionchange', schedule);
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    return () => {
      cancelAnimationFrame(raf);
      resize.disconnect();
      intersection.disconnect();
      window.removeEventListener('tlp-poet-corpus-hydrated', schedule);
      document.fonts.removeEventListener('loadingdone', schedule);
      document.removeEventListener('selectionchange', schedule);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      visibleRange.current = null;
      copiedRange.current = null;
      window.clearTimeout(copiedTimer.current);
    };
  }, [scopeRef]);

  const copy = async () => {
    const range = readPublicSelection(scopeRef.current);
    const shown = visibleRange.current;
    if (!range || !shown || !sameSelection(shown, range)) return;
    if (!visibleRect(range)) {
      visibleRange.current = null;
      setPos(null);
      return;
    }
    const text = document.getSelection()?.toString() ?? '';
    const snapshot = range.cloneRange();
    copiedRange.current = snapshot;
    window.clearTimeout(copiedTimer.current);
    setFeedback(null);
    let result: 'copied' | 'failed' = 'copied';
    try {
      const passage = linkToPassage(range);
      await navigator.clipboard.writeText(passage ? location.origin + location.pathname + passage : buildFragmentUrl(text));
    } catch {
      result = 'failed';
    }
    if (copiedRange.current !== snapshot || !sameSelection(snapshot, readPublicSelection(scopeRef.current))) return;
    setFeedback(result);
    copiedTimer.current = window.setTimeout(() => {
      if (copiedRange.current !== snapshot) return;
      copiedRange.current = null;
      setFeedback(null);
    }, 1400);
  };

  if (!pos) return null;

  return (
    <button
      type="button"
      className="share-line-chip"
      style={{ top: pos.top, left: pos.left, '--share-x': `${pos.left}px`, '--share-y': `${pos.top}px` } as CSSProperties}
      // Keep the selection alive: the button must not steal it on tap.
      onPointerDown={(e) => e.preventDefault()}
      onClick={copy}
      aria-live="polite"
    >
      {feedback === 'copied' ? (
        <>
          <Check size={13} aria-hidden="true" /> Скопировано
        </>
      ) : (
        <>
          <Link2 size={13} aria-hidden="true" /> {feedback === 'failed' ? 'Не удалось скопировать' : 'Ссылка на строку'}
        </>
      )}
    </button>
  );
}
