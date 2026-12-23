/**
 * A deferred teardown from a closed media source must never release the
 * transition guards of a newer source claimed before its timer fired.
 */
export function shouldApplyDeferredSourceReset(currentVersion: number, deferredVersion: number) {
  return Number.isSafeInteger(currentVersion)
    && Number.isSafeInteger(deferredVersion)
    && currentVersion === deferredVersion;
}
