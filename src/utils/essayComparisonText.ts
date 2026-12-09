import type { EssayComparisonData } from '../types/essay';

/** Text counted once: mobile labels repeat the column headings only visually. */
export function essayComparisonText(block: EssayComparisonData): string {
  return [
    block.heading, block.intro,
    ...block.columns.flatMap(column => [column.date, column.title, column.note]),
    ...block.rows.flatMap(row => [row.label, ...row.cells.flatMap(cell => [cell.title, cell.text])]),
    block.takeaway, block.note,
  ].join('\n');
}
