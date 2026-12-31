import type { CommentKind } from '../types/community';

export const COMMUNITY_COMMENT_MIN_LENGTH = 8;
export const COMMUNITY_COMMENT_MAX_LENGTH = 2000;
export const COMMUNITY_AUTHOR_MAX_LENGTH = 60;
export const COMMUNITY_COMMENT_COOLDOWN_MS = 20_000;
export const COMMUNITY_COMMENT_COOLDOWN_SCOPE = 'comment:global';

export const communityCommentKinds = [
  'literary',
  'history',
  'moral',
  'performance',
] as const satisfies readonly CommentKind[];

export function isCommunityCommentKind(value: unknown): value is CommentKind {
  return typeof value === 'string'
    && communityCommentKinds.some((kind) => kind === value);
}

export function communityTextLength(value: string) {
  return Array.from(value).length;
}

/** Zero-width characters and the blank Braille cell render as nothing. */
export function visibleCommunityText(value: string) {
  return value.replace(/[\p{Default_Ignorable_Code_Point}\u2800]/gu, '').trim();
}

export function truncateCommunityText(value: string, maxLength: number) {
  return Array.from(value).slice(0, Math.max(0, maxLength)).join('');
}

export function normalizeCommunityCommentText(value: string) {
  const normalized = value
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim();
  return truncateCommunityText(normalized, COMMUNITY_COMMENT_MAX_LENGTH);
}
