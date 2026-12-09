import { createElement as element, useId, type ReactNode } from 'react';
import type { EssayBlock } from '../../types/essay';
import './essayComparison.css';

type Comparison = Extract<EssayBlock, { type: 'comparison' }>;

/** Native table. Explicit roles and headers preserve associations when stacked. */
export default function EssayComparisonBlock({ block, citations }: { block: Comparison; citations?: ReactNode }) {
  const id = useId();
  const col = (index: number) => id + 'c' + index;
  return element('section', { className: 'ec', 'data-essay-block': 'comparison' },
    element('h3', null, block.heading),
    element('p', null, block.intro),
    element('table', { role: 'table', 'aria-label': block.heading, 'aria-describedby': id },
      element('thead', { role: 'rowgroup' },
        element('tr', { role: 'row' },
          element('th', { scope: 'col', role: 'columnheader' }, 'Литературный мотив'),
          block.columns.map(({ date, title, note }, j) =>
            element('th', { key: title, id: col(j), scope: 'col', role: 'columnheader' },
              element('small', null, date), element('strong', null, title), element('small', null, note))))),
      element('tbody', { role: 'rowgroup' }, block.rows.map(({ label, cells }, i) => {
        const row = id + 'r' + i;
        return element('tr', { key: label, role: 'row' },
          element('th', { id: row, scope: 'row', role: 'rowheader' },
            element('small', { 'aria-hidden': true }, String(i + 1).padStart(2, '0')), label),
          cells.map(({ title, text }, j) => element('td', { key: j, role: 'cell', headers: row + ' ' + col(j) },
            element('small', { 'aria-hidden': true }, block.columns[j]?.shortTitle),
            element('div', null, element('strong', null, title), element('p', null, text)))));
      }))),
    element('p', null, block.takeaway),
    element('p', { id }, block.note, citations));
}
