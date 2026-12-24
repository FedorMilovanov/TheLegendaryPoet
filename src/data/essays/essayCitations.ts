import type { EssayBlock } from '../../types/essay';

export interface CitationRule {
  citationId: string;
  sourceIds: string[];
}

/** Attach only by the authored prose identity, never wording or position.
 * Fail closed on missing, duplicate or unregistered identities. */
export function attachEssayCitations(
  blocks: EssayBlock[],
  rules: readonly CitationRule[],
): EssayBlock[] {
  const byId = new Map<string, CitationRule>();
  for (const rule of rules) {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(rule.citationId) || byId.has(rule.citationId)) {
      throw new Error(`Invalid or duplicate citation rule: ${rule.citationId}`);
    }
    if (!rule.sourceIds.length || new Set(rule.sourceIds).size !== rule.sourceIds.length) {
      throw new Error(`Invalid citation sources: ${rule.citationId}`);
    }
    byId.set(rule.citationId, rule);
  }
  const seen = new Set<string>();
  const result = blocks.map((block) => {
    if (!('citationId' in block) || block.citationId === undefined) return block;
    const id = block.citationId;
    const rule = byId.get(id);
    if (!rule || seen.has(id)) throw new Error(`Unknown or duplicate citation block: ${id}`);
    seen.add(id);
    if (block.sourceIds && !sameCitationSources(block.sourceIds, rule.sourceIds)) {
      throw new Error(`Conflicting authored citation sources: ${id}`);
    }
    return { ...block, sourceIds: [...rule.sourceIds] };
  });
  for (const id of byId.keys()) {
    if (!seen.has(id)) throw new Error(`Missing citation block: ${id}`);
  }
  return result;
}

export function sameCitationSources(actual: readonly string[], expected: readonly string[]): boolean {
  return actual.length === expected.length && actual.every((id, i) => id === expected[i]);
}

export const mayakovskyPartOneCitationRules: CitationRule[] = [
  { citationId: 'mayakovsky-early-baghdadi-birth', sourceIds: ['self-autobiography', 'family-1905'] },
  { citationId: 'mayakovsky-early-underground-arrests', sourceIds: ['self-autobiography', 'reg-card-1908'] },
  { citationId: 'mayakovsky-early-burliuk-school', sourceIds: ['self-autobiography', 'student-1910', 'early-chronicle-1912'] },
  { citationId: 'mayakovsky-early-futurists-1912', sourceIds: ['early-chronicle-1912', 'futurists-1912', 'early-latest-russian-poetry'] },
  { citationId: 'mayakovsky-early-yellow-jacket', sourceIds: ['early-chronicle-1913', 'nate'] },
  { citationId: 'mayakovsky-early-listen-vulnerability', sourceIds: ['listen'] },
  { citationId: 'mayakovsky-early-cloud-history', sourceIds: ['cloud', 'cloud-preface'] },
  { citationId: 'mayakovsky-early-briks-1915', sourceIds: ['self-autobiography', 'mayakovsky-lilya-1915', 'early-chronicle-1915'] },
  { citationId: 'mayakovsky-early-lilichka-1916', sourceIds: ['lilichka'] },
  { citationId: 'mayakovsky-early-film-revolution-1918', sourceIds: ['lady-hooligan', 'mystery-bouffe-first'] },
];

export const mayakovskyPartTwoCitationRules: CitationRule[] = [
  { citationId: 'mayakovsky-late-bridge', sourceIds: ['self-late', 'full-voice'] },
  { citationId: 'mayakovsky-late-rosta', sourceIds: ['articles-1918-1930', 'how-to-make-poems'] },
  { citationId: 'mayakovsky-late-lef', sourceIds: ['lef-ref', 'circle-1924', 'circle-1925'] },
  { citationId: 'mayakovsky-late-america-1925', sourceIds: ['mexico-1925', 'jangfeldt-biography'] },
  { citationId: 'mayakovsky-late-lilya-yakovleva-home', sourceIds: ['yakovleva-letter', 'kostrov-letter', 'crimea-1926'] },
  { citationId: 'mayakovsky-late-exhibition-role', sourceIds: ['opening-exhibition', 'museum-invited-list'] },
  { citationId: 'mayakovsky-late-october-revolution', sourceIds: ['self-late', 'mystery-bouffe-libretto', 'lenin-poem'] },
  { citationId: 'mayakovsky-late-crises-1930', sourceIds: ['bathhouse', 'letter-lilya-march-1930', 'opening-exhibition', 'red-presnya-speech'] },
  { citationId: 'mayakovsky-late-death-1930', sourceIds: ['letter-everyone', 'chronicle-1930'] },
  { citationId: 'mayakovsky-late-funeral-canon', sourceIds: ['chronicle-1930', 'kle-mayakovsky'] },
];

export const brikCitationRules: CitationRule[] = [
  { citationId: 'brik-lead-1915', sourceIds: ['brik-self', 'brik-photo-mayakovsky-lilya-1915', 'brik-correspondence'] },
  { citationId: 'brik-zhukovskogo-apartment', sourceIds: ['brik-self', 'brik-photo-circle-1924', 'brik-photo-circle-1925'] },
  { citationId: 'brik-cloud-before-lilya', sourceIds: ['brik-self', 'brik-variants'] },
  { citationId: 'brik-changing-union', sourceIds: ['brik-correspondence', 'rgali-lilya-katanyan', 'rgali-osip'] },
  { citationId: 'brik-jealousy', sourceIds: ['brik-correspondence', 'puppy-note'] },
  { citationId: 'brik-ring', sourceIds: ['ring-lyub', 'brik-love'] },
  { citationId: 'brik-separation-1922', sourceIds: ['brik-letter-dec-1922', 'brik-letter-jan-1923', 'brik-pro-eto'] },
  { citationId: 'brik-voluntary-confinement', sourceIds: ['brik-correspondence', 'paperny-pro-eto'] },
  { citationId: 'brik-diary-publication', sourceIds: ['parnis-diary', 'rgali-lilya-katanyan'] },
];

