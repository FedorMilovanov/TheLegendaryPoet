import type {
  CommentEntry,
  CommunityAggregate,
  CommunitySyncPhase,
  FeedbackTargetType,
  RatingEntry,
} from '../types/community';
import {
  averageScores,
  beginCommunityRemoteRead,
  confirmRatingsBeforeRead,
  distributionFromRatings,
  finishCommunityRemoteRead,
  getLocalTargetSnapshot,
  getPendingTargetOverlay,
  subscribeCommunityRemoteMutations,
  subscribeFeedback,
  type CommunityRemoteMutation,
} from './communityStore';
import {
  emptyCommunityAggregate,
  fetchTargetAggregate,
  fetchTargetCommentsPage,
  remoteEnabled,
} from './communityRemote';

export type CommunityTargetLoadMode = 'passive' | 'summary' | 'full';

type LoadPhase = 'idle' | 'loading' | 'ready' | 'error';

export interface FeedbackTargetSnapshot {
  aggregate: CommunityAggregate;
  comments: CommentEntry[];
  summaryPhase: LoadPhase;
  commentsPhase: LoadPhase;
  hasMoreComments: boolean;
  error: string | null;
}

type TargetRecord = {
  targetType: FeedbackTargetType;
  targetId: string;
  remoteAggregate: CommunityAggregate | null;
  remoteComments: CommentEntry[];
  nextCursor: { createdAt: string; id: string } | null;
  summaryPhase: LoadPhase;
  commentsPhase: LoadPhase;
  summaryPromise: Promise<void> | null;
  commentsPromise: Promise<void> | null;
  summaryRefreshVersion: number;
  summaryServedVersion: number;
  commentsResetVersion: number;
  commentsServedResetVersion: number;
  snapshot: FeedbackTargetSnapshot;
  fingerprint: string;
  listeners: Set<() => void>;
  modeCounts: Record<CommunityTargetLoadMode, number>;
};

const records = new Map<string, TargetRecord>();
let stopLocalSubscription: (() => void) | null = null;
let stopRemoteMutationSubscription: (() => void) | null = null;

function targetKey(targetType: FeedbackTargetType, targetId: string) {
  return `${targetType}:${targetId}`;
}

function ratingAverage(scores: Record<string, number>) {
  const values = Object.values(scores).filter((value) => Number.isFinite(value) && value >= 1 && value <= 5);
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
}

function aggregateLocalRatings(
  targetType: FeedbackTargetType,
  targetId: string,
  ratings: RatingEntry[],
  commentCount: number,
): CommunityAggregate {
  const summary = averageScores(ratings);
  const values = ratings.map((rating) => ratingAverage(rating.scores)).filter((value) => value > 0);
  const deviation = values.length > 1
    ? Math.sqrt(values.reduce((sum, value) => sum + (value - summary.overall) ** 2, 0) / values.length)
    : null;

  return {
    targetType,
    targetId,
    ratingCount: ratings.length,
    commentCount,
    overall: summary.overall,
    dimensions: summary.dimensions,
    distribution: distributionFromRatings(ratings),
    deviation,
  };
}

function cloneAggregate(value: CommunityAggregate): CommunityAggregate {
  return {
    ...value,
    dimensions: { ...value.dimensions },
    distribution: { ...value.distribution },
  };
}

/** Adds one vote to a clone of the aggregate, or replaces the reader's previous one. */
function applyRating(aggregate: CommunityAggregate, scores: Record<string, number>, previousScores?: Record<string, number>) {
  const previousCount = aggregate.ratingCount;
  const replaced = previousScores && previousCount > 0 ? previousScores : undefined;
  const nextCount = replaced ? previousCount : previousCount + 1;
  const nextOverall = ratingAverage(scores);
  const previousOverall = replaced ? ratingAverage(replaced) : 0;
  const mean = (current: number, removed: number, added: number) => (
    Math.max(0, Math.min(5, (current * previousCount - removed + added) / nextCount))
  );
  const move = (overall: number, by: number) => {
    if (overall <= 0) return;
    const bucket = Math.max(1, Math.min(5, Math.round(overall)));
    aggregate.distribution[bucket] = Math.max(0, (aggregate.distribution[bucket] ?? 0) + by);
  };

  aggregate.overall = mean(aggregate.overall, previousOverall, nextOverall);
  for (const [key, value] of Object.entries(scores)) {
    aggregate.dimensions[key] = mean(aggregate.dimensions[key] ?? 0, replaced?.[key] ?? 0, value);
  }
  move(previousOverall, -1);
  move(nextOverall, 1);
  aggregate.ratingCount = nextCount;
  aggregate.deviation = null;
}

/** `published` holds comments the server already counts, so they are not added again. */
function applyPendingAggregate(base: CommunityAggregate, published?: readonly CommentEntry[]): CommunityAggregate {
  const overlay = getPendingTargetOverlay(base.targetType, base.targetId);
  const aggregate = cloneAggregate(base);
  for (const pending of overlay.ratings) applyRating(aggregate, pending.entry.scores, pending.previousScores);
  aggregate.commentCount += overlay.comments.filter((comment) => !published?.some((item) => item.id === comment.id)).length;
  return aggregate;
}

/**
 * Moves a confirmed write into the last server aggregate, so the counter neither
 * drops while the refresh is running nor loses the write when it fails.
 */
export function confirmCommunityMutation(base: CommunityAggregate, { accepted }: CommunityRemoteMutation) {
  const aggregate = cloneAggregate(base);
  if (accepted?.scores) applyRating(aggregate, accepted.scores, accepted.previousScores);
  if (accepted?.comment) aggregate.commentCount += 1;
  return aggregate;
}

function newestFirst(byId: Map<string, CommentEntry>) {
  return [...byId.values()].sort(
    (left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt) || right.id.localeCompare(left.id),
  );
}

function mergeComments(record: TargetRecord) {
  const local = getLocalTargetSnapshot(record.targetType, record.targetId).comments;
  const overlay = getPendingTargetOverlay(record.targetType, record.targetId);
  const byId = new Map<string, CommentEntry>();
  for (const comment of record.remoteComments) byId.set(comment.id, comment);
  for (const comment of local) {
    const existing = byId.get(comment.id);
    if (existing) byId.set(comment.id, { ...existing, helpful: Math.max(comment.helpful, existing.helpful) });
    else if (!remoteEnabled) byId.set(comment.id, comment);
    // Written before the shared base was connected, it was promised to stay here.
    else byId.set(comment.id, { ...comment, delivery: overlay.comments.some((item) => item.id === comment.id) ? 'queued' : 'device' });
  }

  const localIds = new Set(local.map((comment) => comment.id));
  for (const commentId of new Set(overlay.helpfulCommentIds)) {
    if (localIds.has(commentId)) continue;
    const existing = byId.get(commentId);
    if (existing) byId.set(commentId, { ...existing, helpful: existing.helpful + 1 });
  }

  return newestFirst(byId);
}

function createRecord(targetType: FeedbackTargetType, targetId: string): TargetRecord {
  const local = getLocalTargetSnapshot(targetType, targetId);
  const base = remoteEnabled
    ? emptyCommunityAggregate(targetType, targetId)
    : aggregateLocalRatings(targetType, targetId, local.ratings, local.comments.length);
  const snapshot: FeedbackTargetSnapshot = {
    aggregate: base,
    comments: local.comments,
    summaryPhase: remoteEnabled ? 'idle' : 'ready',
    commentsPhase: remoteEnabled ? 'idle' : 'ready',
    hasMoreComments: false,
    error: null,
  };

  return {
    targetType,
    targetId,
    remoteAggregate: null,
    remoteComments: [],
    nextCursor: null,
    summaryPhase: snapshot.summaryPhase,
    commentsPhase: snapshot.commentsPhase,
    summaryPromise: null,
    commentsPromise: null,
    summaryRefreshVersion: 0,
    summaryServedVersion: 0,
    commentsResetVersion: 0,
    commentsServedResetVersion: 0,
    snapshot,
    fingerprint: '',
    listeners: new Set(),
    modeCounts: { passive: 0, summary: 0, full: 0 },
  };
}

function ensureRecord(targetType: FeedbackTargetType, targetId: string) {
  const key = targetKey(targetType, targetId);
  const existing = records.get(key);
  if (existing) return existing;
  const record = createRecord(targetType, targetId);
  records.set(key, record);
  refreshRecord(record, false);
  return record;
}

function fingerprint(snapshot: FeedbackTargetSnapshot) {
  return JSON.stringify(snapshot);
}

function refreshRecord(record: TargetRecord, notify = true) {
  const local = getLocalTargetSnapshot(record.targetType, record.targetId);
  const base = record.remoteAggregate
    ?? (remoteEnabled
      ? emptyCommunityAggregate(record.targetType, record.targetId)
      : aggregateLocalRatings(record.targetType, record.targetId, local.ratings, local.comments.length));
  const aggregate = remoteEnabled ? applyPendingAggregate(base, record.remoteComments) : base;
  const comments = mergeComments(record);
  const next: FeedbackTargetSnapshot = {
    aggregate,
    comments,
    summaryPhase: record.summaryPhase,
    commentsPhase: record.commentsPhase,
    hasMoreComments: Boolean(record.nextCursor),
    error: record.summaryPhase === 'error' || record.commentsPhase === 'error'
      ? 'Общая база временно недоступна. Ранее загруженные и локальные данные сохранены.'
      : null,
  };
  const nextFingerprint = fingerprint(next);
  if (record.fingerprint === nextFingerprint) return;
  record.snapshot = next;
  record.fingerprint = nextFingerprint;
  if (notify) for (const listener of record.listeners) listener();
}

function refreshSubscribedRecords() {
  for (const record of records.values()) {
    if (record.listeners.size) refreshRecord(record);
  }
}

// The outbox flush proves nothing when it is empty; only reads confirm recovery.
function handleReconnect() {
  for (const { targetType, targetId, modeCounts } of records.values()) {
    void retryFeedbackTarget(targetType, targetId, modeCounts.full ? 'full' : modeCounts.summary ? 'summary' : 'passive');
  }
}

function ensureSharedSubscriptions() {
  window.addEventListener('online', handleReconnect);
  if (!stopLocalSubscription) stopLocalSubscription = subscribeFeedback(refreshSubscribedRecords);
  if (!stopRemoteMutationSubscription) {
    stopRemoteMutationSubscription = subscribeCommunityRemoteMutations(handleRemoteMutation);
  }
}

function releaseSharedSubscriptionsIfIdle() {
  if ([...records.values()].some((record) => record.listeners.size > 0)) return;
  stopLocalSubscription?.();
  stopLocalSubscription = null;
  stopRemoteMutationSubscription?.();
  stopRemoteMutationSubscription = null;
  window.removeEventListener('online', handleReconnect);
  records.clear();
}

async function loadSummary(record: TargetRecord, force = false) {
  if (!remoteEnabled) return;
  if (force) record.summaryRefreshVersion += 1;
  if (record.summaryPromise) return record.summaryPromise;
  if (!force && record.summaryPhase === 'ready') return;

  record.summaryPromise = (async () => {
    do {
      const requestedVersion = record.summaryRefreshVersion;
      record.summaryPhase = 'loading';
      refreshRecord(record);
      beginCommunityRemoteRead('Загружаем сводку сообщества…');
      await confirmRatingsBeforeRead(record.targetType, [record.targetId]);
      const aggregate = await fetchTargetAggregate(record.targetType, record.targetId);
      if (!aggregate) {
        record.summaryPhase = 'error';
        finishCommunityRemoteRead(false);
      } else {
        record.remoteAggregate = aggregate;
        record.summaryPhase = 'ready';
        finishCommunityRemoteRead(true);
      }
      record.summaryServedVersion = requestedVersion;
      refreshRecord(record);
    } while (record.summaryServedVersion < record.summaryRefreshVersion);
  })().finally(() => {
    record.summaryPromise = null;
    refreshRecord(record);
  });
  return record.summaryPromise;
}

async function loadComments(record: TargetRecord, reset = false) {
  if (!remoteEnabled) return;
  if (reset) record.commentsResetVersion += 1;
  if (record.commentsPromise) return record.commentsPromise;
  if (!reset && record.commentsPhase === 'ready' && !record.nextCursor) return;

  record.commentsPromise = (async () => {
    let firstIteration = true;
    do {
      const requestedResetVersion = record.commentsResetVersion;
      const shouldReset = requestedResetVersion > record.commentsServedResetVersion;
      if (!firstIteration && !shouldReset) break;
      firstIteration = false;

      record.commentsPhase = 'loading';
      refreshRecord(record);
      beginCommunityRemoteRead('Загружаем комментарии…');
      const cursor = shouldReset ? null : record.nextCursor;
      // A reset replaces the list, so an expanded feed must come back expanded.
      const limit = shouldReset && record.remoteComments.length > 10 ? 50 : undefined;
      const page = await fetchTargetCommentsPage(record.targetType, record.targetId, cursor, limit);
      if (!page) {
        record.commentsPhase = 'error';
        finishCommunityRemoteRead(false);
      } else {
        const byId = new Map((shouldReset ? [] : record.remoteComments).map((comment) => [comment.id, comment]));
        for (const comment of page.comments) byId.set(comment.id, comment);
        record.remoteComments = newestFirst(byId);
        record.nextCursor = page.nextCursor;
        record.commentsPhase = 'ready';
        finishCommunityRemoteRead(true);
      }
      if (shouldReset) record.commentsServedResetVersion = requestedResetVersion;
      refreshRecord(record);
    } while (record.commentsServedResetVersion < record.commentsResetVersion);
  })().finally(() => {
    record.commentsPromise = null;
    refreshRecord(record);
  });
  return record.commentsPromise;
}

function ensureModeLoaded(record: TargetRecord, mode: CommunityTargetLoadMode) {
  if (mode === 'passive') return;
  void loadSummary(record);
  if (mode === 'full') void loadComments(record, record.commentsPhase === 'idle');
}

function handleRemoteMutation(mutation: CommunityRemoteMutation) {
  const record = records.get(targetKey(mutation.targetType, mutation.targetId));
  if (!record || !record.listeners.size) return;
  const { comment, helpfulCommentId } = mutation.accepted ?? {};
  const known = Boolean(comment && record.remoteComments.some((item) => item.id === comment.id));
  if (record.remoteAggregate && !known) record.remoteAggregate = confirmCommunityMutation(record.remoteAggregate, mutation);
  if (comment && !known) record.remoteComments = [comment, ...record.remoteComments];
  if (helpfulCommentId) {
    record.remoteComments = record.remoteComments.map((item) => (
      item.id === helpfulCommentId ? { ...item, helpful: item.helpful + 1 } : item
    ));
  }
  if (record.modeCounts.summary + record.modeCounts.full > 0) void loadSummary(record, true);
  if (mutation.kind !== 'rating' && record.modeCounts.full > 0) void loadComments(record, true);
}

export function getFeedbackTargetSnapshot(targetType: FeedbackTargetType, targetId: string) {
  return ensureRecord(targetType, targetId).snapshot;
}

export function subscribeFeedbackTarget(
  targetType: FeedbackTargetType,
  targetId: string,
  listener: () => void,
  mode: CommunityTargetLoadMode = 'full',
) {
  const record = ensureRecord(targetType, targetId);
  record.listeners.add(listener);
  record.modeCounts[mode] += 1;
  ensureSharedSubscriptions();
  ensureModeLoaded(record, mode);

  return () => {
    record.listeners.delete(listener);
    record.modeCounts[mode] = Math.max(0, record.modeCounts[mode] - 1);
    if (record.listeners.size === 0) records.delete(targetKey(targetType, targetId));
    releaseSharedSubscriptionsIfIdle();
  };
}

export function loadMoreFeedbackTargetComments(targetType: FeedbackTargetType, targetId: string) {
  const record = ensureRecord(targetType, targetId);
  return loadComments(record, false);
}

export function retryFeedbackTarget(targetType: FeedbackTargetType, targetId: string, mode: CommunityTargetLoadMode) {
  const record = ensureRecord(targetType, targetId);
  const work: Promise<void>[] = [];
  if (mode !== 'passive') work.push(loadSummary(record, true) ?? Promise.resolve());
  if (mode === 'full') work.push(loadComments(record, true) ?? Promise.resolve());
  return Promise.all(work).then(() => undefined);
}

/** Used by the aggregate-only leaderboard store. */
export function overlayPendingCommunityAggregate(base: CommunityAggregate) {
  return applyPendingAggregate(base);
}

export function localCommunityAggregate(targetType: FeedbackTargetType, targetId: string) {
  const local = getLocalTargetSnapshot(targetType, targetId);
  return aggregateLocalRatings(targetType, targetId, local.ratings, local.comments.length);
}

export function targetPhaseToSyncPhase(snapshot: FeedbackTargetSnapshot): CommunitySyncPhase {
  if (!remoteEnabled) return 'local';
  if (snapshot.summaryPhase === 'loading' || snapshot.commentsPhase === 'loading') return 'syncing';
  if (snapshot.summaryPhase === 'error' || snapshot.commentsPhase === 'error') return 'offline';
  if (snapshot.summaryPhase === 'idle') return 'idle';
  return 'online';
}
