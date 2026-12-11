import type { Poem } from '../../types/poet';
import { poets } from './poetRuntimeIndex.generated';
import { supplementaryPoemSearchIndex } from './supplementaryPoemSearch.generated';

type ArchivePoem = Pick<Poem, 'id' | 'title' | 'year' | 'rating'>;
export const archivePoemIndex = new Map<string, { poem: ArchivePoem; poetName: string; poetId: string }>();
for (const poet of poets) {
  for (const poem of poet.poems) archivePoemIndex.set(poem.id, { poem, poetName: poet.name, poetId: poet.id });
}
// Full-corpus rows are generated from the same canonical author records.
// Never reconcile persisted favorites against the lightweight offline stubs.
for (const row of supplementaryPoemSearchIndex) {
  archivePoemIndex.set(row.id, { poem: row, poetName: row.poetName, poetId: row.poetId });
}
