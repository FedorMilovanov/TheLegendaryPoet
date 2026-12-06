import { useEffect, useState, type RefObject } from 'react';
import { anchorScrollOffset } from '../../utils/smoothScroll';

type ReadingProgressProps = {
  articleRef: RefObject<HTMLElement | null>;
  label?: string;
  onActiveSectionChange?: (anchor: string | null) => void;
};

/**
 * Hairline reading-progress bar owned by the semantic article boundary.
 * One passive scroll/resize listener and one ResizeObserver schedule the same
 * RAF-coalesced calculation for progress and active-section state. Post-article
 * community/footer content is excluded.
 */
export default function ReadingProgress({ articleRef, label = 'Прогресс чтения статьи', onActiveSectionChange }: ReadingProgressProps) {
  const [progress, setProgress] = useState(0);

  useEffect(() => {
    let frame = 0;
    const article = articleRef.current;
    if (!article) { onActiveSectionChange?.(null); setProgress(0); return; }
    const headings = onActiveSectionChange ? article.querySelectorAll<HTMLElement>('.essay-body h2[id]') : [];
    let lastActive: string | null | undefined;

    const update = () => {
      frame = 0;
      const rect = article.getBoundingClientRect();
      const viewportHeight = window.innerHeight;
      const articleBottom = rect.bottom;
      const span = articleBottom - viewportHeight - rect.top;
      const nextProgress = span > 0
        ? Math.min(100, Math.max(0, -rect.top / span * 100))
        : rect.top <= 0 ? 100 : 0;

      setProgress((current) => (Math.abs(current - nextProgress) < 0.05 ? current : nextProgress));

      if (onActiveSectionChange) {
        const line = Math.max(viewportHeight * 0.34, headings[0] ? anchorScrollOffset(headings[0]) + 8 : 0);
        let active: string | null = null;
        for (const heading of headings) {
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

    const resizeObserver = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(scheduleUpdate)
      : null;

    resizeObserver?.observe(article);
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
      aria-label={label}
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
