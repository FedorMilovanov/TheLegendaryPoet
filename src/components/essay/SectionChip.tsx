import { useRef } from 'react';
import { ChevronDown } from 'lucide-react';
import type { TocEntry } from './ArticleRenderer';
import { scrollToId } from '../../utils/smoothScroll';

/**
 * Compact mobile chapter control, bounded by the article itself.
 * Its sticky inset follows the shared reading-chrome state, so it remains
 * reachable on both downward and upward reading gestures and stops before
 * the community panel/footer. Desktop uses the sticky sidebar TOC.
 */
export default function SectionChip({ toc, current }: { toc: TocEntry[]; current: TocEntry | null }) {
  const popRef = useRef<HTMLDivElement>(null);

  if (toc.length === 0) return null;

  const go = (anchor: string) => {
    popRef.current?.hidePopover?.();
    const hash = `#${encodeURIComponent(anchor)}`;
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
        <div className="mb-2 text-[10px] font-bold uppercase tracking-[0.22em] text-luxury-gold/70">Оглавление</div>
        <nav aria-label="Разделы статьи">
          <ul>
            {toc.map((section) => (
              <li key={section.anchor}>
                <button
                  type="button"
                  data-anchor={section.anchor}
                  onClick={() => go(section.anchor)}
                  aria-current={current?.anchor === section.anchor ? 'location' : undefined}
                  className={`section-chip-row min-h-11 ${current?.anchor === section.anchor ? 'is-current' : ''}`}
                >
                  <span className="section-chip-num">{String(section.number).padStart(2, '0')}</span>
                  <span>{section.heading}</span>
                </button>
              </li>
            ))}
          </ul>
        </nav>
      </div>
    </div>
  );
}
