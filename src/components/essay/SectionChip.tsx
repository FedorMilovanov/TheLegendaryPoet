import { useEffect, useRef } from 'react';
import { ChevronDown } from 'lucide-react';
import type { TocEntry } from './ArticleRenderer';
import { scrollToId } from '../../utils/smoothScroll';

/** One compact mobile/tablet disclosure in the article's own sticky
 * containing block. It follows the existing header's chrome state without
 * becoming inaccessible when the reader scrolls upward. Desktop shares
 * its current section and retains the native sidebar. */
export default function SectionChip({ toc, current }: { toc: TocEntry[]; current: TocEntry | null }) {
  const popRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const desktop = window.matchMedia('(min-width: 64rem)');
    const onBreakpoint = () => {
      if (desktop.matches) popRef.current?.hidePopover?.();
    };
    desktop.addEventListener('change', onBreakpoint);
    return () => desktop.removeEventListener('change', onBreakpoint);
  }, []);

  if (toc.length === 0) return null;

  const revealCurrentSection = () => {
    // The native popover opens after the click default action; reveal the
    // current row on the next frame, scrolling only this menu, never the page.
    window.requestAnimationFrame(() => {
      const panel = popRef.current;
      const active = panel?.querySelector<HTMLElement>('[aria-current="location"]');
      if (!panel || !active || !panel.matches(':popover-open')) return;
      const panelBox = panel.getBoundingClientRect();
      const activeBox = active.getBoundingClientRect();
      if (activeBox.top < panelBox.top + 8) {
        panel.scrollTop += activeBox.top - panelBox.top - 8;
      } else if (activeBox.bottom > panelBox.bottom - 8) {
        panel.scrollTop += activeBox.bottom - panelBox.bottom + 8;
      }
    });
  };

  const go = (anchor: string) => {
    popRef.current?.hidePopover?.();
    const hash = "#" + encodeURIComponent(anchor);
    if (window.location.hash !== hash) {
      window.location.hash = hash;
    } else {
      scrollToId(anchor);
    }
  };

  return (
    <div className="section-chip lg:hidden">
      <button
        type="button"
        popoverTarget="essay-toc-popover"
        aria-controls="essay-toc-popover"
        onClick={revealCurrentSection}
        className="section-chip-btn min-h-11"
        aria-label="Оглавление статьи"
      >
        {current ? (
          <>
            <span className="section-chip-num">{String(current.number).padStart(2, '0')}</span>
            <span className="section-chip-title">{current.heading}</span>
          </>
        ) : (
          <span className="section-chip-title">Оглавление</span>
        )}
        <ChevronDown size={13} className="shrink-0 opacity-60" />
      </button>

      <div ref={popRef} id="essay-toc-popover" popover="auto" className="section-chip-pop">
        <div className="mb-2 text-[10px] font-bold uppercase tracking-[0.22em] theme-control-action">Оглавление</div>
        <nav aria-label="Разделы статьи">
          <ul>
            {toc.map((s) => (
              <li key={s.anchor}>
                <button
                  type="button"
                  onClick={() => go(s.anchor)}
                  aria-current={current?.anchor === s.anchor ? 'location' : undefined}
                  className={`section-chip-row min-h-11 ${current?.anchor === s.anchor ? 'is-current' : ''}`}
                >
                  <span className="section-chip-num">{String(s.number).padStart(2, '0')}</span>
                  <span>{s.heading}</span>
                </button>
              </li>
            ))}
          </ul>
        </nav>
      </div>
    </div>
  );
}
