import { createElement as element, useId, type ReactNode } from 'react';
import type { EssayBlock } from '../../types/essay';
import './essayComparison.css';

type Comparison = Extract<EssayBlock, { type: 'comparison' }>;
const rowGroup = { role: 'rowgroup' };
const hidden = { 'aria-hidden': true };
const small = (value: ReactNode) => element('small', null, value);
const strong = (value: ReactNode) => element('strong', null, value);
const paragraph = (value: ReactNode) => element('p', null, value);
const heading = (scope: 'row' | 'col', id: string | undefined, ...children: ReactNode[]) =>
  element('th', { scope, id, key: id, role: scope === 'row' ? 'rowheader' : 'columnheader' }, ...children);
const row = (key: string, ...children: ReactNode[]) => element('tr', { key, role: 'row' }, ...children);

/** Native table with stable explicit associations even in the stacked layout. */
export default function EssayComparisonBlock({ block, citations }: { block: Comparison; citations?: ReactNode }) {
  const id = useId();
  const col = (index: number) => id + 'c' + index;
  return element('section', { className: 'ec', 'data-essay-block': 'comparison' },
    element('h3', null, block.heading), paragraph(block.intro),
    element('table', { role: 'table', 'aria-label': block.heading, 'aria-describedby': id },
      element('thead', rowGroup, row('head', heading('col', undefined, 'Литературный мотив'),
        block.columns.map(({ date, title, note }, j) => heading('col', col(j), small(date), strong(title), small(note))))),
      element('tbody', rowGroup, block.rows.map(({ label, cells }, i) => {
        const r = id + 'r' + i;
        return row(label, heading('row', r, element('small', hidden, String(i + 1).padStart(2, '0')), label),
          cells.map(({ title, text }, j) => element('td', { key: j, role: 'cell', headers: r + ' ' + col(j) },
            element('small', hidden, block.columns[j]?.shortTitle), element('div', null, strong(title), paragraph(text)))));
      }))),
    paragraph(block.takeaway), element('p', { id }, block.note, citations));
}
