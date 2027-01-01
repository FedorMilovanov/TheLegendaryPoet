import { useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router';
import { Link } from '../components/ui/Link';
import { motion } from 'framer-motion';
import { Trophy } from 'lucide-react';
import { poets } from '../data/poets';
import PoetCard from '../components/PoetCard';
import { Poet } from '../types/poet';
import { Search, X, Sparkles } from '../components/PremiumIcons';
import Reveal from '../components/Reveal';
import { useSeo } from '../hooks/useSeo';
import { titleCase } from '../utils/titleCase';

function PoetsHero() {
  return (
    <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.8, ease: [0.16, 1, 0.3, 1] }}
      className="mb-4 flex flex-col gap-4 border-b border-luxury-gold/10 pb-4 md:mb-6 md:pb-6 md:flex-row md:items-end md:justify-between">
      <div>
        <span className="mb-4 hidden text-[10px] md:block font-bold uppercase tracking-[0.2em] theme-poet-accent">Русская поэзия</span>
        <h1 className="theme-text editorial-title font-serif text-5xl font-bold md:text-7xl">
          {titleCase('Лица')} <span className="gold-gradient italic gold-glow-text">{titleCase('Эпохи')}</span>
        </h1>
      </div>
      <p className="theme-functional-muted hidden max-w-md border-l border-luxury-gold/20 pl-6 text-base leading-relaxed md:block">
        Стихи, биографии и исследования. Выберите поэта по фамилии или найдите его по имени.
      </p>
    </motion.div>
  );
}

interface FilterProps {
  searchTerm: string;
  selectedTag: string;
  sortBy: Sort;
  allTags: string[];
  onSearch: (value: string) => void;
  onSelectTag: (value: string) => void;
  onSort: (value: Sort) => void;
}

const field = 'theme-input min-h-11 w-full min-w-0 rounded-2xl border py-2 text-base focus-visible:outline-2 focus-visible:outline-offset-2';

function PoetsFilters({ searchTerm, selectedTag, sortBy, allTags, onSearch, onSelectTag, onSort }: FilterProps) {
  return (
    <div className="mb-4 grid min-w-0 gap-3 min-[370px]:grid-cols-2 md:mb-6">
      <div className="relative min-w-0 col-span-full">
        <Search size={18} aria-hidden="true" className="theme-poet-accent absolute left-4 top-1/2 -translate-y-1/2" />
        <input id="poet-search" type="text" aria-label="Поиск поэтов" placeholder="Имя или фамилия" value={searchTerm}
          onChange={event => onSearch(event.target.value)} className={field + ' px-12'} />
        {searchTerm && (
          <button type="button" aria-label="Очистить поиск"
            className="theme-control-action absolute right-0 top-1/2 inline-flex h-11 w-11 -translate-y-1/2 items-center justify-center"
            onClick={event => {
              event.currentTarget.parentElement?.querySelector('input')?.focus();
              onSearch('');
            }}>
            <X size={18} aria-hidden="true" />
          </button>
        )}
      </div>
      <select aria-label="Темы и эпохи" className={field + ' px-2 md:px-4'} value={selectedTag}
        onChange={event => onSelectTag(event.target.value)}>
        <option value="">Все темы</option>
        {allTags.map(tag => <option key={tag} value={tag}>{tag}</option>)}
      </select>
      <select aria-label="Порядок карточек" className={field + ' px-2 md:px-4'} value={sortBy}
        onChange={event => onSort(event.target.value as Sort)}>
        <option value="rating">По оценке</option>
        <option value="surname">По фамилии</option>
        <option value="name">По имени</option>
        <option value="year">По году рождения</option>
      </select>
    </div>
  );
}

function PoetsGrid({ poets }: { poets: Poet[] }) {
  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-2 md:gap-6 xl:grid-cols-3">
      {poets.map(poet => <PoetCard key={poet.id} poet={poet} headingLevel={2} compactOnMobile />)}
    </div>
  );
}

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
      <details className="theme-elevated-surface min-w-0 rounded-2xl border px-4 lg:hidden">
        <summary className="theme-control-action min-h-11 cursor-pointer py-2 font-medium">Поэты по алфавиту · {entries.length}</summary>
        {list}
      </details>
    </>
  );
}

// Preserve the last catalogue visit on Back. A fresh entry starts clean.
// Search terms stay in memory and never enter a public URL or local storage.
type Sort = 'name' | 'rating' | 'year' | 'surname';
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
  const allTags = useMemo(() => Array.from(new Set(poets.flatMap(poet => poet.tags))).sort((a, b) => a.localeCompare(b, 'ru')), []);
  const filteredPoets = useMemo(() => {
    const query = normalise(searchTerm);
    return poets.filter(poet =>
      (!selectedTag || poet.tags.includes(selectedTag)) &&
      [poet.name, poet.fullName, surnameFirst(poet)].some(value => normalise(value).includes(query)),
    ).sort((a, b) => sortBy === 'surname' ? surnameFirst(a).localeCompare(surnameFirst(b), 'ru')
      : sortBy === 'name' ? a.name.localeCompare(b.name, 'ru')
      : sortBy === 'rating' ? b.rating - a.rating : a.birthYear - b.birthYear);
  }, [searchTerm, selectedTag, sortBy]);

  return (
    <div className="theme-page-surface min-h-screen pt-28 pb-20">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <Reveal direction="up"><PoetsHero /></Reveal>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 md:mb-6">
          <p role="status" aria-live="polite" aria-atomic="true" className="text-xs font-bold uppercase tracking-widest theme-functional-muted">Найдено поэтов <span className="mx-2 h-px w-8 inline-block align-middle bg-cyan-400/30" /><span className="theme-control-action">{filteredPoets.length}</span></p>
          <div className="flex flex-wrap items-center gap-2">
            <Link to="/ratings" className="group flex min-h-11 items-center gap-2 rounded-full bg-luxury-gold px-3 py-2 text-xs font-bold text-black transition hover:shadow-[0_0_25px_rgba(212,175,55,0.28)]"><Trophy size={16} /><span>Рейтинг читателей</span></Link>
            <Link to="/hall" className="group flex min-h-11 items-center gap-2 rounded-full border border-luxury-gold/30 bg-luxury-gold/10 px-3 py-2 text-xs font-bold theme-poet-accent"><Sparkles size={16} /><span>Зал Поэтов</span></Link>
          </div>
        </div>
        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[clamp(220px,19vw,252px)_1fr] lg:gap-8">
          <Directory entries={filteredPoets} />
          <div className={filteredPoets.length ? 'min-w-0' : 'min-w-0 col-span-full'}>
            <PoetsFilters searchTerm={searchTerm} selectedTag={selectedTag} sortBy={sortBy}
              allTags={allTags} onSearch={setSearchTerm} onSelectTag={setSelectedTag} onSort={setSortBy} />
            {filteredPoets.length ? <PoetsGrid poets={filteredPoets} /> : (
              <div className="theme-elevated-surface rounded-3xl border p-8 text-center">
                <p className="theme-text font-serif text-2xl">Поэты не найдены</p>
                <p className="theme-functional-muted mt-2">Измените запрос или выберите другую тему.</p>
                <button type="button" className="theme-control-action mt-4 min-h-11 underline"
                  onClick={() => {
                    setSearchTerm('');
                    setSelectedTag('');
                    document.getElementById('poet-search')?.focus();
                  }}>Сбросить фильтры</button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
