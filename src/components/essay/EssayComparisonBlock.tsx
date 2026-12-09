import { useId, type ReactNode } from 'react';
import type { EssayBlock } from '../../types/essay';
import './essayComparison.css';

type Comparison = Extract<EssayBlock, { type: 'comparison' }>;

/** Native table with stable header associations, even in the stacked reading layout. */
export default function EssayComparisonBlock({ block, citations }: { block: Comparison; citations?: ReactNode }) {
  const id = useId();
  return (
    <section className="essay-comparison" data-essay-block="comparison" aria-labelledby={id + '-title'}>
      <h3 id={id + '-title'} className="essay-comparison-heading">{block.heading}</h3>
      <p className="essay-comparison-intro">{block.intro}</p>
      <table className="essay-comparison-table" role="table" aria-labelledby={id + '-title'} aria-describedby={id + '-note'}>
        <colgroup><col /><col /><col /><col /></colgroup>
        <thead role="rowgroup">
          <tr role="row">
            <th id={id + '-motif'} scope="col" role="columnheader" className="essay-comparison-corner">Литературный мотив</th>
            {block.columns.map((column, i) => (
              <th key={column.title} id={id + '-column-' + i} scope="col" role="columnheader">
                <div className="essay-comparison-edition">
                  <span className="essay-comparison-date">{column.date}</span>
                  <span className="essay-comparison-edition-title">{column.title}</span>
                  <span className="essay-comparison-edition-note">{column.note}</span>
                </div>
              </th>
            ))}
          </tr>
        </thead>
        <tbody role="rowgroup">
          {block.rows.map((row, i) => (
            <tr key={row.label} role="row">
              <th id={id + '-row-' + i} scope="row" role="rowheader">
                <span className="essay-comparison-motif"><span aria-hidden="true" className="essay-comparison-number">{String(i + 1).padStart(2, '0')}</span><span>{row.label}</span></span>
              </th>
              {row.cells.map((cell, j) => (
                <td key={j} role="cell" headers={id + '-row-' + i + ' ' + id + '-column-' + j}>
                  <span aria-hidden="true" className="essay-comparison-mobile-label">{block.columns[j]?.shortTitle}</span>
                  <div className="essay-comparison-copy"><strong>{cell.title}</strong><p>{cell.text}</p></div>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="essay-comparison-takeaway">{block.takeaway}</p>
      <p id={id + '-note'} className="essay-comparison-note">{block.note}{citations}</p>
    </section>
  );
}
