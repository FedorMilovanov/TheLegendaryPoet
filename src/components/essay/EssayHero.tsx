import { motion, useReducedMotion } from 'framer-motion';
import { Calendar, Clock, ExternalLink, Layers3, PenLine } from 'lucide-react';
import type { Essay } from '../../types/essay';
import { DEFAULT_ACCENT, imageKindLabels } from './theme';
import TiltCard from '../TiltCard';
import EssayCover from './EssayCover';
import { titleCase } from '../../utils/titleCase';

const creditStyle = 'rounded-full border border-white/10 bg-black/90 px-3 py-1 text-[9px] uppercase tracking-[0.14em] theme-dark-island-muted backdrop-blur-md';

/**
 * Essay hero: a restrained 3D-tilt cover banner + a centred title block. The
 * cover art has a themed fallback, so the hero stays intentional before media
 * is available. Series metadata is compact and editorial rather than app-like.
 */
export default function EssayHero({ essay }: { essay: Essay }) {
  const accent = essay.accent || DEFAULT_ACCENT;
  const reduceMotion = useReducedMotion();

  return (
    <header className="relative mx-auto max-w-5xl px-4 sm:px-6 lg:px-8">
      <motion.div
        initial={reduceMotion ? false : { opacity: 0, y: 26 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.9, ease: [0.16, 1, 0.3, 1] }}
      >
        <TiltCard intensity={6}>
          <div className="relative">
            <EssayCover
              src={essay.cover}
              alt={essay.coverAlt || essay.title}
              accent={accent}
              kicker={essay.kicker}
              kickerDesktopOnly
              loading="eager"
              className="essay-cover-frame aspect-[16/9] w-full rounded-[2rem] border border-white/10 shadow-[0_30px_90px_rgba(0,0,0,0.6)]"
              sharedName={`essay-cover-${essay.id}`}
            />
            {essay.coverKind && (
              <div data-cover-credits className="theme-dark-island absolute bottom-4 left-4 right-4 hidden flex-wrap items-end justify-between gap-2 sm:flex">
                <span className="rounded-full border border-white/15 bg-black/90 px-3 py-1 text-[9px] font-bold uppercase tracking-[0.16em] theme-dark-island-text backdrop-blur-md">
                  {imageKindLabels[essay.coverKind]}
                </span>
                {essay.coverCredit && (
                  essay.coverSourceUrl ? (
                    <a
                      href={essay.coverSourceUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={`${creditStyle} inline-flex min-h-8 items-center gap-1 transition hover:text-luxury-gold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-200`}
                    >
                      {essay.coverCredit} <ExternalLink size={10} />
                    </a>
                  ) : (
                    <span className={creditStyle}>
                      {essay.coverCredit}
                    </span>
                  )
                )}
              </div>
            )}
          </div>
        </TiltCard>
        {essay.coverKind && (
          <div className="mt-2 px-1 text-xs leading-relaxed theme-functional-muted sm:hidden">
            <span className="font-semibold">{imageKindLabels[essay.coverKind]}.</span>
            {essay.coverCredit && (
              essay.coverSourceUrl ? (
                <a href={essay.coverSourceUrl} target="_blank" rel="noopener noreferrer" className="ml-1 theme-control-action underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--tlp-focus-ring)]">
                  {essay.coverCredit} <ExternalLink size={10} className="inline" aria-hidden="true" />
                </a>
              ) : (
                <span> {essay.coverCredit}</span>
              )
            )}
          </div>
        )}
      </motion.div>

      <motion.div
        initial={reduceMotion ? false : { opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.9, delay: 0.15, ease: [0.16, 1, 0.3, 1] }}
        className="mx-auto mt-4 sm:mt-10 max-w-3xl text-center"
      >
        {essay.kicker && (
          <p className="mb-3 text-xs font-semibold tracking-wide theme-functional-muted sm:hidden">{essay.kicker}</p>
        )}
        {essay.series && (
          <div className="mb-5 inline-flex items-center gap-2 rounded-full border border-luxury-gold/15 bg-luxury-gold/[0.04] px-4 py-1.5 text-[10px] font-bold uppercase tracking-[0.18em] theme-control-action">
            <Layers3 size={12} /> {essay.series.label} · часть {essay.series.part} из {essay.series.total}
          </div>
        )}
        <h1 className="editorial-title font-serif text-3xl sm:text-4xl md:text-6xl font-bold leading-[1.02] text-white text-balance">
          {titleCase(essay.title)}
        </h1>
        {essay.subtitle && (
          <p className="mx-auto mt-5 max-w-2xl font-serif text-xl md:text-2xl italic theme-functional-muted text-pretty">
            {essay.subtitle}
          </p>
        )}
        <div className="mt-7 flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-xs uppercase tracking-[0.16em] theme-functional-muted">
          <span className="inline-flex items-center gap-1.5"><PenLine size={13} className="theme-control-action" /> {essay.author}</span>
          <span className="inline-flex items-center gap-1.5"><Calendar size={13} className="theme-control-action" /> {essay.date}</span>
          <span className="inline-flex items-center gap-1.5"><Clock size={13} className="theme-control-action" /> {essay.readTime}&nbsp;мин чтения</span>
        </div>
        {essay.tags.length > 0 && (
          <div className="mt-6 flex flex-wrap justify-center gap-2">
            {essay.tags.map((tag) => (
              <span key={tag} className="rounded-full border border-luxury-gold/15 bg-luxury-gold/5 px-3 py-1 text-[10px] uppercase tracking-[0.14em] theme-control-action">
                {tag}
              </span>
            ))}
          </div>
        )}
      </motion.div>
    </header>
  );
}
