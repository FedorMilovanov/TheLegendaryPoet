import { Suspense, use, useEffect, useMemo, useRef, useState } from 'react';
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
import ArticleRenderer, { getEssayToc } from '../components/essay/ArticleRenderer';
import SectionChip, { TocLinks, revealTocRow, readerFocusRing } from '../components/essay/SectionChip';
import SourceLibrary from '../components/essay/SourceLibrary';
import CommunityPanel from '../components/community/CommunityPanel';
import { articleRatingDimensions } from '../data/ratingDimensions';
import { useSeo } from '../hooks/useSeo';
import { buildArticlePageSchema, type SeoBreadcrumb } from '../lib/seoSchema';
import { titleCase } from '../utils/titleCase';

const missingEssayPromise = Promise.resolve(undefined);

/** One request per visit: the page and the first-document loader share it. */
export const loadData = ({ slug }: { slug?: string }, visitKey: string) =>
  slug ? getBrowserEssayBySlug(slug, visitKey) : missingEssayPromise;

const railLinkStyle = `theme-soft-surface mt-4 flex min-h-11 items-center rounded-2xl border p-4 text-sm theme-control-action transition hover:-translate-y-0.5 ${readerFocusRing}`;

function EssaySeriesNavigation({ essay, visitKey }: { essay: Essay; visitKey: string }) {
  const essayCatalog = use(getOptionalBrowserEssayCatalog(visitKey));
  const seriesEntries = essayCatalog.filter((entry) => entry.series?.id === essay.series?.id);
  if (seriesEntries.length <= 1) return null;

  const part = essay.series?.part ?? 0;
  const previous = seriesEntries.find((entry) => entry.series?.part === part - 1);
  const next = seriesEntries.find((entry) => entry.series?.part === part + 1);

  return (
    <nav aria-label="Навигация по серии" className="mt-14 rounded-[2rem] border border-luxury-gold/10 bg-[#0a0a0a]/60 p-6 md:p-8">
      <div className="mb-5 flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.2em] theme-control-action">
        <Layers3 size={13} /> {essay.series?.label}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {[previous, next].map((entry, index) => {
          if (!entry) return index ? null : <span key={index} />;
          const Icon = index ? ArrowRight : ArrowLeft;
          return (
            <Link key={entry.slug} to={`/essays/${entry.slug}`} className={`group flex min-h-24 items-center gap-3 rounded-2xl border border-white/8 bg-white/[0.02] p-4 transition-[transform,border-color,background-color] duration-300 hover:-translate-y-0.5 hover:border-luxury-gold/25 hover:bg-luxury-gold/[0.03] ${index ? 'flex-row-reverse justify-between text-right' : 'text-left'}`}>
              <Icon size={16} className={`shrink-0 theme-control-action transition ${index ? 'group-hover:translate-x-1' : 'group-hover:-translate-x-1'}`} />
              <span>
                <span className="block text-[9px] uppercase tracking-[0.16em] theme-functional-muted">{index ? 'Следующая часть' : 'Предыдущая часть'}</span>
                <span className="mt-1 block font-serif text-lg theme-text">{entry.title}</span>
              </span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}

// ReadingProgress owns the single article scroll observer for progress and TOC.
export default function EssayPage() {
  const { slug } = useParams<{ slug: string }>();
  const location = useLocation();
  const essay = use(loadData({ slug }, location.key));
  const poet = essay?.poetId ? poets.find((candidate) => candidate.id === essay.poetId) : undefined;
  const articleRef = useRef<HTMLElement>(null);
  const tocRailRef = useRef<HTMLDivElement>(null);
  const toc = useMemo(() => essay ? getEssayToc(essay.blocks) : [], [essay]);
  const [activeAnchor, setActiveAnchor] = useState<string | null>(null);
  useEffect(() => setActiveAnchor(null), [essay?.slug]);
  const currentSection = toc.find(entry => entry.anchor === activeAnchor) ?? null;
  useEffect(() => {
    const rail = tocRailRef.current;
    const update = (event?: Event) => {
      const focus = event?.type === 'focusout' ? (event as FocusEvent).relatedTarget : document.activeElement;
      if (!rail?.offsetParent || rail.matches(':hover') || rail.contains(focus as Node | null)) return;
      const box = rail.getBoundingClientRect();
      if (box.top >= 0 && box.bottom <= window.innerHeight + 1) revealTocRow(rail);
    };
    update();
    window.addEventListener('resize', update);
    const events = ['pointerleave', 'focusout'];
    events.forEach(event => rail?.addEventListener(event, update));
    return () => {
      window.removeEventListener('resize', update);
      events.forEach(event => rail?.removeEventListener(event, update));
    };
  }, [currentSection]);
  const routePath = `/essays/${slug ?? ''}`;
  const breadcrumbs: SeoBreadcrumb[] = [
    { name: 'Главная', path: '/' },
    { name: 'Статьи', path: '/articles' },
    { name: essay?.title ?? 'Материал не найден', path: routePath },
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
    <div data-reading-route={`/essays/${essay.slug}`} className="min-h-screen bg-[#050505] pb-24 pt-24 text-white sm:pt-28">
      <ReadingProgress key={essay.slug} articleRef={articleRef} onActiveSectionChange={setActiveAnchor} />
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <Breadcrumbs items={breadcrumbs} className="mb-2 sm:mb-4" />
        <Link
          to="/articles"
          className={`mb-4 inline-flex min-h-11 items-center gap-2 text-[10px] sm:mb-8 font-bold uppercase tracking-[0.2em] theme-control-action transition-colors hover:text-cyan-300 ${readerFocusRing}`}
        >
          <ArrowLeft size={14} /> Все статьи
        </Link>

        <EssayHero essay={essay} />

        <div data-essay-toc-grid className="mx-auto mt-8 grid sm:mt-14 max-w-6xl gap-4 lg:grid-cols-[clamp(220px,19vw,252px)_1fr] lg:gap-14 xl:gap-18">
          <aside aria-label="Оглавление и источники статьи" className="hidden lg:block">
            <div ref={tocRailRef} className="reader-sticky-panel sticky top-28 [--reader-sticky-top:7rem]">
              {toc.length > 0 && (
                <nav aria-label="Разделы статьи" className="rounded-2xl border border-luxury-gold/10 bg-[#0a0a0a]/70 p-4 backdrop-blur-xl">
                  <div className="mb-3 text-[10px] font-bold uppercase tracking-[0.18em] theme-control-action">Оглавление · {toc.length}</div>
                  <TocLinks toc={toc} current={currentSection} desktop />
                </nav>
              )}
              {sourceCount > 0 && (
                <a
                  href="#sources"
                  className={`${railLinkStyle} gap-3 border-luxury-gold/12 bg-luxury-gold/[0.025] hover:border-luxury-gold/30 hover:text-luxury-gold`}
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
                  className={`${railLinkStyle} gap-2 border-cyan-400/15 bg-[#061018]/60 hover:border-cyan-400/35 hover:text-cyan-200`}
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
