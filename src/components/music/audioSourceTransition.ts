/**
 * A deferred teardown from a closed media source must never release the
 * transition guards of a newer source claimed before its timer fired.
 */
export function shouldApplyDeferredSourceReset(currentVersion: number, deferredVersion: number) {
  return Number.isSafeInteger(currentVersion)
    && Number.isSafeInteger(deferredVersion)
    && currentVersion === deferredVersion;
}

export const AUDIO_STALL_TIMEOUT_MS = 20_000;

type PlaybackSnapshot = Pick<HTMLMediaElement, 'paused' | 'readyState' | 'currentTime' | 'ended' | 'error'>;

// HAVE_FUTURE_DATA (3) means the browser can advance without more bytes.
export function classifyBufferWait(media: PlaybackSnapshot, start: number) {
  if (media.paused || media.ended || media.error || media.readyState >= 3) return 'cancel';
  if (!Number.isFinite(media.currentTime) || !Number.isFinite(start)) return 'cancel';
  return Math.abs(media.currentTime - start) >= 0.1 ? 'progress' : 'timeout';
}
