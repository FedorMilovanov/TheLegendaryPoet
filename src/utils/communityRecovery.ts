import { safeRead } from './browserStorage';
import { COMMUNITY_STORE_KEY, remoteEnabled } from './communityConfig';

function hasQueuedWork() {
  try {
    const stored = JSON.parse(safeRead(COMMUNITY_STORE_KEY) ?? 'null') as { outbox?: unknown[] } | null;
    return Boolean(stored?.outbox?.length);
  } catch {
    return false;
  }
}

/**
 * Ratings and comments left in the queue by a closed browser are delivered from
 * whichever page the reader opens next. The store loads only when there is work.
 */
export function resumeQueuedCommunityWork() {
  if (!remoteEnabled || !hasQueuedWork()) return;
  // The queue stays in storage, so a failed chunk only postpones the delivery.
  import('./communityStore').then((store) => store.resumeCommunityDelivery()).catch(() => undefined);
}
