import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import SectionChip, { TocLinks, revealTocRow } from '../essay/SectionChip';
import type { TocEntry } from '../essay/ArticleRenderer';

const headings: Record<string, string> = {
  'poet-intro': 'О поэте',
  'poet-longreads-title': 'Статьи и исследования',
  'poet-collections': 'Подборки',
  'poet-videos-heading': 'Видео',
  'poet-biography': 'Биография',
  'poet-rating': 'Оценка читателей',
  'poet-worldview': 'Духовный путь',
  'poet-history': 'Исторический контекст',
  'memory-places-heading': 'Места памяти',
  'poet-sources-heading': 'Источники',
  'poet-character': 'Характер и поступки',
  'poet-testimonies': 'Свидетельства',
  'poet-verdict': 'Итог',
  'akhmatova-requiem': 'О «Реквиеме»',
  'poet-lyrics': 'Стихотворения',
};

interface Props {
  content: RefObject<HTMLDivElement | null>;
  children: ReactNode;
}

/** Keep the outline outside the text so following the reader never
 * rerenders the poem cards or changes the address in the history. */
export default function PoetContents({ content, children }: Props) {
  const panel = useRef<HTMLElement>(null);
  const [toc, setToc] = useState<TocEntry[]>([]);
  const [index, setIndex] = useState(0);

  useEffect(() => {
    const body = content.current, rail = panel.current;
    if (!body || !rail) return;
    const narrow = matchMedia('(max-width: 63.999rem)');
    let sections: HTMLElement[] = [];
    let frame = 0;
    const measure = () => {
      frame = 0;
      const line = Math.max(160, innerHeight * 0.3);
      let i = sections.length - 1;
      while (i > 0 && sections[i].getBoundingClientRect().top > line) i--;
      setIndex(Math.max(0, i));
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(measure); };

    // Optional essays and exhibits arrive independently. Only expose links
    // with an actual target, in the order encountered by the reader.
    const selector = Object.keys(headings).map(id => '#' + id).join(',');
    const rebuild = () => {
      const nodes = Array.from(body.querySelectorAll<HTMLElement>(selector));
      if (narrow.matches) nodes.push(rail);
      if (nodes.length === sections.length && nodes.every((node, i) => node === sections[i])) return;
      sections = nodes;
      setToc(nodes.map(({ id }, i) => ({
        anchor: id, number: i + 1, heading: headings[id] ?? 'Сведения и ссылки',
      })));
      schedule();
    };
    rebuild();
    const changes = new MutationObserver(rebuild);
    changes.observe(body, { childList: true });
    const dimensions = new ResizeObserver(schedule);
    dimensions.observe(body);
    narrow.addEventListener('change', rebuild);
    window.addEventListener('resize', schedule);
    window.addEventListener('scroll', schedule, { passive: true });
    return () => {
      changes.disconnect();
      dimensions.disconnect();
      narrow.removeEventListener('change', rebuild);
      window.removeEventListener('resize', schedule);
      window.removeEventListener('scroll', schedule);
      cancelAnimationFrame(frame);
    };
  }, [content]);

  const current = toc[index] ?? toc[0] ?? null;
  useEffect(() => {
    if (panel.current && !panel.current.contains(document.activeElement)) revealTocRow(panel.current);
  }, [current]);

  return (
    <>
      <SectionChip toc={toc} current={current} poet />
      <aside ref={panel} id="poet-dossier" aria-label="Навигация и сведения о поэте"
        className="reader-sticky-panel order-last min-w-0 space-y-10 lg:order-none lg:sticky lg:top-32 lg:col-span-4 [--reader-sticky-top:8rem]">
        <nav className="theme-elevated-surface hidden rounded-3xl border p-4 lg:block" aria-label="Разделы страницы поэта">
          <div className="mb-3 flex items-center justify-between gap-2 border-b border-luxury-gold/20 px-2 pb-3">
            <span className="theme-text font-serif text-2xl">Оглавление</span>
            <span className="theme-poet-accent text-sm tabular-nums">{current?.number} / {toc.length}</span>
          </div>
          <TocLinks toc={toc} current={current} desktop />
        </nav>
        {children}
      </aside>
    </>
  );
}
