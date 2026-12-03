import { useEffect, useState, type RefObject } from 'react';
import { anchorScrollOffset } from '../../utils/smoothScroll';

type ReadingProgressProps = {
  articleRef: RefObject<HTMLElement | null>;
  onActiveSectionChange?: (anchor: string | null) => void;
};

/**
 * Hairline reading-progress bar owned by the semantic article boundary.
 * One passive scroll/resize observer and one ResizeObserver all schedule the
 * same RAF-coalesced calculation also publishes the active article section,
 * so progress and TOC share one scroll authority. Post-article content is excluded.
 */
export default function ReadingProgress({ articleRef, onActiveSectionChange }: ReadingProgressProps) {
  const [progress, setProgress] = useState(0);

  useEffect(() => {
    let frame = 0;
    const article = articleRef.current;
    const headings = article?.querySelectorAll<HTMLElement>('h2[id]');
    let lastActive: string | null | undefined;

    const update = () => {
      frame = 0;
      if (!article) {
        setProgress(0);
        if (lastActive !== null) {
          lastActive = null;
          onActiveSectionChange?.(null);
        }
        return;
      }

      const rect = article.getBoundingClientRect();
      const scrollTop = window.scrollY;
      const viewportHeight = window.innerHeight;
      const articleTop = scrollTop + rect.top;
      const articleBottom = scrollTop + rect.bottom;
      const articleEndScroll = Math.max(articleTop, articleBottom - viewportHeight);
      const span = articleEndScroll - articleTop;
      const nextProgress = span > 0
        ? Math.min(100, Math.max(0, ((scrollTop - articleTop) / span) * 100))
        : scrollTop >= articleTop ? 100 : 0;

      setProgress((current) => (Math.abs(current - nextProgress) < 0.05 ? current : nextProgress));

      if (onActiveSectionChange) {
        const line = Math.max(viewportHeight * 0.34, headings?.[0] ? anchorScrollOffset(headings[0]) + 8 : 0);
        let active: string | null = null;
        for (const heading of headings ?? []) {
          if (heading.getBoundingClientRect().top > line) break;
          active = heading.id;
        }
        if (active !== lastActive) {
          lastActive = active;
          onActiveSectionChange(active);
        }
      }
    };

    const scheduleUpdate = () => {
      if (!frame) frame = window.requestAnimationFrame(update);
    };

    const article = articleRef.current;
    const resizeObserver = article && typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(scheduleUpdate)
      : null;

    if (article) resizeObserver?.observe(article);
    scheduleUpdate();
    window.addEventListener('scroll', scheduleUpdate, { passive: true });
    window.addEventListener('resize', scheduleUpdate, { passive: true });

    return () => {
      window.removeEventListener('scroll', scheduleUpdate);
      window.removeEventListener('resize', scheduleUpdate);
      resizeObserver?.disconnect();
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [articleRef, onActiveSectionChange]);

  const semanticProgress = Math.round(progress);

  return (
    <div
      className="reading-progress fixed left-0 z-[70] h-[2px] w-full bg-cyan-950/60"
      role="progressbar"
      aria-label="Прогресс чтения статьи"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={semanticProgress}
      aria-valuetext={`${semanticProgress}% прочитано`}
    >
      <div
        className="h-full w-full origin-left bg-gradient-to-r from-cyan-400 to-blue-500 shadow-[0_0_12px_rgba(0,212,255,0.65)]"
        style={{ transform: `scaleX(${progress / 100})` }}
      />
    </div>
  );
}
