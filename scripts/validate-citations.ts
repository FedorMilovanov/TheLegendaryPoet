import assert from 'node:assert/strict';
import type { EssayBlock } from '../src/types/essay';
import { essays } from '../src/data/essays/index';
import {
  attachEssayCitations, sameCitationSources, mayakovskyPartOneCitationRules,
  mayakovskyPartTwoCitationRules, brikCitationRules,
} from '../src/data/essays/essayCitations';

const errors: string[] = [];
const warnings: string[] = [];

const citationContracts = new Map([
  ['mayakovsky-before-revolution', mayakovskyPartOneCitationRules],
  ['mayakovsky-gromovoy', mayakovskyPartTwoCitationRules],
  ['brik-case', brikCitationRules],
]);
const expectedCounts = new Map([
  ['mayakovsky-before-revolution', 10],
  ['mayakovsky-gromovoy', 10],
  ['brik-case', 9],
]);

// Mutation controls: wording, section and order are not citation identity.
const fixtureRules = [
  { citationId: 'a', sourceIds: ['source-a'] },
  { citationId: 'b', sourceIds: ['source-b'] },
];
const first: EssayBlock = { type: 'paragraph', citationId: 'a', text: 'Original A' };
const second: EssayBlock = { type: 'paragraph', citationId: 'b', text: 'Original B' };
const moved: EssayBlock[] = [
  { type: 'section', heading: 'Renamed section' }, second,
  { type: 'paragraph', text: 'Inserted paragraph' }, { ...first, text: 'Edited A' },
];
assert.deepEqual(attachEssayCitations(moved, fixtureRules), [
  moved[0], { ...second, sourceIds: ['source-b'] }, moved[2],
  { ...first, text: 'Edited A', sourceIds: ['source-a'] },
]);
assert.throws(() => attachEssayCitations([first], fixtureRules), /Missing citation block/);
assert.throws(() => attachEssayCitations([first, first, second], fixtureRules), /duplicate citation block/);
assert.throws(() => attachEssayCitations([first, second, { ...first, citationId: 'unknown' }], fixtureRules), /Unknown/);
assert.throws(() => attachEssayCitations([first, second], [fixtureRules[0], ...fixtureRules]), /duplicate citation rule/);
assert.throws(() => attachEssayCitations([{ ...first, sourceIds: ['wrong'] }, second], fixtureRules), /Conflicting/);

for (const [slug, rules] of citationContracts) {
  const essay = essays.find((candidate) => candidate.slug === slug);
  if (!essay) {
    errors.push(`${slug}: missing citation-contract essay`);
    continue;
  }
  if (rules.length !== expectedCounts.get(slug)) {
    errors.push(`${slug}: citation contract count drifted`);
  }
  const identified = essay.blocks.filter((block) => 'citationId' in block && block.citationId !== undefined);
  if (identified.length !== rules.length) {
    errors.push(`${slug}: expected ${rules.length} identified citation blocks; found ${identified.length}`);
  }
  for (const rule of rules) {
    const matches = identified.filter((block) => 'citationId' in block && block.citationId === rule.citationId);
    const block = matches[0];
    if (matches.length !== 1 || !block || !('sourceIds' in block) ||
        !block.sourceIds || !sameCitationSources(block.sourceIds, rule.sourceIds)) {
      errors.push(`${slug}: missing, duplicate or incorrect citation mapping for ${rule.citationId}`);
    }
  }
}

for (const essay of essays) {
  const sourceMap = new Map(
    (essay.sources ?? [])
      .filter((source): source is typeof source & { id: string } => Boolean(source.id))
      .map((source) => [source.id, source]),
  );

  let citedBlocks = 0;
  let citationCount = 0;

  for (const [index, block] of essay.blocks.entries()) {
    if (!('sourceIds' in block) || !block.sourceIds?.length) continue;
    citedBlocks += 1;

    const localIds = new Set<string>();
    for (const sourceId of block.sourceIds) {
      citationCount += 1;
      if (localIds.has(sourceId)) {
        errors.push(`${essay.slug}: block ${index + 1} repeats citation id ${sourceId}`);
      }
      localIds.add(sourceId);

      const source = sourceMap.get(sourceId);
      if (!source) {
        errors.push(`${essay.slug}: block ${index + 1} cites missing source id ${sourceId}`);
        continue;
      }
      if (!source.url) {
        // An archival sheet in a named fund has no public item URL, and a
        // printed facsimile has none either: what the reader needs is where the
        // document can be consulted, which the note or the institution gives.
        // The gap worth reporting is a citation that offers none of the three.
        if (!source.note && !source.institution) {
          warnings.push(
            `${essay.slug}: cited source ${sourceId} has neither a URL nor a note saying where the document can be consulted`,
          );
        }
      }
    }
  }

  const minimum = expectedCounts.get(essay.slug);
  if (minimum && citedBlocks < minimum) {
    errors.push(`${essay.slug}: requires at least ${minimum} cited prose blocks; found ${citedBlocks}`);
  }

  if (citationCount > 0 && sourceMap.size === 0) {
    errors.push(`${essay.slug}: has inline citations but no stable bibliography ids`);
  }
}

/*
 * Site-wide link integrity for every bibliography.
 *
 * Two rules, both learned from real regressions:
 *  - no source may link to our own repository in place of the document it
 *    claims to be (a reader clicking a forensic act must not land in our
 *    markdown); the one allowed exception is an entry that openly presents
 *    itself as the editorial ledger;
 *  - no source may use plain http:// — five poet testimonies and two essay
 *    sources did, including feb-web.ru, which serves https everywhere else.
 */
const SELF_REFERENCE = /github\.com\/FedorMilovanov/i;

for (const essay of essays) {
  for (const source of essay.sources ?? []) {
    if (!source.url) continue;

    if (source.url.startsWith('http://')) {
      errors.push(`${essay.slug}: source ${source.id ?? source.title} uses insecure http://`);
    }
    if (
      SELF_REFERENCE.test(source.url) &&
      !/ledger|реестр|редакционн/i.test(source.title)
    ) {
      errors.push(
        `${essay.slug}: source ${source.id ?? source.title} links to our own repository instead of the document`,
      );
    }
  }
}

for (const warning of warnings) console.warn(`WARN  ${warning}`);
for (const error of errors) console.error(`ERROR ${error}`);
console.log(
  `Citation validation: ${essays.length} essays, ${errors.length} errors, ${warnings.length} warnings`,
);

if (errors.length > 0) process.exit(1);
