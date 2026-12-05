import { useEffect, useRef, type MouseEvent } from 'react';
import { ChevronDown } from 'lucide-react';
import type { TocEntry } from './ArticleRenderer';
import { scrollToId } from '../../utils/smoothScroll';

export const readerFocusRing = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--tlp-focus-ring)]';

type TocProps = { toc: TocEntry[]; current: TocEntry | null };

export function revealTocRow(panel: HTMLElement) {
  const row = panel.querySelector<HTMLElement>('[aria-current="location"]');
  if (!row) return;
  const box = panel.getBoundingClientRect(), active = row.getBoundingClientRect();
  if (active.top < box.top) panel.scrollTop += active.top - box.top;
  else if (active.bottom > box.bottom) panel.scrollTop += active.bottom - box.bottom;
}

export function TocLinks({ toc, current, desktop }: TocProps & { desktop?: boolean }) {
  const go = (event: MouseEvent<HTMLAnchorElement>, anchor: string) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    window.dispatchEvent(new Event('tlp-anchor-navigation'));
    event.currentTarget.closest<HTMLElement>('[popover]')?.hidePopover?.();
    if (window.location.hash === '#' + encodeURIComponent(anchor)) {
      event.preventDefault();
      document.getElementById(anchor)?.focus({ preventScroll: true });
      scrollToId(anchor);
    }
  };
  return (
    <ul className={desktop ? 'space-y-1' : undefined}>
      {toc.map(s => {
        const active = current?.anchor === s.anchor;
        return (
          <li key={s.anchor}>
            <a href={`#${encodeURIComponent(s.anchor)}`} onClick={event => go(event, s.anchor)} aria-current={active ? 'location' : undefined}
              className={`section-chip-row flex border-l-2 border-transparent text-left leading-snug hover:bg-white/[0.03] ${readerFocusRing} ${desktop ? 'min-h-9 items-start' : 'min-h-11 items-baseline'} ${active ? 'theme-control-selected' : 'theme-functional-muted'}`}>
              <span className="shrink-0 font-serif text-xs tabular-nums theme-functional-muted">{String(s.number).padStart(2, '0')}</span>
              <span>{s.heading}</span>
            </a>
          </li>
        );
      })}
    </ul>
  );
}

/** One compact mobile/tablet disclosure in the article's own sticky
 * containing block. It follows the existing header's chrome state without
 * becoming inaccessible when the reader scrolls upward. Desktop shares
 * its current section and retains the native sidebar. */
export default function SectionChip({ toc, current }: TocProps) {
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

  const number = current && String(current.number).padStart(2, '0');
  const label = 'Оглавление · ' + toc.length;
  const revealCurrentSection = () => {
    window.requestAnimationFrame(() => {
      const panel = popRef.current;
      if (panel?.matches(':popover-open')) revealTocRow(panel.querySelector('nav')!);
    });
  };

  return (
    <div className="section-chip lg:hidden">
      <button
        type="button"
        popoverTarget="essay-toc-popover"
        aria-controls="essay-toc-popover"
        onClick={revealCurrentSection}
        className="section-chip-btn flex min-h-11 w-full items-center"
        aria-label={current ? `${number} ${current.heading} — Оглавление статьи` : 'Оглавление статьи'}
      >
        {number && <span className="section-chip-num shrink-0">{number}</span>}
        <span className="flex-1 truncate text-left">{current?.heading ?? 'Оглавление'}</span>
        <ChevronDown size={13} className="shrink-0 opacity-60" />
      </button>

      <div ref={popRef} id="essay-toc-popover" popover="auto" className="section-chip-pop flex-col">
        <button type="button" popoverTarget="essay-toc-popover" popoverTargetAction="hide"
          aria-label={label + ' — Закрыть'}
          className={`mb-2 flex min-h-11 shrink-0 items-center justify-between text-[10px] font-bold uppercase tracking-[0.22em] theme-control-action ${readerFocusRing}`}>
          {label}<span aria-hidden="true" className="text-xl leading-none">×</span>
        </button>
        <nav aria-label="Разделы статьи" className="overflow-y-auto overscroll-contain">
          <TocLinks toc={toc} current={current} />
        </nav>
      </div>
    </div>
  );
}
