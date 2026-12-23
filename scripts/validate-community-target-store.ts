export {};

process.env.VITE_COMMUNITY_API_URL = 'https://community.test.invalid';
process.env.VITE_TURNSTILE_SITE_KEY = 'test-turnstile-site-key';

class MemoryStorage implements Storage {
  private readonly values = new Map<string, string>();
  get length() { return this.values.size; }
  clear() { this.values.clear(); }
  getItem(key: string) { return this.values.get(key) ?? null; }
  key(index: number) { return [...this.values.keys()][index] ?? null; }
  removeItem(key: string) { this.values.delete(key); }
  setItem(key: string, value: string) { this.values.set(key, String(value)); }
}

const storage = new MemoryStorage();
const listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
const testWindow = {
  localStorage: storage,
  location: { hostname: '127.0.0.1' },
  addEventListener(type: string, listener: EventListenerOrEventListenerObject) {
    const bucket = listeners.get(type) ?? new Set<EventListenerOrEventListenerObject>();
    bucket.add(listener);
    listeners.set(type, bucket);
  },
  removeEventListener(type: string, listener: EventListenerOrEventListenerObject) {
    listeners.get(type)?.delete(listener);
  },
  dispatchEvent(event: Event) {
    for (const listener of listeners.get(event.type) ?? []) {
      if (typeof listener === 'function') listener.call(testWindow, event);
      else listener.handleEvent(event);
    }
    return true;
  },
};
Object.defineProperty(globalThis, 'window', { configurable: true, value: testWindow });
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: true } });

const targetId = 'sergei-yesenin-1921-1925';
const voterId = '11111111-1111-4111-8111-111111111111';
const equalTimestamp = '2026-08-05T10:00:00.000Z';
const baseCommentRows = Array.from({ length: 12 }, (_, index) => ({
  id: `comment-${String(99 - index).padStart(8, '0')}`,
  targetType: 'article' as const,
  targetId,
  author: `Читатель ${index + 1}`,
  text: `Содержательное адресное наблюдение номер ${index + 1}.`,
  kind: index % 2 ? 'history' as const : 'literary' as const,
  helpful: index,
  createdAt: index < 3 ? equalTimestamp : new Date(Date.parse(equalTimestamp) - index * 1000).toISOString(),
}));
let serverCommentRows = [...baseCommentRows];
let serverRatingCount = 9;
let requestUrls: string[] = [];
let summaryAvailable = true;
let commentsAvailable = true;
let batchHold: Promise<void> | null = null;
let leaderVotes = 12;
let summaryHold: Promise<void> | null = null;
let commentsHold: Promise<void> | null = null;

function deferredResponse(kind: 'summary' | 'comments') {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  if (kind === 'summary') summaryHold = gate;
  else commentsHold = gate;
  return release;
}

globalThis.fetch = async (input, init) => {
  const url = new URL(String(input));
  requestUrls.push(url.toString());

  if (url.pathname === '/v1/summary') {
    if (!summaryAvailable) return new Response(null, { status: 503 });
    const snapshot = {
      targetType: 'article',
      targetId,
      ratingCount: serverRatingCount,
      commentCount: serverCommentRows.length,
      overall: 4.4,
      dimensions: { clarity: 4.5, depth: 4.3, fairness: 4.4 },
      distribution: { 4: 5, 5: 4 },
      deviation: 0.35,
    };
    const hold = summaryHold;
    if (hold) {
      summaryHold = null;
      await hold;
    }
    return Response.json(snapshot);
  }

  if (url.pathname === '/v1/summary/batch') {
    if (!summaryAvailable) return new Response(null, { status: 503 });
    const body = JSON.parse(String(init?.body ?? '{}')) as { targetIds?: string[] };
    const votesAtRequest = leaderVotes;
    const hold = batchHold;
    if (hold) {
      batchHold = null;
      await hold;
    }
    return Response.json({
      aggregates: (body.targetIds ?? []).map((id, index) => ({
        targetType: 'poet',
        targetId: id,
        ratingCount: index === 0 ? votesAtRequest : 8,
        commentCount: index === 0 ? 3 : 2,
        overall: index === 0 ? 4.5 : 4.2,
        dimensions: { language: index === 0 ? 4.7 : 4.3 },
        distribution: index === 0 ? { 4: 4, 5: 8 } : { 4: 6, 5: 2 },
        deviation: index === 0 ? 0.3 : 0.4,
      })),
    });
  }

  if (url.pathname === '/v1/comments') {
    if (!commentsAvailable) return new Response(null, { status: 503 });
    const rowsAtRequest = [...serverCommentRows];
    const hold = commentsHold;
    if (hold) {
      commentsHold = null;
      await hold;
    }
    const hasCursor = url.searchParams.has('cursorCreatedAt');
    const slice = hasCursor ? rowsAtRequest.slice(10) : rowsAtRequest.slice(0, 10);
    const last = slice.at(-1);
    return Response.json({
      comments: slice,
      nextCursor: hasCursor || !last ? null : { createdAt: last.createdAt, id: last.id },
    });
  }

  return new Response(null, { status: 404 });
};

const store = await import('../src/utils/communityStore');
const targets = await import('../src/utils/communityTargetStore');
const leaderboard = await import('../src/utils/communityLeaderboardStore');
const failures: string[] = [];
const expect = (condition: unknown, message: string) => { if (!condition) failures.push(message); };
const settle = async () => {
  for (let index = 0; index < 8; index += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

const passiveStart = requestUrls.length;
const stopPassive = targets.subscribeFeedbackTarget('article', targetId, () => undefined, 'passive');
await settle();
expect(requestUrls.length === passiveStart, 'passive target subscription must perform zero remote reads');
stopPassive();

const summaryStart = requestUrls.length;
let summaryNotifications = 0;
const stopSummary = targets.subscribeFeedbackTarget('article', targetId, () => { summaryNotifications += 1; }, 'summary');
await settle();
const summaryRequests = requestUrls.slice(summaryStart);
expect(summaryRequests.length === 1, 'summary mode must issue exactly one target aggregate request');
expect(summaryRequests[0]?.includes('/v1/summary?'), 'summary mode must use the Worker aggregate endpoint');
expect(summaryRequests[0]?.includes('targetType=article') && summaryRequests[0]?.includes(`targetId=${targetId}`), 'summary request must be target scoped');
expect(!summaryRequests.some((url) => url.includes('/v1/comments')), 'summary mode must not download comments');
const summarySnapshot = targets.getFeedbackTargetSnapshot('article', targetId);
expect(summarySnapshot.aggregate.ratingCount === 9 && summarySnapshot.aggregate.commentCount === 12, 'summary mode must expose aggregate counts');
expect(summarySnapshot.comments.length === 0, 'summary mode must not hydrate comments');
expect(summaryNotifications > 0, 'summary completion must notify subscribers');
stopSummary();

const fullStart = requestUrls.length;
let fullNotifications = 0;
const stopFull = targets.subscribeFeedbackTarget('article', targetId, () => { fullNotifications += 1; }, 'full');
await settle();
const fullRequests = requestUrls.slice(fullStart);
expect(fullRequests.some((url) => url.includes('/v1/summary?')), 'full mode must request the target aggregate');
const firstCommentRequest = fullRequests.find((url) => url.includes('/v1/comments?'));
expect(Boolean(firstCommentRequest), 'full mode must request one bounded comments page');
expect(firstCommentRequest?.includes('limit=10') === true, 'first comments request must use the bounded public page size');
expect(firstCommentRequest?.includes('targetType=article') === true && firstCommentRequest?.includes(`targetId=${targetId}`) === true, 'comments request must be target scoped');
const firstPage = targets.getFeedbackTargetSnapshot('article', targetId);
expect(firstPage.comments.length === 10, 'first comments page must expose exactly the bounded page size');
expect(firstPage.hasMoreComments, 'Worker cursor must produce a next page');
expect(new Set(firstPage.comments.map((comment) => comment.id)).size === firstPage.comments.length, 'first comments page must not contain duplicate ids');

await targets.loadMoreFeedbackTargetComments('article', targetId);
await settle();
const secondPage = targets.getFeedbackTargetSnapshot('article', targetId);
const cursorRequest = requestUrls.filter((url) => url.includes('/v1/comments?')).at(-1) ?? '';
expect(cursorRequest.includes('cursorCreatedAt=') && cursorRequest.includes('cursorId='), 'subsequent comments request must include the stable timestamp/id cursor');
expect(secondPage.comments.length === 12, 'second comments page must append the remaining rows');
expect(!secondPage.hasMoreComments, 'final page must clear the cursor');
expect(new Set(secondPage.comments.map((comment) => comment.id)).size === 12, 'cursor merge must not create duplicates');
expect(fullNotifications > 0, 'full mode must notify as summary/comments arrive');

summaryAvailable = false;
commentsAvailable = false;
await targets.retryFeedbackTarget('article', targetId, 'full');
await settle();
const failedRefresh = targets.getFeedbackTargetSnapshot('article', targetId);
expect(failedRefresh.summaryPhase === 'error' && failedRefresh.commentsPhase === 'error', 'failed refresh must expose explicit error phases');
expect(failedRefresh.aggregate.ratingCount === 9 && failedRefresh.aggregate.commentCount === 12, 'failed summary refresh must preserve the last known aggregate instead of manufacturing zero');
expect(failedRefresh.comments.length === 12, 'failed comments refresh must preserve the already loaded corpus instead of clearing it before the request succeeds');
expect(failedRefresh.error?.includes('Ранее загруженные') === true, 'read-state error copy must state that prior loaded data remains visible');
summaryAvailable = true;
commentsAvailable = true;
await targets.retryFeedbackTarget('article', targetId, 'full');
await settle();
expect(targets.getFeedbackTargetSnapshot('article', targetId).summaryPhase === 'ready', 'successful retry must restore summary readiness');
expect(targets.getFeedbackTargetSnapshot('article', targetId).comments.length === 10, 'successful reset refresh may replace the cached comment page only after success');

// Reproduce the mutation-ACK race: a first forced read captures stale server data
// and remains in flight while a second force arrives. The second force must not
// be swallowed by the first promise; exactly one follow-up authoritative read
// must run after the stale request settles.
const releaseSummary = deferredResponse('summary');
const releaseComments = deferredResponse('comments');
const raceStart = requestUrls.length;
const staleRefresh = targets.retryFeedbackTarget('article', targetId, 'full');
await new Promise((resolve) => setTimeout(resolve, 0));
serverRatingCount = 10;
serverCommentRows = [{
  id: 'comment-00000100',
  targetType: 'article',
  targetId,
  author: 'Новый читатель',
  text: 'Новый серверный комментарий после подтверждённой записи.',
  kind: 'literary',
  helpful: 0,
  createdAt: new Date(Date.parse(equalTimestamp) + 1000).toISOString(),
}, ...baseCommentRows];
const authoritativeRefresh = targets.retryFeedbackTarget('article', targetId, 'full');
releaseSummary();
releaseComments();
await Promise.all([staleRefresh, authoritativeRefresh]);
await settle();
const raceRequests = requestUrls.slice(raceStart);
expect(raceRequests.filter((url) => url.includes('/v1/summary?')).length === 2, 'overlapping forced summary refreshes must collapse to stale read plus exactly one authoritative follow-up');
expect(raceRequests.filter((url) => url.includes('/v1/comments?')).length === 2, 'overlapping forced comment resets must collapse to stale read plus exactly one authoritative follow-up');
const authoritativeSnapshot = targets.getFeedbackTargetSnapshot('article', targetId);
expect(authoritativeSnapshot.aggregate.ratingCount === 10 && authoritativeSnapshot.aggregate.commentCount === 13, 'authoritative summary follow-up must replace the stale in-flight aggregate');
expect(authoritativeSnapshot.comments.some((comment) => comment.id === 'comment-00000100'), 'authoritative comments follow-up must expose the post-ACK server comment');

const unrelatedBefore = targets.getFeedbackTargetSnapshot('poet', 'anna-akhmatova');
let unrelatedNotifications = 0;
const stopUnrelated = targets.subscribeFeedbackTarget('poet', 'anna-akhmatova', () => { unrelatedNotifications += 1; }, 'passive');
expect(store.commitRatingFeedback({
  id: 'rating-77777777-7777-4777-8777-777777777777',
  targetType: 'article',
  targetId,
  scores: { clarity: 5, depth: 5, fairness: 5 },
  createdAt: new Date().toISOString(),
}, `rating:article:${targetId}`, voterId), 'target optimistic rating must persist');
await settle();
expect(targets.getFeedbackTargetSnapshot('poet', 'anna-akhmatova') === unrelatedBefore, 'unrelated target snapshot identity must remain stable');
expect(unrelatedNotifications === 0, 'unrelated target subscribers must not rerender');

const leaderboardStart = requestUrls.length;
let leaderboardNotifications = 0;
const leaderboardIds = ['alexander-pushkin', 'sergei-yesenin'];
const stopLeaderboard = leaderboard.subscribeCommunityLeaderboard(leaderboardIds, () => { leaderboardNotifications += 1; });
await settle();
const leaderboardRequests = requestUrls.slice(leaderboardStart);
expect(leaderboardRequests.length === 1, 'leaderboard must issue one aggregate batch request');
expect(leaderboardRequests[0]?.includes('/v1/summary/batch'), 'leaderboard must use the bounded Worker batch endpoint');
expect(!leaderboardRequests.some((url) => url.includes('/v1/comments')), 'leaderboard must never download comment bodies');
const leaderboardSnapshot = leaderboard.getCommunityLeaderboardSnapshot(leaderboardIds);
expect(leaderboardSnapshot.phase === 'ready' && leaderboardSnapshot.aggregates[0]?.ratingCount === 12, 'leaderboard must expose aggregate rows');
expect(leaderboardNotifications > 0, 'leaderboard completion must notify subscribers');

// Same mutation-ACK race as above, for the leaderboard: a forced read arriving
// while an older read is in flight must be followed by one authoritative read.
let releaseBatch: () => void = () => undefined;
batchHold = new Promise<void>((resolve) => { releaseBatch = resolve; });
const leaderboardRaceStart = requestUrls.length;
const staleLeaderboard = leaderboard.retryCommunityLeaderboard(leaderboardIds);
await settle();
leaderVotes = 13;
const freshLeaderboard = Promise.all([
  leaderboard.retryCommunityLeaderboard(leaderboardIds),
  leaderboard.retryCommunityLeaderboard(leaderboardIds),
]);
releaseBatch();
await Promise.all([staleLeaderboard, freshLeaderboard]);
await settle();
expect(requestUrls.length - leaderboardRaceStart === 2, 'overlapping forced leaderboard reads must collapse to the stale read plus exactly one follow-up');
const racedLeaderboard = leaderboard.getCommunityLeaderboardSnapshot(leaderboardIds);
expect(racedLeaderboard.phase === 'ready' && racedLeaderboard.aggregates[0]?.ratingCount === 13, 'leaderboard must not keep pre-ACK aggregates after a forced refresh');

// A follow-up queued by a page that has since unmounted must not hit the network.
batchHold = new Promise<void>((resolve) => { releaseBatch = resolve; });
const abandonedStart = requestUrls.length;
const abandoned = leaderboard.retryCommunityLeaderboard(leaderboardIds);
const abandonedFollowUp = leaderboard.retryCommunityLeaderboard(leaderboardIds);
stopLeaderboard();
releaseBatch();
await Promise.all([abandoned, abandonedFollowUp]);
await settle();
expect(requestUrls.length - abandonedStart === 1, 'an unmounted leaderboard must not run its queued follow-up read');

summaryAvailable = false;
requestUrls = [];
const missingIds = ['anna-akhmatova', 'marina-tsvetaeva'];
const stopMissing = leaderboard.subscribeCommunityLeaderboard(missingIds, () => undefined);
await settle();
expect(requestUrls.length === 1 && requestUrls[0]?.includes('/v1/summary/batch'), 'missing aggregate service must still issue only one bounded request');
expect(!requestUrls.some((url) => url.includes('/v1/comments')), 'leaderboard must fail closed instead of downloading comments');
expect(leaderboard.getCommunityLeaderboardSnapshot(missingIds).phase === 'error', 'missing aggregate service must surface a retryable leaderboard error');
stopMissing();
summaryAvailable = true;

stopUnrelated();
stopFull();

for (const failure of failures) console.error(`ERROR community-target-store: ${failure}`);
console.log(`Community target validation: ${failures.length} error(s), explicit read phases, prior-data preservation, forced-refresh race reconciliation and bounded target-scoped Worker requests.`);
if (failures.length) process.exit(1);
