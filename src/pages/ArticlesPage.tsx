import { Suspense, use, useState } from 'react';
import { useLocation } from 'react-router';
import { motion } from 'framer-motion';
import { Filter } from 'lucide-react';
import { getBrowserEssayCatalog } from '../data/essays/browserEssayData';
import type { EssaySummary } from '../types/essay';
import EssayCard from '../components/essay/EssayCard';
import ResilientImage from '../components/media/ResilientImage';
import Reveal from '../components/Reveal';
import { articlesSectionCover } from '../data/sectionCovers';
import { useSeo } from '../hooks/useSeo';
import { titleCase } from '../utils/titleCase';

const poetCategoryIds = new Set([
  'sergei-yesenin',
  'vladimir-mayakovsky',
  'mikhail-lermontov',
]);

const categories = [
  { value: '', label: 'Все материалы' },
  { value: 'biography', label: 'Большие биографии' },
  { value: 'documents', label: 'Документальные расследования' },
  { value: 'fate', label: 'Судьба и нравственный анализ' },
  { value: 'sergei-yesenin', label: 'Сергей Есенин' },
  { value: 'vladimir-mayakovsky', label: 'Владимир Маяковский' },
  { value: 'mikhail-lermontov', label: 'Михаил Лермонтов' },
];

function matchesCategory(essay: EssaySummary, category: string) {
  if (!category) return true;
  if (poetCategoryIds.has(category)) return essay.poetId === category;

  const searchable = [essay.kicker ?? '', essay.title, ...essay.tags].join(' ').toLocaleLowerCase('ru-RU');
  if (category === 'biography') return Boolean(essay.series) || /биограф/.test(searchable);
  if (category === 'documents') return /документ|архив|источник/.test(searchable);
  if (category === 'fate') return /судьба|нравствен|саморазруш/.test(searchable);
  return true;
}

/** Only the publication list needs the catalog; the page hero must not wait for it. */
function EssayListing({ category, visitKey }: { category: string; visitKey: string }) {
  const essays = use(getBrowserEssayCatalog(visitKey));
  const filteredEssays = essays.filter((essay) => matchesCategory(essay, category));

  return (
    <>
      <Reveal direction="up">
        <div className="mb-5 flex items-center gap-2 text-xs font-bold uppercase tracking-[0.2em] theme-poet-accent">
          <span className="h-px w-8 bg-luxury-gold/50" /> Проверенные публикации · {filteredEssays.length}
        </div>
      </Reveal>
      <div className="space-y-6">
        {filteredEssays.map((essay) => (
          <Reveal key={essay.id} direction="up">
            <EssayCard essay={essay} variant="feature" headingLevel={2} />
          </Reveal>
        ))}
      </div>

      {filteredEssays.length === 0 && (
        <div className="py-20 text-center">
          <p className="text-lg theme-functional-muted">В этом разделе пока нет материалов.</p>
        </div>
      )}
    </>
  );
}

export default function ArticlesPage() {
  const [selectedCategory, setSelectedCategory] = useState('');
  const location = useLocation();

  useSeo({
    title: 'Исследования и большие статьи — THE LEGENDARY POET',
    description: 'Документальные биографии и большие исследования русской поэзии с открытой библиографией, проверенными формулировками и редакционными иллюстрациями.',
    path: '/articles',
  });

  return (
    <div className="min-h-screen bg-[#050505] pb-20">
      <div className="relative overflow-hidden pt-40 pb-16">
        <ResilientImage
          src={articlesSectionCover}
          alt=""
          aria-hidden="true"
          priority
          sizes="100vw"
          className="hero-cover-strong absolute inset-0 h-full w-full object-cover"
        />
        <div className="hero-scrim-frame pointer-events-none absolute inset-0" />
        <div className="relative mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.8, ease: [0.16, 1, 0.3, 1] }}
          >
            <h1 className="mb-4 font-serif text-5xl font-bold">
              <span className="neon-blue-gradient neon-glow-text">{titleCase('Исследования')}</span>{' '}
              {titleCase('и большие статьи', { isHeadingStart: false })}
            </h1>
            <p className="max-w-3xl text-xl text-cyan-100/55">
              Полноценные документальные материалы: источники, библиография, осторожные формулировки и отдельная редакционная работа с каждой иллюстрацией.
            </p>
          </motion.div>
        </div>
      </div>

      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 1, delay: 0.15 }}
          className="mb-10 rounded-3xl border border-cyan-400/10 bg-[#061018]/60 p-6"
        >
          <div className="mb-4 flex items-center gap-2 text-xs font-bold uppercase tracking-[0.16em] text-cyan-300">
            <Filter size={14} /> Навигация по исследованиям
          </div>
          <div className="flex flex-wrap gap-3" aria-label="Фильтр исследований">
            {categories.map((category) => {
              const active = selectedCategory === category.value;
              return (
                <button
                  key={category.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setSelectedCategory(category.value)}
                  className={`rounded-full px-5 py-2.5 text-xs font-bold uppercase tracking-[0.14em] transition-all ${
                    active
                      ? 'bg-gradient-to-r from-cyan-500 to-blue-500 text-white shadow-[0_0_20px_rgba(0,212,255,0.28)]'
                      : 'border border-cyan-400/15 theme-functional-muted hover:border-cyan-400/35 hover:text-cyan-200'
                  }`}
                >
                  {category.label}
                </button>
              );
            })}
          </div>
        </motion.div>

        <Suspense fallback={<div role="status" aria-label="Загрузка исследований" className="min-h-screen" />}>
          <EssayListing category={selectedCategory} visitKey={location.key} />
        </Suspense>
      </div>
    </div>
  );
}
