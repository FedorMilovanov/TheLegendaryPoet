export function normalizeRussianSearch(value: string): string {
  return value
    .normalize('NFKC')
    .toLocaleLowerCase('ru-RU')
    .replace(/ё/gu, 'е')
    .replace(/\s+/gu, ' ')
    .trim();
}

/** Whole query as one contiguous phrase; used to rank, not to filter. */
export function matchesRussianPhrase(query: string, fields: readonly string[]): boolean {
  return normalizeRussianSearch(fields.join(' ')).includes(normalizeRussianSearch(query));
}

/** Every query word must occur, in any order: `блок незнакомка` finds the poem. */
export function matchesRussianSearch(query: string, fields: readonly string[]): boolean {
  const normalizedQuery = normalizeRussianSearch(query);
  if (!normalizedQuery) return true;
  const haystack = normalizeRussianSearch(fields.join(' '));
  return normalizedQuery.split(' ').every((term) => haystack.includes(term));
}

/** Forgiving form for in-page filters: ignores diacritics (`й` = `и`) and punctuation. */
export function normalizeFilterText(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ё/g, 'е')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .toLocaleLowerCase('ru-RU');
}
