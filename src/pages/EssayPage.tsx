import { Suspense, use, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { useLocation, useParams } from 'react-router';
import { Link } from '../components/ui/Link';
import { CollectionReferences } from '../components/music/CollectionReferences';
import { collectionsForEssay } from '../data/poetryCollections';
import ShareLine from '../components/ui/ShareLine';
import Breadcrumbs from '../components/seo/Breadcrumbs';
import { ArrowLeft, ArrowRight, BookOpen, FileText, Layers3 } from 'lucide-react';
import { getBrowserEssayBySlug, getOptionalBrowserEssayCatalog } from '../data/essays/browserEssayData';
import { poets } from '../data/poets';
import type { Essay } from '../types/essay';
import ReadingProgress from '../components/articles/ReadingProgress';
import EssayHero from '../components/essay/EssayHero';
import ArticleRenderer, { getEssayToc, type TocEntry } from '../components/essay/ArticleRenderer';
import SectionChip from '../components/essay/SectionChip';
import SourceLibrary from '../components/essay/SourceLibrary';
import CommunityPanel from '../components/community/CommunityPanel';
import { articleRatingDimensions } from '../data/ratingDimensions';
import { useSeo } from '../hooks/useSeo';
import { buildArticlePageSchema, type SeoBreadcrumb } from '../lib/seoSchema';
import { titleCase } from '../utils/titleCase';

const missingEssayPromise = Promise.resolve(undefined);

function EssaySeriesNavigation({ essay, visitKey }: { essay: Essay; visitKey: string }) {
  const essayCatalog = use(getOptionalBrowserEssayCatalog(visitKey));
  const seriesEntries = essayCatalog
    .filter((entry) => entry.series?.id === essay.series?.id)
    .sort((a, b) => (a.series?.part ?? 0) - (b.series?.part ?? 0));

  if (seriesEntries.length <= 1) return null;

  const previous = seriesEntries.find((entry) => entry.series?.part === (essay.series?.part ?? 0) - 1);
  const next = seriesEntries.find((entry) => entry.series?.part === (essay.series?.part ?? 0) + 1);

  return (
    <nav aria-label="Навигация по серии" className="mt-14 rounded-[2rem] border border-luxury-gold/10 bg-[#0a0a0a]/60 p-6 md:p-8">
      <div className="mb-5 flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.2em] theme-control-action">
        <Layers3 size={13} /> {essay.series?.label}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {previous ? (
          <Link to={`/essays/${previous.slug}`} className="group flex min-h-24 items-center gap-3 rounded-2xl border border-white/8 bg-white/[0.02] p-4 text-left transition-[transform,border-color,background-color] duration-300 hover:-translate-y-0.5 hover:border-luxury-gold/25 hover:bg-luxury-gold/[0.03]">
            <ArrowLeft size={16} className="shrink-0 theme-control-action transition group-hover:-translate-x-1" />
            <span>
              <span className="block text-[9px] uppercase tracking-[0.16em] theme-functional-muted">Предыдущая часть</span>
              <span className="mt-1 block font-serif text-lg theme-text">{previous.title}</span>
            </span>
          </Link>
        ) : <span />}
        {next ? (
          <Link to={`/essays/${next.slug}`} className="group flex min-h-24 items-center justify-between gap-3 rounded-2xl border border-white/8 bg-white/[0.02] p-4 text-right transition-[transform,border-color,background-color] duration-300 hover:-translate-y-0.5 hover:border-luxury-gold/25 hover:bg-luxury-gold/[0.03]">
            <span>
              <span className="block text-[9px] uppercase tracking-[0.16em] theme-functional-muted">Следующая часть</span>
              <span className="mt-1 block font-serif text-lg theme-text">{next.title}</span>
            </span>
            <ArrowRight size={16} className="shrink-0 theme-control-action transition group-hover:translate-x-1" />
          </Link>
        ) : null}
      </div>
    </nav>
  );
}

/** One shared reading-line observer drives both responsive TOC surfaces. */
function useEssayActiveSection(toc: TocEntry[], articleRef: RefObject<HTMLElement | null>) {
  const [selection, setSelection] = useState<{ toc: TocEntry[]; anchor: string | null } | null>(null);

  useEffect(() => {
    const article = articleRef.current;
    if (!article || toc.length === 0) return;

    const headings = toc
      .map((entry) => ({ entry, heading: document.getElementById(entry.anchor) }))
      .filter((item): item is { entry: TocEntry; heading: HTMLElement } =>
        item.heading instanceof HTMLElement && article.contains(item.heading),
      );
    if (headings.length === 0) return;

    let frame = 0;
    const update = () => {
      frame = 0;
      const readingLine = window.innerHeight * 0.34;
      let anchor: string | null = null;
      for (const { entry, heading } of headings) {
        if (heading.getBoundingClientRect().top > readingLine) break;
        anchor = entry.anchor;
      }
      setSelection((previous) =>
        previous?.toc === toc && previous.anchor === anchor ? previous : { toc, anchor },
      );
    };
    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(update);
    };

    const resizeObserver = typeof ResizeObserver === 'undefined'
      ? null
      : new ResizeObserver(schedule);
    resizeObserver?.observe(article);
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    schedule();

    return () => {
      resizeObserver?.disconnect();
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [toc, articleRef]);

  return selection?.toc === toc
    ? toc.find((entry) => entry.anchor === selection.anchor) ?? null
    : null;
}

export default function EssayPage() {
  const { slug } = useParams<{ slug: string }>();
  const location = useLocation();
  const essay = use(slug ? getBrowserEssayBySlug(slug, location.key) : missingEssayPromise);
  const poet = essay?.poetId ? poets.find((candidate) => candidate.id === essay.poetId) : undefined;
  const articleRef = useRef<HTMLElement>(null);
  const tocRailRef = useRef<HTMLDivElement>(null);
  const toc = useMemo(() => essay ? getEssayToc(essay.blocks) : [], [essay]);
  const currentSection = useEssayActiveSection(toc, articleRef);

  // Reposition only the inner TOC scrollport, including when a hidden rail
  // becomes visible at a responsive breakpoint. Never move document scroll
  // or steal a user's hover/keyboard navigation.
  useEffect(() => {
    const rail = tocRailRef.current;
    if (!rail) return;
    let frame = 0;
    const revealActiveRow = () => {
      frame = 0;
      const row = rail.querySelector<HTMLElement>('[aria-current="location"]');
      if (!row || !rail.offsetParent || rail.matches(':hover') || rail.contains(document.activeElement)) return;
      const box = rail.getBoundingClientRect();
      if (box.top < 0 || box.bottom > window.innerHeight) return;
      const active = row.getBoundingClientRect();
      if (active.top < box.top + 8) rail.scrollTop += active.top - box.top - 8;
      else if (active.bottom > box.bottom - 8) rail.scrollTop += active.bottom - box.bottom + 8;
    };
    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(revealActiveRow);
    };
    const resizeObserver = typeof ResizeObserver === 'undefined'
      ? null
      : new ResizeObserver(schedule);
    resizeObserver?.observe(rail);
    const nav = rail.querySelector('nav');
    if (nav) resizeObserver?.observe(nav);
    rail.addEventListener('pointerleave', schedule);
    rail.addEventListener('focusout', schedule);
    window.addEventListener('resize', schedule);
    schedule();
    return () => {
      resizeObserver?.disconnect();
      rail.removeEventListener('pointerleave', schedule);
      rail.removeEventListener('focusout', schedule);
      window.removeEventListener('resize', schedule);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [currentSection]);

  const routePath = `/essays/${slug ?? ''}`;
  const breadcrumbs: SeoBreadcrumb[] = essay
    ? [
        { name: 'Главная', path: '/' },
        { name: 'Статьи', path: '/articles' },
        { name: essay.title, path: routePath },
      ]
    : [
        { name: 'Главная', path: '/' },
        { name: 'Статьи', path: '/articles' },
        { name: 'Материал не найден', path: routePath },
      ];

  useSeo({
    title: essay ? `${essay.title} — THE LEGENDARY POET` : 'Статья не найдена — THE LEGENDARY POET',
    description: essay ? essay.excerpt : 'Статья не найдена.',
    path: routePath,
    type: 'article',
    image: essay?.cover,
    imageAlt: essay?.coverAlt || essay?.title,
    publishedTime: essay?.date,
    modifiedTime: essay?.dateModified || essay?.date,
    author: essay?.author,
    keywords: essay?.tags.join(','),
    breadcrumbs,
    robots: essay ? undefined : 'noindex,follow',
    jsonLd: essay
      ? buildArticlePageSchema({
          title: essay.title,
          description: essay.excerpt,
          path: routePath,
          image: essay.cover,
          author: essay.author,
          tags: essay.tags,
          datePublished: essay.date,
          dateModified: essay.dateModified || essay.date,
          breadcrumbs,
          poet: poet ? { id: poet.id, name: poet.fullName || poet.name } : undefined,
        })
      : undefined,
  });

  if (!essay) {
    return (
      <div className="min-h-screen bg-[#050505] pb-24 pt-32 text-white">
        <div className="mx-auto max-w-4xl px-4 text-center">
          <Breadcrumbs items={breadcrumbs} className="mb-8 text-left" />
          <h1 className="mb-4 font-serif text-4xl">{titleCase('Статья не найдена')}</h1>
          <Link to="/articles" className="inline-flex min-h-11 items-center text-cyan-300 hover:text-cyan-200">Вернуться к статьям</Link>
        </div>
      </div>
    );
  }

  const sourceCount = essay.sources?.length ?? 0;
  const primarySourceCount = essay.sources?.filter((source) => source.kind === 'primary').length ?? 0;

  return (
    <div className="min-h-screen bg-[#050505] pb-24 pt-28 text-white">
      <ReadingProgress articleRef={articleRef} />
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <Breadcrumbs items={breadcrumbs} className="mb-4" />
        <Link
          to="/articles"
          className="mb-8 inline-flex min-h-11 items-center gap-2 text-[10px] font-bold uppercase tracking-[0.2em] theme-control-action transition-colors hover:text-cyan-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--tlp-focus-ring)]"
        >
          <ArrowLeft size={14} /> Все статьи
        </Link>

        <EssayHero essay={essay} />

        <div className="mx-auto mt-14 grid max-w-6xl gap-10 lg:grid-cols-[220px_1fr]">
          <aside aria-label="Оглавление и источники статьи" className="hidden lg:block">
            <div ref={tocRailRef} className="reader-sticky-panel sticky top-28 [--reader-sticky-top:7rem]">
              {toc.length > 0 && (
                <nav aria-label="Разделы статьи" className="rounded-2xl border border-luxury-gold/10 bg-[#0a0a0a]/70 p-4 backdrop-blur-xl">
                  <div className="mb-3 text-[10px] font-bold uppercase tracking-[0.18em] theme-control-action">Оглавление</div>
                  <ul className="space-y-1">
                    {toc.map((section) => (
                      <li key={section.anchor}>
                        <a href={`#${section.anchor}`} aria-current={currentSection?.anchor === section.anchor ? 'location' : undefined} className={`flex min-h-9 items-start gap-2.5 rounded-lg border-l-2 px-2 py-2 text-sm leading-snug theme-control-action transition-colors hover:bg-white/[0.03] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--tlp-focus-ring)] ${currentSection?.anchor === section.anchor ? 'border-[var(--tlp-control-selected)] bg-[var(--tlp-surface-elevated)] font-semibold' : 'border-transparent'}`}>
                          <span className="mt-0.5 shrink-0 font-serif text-[12px] font-semibold tabular-nums theme-control-action">{String(section.number).padStart(2, '0')}</span>
                          <span>{section.heading}</span>
                        </a>
                      </li>
                    ))}
                  </ul>
                </nav>
              )}
              {sourceCount > 0 && (
                <a
                  href="#sources"
                  className="theme-soft-surface mt-4 flex min-h-11 items-center gap-3 rounded-2xl border border-luxury-gold/12 bg-luxury-gold/[0.025] p-4 text-sm theme-control-action transition hover:-translate-y-0.5 hover:border-luxury-gold/30 hover:text-luxury-gold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--tlp-focus-ring)]"
                >
                  <FileText size={15} className="shrink-0 theme-control-action" />
                  <span>
                    <span className="block">{sourceCount} источников</span>
                    {primarySourceCount > 0 && (
                      <span className="mt-0.5 block text-[10px] uppercase tracking-[0.12em] theme-functional-muted">
                        {primarySourceCount} первичных
                      </span>
                    )}
                  </span>
                </a>
              )}
              {poet && (
                <Link
                  to={`/poets/${poet.id}`}
                  className="theme-soft-surface mt-4 flex min-h-11 items-center gap-2 rounded-2xl border border-cyan-400/15 bg-[#061018]/60 p-4 text-sm theme-control-action transition hover:-translate-y-0.5 hover:border-cyan-400/35 hover:text-cyan-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--tlp-focus-ring)]"
                >
                  <BookOpen size={15} /> Страница поэта: {poet.name}
                </Link>
              )}
            </div>
          </aside>

          <article ref={articleRef} className="min-w-0 max-w-3xl">
            <SectionChip toc={toc} current={currentSection} />
            <ShareLine scopeRef={articleRef} />
            <CollectionReferences collections={collectionsForEssay(essay.slug)} />
            <ArticleRenderer blocks={essay.blocks} sources={essay.sources} />

            {essay.series && (
              <Suspense fallback={null}>
                <EssaySeriesNavigation essay={essay} visitKey={location.key} />
              </Suspense>
            )}

            {essay.sources && essay.sources.length > 0 && <SourceLibrary sources={essay.sources} />}
          </article>
        </div>

        <section className="mx-auto mt-16 max-w-6xl">
          <CommunityPanel
            targetType="article"
            targetId={essay.id}
            title={`Оценка материала: ${essay.title}`}
            dimensions={articleRatingDimensions}
          />
        </section>
      </div>
    </div>
  );
}
