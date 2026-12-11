import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import {
  Archive,
  BookOpenText,
  ChevronDown,
  ExternalLink,
  LibraryBig,
  Microscope,
  Network,
} from 'lucide-react';
import type { EssaySource, EssaySourceKind } from '../../types/essay';
import { decodeHash } from '../../utils/smoothScroll';
import { scheduleProgrammaticFocus } from '../../utils/focusRuntime';

const sourceKinds: Record<
  EssaySourceKind,
  { label: string; shortLabel: string; icon: typeof BookOpenText }
> = {
  primary: { label: 'Первоисточники', shortLabel: 'Первичные', icon: BookOpenText },
  archive: { label: 'Архивы и каталоги', shortLabel: 'Архивы', icon: Archive },
  research: { label: 'Исследования', shortLabel: 'Исследования', icon: Microscope },
  context: { label: 'Контекст', shortLabel: 'Контекст', icon: Network },
};

type Filter = 'all' | EssaySourceKind;

const sourceRowStyle = 'flex min-h-14 items-start gap-3 rounded-2xl border border-white/[0.055] theme-soft-surface px-3.5 py-3';

function sourceKind(source: EssaySource): EssaySourceKind {
  return source.kind ?? 'research';
}

export default function SourceLibrary({ sources }: { sources: EssaySource[] }) {
  const reduceMotion = useReducedMotion();
  const [filter, setFilter] = useState<Filter>('all');
  const [expanded, setExpanded] = useState(false);

  const indexedSources = useMemo(
    () => sources.map((source, index) => ({ source, index: index + 1 })),
    [sources],
  );

  const counts = useMemo(() => {
    const result: Record<EssaySourceKind, number> = {
      primary: 0,
      archive: 0,
      research: 0,
      context: 0,
    };
    for (const source of sources) result[sourceKind(source)] += 1;
    return result;
  }, [sources]);

  const filtered = useMemo(
    () =>
      filter === 'all'
        ? indexedSources
        : indexedSources.filter(({ source }) => sourceKind(source) === filter),
    [filter, indexedSources],
  );

  const collapsedLimit = filter === 'all' ? 12 : 16;
  const visible = expanded ? filtered : filtered.slice(0, collapsedLimit);
  const hiddenCount = Math.max(0, filtered.length - visible.length);

  const changeFilter = (next: Filter) => {
    setFilter(next);
    setExpanded(false);
  };

  useEffect(() => {
    let frame = 0;
    let cancelFocus: (() => void) | undefined;
    let pendingInput: AbortController | undefined;
    const cancelPending = () => {
      pendingInput?.abort();
      pendingInput = undefined;
      cancelAnimationFrame(frame);
      cancelFocus?.();
      cancelFocus = undefined;
    };
    const revealLinkedSource = (repeat = false) => {
      cancelPending();
      const id = decodeHash(window.location.hash);
      if (!id.startsWith('source-') || !sources.some(source => source.id && id === `source-${source.id}`)) return;

      setFilter('all');
      setExpanded(true);
      if (repeat) {
        window.dispatchEvent(new Event('tlp-anchor-navigation'));
        const target = () => decodeHash(window.location.hash) === id ? document.getElementById(id) : null;
        pendingInput = new AbortController();
        const options = { capture: true, passive: true, signal: pendingInput.signal };
        for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown']) {
          window.addEventListener(type, cancelPending, options);
        }
        window.addEventListener('focusin', (event) => {
          if (event.target !== document.body && event.target !== target()) cancelPending();
        }, options);
        frame = requestAnimationFrame(() => {
          frame = requestAnimationFrame(() => {
            pendingInput?.abort();
            pendingInput = undefined;
            target()?.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' });
          });
        });
        cancelFocus = scheduleProgrammaticFocus(target);
      }
    };
    const onHashChange = () => revealLinkedSource();
    const revealRepeatedSource = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey ||
          event.shiftKey || event.altKey || !(event.target instanceof Element)) return;
      const link = event.target.closest<HTMLAnchorElement>('a[href^="#source-"]');
      // Compare the authored fragment, not the URL-resolved .hash property.
      // WebKit can resolve a fragment-only link against a stale <base> URL
      // containing a malformed current fragment and mistake a new citation
      // for a repeat activation, preventing native hash navigation.
      const href = link?.getAttribute('href');
      if (href && href === window.location.hash) {
        event.preventDefault();
        revealLinkedSource(true);
      }
    };

    revealLinkedSource();
    window.addEventListener('hashchange', onHashChange);
    document.addEventListener('click', revealRepeatedSource);
    return () => {
      cancelPending();
      window.removeEventListener('hashchange', onHashChange);
      document.removeEventListener('click', revealRepeatedSource);
    };
  }, [reduceMotion, sources]);

  return (
    <section
      id="sources"
      className="scroll-mt-28 mt-16 overflow-hidden rounded-[2.25rem] border border-luxury-gold/12 theme-elevated-surface p-5 sm:p-7 md:p-9"
    >
      <div className="flex flex-col gap-5 border-b border-white/[0.06] pb-6 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <div className="mb-2 inline-flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.22em] theme-poet-accent">
            <LibraryBig size={14} aria-hidden="true" /> Источниковая база
          </div>
          <h2 className="font-serif text-3xl theme-text">Документы, тексты и исследования</h2>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed theme-functional-muted">
            Номера источников соответствуют ссылкам в тексте статьи. Фильтры позволяют отдельно просматривать документы, архивы и исследования.
          </p>
        </div>
        <div className="flex flex-wrap gap-2 text-[10px] uppercase tracking-[0.14em] theme-functional-muted">
          <span className="rounded-full border border-white/8 bg-white/[0.025] px-3 py-1.5">
            {sources.length} всего
          </span>
          <span className="rounded-full border border-luxury-gold/15 bg-luxury-gold/[0.04] px-3 py-1.5 theme-control-action">
            {counts.primary} первичных
          </span>
        </div>
      </div>

      <div className="mt-6 flex gap-2 overflow-x-auto pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {(['all', 'primary', 'archive', 'research', 'context'] as Filter[]).map((item) => {
          const active = filter === item;
          const label = item === 'all' ? 'Все' : sourceKinds[item].shortLabel;
          const count = item === 'all' ? sources.length : counts[item];
          return (
            <button
              key={item}
              type="button"
              onClick={() => changeFilter(item)}
              className="theme-control-border relative isolate inline-flex min-h-10 shrink-0 items-center gap-2 overflow-hidden rounded-full border border-white/8 px-4 py-2 text-[10px] font-bold uppercase tracking-[0.15em] theme-functional-muted transition-colors hover:text-white"
              aria-pressed={active}
            >
              {active && (
                <motion.span
                  layoutId="source-filter-pill"
                  className="absolute inset-0 -z-10 rounded-full border border-luxury-gold/20 bg-luxury-gold/[0.08]"
                  transition={{ type: 'spring', stiffness: 360, damping: 30 }}
                />
              )}
              <span className={active ? 'theme-control-selected' : undefined}>{label}</span>
              <span className="tabular-nums theme-functional-subtle">{count}</span>
            </button>
          );
        })}
      </div>

      {/* Fragment targets must keep layout geometry during source expansion. */}
      <ol className="mt-5 space-y-2.5">
        <AnimatePresence initial={false} mode="popLayout">
          {visible.map(({ source, index }) => {
            const kind = sourceKind(source);
            const meta = sourceKinds[kind];
            const Icon = meta.icon;
            const content = (
              <>
                <span className="mt-0.5 font-serif text-sm tabular-nums theme-functional-subtle">
                  {String(index).padStart(2, '0')}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="text-sm leading-relaxed theme-text">{source.title}</span>
                    <span className="inline-flex items-center gap-1 rounded-full border border-white/8 bg-white/[0.025] px-2 py-0.5 text-[8px] font-bold uppercase tracking-[0.13em] theme-functional-subtle">
                      <Icon size={9} aria-hidden="true" /> {meta.label}
                    </span>
                  </span>
                  {(source.institution || source.year || source.note) && (
                    <span className="mt-1 block text-xs leading-relaxed theme-functional-muted">
                      {[source.institution, source.year].filter(Boolean).join(' · ')}
                      {source.note ? `${source.institution || source.year ? ' — ' : ''}${source.note}` : ''}
                    </span>
                  )}
                </span>
                {source.url && (
                  <ExternalLink
                    size={13}
                    aria-hidden="true"
                    className="mt-1 shrink-0 text-luxury-gold/35 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-luxury-gold/75"
                  />
                )}
              </>
            );

            return (
              <motion.li
                id={source.id ? `source-${source.id}` : undefined}
                key={source.id ?? source.url ?? `${index}-${source.title}`}
                initial={reduceMotion ? false : { opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ type: 'spring', stiffness: 320, damping: 30 }}
                className="scroll-mt-28 rounded-2xl target:ring-2 target:ring-[var(--tlp-control-active)] target:ring-offset-4 target:ring-offset-[var(--tlp-focus-offset)]"
              >
                {source.url ? (
                  <a
                    href={source.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={`${sourceRowStyle} group transition-[background-color,border-color,transform] duration-300 hover:-translate-y-0.5 hover:border-luxury-gold/20 hover:bg-luxury-gold/[0.025]`}
                  >
                    {content}
                  </a>
                ) : (
                  <div className={sourceRowStyle}>
                    {content}
                  </div>
                )}
              </motion.li>
            );
          })}
        </AnimatePresence>
      </ol>

      {(hiddenCount > 0 || expanded) && filtered.length > collapsedLimit && (
        <div className="mt-6 flex justify-center">
          <motion.button
            type="button"
            onClick={() => setExpanded((value) => !value)}
            whileTap={reduceMotion ? undefined : { scale: 0.97 }}
            transition={{ type: 'spring', stiffness: 420, damping: 24 }}
            className="theme-control-border group inline-flex min-h-11 items-center gap-2 rounded-full border border-luxury-gold/15 bg-luxury-gold/[0.04] px-5 py-2 text-[10px] font-bold uppercase tracking-[0.16em] theme-control-action transition hover:border-luxury-gold/30 hover:bg-luxury-gold/[0.07] hover:text-luxury-gold"
            aria-expanded={expanded}
          >
            {expanded ? 'Свернуть список' : `Показать ещё ${hiddenCount}`}
            <ChevronDown
              size={14}
              aria-hidden="true"
              className={`transition-transform duration-300 ${expanded ? 'rotate-180' : 'group-hover:translate-y-0.5'}`}
            />
          </motion.button>
        </div>
      )}
    </section>
  );
}
