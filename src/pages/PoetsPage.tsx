import { useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router';
import { Link } from '../components/ui/Link';
import { AnimatePresence, motion } from 'framer-motion';
import { Trophy } from 'lucide-react';
import { poets } from '../data/poets';
import PoetCard from '../components/PoetCard';
import { Poet } from '../types/poet';
import { Search, Filter, ArrowDownUp, X, ArrowRight, Sparkles } from '../components/PremiumIcons';
import Reveal from '../components/Reveal';
import { useSeo } from '../hooks/useSeo';
import { titleCase } from '../utils/titleCase';

function PoetsHero() { return <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.8, ease: [0.16, 1, 0.3, 1] }} className="mb-6 flex flex-col gap-4 border-b border-luxury-gold/10 pb-6 md:flex-row md:items-end md:justify-between"><div><span className="mb-4 block text-[10px] font-bold uppercase tracking-[0.2em] text-luxury-gold gold-glow-text">Архив создателей</span><h1 className="editorial-title font-serif text-5xl font-bold text-white md:text-7xl">{titleCase('Лица')} <span className="gold-gradient italic gold-glow-text">{titleCase('Эпохи')}</span></h1></div><p className="max-w-md border-l border-luxury-gold/20 pl-6 text-base leading-relaxed theme-functional-muted">Стихи, биографии и исследования. Выберите поэта по фамилии или найдите его по имени.</p></motion.div>; }
function PoetsFilters({ searchTerm, selectedTag, sortBy, allTags, onSearch, onSelectTag, onSort }: { searchTerm: string; selectedTag: string; sortBy: 'name' | 'rating' | 'year'; allTags: string[]; onSearch: (v: string) => void; onSelectTag: (v: string) => void; onSort: (v: 'name' | 'rating' | 'year') => void }) {
  const sortOptions: Array<{ value: 'name' | 'rating' | 'year'; label: string }> = [{ value: 'rating', label: 'Оценка редакции' }, { value: 'name', label: 'По имени' }, { value: 'year', label: 'По эпохе' }];
  const tagButtonClass = (active: boolean) => `relative min-h-11 shrink-0 rounded-full px-4 py-2.5 text-[11px] font-bold uppercase tracking-wider transition-all ${active ? 'text-luxury-dark' : 'text-luxury-gray hover:text-white'}`;
  return <div className="mb-6 space-y-4 rounded-3xl bg-luxury-dark-200/24 p-4 backdrop-blur-md select-none sm:p-6"><div className="relative"><Search size={20} className="absolute left-5 top-1/2 -translate-y-1/2 text-luxury-gold/40" /><input type="text" aria-label="Поиск поэтов" placeholder="Поиск по имени или фамилии..." value={searchTerm} onChange={(e) => onSearch(e.target.value)} className="w-full rounded-2xl border border-luxury-gold/15 bg-black/20 py-4 pl-14 pr-14 text-lg font-light text-white placeholder-luxury-gray/50 transition-all focus:border-luxury-gold/50 focus:bg-black/40 focus:outline-none font-sans" /><AnimatePresence>{searchTerm && <motion.button type="button" initial={{ opacity: 0, scale: 0.8 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.8 }} onClick={() => onSearch('')} className="absolute right-1.5 top-1/2 inline-flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full text-luxury-gray hover:text-luxury-gold" aria-label="Очистить поиск"><X size={18} /></motion.button>}</AnimatePresence></div><div className="flex flex-col gap-4 pt-2"><div className="min-w-0"><div className="mb-3 flex items-center gap-2"><Filter size={15} className="text-luxury-gold/40" /><span className="text-[10px] font-bold uppercase tracking-[0.16em] text-luxury-gray-light/72">Теги:</span><span aria-hidden="true" className="ml-auto text-[10px] font-semibold uppercase tracking-wide text-luxury-gold sm:hidden">Листайте →</span></div><div role="group" aria-label="Теги поэтов" className="-mx-4 flex scroll-px-4 gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0"><button type="button" onClick={() => onSelectTag('')} aria-pressed={!selectedTag} className={tagButtonClass(!selectedTag)}>{!selectedTag && <motion.div layoutId="tag-active-indicator" className="absolute inset-0 rounded-full bg-luxury-gold" />}<span className="relative">Все</span></button>{allTags.map((tag) => { const isSelected = tag === selectedTag; return <button type="button" key={tag} onClick={() => onSelectTag(isSelected ? '' : tag)} aria-pressed={isSelected} className={tagButtonClass(isSelected)}>{isSelected && <motion.div layoutId="tag-active-indicator" className="absolute inset-0 rounded-full bg-luxury-gold" />}<span className="relative">{tag}</span></button>; })}</div></div><div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-4"><div className="flex items-center gap-2"><ArrowDownUp size={15} className="text-luxury-gold/40" /><span className="text-[10px] font-bold uppercase tracking-[0.16em] text-luxury-gray-light/72">Сортировка:</span></div><div className="relative flex flex-wrap gap-1">{sortOptions.map((opt) => { const isActive = sortBy === opt.value; return <button type="button" key={opt.value} onClick={() => onSort(opt.value)} aria-pressed={isActive} className={`relative z-10 min-h-11 rounded-full px-3 py-2.5 text-[11px] font-bold uppercase tracking-wider ${isActive ? 'text-luxury-dark' : 'text-luxury-gray-light hover:text-white'}`}>{isActive && <motion.div layoutId="sort-active-indicator" className="absolute inset-0 bg-luxury-gold rounded-full" />}<span className="relative">{opt.label}</span></button>; })}</div></div></div></div>;
}
function PoetsEmptyState() { return <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="rounded-3xl border border-dashed border-cyan-400/20 py-32 text-center"><p className="mb-4 font-serif text-xl italic text-cyan-100/50">Архивы молчат...</p><p className="text-sm font-light text-cyan-200/30">Попробуйте изменить параметры поиска</p></motion.div>; }
function PoetsGrid({ poets }: { poets: Poet[] }) { return <motion.div layout className="grid grid-cols-1 gap-6 md:grid-cols-2 xl:grid-cols-3"><AnimatePresence mode="popLayout">{poets.map((poet) => <motion.div key={poet.id} layout initial={{ opacity: 0, scale: 0.85, y: 30 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.85, y: -30 }}><PoetCard poet={poet} headingLevel={2} /></motion.div>)}</AnimatePresence></motion.div>; }
function surnameFirst(poet: Poet) {
  const names = poet.name.trim().split(/\s+/);
  const family = names.pop();
  return [family, ...names].join(' ');
}

function normalise(value: string) {
  return value.trim().replace(/\s+/g, ' ').toLowerCase().replace(/ё/g, 'е');
}

function Directory({ entries }: { entries: Poet[] }) {
  const ordered = useMemo(() => [...entries].sort((a, b) => surnameFirst(a).localeCompare(surnameFirst(b), 'ru')), [entries]);
  const list = (
    <nav aria-label="Поэты по алфавиту">
      <ul>
        {ordered.map(poet => (
          <li key={poet.id}>
            <Link to={`/poets/${poet.id}`}
              className="section-chip-row flex min-h-11 items-center justify-between gap-2 hover:underline focus-visible:underline">
              <span className="theme-text">{surnameFirst(poet)}</span>
              <span className="theme-functional-muted text-xs tabular-nums">{poet.birthYear}</span>
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
  if (!entries.length) return null;
  return (
    <>
      <aside className="reader-sticky-panel sticky top-28 hidden min-w-0 lg:block [--reader-sticky-top:7rem]">
        <div className="theme-elevated-surface rounded-2xl border p-4">
          <h2 className="theme-text mb-3 border-b border-luxury-gold/20 pb-3 font-serif text-2xl">По алфавиту</h2>
          {list}
        </div>
      </aside>
      <details className="theme-elevated-surface min-w-0 rounded-2xl border px-4 py-2 lg:hidden">
        <summary className="theme-control-action min-h-11 cursor-pointer py-2 font-medium">Поэты по алфавиту · {entries.length}</summary>
        {list}
      </details>
    </>
  );
}

// Preserve the last catalogue visit on Back. A fresh entry starts clean.
// Search terms stay in memory and never enter a public URL or local storage.
type Sort = 'name' | 'rating' | 'year';
let recent: { key: string; searchTerm: string; sortBy: Sort; selectedTag: string } | undefined;

export default function PoetsPage() {
  const { key } = useLocation();
  const prior = recent?.key === key ? recent : undefined;
  const [searchTerm, setSearchTerm] = useState(prior?.searchTerm ?? '');
  const [sortBy, setSortBy] = useState<Sort>(prior?.sortBy ?? 'rating');
  const [selectedTag, setSelectedTag] = useState(prior?.selectedTag ?? '');

  useEffect(() => {
    recent = { key, searchTerm, sortBy, selectedTag };
  }, [key, searchTerm, sortBy, selectedTag]);

  useSeo({
    title: 'Русские поэты: биографии, стихи и исследования — THE LEGENDARY POET',
    description: 'Каталог русских поэтов: биографии, произведения, документальные исследования, музыкальные интерпретации и редакционные рейтинги.',
    path: '/poets',
  });
  const allTags = useMemo(() => Array.from(new Set(poets.flatMap((poet) => poet.tags))), []);
  const filteredPoets = useMemo(() => {
    const query = normalise(searchTerm);
    return poets.filter(poet =>
      (!selectedTag || poet.tags.includes(selectedTag)) &&
      [poet.name, poet.fullName, surnameFirst(poet)].some(value => normalise(value).includes(query)),
    ).sort((a, b) => sortBy === 'name' ? a.name.localeCompare(b.name, 'ru')
      : sortBy === 'rating' ? b.rating - a.rating : a.birthYear - b.birthYear);
  }, [searchTerm, selectedTag, sortBy]);

  return (
    <div className="theme-page-surface min-h-screen pt-28 pb-20">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <Reveal direction="up"><PoetsHero /></Reveal>
        <div className="mb-6 flex flex-col items-center justify-between gap-4 sm:flex-row">
          <p role="status" aria-live="polite" aria-atomic="true" className="text-xs font-bold uppercase tracking-widest theme-functional-muted">Найдено гениев <span className="mx-2 h-px w-8 inline-block align-middle bg-cyan-400/30" /><span className="theme-control-action">{filteredPoets.length}</span></p>
          <div className="flex flex-wrap justify-center gap-3">
            <Link to="/ratings" className="group flex min-h-11 items-center gap-3 rounded-full bg-luxury-gold px-6 py-2.5 text-sm font-bold uppercase tracking-[0.15em] text-black transition hover:shadow-[0_0_25px_rgba(212,175,55,0.28)]"><Trophy size={16} /><span>Рейтинг читателей</span><ArrowRight size={16} className="transition-transform group-hover:translate-x-1" /></Link>
            <Link to="/hall" className="group flex min-h-11 items-center gap-3 rounded-full border border-luxury-gold/30 bg-luxury-gold/10 px-6 py-2.5 text-sm font-bold uppercase tracking-[0.15em] text-luxury-gold"><Sparkles size={16} /><span>Зал Поэтов</span></Link>
          </div>
        </div>
        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[clamp(220px,19vw,252px)_1fr] lg:gap-8">
          <Directory entries={filteredPoets} />
          <div className={filteredPoets.length ? 'min-w-0' : 'min-w-0 col-span-full'}>
            <PoetsFilters searchTerm={searchTerm} selectedTag={selectedTag} sortBy={sortBy}
              allTags={allTags} onSearch={setSearchTerm} onSelectTag={setSelectedTag} onSort={setSortBy} />
            {filteredPoets.length ? <PoetsGrid poets={filteredPoets} /> : <PoetsEmptyState />}
          </div>
        </div>
      </div>
    </div>
  );
}
