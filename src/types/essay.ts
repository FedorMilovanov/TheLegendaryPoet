/**
 * Longform essay model — a reusable, block-based content format.
 *
 * The point of this file is that authoring a new premium article means writing
 * DATA (an array of typed blocks), never re-styling. The rendering engine
 * (components/essay/*) maps each block type to a styled component once.
 */

export type EssayImageKind = 'archive' | 'restoration' | 'reconstruction' | 'document';
export type EssayImageLayout = 'wide' | 'portrait' | 'cinematic';
export type EssayImagePlacement = 'full' | 'left' | 'right';
export type EssayImageLoading = 'lazy' | 'eager';
export type EssayMythVerdict = 'false' | 'partly-true' | 'disputed' | 'unproven';

export interface EssayImageData {
  src: string;
  alt: string;
  /** Minimal museum-style caption. */
  caption: string;
  credit?: string;
  sourceUrl?: string;
  kind?: EssayImageKind;
  layout?: EssayImageLayout;
  /** On wide screens, selected portrait images can sit inside the prose column. */
  placement?: EssayImagePlacement;
  objectPosition?: string;
  /**
   * The width in pixels the source file actually holds. An archive portrait that
   * survived only as a 300px scan is painted at 300px rather than stretched to
   * the column: upscaling a raster buys no detail and costs the face. Declared
   * here rather than measured on load so the frame never reflows under the text.
   * `validate:image-assets` holds the declaration to the file's true size.
   */
  sourceWidth?: number;
  /** Disable pointer tilt for fragile documents or already perspective-heavy art. */
  tilt?: boolean;
  /**
   * Loading priority is an editorial decision, not a renderer guess. Keep the
   * default lazy; use eager only for a small, explicitly audited visual set
   * whose decode is required for the article's first deliberate reading pass.
   */
  loading?: EssayImageLoading;
}

export interface EssayCitationData {
  /** Stable ids from the essay bibliography, rendered as inline source markers. */
  sourceIds?: string[];
}

/** A three-witness comparison, with the last column distinguished structurally. */
export interface EssayComparisonColumn {
  date: string;
  title: string;
  note: string;
  shortTitle: string;
}

export interface EssayComparisonCell {
  title: string;
  text: string;
}

export interface EssayComparisonData {
  heading: string;
  intro: string;
  columns: [EssayComparisonColumn, EssayComparisonColumn, EssayComparisonColumn];
  rows: { label: string; cells: [EssayComparisonCell, EssayComparisonCell, EssayComparisonCell] }[];
  takeaway: string;
  note: string;
}

export type EssayBlock =
  /** Opening epigraph — a short line/quote that sets the tone. */
  | { type: 'epigraph'; text: string; cite?: string }
  /** Large lead paragraph that opens the body. */
  | ({ type: 'lead'; text: string } & EssayCitationData)
  /** Section heading (creates an anchor for the meta-rail / TOC). */
  | { type: 'section'; heading: string; anchor?: string }
  /** A normal prose paragraph (supports \n\n splitting into multiple <p>). */
  | ({ type: 'paragraph'; text: string } & EssayCitationData)
  /** A sourced archival image or clearly labelled reconstruction. */
  | ({ type: 'image' } & EssayImageData)
  /** A big pulled quote for emphasis (a dramatic line, often the poet's own). */
  | { type: 'pullquote'; text: string; cite?: string }
  /** An embedded poem / stanza, rendered in the serif poetry style.
   *  Wrap words in **double asterisks** to render them in glowing gold.
   *  variant 'blood' tints the stanza red (for a source-backed material note only). */
  | { type: 'poem'; title?: string; lines: string; year?: string | number; note?: string; variant?: 'default' | 'blood' }
  /** A sourced voice: the poet himself, a friend, another poet, or a historian. */
  | {
      type: 'voice';
      quote: string;
      author: string;
      role: string;
      source: string;
      sourceUrl?: string;
      kind?: 'self' | 'friend' | 'poet' | 'historian';
    }
  /** An editorial remark from the project (the site's own sober commentary). */
  | ({ type: 'note'; variant?: 'editorial'; text: string } & EssayCitationData)
  /** A compact source-backed myth check. The verdict describes the evidence,
   *  not the emotional appeal or popularity of the claim. */
  | ({
      type: 'note';
      variant: 'myth';
      claim: string;
      verdict: EssayMythVerdict;
      text: string;
      /** Where the formulation circulates: memoir, school tradition, media, etc. */
      origin?: string;
    } & EssayCitationData)
  /** A reverent, candle-lit reflection — the site's careful spiritual/biblical
   *  meditation. Distinct warm-gold styling. Supports **gold** emphasis. */
  | { type: 'reflection'; heading?: string; text: string }
  /** A semantic comparison table with three textual witnesses and source references. */
  | ({ type: 'comparison' } & EssayComparisonData & EssayCitationData)
  /** A decorative divider between movements of the essay. */
  | { type: 'divider' };

export type EssaySourceKind = 'primary' | 'archive' | 'research' | 'context';

export interface EssaySource {
  /** Stable optional identifier for future inline footnotes. */
  id?: string;
  title: string;
  url?: string;
  /** Primary text, archive/catalogue, scholarly research, or wider context. */
  kind?: EssaySourceKind;
  institution?: string;
  year?: string | number;
  /** One restrained sentence explaining why this source is used. */
  note?: string;
}

export interface EssaySeries {
  id: string;
  label: string;
  part: number;
  total: number;
}

export interface Essay {
  id: string;
  slug: string;
  /** Small eyebrow label above the title. */
  kicker?: string;
  title: string;
  subtitle?: string;
  /** Short summary for cards / SEO. */
  excerpt: string;
  author: string;
  /** Verified ISO publication date, e.g. "2026-07-12". */
  date: string;
  /** Verified ISO date of a substantive editorial update. Never auto-fill at build time. */
  dateModified?: string;
  readTime: number;
  /** Cover image path (public/…); has a graceful gradient fallback if missing. */
  cover: string;
  /** Optional separate image for the listing link-card (falls back to `cover`). */
  cardCover?: string;
  coverAlt?: string;
  /** Provenance label for covers derived from archival material. */
  coverKind?: EssayImageKind;
  coverCredit?: string;
  coverSourceUrl?: string;
  /** Optional accent colour for this essay's hero glow (defaults to gold). */
  accent?: string;
  tags: string[];
  /** The poet this essay is primarily about, if any (links back to /poets/:id). */
  poetId?: string;
  /** Optional sequence metadata for multi-part biographies. */
  series?: EssaySeries;
  blocks: EssayBlock[];
  sources?: EssaySource[];
}

/**
 * Browser/listing metadata derived from a published Essay. It deliberately omits
 * the large block/source payload while preserving every identity, card, SEO and
 * series field. Build-time generation produces these summaries from the
 * canonical published catalog; authors never maintain a second metadata copy.
 */
export type EssaySummary = Omit<Essay, 'blocks' | 'sources'>;
