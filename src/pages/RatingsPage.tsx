import { useRef, useMemo, useSyncExternalStore } from 'react';
import {
  ArrowRight,
  Award,
  BarChart3,
  Cloud,
  CloudOff,
  Crown,
  Filter,
  LoaderCircle,
  MessageSquare,
  Scale,
  Search,
  ShieldCheck,
  Sparkles,
  Star,
  Trophy,
  Users,
  X,
} from 'lucide-react';
import { Link } from '../components/ui/Link';
import { poets } from '../data/poets';
import { poetRatingDimensions } from '../data/ratingDimensions';
import { useSeo } from '../hooks/useSeo';
import { useRatingsUrlState, type RatingsSortKey } from '../hooks/useRatingsUrlState';
import { asset } from '../utils/asset';
import { countFormRu, pluralRu } from '../utils/plural';
import {
  getCommunitySyncSnapshot,
  subscribeCommunitySync,
} from '../utils/communityStore';
import { useCommunityLeaderboard } from '../hooks/useCommunityLeaderboard';
import { compareEditorialRankingRows, compareReaderRankingRows } from '../utils/ratingRanking';
import {
  hasQualifiedRatingSample,
  READER_RANKING_MIN_VOTES,
  sampleAwareRatingIndex,
} from '../utils/ratingMethod';
type SortKey = RatingsSortKey;

const sortOptions: Array<{ value: SortKey; label: string }> = [
  { value: 'reader', label: 'Индекс читателей' },
  { value: 'votes', label: 'Число голосов' },
  { value: 'discussion', label: 'Обсуждение' },
  { value: 'consensus', label: 'Единодушие' },
  { value: 'editorial', label: 'Оценка редакции' },
];

type RankedPoet = {
  poet: (typeof poets)[number];
  votes: number;
  comments: number;
  rawScore: number | null;
  readerScore: number | null;
  deviation: number | null;
  dimensions: Record<string, number>;
  dimensionIndexes: Record<string, number | null>;
};

function fmt(value: number | null, digits = 2) {
  return value === null ? '—' : value.toFixed(digits);
}

function normalizeSearch(value: string) {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ё/g, 'е')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .toLocaleLowerCase('ru-RU');
}

function readerRankSource(row: RankedPoet) {
  return {
    id: row.poet.id,
    name: row.poet.name,
    readerScore: row.readerScore,
    votes: row.votes,
  };
}

function editorialRankSource(row: RankedPoet) {
  return {
    id: row.poet.id,
    name: row.poet.name,
    editorialScore: row.poet.rating,
  };
}

export default function RatingsPage() {
  useSeo({
    title: 'Рейтинг поэтов — THE LEGENDARY POET',
    description: 'Сводный читательский рейтинг русских поэтов: оценки по языку, глубине, наследию и правде, комментарии и прозрачная методика.',
    path: '/ratings',
  });

  const searchInput = useRef<HTMLInputElement>(null);
  const poetIds = useMemo(() => poets.map((poet) => poet.id), []);
  const leaderboard = useCommunityLeaderboard(poetIds);
  const sync = useSyncExternalStore(subscribeCommunitySync, getCommunitySyncSnapshot, getCommunitySyncSnapshot);
  const tags = useMemo(
    () => Array.from(new Set(poets.flatMap((poet) => poet.tags))).sort((left, right) => left.localeCompare(right, 'ru')),
    [],
  );
  const {
    sortBy,
    setSortBy,
    tag,
    setTag,
    ratedOnly,
    setRatedOnly,
    query,
    setQuery,
    resetFilters,
  } = useRatingsUrlState(tags);

  const aggregateById = useMemo(
    () => new Map(leaderboard.aggregates.map((aggregate) => [aggregate.targetId, aggregate])),
    [leaderboard.aggregates],
  );
  const totalVotes = leaderboard.aggregates.reduce((sum, aggregate) => sum + aggregate.ratingCount, 0);

  const rows = useMemo<RankedPoet[]>(() => poets.map((poet) => {
    const aggregate = aggregateById.get(poet.id);
    const votes = aggregate?.ratingCount ?? 0;
    const comments = aggregate?.commentCount ?? 0;
    const rawScore = votes ? aggregate?.overall ?? null : null;
    const readerScore = sampleAwareRatingIndex(rawScore, votes);
    const dimensions = aggregate?.dimensions ?? {};
    const dimensionIndexes = Object.fromEntries(poetRatingDimensions.map((dimension) => {
      const raw = dimensions[dimension.key];
      return [dimension.key, sampleAwareRatingIndex(typeof raw === 'number' ? raw : null, votes)];
    }));

    return {
      poet,
      votes,
      comments,
      rawScore,
      readerScore,
      deviation: aggregate?.deviation ?? null,
      dimensions,
      dimensionIndexes,
    };
  }), [aggregateById]);

  const filtered = useMemo(() => {
    const normalizedQuery = normalizeSearch(query);
    return rows
      .filter((row) => !tag || row.poet.tags.includes(tag))
      .filter((row) => !ratedOnly || row.votes > 0)
      .filter((row) => {
        if (!normalizedQuery) return true;
        const haystack = normalizeSearch(`${row.poet.name} ${row.poet.fullName} ${row.poet.tags.join(' ')}`);
        return normalizedQuery.split(' ').every((term) => haystack.includes(term));
      })
      .sort((left, right) => {
        let result = 0;
        if (sortBy === 'votes') result = right.votes - left.votes || (right.readerScore ?? -1) - (left.readerScore ?? -1);
        else if (sortBy === 'discussion') result = right.comments - left.comments || right.votes - left.votes;
        else if (sortBy === 'editorial') result = compareEditorialRankingRows(editorialRankSource(left), editorialRankSource(right));
        else if (sortBy === 'consensus') result = (left.deviation ?? 999) - (right.deviation ?? 999) || right.votes - left.votes;
        else result = compareReaderRankingRows(readerRankSource(left), readerRankSource(right));
        return result || left.poet.name.localeCompare(right.poet.name, 'ru') || left.poet.id.localeCompare(right.poet.id);
      });
  }, [query, ratedOnly, rows, sortBy, tag]);

  const ratedRows = rows.filter((row) => row.votes > 0);
  const qualifiedRows = rows.filter((row) => row.readerScore !== null);
  const topReader = qualifiedRows.slice().sort((left, right) => compareReaderRankingRows(readerRankSource(left), readerRankSource(right)))[0];
  const mostDiscussed = rows.slice().sort((left, right) => right.comments - left.comments || right.votes - left.votes)[0];
  const consensus = ratedRows.filter((row) => hasQualifiedRatingSample(row.votes) && row.deviation !== null).sort((left, right) => (left.deviation ?? 9) - (right.deviation ?? 9) || right.votes - left.votes)[0];
  const controversial = ratedRows.filter((row) => hasQualifiedRatingSample(row.votes) && row.deviation !== null).sort((left, right) => (right.deviation ?? 0) - (left.deviation ?? 0) || right.votes - left.votes)[0];
  const totalComments = leaderboard.aggregates.reduce((sum, aggregate) => sum + aggregate.commentCount, 0);

  const dimensionLeaders = poetRatingDimensions.map((dimension) => {
    const leader = ratedRows
      .filter((row) => hasQualifiedRatingSample(row.votes) && row.dimensionIndexes[dimension.key] !== null)
      .slice()
      .sort((left, right) => (right.dimensionIndexes[dimension.key] ?? 0) - (left.dimensionIndexes[dimension.key] ?? 0) || right.votes - left.votes || left.poet.name.localeCompare(right.poet.name, 'ru'))[0];
    return { ...dimension, leader };
  });

  const filtersActive = Boolean(tag || ratedOnly || sortBy !== 'reader');
  const syncBadge = (() => {
    if (leaderboard.error) return { Icon: CloudOff, spin: false, className: 'border-amber-400/20 bg-amber-400/8 text-amber-100', text: leaderboard.error };
    if (sync.phase === 'local') return { Icon: ShieldCheck, spin: false, className: 'border-amber-400/20 bg-amber-400/8 text-amber-100/70', text: 'Оценки и комментарии сохранены в этом браузере' };
    if (sync.phase === 'syncing' || sync.phase === 'idle') return { Icon: LoaderCircle, spin: true, className: 'border-cyan-400/20 bg-cyan-400/8 text-cyan-100/70', text: sync.message ?? 'Обновляем общую базу читательских оценок…' };
    if (sync.phase === 'offline') return { Icon: CloudOff, spin: false, className: 'border-amber-400/20 bg-amber-400/8 text-amber-100/70', text: sync.pendingCount > 0 ? `Связь временно недоступна. В очереди ${pluralRu(sync.pendingCount, 'изменение', 'изменения', 'изменений')}` : 'Сводный рейтинг временно недоступен. Изменения сохранены в браузере.' };
    return { Icon: Cloud, spin: false, className: sync.pendingCount > 0 ? 'border-amber-400/20 bg-amber-400/8 text-amber-100/70' : 'border-emerald-400/20 bg-emerald-400/8 text-emerald-200', text: sync.pendingCount > 0 ? `Общая база подключена. В очереди ${pluralRu(sync.pendingCount, 'изменение', 'изменения', 'изменений')}` : 'Общая база синхронизирована для всех посетителей' };
  })();

  return (
    <div className="min-h-screen bg-[#050505] pb-24 pt-24 lg:pt-28 text-white">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <section className="relative mb-4 grid items-center gap-4 overflow-hidden sm:mb-6 sm:gap-6 rounded-[2rem] border border-luxury-gold/15 bg-[image:radial-gradient(circle_at_15%_20%,rgba(212,175,55,0.12),transparent_48%),radial-gradient(circle_at_85%_10%,rgba(0,212,255,0.1),transparent_46%)] p-4 sm:p-8 lg:grid-cols-[1.4fr_1fr] lg:gap-10 lg:p-10">
          <div className="min-w-0">
            <div className="mb-2 flex items-center gap-2 text-xs font-bold uppercase tracking-[0.16em] text-luxury-gold sm:mb-3">
              <Trophy aria-hidden size={16} /> Читательский рейтинг
            </div>
            <h1 className="editorial-title mb-3 text-balance font-serif text-4xl font-bold leading-tight sm:text-5xl lg:text-6xl">Поэты <span className="gold-gradient italic">в&nbsp;оценке читателей</span></h1>
            <p className="max-w-xl text-sm leading-relaxed text-cyan-100/80 sm:text-base">
              Читатели оценивают язык, глубину, наследие и правду. Для места в рейтинге нужны хотя бы {pluralRu(READER_RANKING_MIN_VOTES, 'голос', 'голоса', 'голосов')}.
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <div className={`inline-flex items-center gap-2 rounded-2xl border px-3 py-2 text-xs leading-relaxed ${syncBadge.className}`} aria-live="polite">
                <syncBadge.Icon aria-hidden size={15} className={syncBadge.spin ? 'shrink-0 animate-spin' : 'shrink-0'} />
                {syncBadge.text}
              </div>
              {leaderboard.error && <button type="button" className="min-h-11 text-sm font-bold text-cyan-300 underline underline-offset-4" onClick={() => void leaderboard.retry()}>Обновить рейтинг</button>}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-x-3 gap-y-2 border-t border-cyan-400/15 pt-3 sm:grid-cols-4 sm:gap-x-4 sm:gap-y-5 sm:pt-5 lg:grid-cols-2 lg:gap-y-7 lg:border-l lg:border-t-0 lg:pl-8 lg:pt-0" role="group" aria-label="Сводка рейтинга">
            {[
              { icon: Users, value: poets.length, always: true, label: countFormRu(poets.length, 'поэт', 'поэта', 'поэтов') + ' в таблице' },
              { icon: Star, value: totalVotes, label: countFormRu(totalVotes, 'голос читателя', 'голоса читателей', 'голосов читателей') },
              { icon: MessageSquare, value: totalComments, label: countFormRu(totalComments, 'комментарий', 'комментария', 'комментариев') },
              { icon: BarChart3, value: ratedRows.length, label: countFormRu(ratedRows.length, 'поэт', 'поэта', 'поэтов') + ' с оценкой' },
            ].map(({ icon: Icon, label, value, always }) => (
              <div key={label}>
                <span className="flex items-center gap-2 font-serif text-2xl font-bold tabular-nums sm:text-4xl">
                  <Icon aria-hidden size={18} className="text-cyan-300" />
                  {leaderboard.resolved || always ? value : '—'}
                </span>
                <span className="block text-xs leading-snug text-cyan-100/80 sm:text-sm">{label}</span>
              </div>
            ))}
          </div>
        </section>

        <section className="mb-6 rounded-[1.75rem] border border-cyan-400/10 bg-[#071018]/60 p-4 sm:p-5">
          <div className="mb-3 flex min-h-11 flex-wrap items-center justify-between gap-2 text-xs font-bold uppercase tracking-[0.1em] text-cyan-200/80"><span className="inline-flex items-center gap-2"><Filter size={15} /> Фильтры</span>{filtersActive && <button type="button" onClick={resetFilters} className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-white/15 px-3 text-xs text-white/80 transition hover:text-white"><X size={13} /> Сбросить</button>}</div>
          <div className="mb-4 grid gap-3 lg:grid-cols-[minmax(240px,1fr)_auto]">
            <div className="group relative min-w-0">
              <label className="sr-only" htmlFor="ratings-search">Найти поэта в рейтинге</label>
              <Search size={17} className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-cyan-100/55 transition group-focus-within:text-cyan-300" />
              <input ref={searchInput} id="ratings-search" type="search" maxLength={100} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Поэт или эпоха" autoComplete="off" spellCheck="false" className="min-h-11 w-full rounded-full border border-cyan-400/15 bg-[#050b12] pl-11 pr-12 text-base text-cyan-100 [&::-webkit-search-cancel-button]:appearance-none outline-none transition placeholder:text-cyan-100/55 focus:border-cyan-300 focus:ring-2 focus:ring-cyan-300/10" />
              {query && <button type="button" onClick={() => { setQuery(''); searchInput.current?.focus(); }} aria-label="Очистить поиск" className="absolute right-0 top-1/2 inline-flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full text-cyan-100/80 transition hover:bg-white/[0.06] hover:text-white"><X size={17} /></button>}
            </div>
            <div className="text-xs text-cyan-100/60 lg:self-center" aria-live="polite">Найдено: <strong className="text-white/65">{filtered.length}</strong> из {rows.length}</div>
          </div>
          <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
            <div className="flex flex-wrap gap-2">
              {sortOptions.map((option) => (
                <button key={option.value} type="button" onClick={() => setSortBy(option.value)} aria-pressed={sortBy === option.value} className={`min-h-11 rounded-full px-3 py-2 text-xs font-bold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-200 ${sortBy === option.value ? 'bg-luxury-gold text-black' : 'border border-cyan-400/12 text-cyan-100/75 hover:text-white'}`}>{option.label}</button>
              ))}
            </div>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
              <select value={tag} onChange={(event) => setTag(event.target.value)} aria-label="Фильтр по эпохе или направлению" className="min-h-11 min-w-0 max-w-full rounded-full border border-cyan-400/15 bg-[#050b12] px-4 text-sm text-cyan-100 outline-none focus:border-cyan-300"><option value="">Все эпохи и направления</option>{tags.map((item) => <option key={item} value={item}>{item}</option>)}</select>
              <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-full border border-cyan-400/15 px-4 text-xs text-cyan-100/60"><input type="checkbox" checked={ratedOnly} onChange={(event) => setRatedOnly(event.target.checked)} className="accent-cyan-300" /> Только с голосами</label>
            </div>
          </div>
        </section>

        {!leaderboard.resolved ? (
          <p role="status" className="py-8 text-center text-cyan-100/80">{leaderboard.error ? 'Таблица появится после подключения.' : 'Загружаем оценки…'}</p>
        ) : <>
        <section className="space-y-4 md:hidden" aria-label="Рейтинг поэтов">
          {filtered.map((row, index) => <MobileRankCard key={row.poet.id} row={row} rank={sortBy === 'reader' && row.readerScore === null ? null : index + 1} />)}
          {!filtered.length && <EmptyRatingResults onReset={resetFilters} />}
        </section>

        <section className="hidden overflow-hidden rounded-[2rem] border border-cyan-400/12 bg-[#061018]/65 md:block">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px] border-collapse">
              <thead className="bg-[#071018]/95"><tr className="border-b border-cyan-400/10 text-left text-[10px] uppercase tracking-[0.16em] text-cyan-100/60"><th className="px-5 py-4">Место</th><th className="px-5 py-4">Поэт</th><th className="px-5 py-4">Индекс читателей</th><th className="px-5 py-4">Средний балл</th><th className="px-5 py-4">Голоса</th><th className="px-5 py-4">Комментарии</th><th className="px-5 py-4">Редакция</th><th className="px-5 py-4" title="Стандартное отклонение: чем меньше, тем ближе мнения читателей">Разброс</th></tr></thead>
              <tbody>{filtered.map((row, index) => {
                const readerPlace = sortBy === 'reader' && row.readerScore === null ? null : index + 1;
                return <tr key={row.poet.id} data-reader-status={row.votes === 0 ? 'unrated' : row.readerScore === null ? 'sample-pending' : 'qualified'} className="border-b border-cyan-400/7 transition hover:bg-cyan-400/[0.035]">
                <td className="px-5 py-4"><span className={`inline-flex h-9 w-9 items-center justify-center rounded-full text-sm font-bold ${readerPlace !== null && readerPlace <= 3 ? 'bg-luxury-gold text-black' : 'bg-luxury-dark-200 text-cyan-100/60'}`}>{readerPlace ?? '—'}</span></td>
                <td className="px-5 py-4"><Link to={`/poets/${row.poet.id}`} className="group flex items-center gap-3"><img src={asset(row.poet.photo)} alt="" className="h-12 w-12 rounded-full object-cover object-[center_18%] ring-1 ring-luxury-gold/20" /><div><div data-text-spacing-owner="rating-desktop-name" className="font-serif text-lg font-bold text-white transition group-hover:text-luxury-gold">{row.poet.name}</div><div data-text-spacing-owner="rating-desktop-tags" className="max-w-[260px] break-words whitespace-normal text-xs text-cyan-100/60">{row.poet.tags.slice(0, 2).join(' · ')}</div></div></Link></td>
                <td className="px-5 py-4"><div className="font-bold text-luxury-gold">{row.readerScore === null ? '—' : `${fmt(row.readerScore)} / 5`}</div><div className="text-xs text-cyan-100/75">{row.readerScore === null ? (row.votes === 0 ? 'нет читательских голосов' : `до места в рейтинге — ${pluralRu(READER_RANKING_MIN_VOTES - row.votes, 'голос', 'голоса', 'голосов')}`) : 'консервативный индекс выборки'}</div></td>
                <td className="px-5 py-4 text-cyan-100/70">{row.rawScore === null ? '—' : `${fmt(row.rawScore)} / 5`}</td>
                <td className="px-5 py-4 text-cyan-100/60">{row.votes}</td>
                <td className="px-5 py-4 text-cyan-100/60">{row.comments}</td>
                <td className="px-5 py-4 text-cyan-100/60">{row.poet.rating.toFixed(1)} / 10</td>
                <td className="px-5 py-4 text-cyan-100/60">{row.deviation === null ? '—' : fmt(row.deviation)}</td>
              </tr>})}</tbody>
            </table>
          </div>
          {!filtered.length && <EmptyRatingResults onReset={resetFilters} />}
        </section>

        {(topReader || mostDiscussed?.comments > 0) && (
          <section aria-label="Итоги голосования" className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-[repeat(auto-fit,minmax(240px,1fr))]">
            {topReader && <Highlight icon={Crown} label="Выбор читателей" row={topReader} value={`${fmt(topReader.readerScore)} / 5`} />}
            {mostDiscussed?.comments > 0 && <Highlight icon={MessageSquare} label="Самый обсуждаемый" row={mostDiscussed} value={pluralRu(mostDiscussed.comments, 'мнение', 'мнения', 'мнений')} />}
            {consensus && controversial && consensus.deviation !== controversial.deviation && <>
              <Highlight icon={Scale} label="Наибольшее единодушие" row={consensus} value={`разброс ${fmt(consensus.deviation)}`} />
              <Highlight icon={Sparkles} label="Самый спорный" row={controversial} value={`разброс ${fmt(controversial.deviation)}`} />
            </>}
          </section>
        )}
        </>}

        <section className="mt-8 grid gap-6 lg:grid-cols-[repeat(auto-fit,minmax(390px,1fr))]">
          {leaderboard.resolved && dimensionLeaders.some(item => item.leader) && (
          <div className="rounded-[2rem] border border-luxury-gold/12 bg-luxury-gold/[0.035] p-6 sm:p-8">
            <div className="mb-4 flex items-center gap-2 text-luxury-gold"><Award size={19} /><h2 className="font-serif text-2xl font-bold">Лидеры по отдельным качествам</h2></div>
            <div className="grid gap-3 sm:grid-cols-2">
              {dimensionLeaders.map((item) => item.leader && <div key={item.key} className="rounded-2xl border border-luxury-gold/10 bg-black/20 p-4"><div className="text-[10px] font-bold uppercase tracking-[0.16em] text-luxury-gold/75">{item.label}</div><div className="mt-2 font-serif text-lg text-white">{item.leader.poet.name}</div><div className="text-xs text-cyan-100/60">{fmt(item.leader.dimensionIndexes[item.key])} / 5 · {pluralRu(item.leader.votes, 'голос', 'голоса', 'голосов')}</div></div>)}
            </div>
          </div>)}
          <div className="rounded-[2rem] border border-cyan-400/12 bg-[#071018]/70 p-6 sm:p-8">
            <div className="mb-4 flex items-center gap-2 text-cyan-300"><ShieldCheck size={19} /><h2 className="font-serif text-2xl font-bold text-white">Как считается место</h2></div>
            <p className="text-sm leading-relaxed text-cyan-100/55">Индекс читателей — консервативная оценка по шкале /5. Место появляется с 3 голосов. Для среднего балла m и числа голосов n индекс равен max(1, m − 4 × √(ln 5 / (2n))). Та же формула и порог применяются к лидерам по отдельным качествам. Это поправка на размер выборки, а не заявление о репрезентативности аудитории. Редакционная оценка /10 отображается отдельно и не участвует в читательских местах.</p>
            <Link to="/poets" className="mt-6 inline-flex min-h-11 items-center gap-2 rounded-full bg-cyan-300 px-5 text-xs font-bold uppercase tracking-[0.14em] text-black">Перейти к поэтам и голосовать <ArrowRight size={15} /></Link>
          </div>
        </section>
      </div>
    </div>
  );
}

function EmptyRatingResults({ onReset }: { onReset: () => void }) {
  return <div className="px-4 py-10 text-center text-cyan-100/75"><Search className="mx-auto text-cyan-100/50" size={28} /><div className="mt-4 font-serif text-2xl font-bold text-white/72">Поэты не найдены</div><p className="mt-2 text-sm">Измените поиск или очистите фильтры.</p><button type="button" onClick={onReset} className="mt-5 inline-flex min-h-10 items-center rounded-full bg-cyan-300 px-4 text-xs font-bold text-black">Показать весь рейтинг</button></div>;
}

function MobileRankCard({ row, rank }: { row: RankedPoet; rank: number | null }) {
  return (
    <Link to={`/poets/${row.poet.id}`} data-reader-status={row.votes === 0 ? 'unrated' : row.readerScore === null ? 'sample-pending' : 'qualified'} className="group block rounded-[1.75rem] border border-cyan-400/10 bg-[#071018]/72 p-5 transition hover:border-luxury-gold/25">
      <div className="flex items-start gap-2 sm:gap-4">
        <span className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-sm font-bold ${rank !== null && rank <= 3 ? 'bg-luxury-gold text-black' : 'bg-luxury-dark-200 text-cyan-100/60'}`}>{rank ?? '—'}</span>
        <img src={asset(row.poet.photo)} alt="" className="h-11 w-11 shrink-0 rounded-full sm:h-14 sm:w-14 object-cover object-[center_18%] ring-1 ring-luxury-gold/20" />
        <div className="min-w-0 flex-1">
          <h2 data-text-spacing-owner="rating-mobile-name" className="break-words font-serif text-xl font-bold text-white transition group-hover:text-luxury-gold">{row.poet.name}</h2>
          <p data-text-spacing-owner="rating-mobile-tags" className="break-words text-xs text-cyan-100/60">{row.poet.tags.slice(0, 2).join(' · ')}</p>
        </div>
        <ArrowRight size={17} className="mt-2 shrink-0 text-cyan-300 transition group-hover:translate-x-1" />
      </div>
      <div className="mt-5 grid grid-cols-2 gap-3">
        <Metric label="Индекс читателей" value={row.readerScore === null ? '—' : `${fmt(row.readerScore)} / 5`} accent />
        <Metric label="Средний балл читателей" value={row.rawScore === null ? '—' : `${fmt(row.rawScore)} / 5`} />
        <Metric label="Голоса / мнения" value={`${row.votes} / ${row.comments}`} />
        <Metric label="Редакция" value={`${row.poet.rating.toFixed(1)} / 10`} />
      </div>
    </Link>
  );
}

function Metric({ label, value, accent = false }: { label: string; value: string; accent?: boolean }) {
  return <div className="rounded-2xl border border-white/7 bg-black/20 p-3"><div className="break-words text-xs font-semibold tracking-wide text-cyan-100/75">{label}</div><div className={`mt-1 text-lg font-bold ${accent ? 'text-luxury-gold' : 'text-white/75'}`}>{value}</div></div>;
}

function Highlight({ icon: Icon, label, row, value }: { icon: typeof Trophy; label: string; row: RankedPoet; value: string }) {
  return <div className="rounded-3xl border border-luxury-gold/12 bg-[linear-gradient(145deg,rgba(212,175,55,0.07),rgba(0,212,255,0.035))] p-5"><Icon size={18} className="mb-5 text-luxury-gold" /><div className="text-[10px] font-bold uppercase tracking-[0.16em] text-cyan-100/60">{label}</div><div className="mt-2 font-serif text-xl font-bold text-white">{row.poet.name}</div><div className="mt-1 text-xs text-luxury-gold/70">{value}</div></div>;
}
