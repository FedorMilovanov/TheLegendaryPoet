// Regression for the closePlayer -> immediate loadTrack source-epoch race.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { shouldApplyDeferredSourceReset } from '../src/components/music/audioSourceTransition';

assert.equal(shouldApplyDeferredSourceReset(7, 7), true, 'same source generation must allow deferred guard release');
assert.equal(shouldApplyDeferredSourceReset(8, 7), false, 'a newer source must not inherit the closed source reset');
assert.equal(shouldApplyDeferredSourceReset(6, 7), false, 'inconsistent clock must fail closed');
assert.equal(shouldApplyDeferredSourceReset(Number.NaN, 7), false, 'non-integer versions must fail closed');
assert.equal(shouldApplyDeferredSourceReset(7, 7.5), false, 'fractional versions must fail closed');

const provider = readFileSync('src/components/music/AudioPlayerProvider.tsx', 'utf8').replace(/\r\n?/g, '\n');
const closePlayer = provider.slice(provider.indexOf('const closePlayer = useCallback('), provider.indexOf('const openImmersive = useCallback('));
assert.ok(closePlayer.includes('const closeVersion = sourceVersionRef.current + 1;'), 'closePlayer must capture the source epoch it is tearing down');
assert.ok(
  /window\.setTimeout\(\(\) => \{\s*if \(!shouldApplyDeferredSourceReset\(sourceVersionRef\.current, closeVersion\)\) return;/.test(closePlayer),
  'deferred transition guard release must be gated on the captured source epoch',
);
const setTrackSource = provider.slice(provider.indexOf('const setTrackSource = useCallback('), provider.indexOf('const loadTrack = useCallback('));
assert.ok(setTrackSource.includes('sourceVersionRef.current += 1;'), 'a new source must advance the epoch and invalidate older deferred resets');

// Native media events carry no source id; verify handlers against the element's
// authoritative state so stale events from an aborted source cannot leak into
// a newer source's status or saved position.
const onErrorBlock = provider.slice(provider.indexOf('const onError = () => {'), provider.indexOf('const onPlay = () => {'));
assert.ok(onErrorBlock.includes('|| !audio.error) return;'), 'error handler must require a published MediaError on the element');
const onPauseBlock = provider.slice(provider.indexOf('const onPause = () => {'), provider.indexOf('const onEnd = () => {'));
assert.ok(onPauseBlock.includes('if (!audio.paused) return;'), 'pause handler must require the element to be actually paused');

// Silent network stall watchdog: a hung media request never publishes a
// MediaError, so the frozen unpaused element must convert into the existing
// recoverable network-failure state instead of spinning in buffering forever.
assert.ok(provider.includes('const AUDIO_STALL_TIMEOUT_MS = 20_000;'), 'stall watchdog must use the conservative 20s timeout');
const armStallWatch = provider.slice(provider.indexOf('const armStallWatch = useCallback('), provider.indexOf('const applyPendingSeek = useCallback('));
assert.ok(
  /armed\.sourceVersion !== sourceVersionRef\.current\) return;/.test(armStallWatch),
  'stall watchdog must verify the armed source epoch before firing',
);
assert.ok(armStallWatch.includes('if (!currentTrackRef.current || audio.error || audio.paused) return;'), 'stall watchdog must not fire on ended sources, published media errors or paused elements');
assert.ok(armStallWatch.includes('if (audio.readyState >= 3) return;'), 'stall watchdog must not fire while the element still holds media data');
assert.ok(
  armStallWatch.includes("setFailure({ reason: 'network', message: 'Соединение прервалось во время загрузки аудио.' })"),
  'stall watchdog must reuse the existing network-failure presentation',
);
assert.ok(/setStatus\('error'\);\s*setPlaying\(false\);/.test(armStallWatch), 'stall watchdog must land on the recoverable error status');
assert.ok(provider.includes('const onWaiting = () => {\n      if (audio.paused) return;\n      setStatus(\'buffering\');\n      armStallWatch();'), 'stalled playback must re-arm the watchdog');
assert.ok(provider.includes('clearStallWatch();\n      setFailure(null);'), 'recovered playback (canplay) must disarm the watchdog');
assert.ok(provider.includes('if (watch && Math.abs(audio.currentTime - watch.time) >= AUDIO_STALL_FROZEN_EPSILON) clearStallWatch();'), 'playback progress must disarm the watchdog');
assert.ok(provider.slice(provider.indexOf('const requestPlayback = useCallback('), provider.indexOf('const setTrackSource = useCallback(')).includes('armStallWatch();'), 'the initial loading state must also be covered by the watchdog');
assert.ok(provider.includes('document.removeEventListener(\'visibilitychange\', onVisibilityChange);\n      clearStallWatch();'), 'unmount cleanup must disarm the watchdog');

console.log('Audio source lifecycle: 0 error(s), deferred close reset cannot clear a newer source guard.');
