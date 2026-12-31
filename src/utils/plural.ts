const rules = new Intl.PluralRules('ru');

export function countFormRu(count: number, one: string, few: string, many: string) {
  const form = rules.select(count);
  return form === 'one' ? one : form === 'few' ? few : many;
}

/** Russian count forms: pluralRu(21, 'оценка', 'оценки', 'оценок') is «21 оценка». */
export function pluralRu(count: number, one: string, few: string, many: string) {
  return `${count} ${countFormRu(count, one, few, many)}`;
}
