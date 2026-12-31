// Regression for the closePlayer -> immediate loadTrack source-epoch race.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { AUDIO_STALL_TIMEOUT_MS, classifyBufferWait, shouldApplyDeferredSourceReset } from '../src/components/music/audioSourceTransition';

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

// Exercise state transitions directly, including stale, paused and recovered playback.
assert.equal(AUDIO_STALL_TIMEOUT_MS, 20_000);
const starving = { paused: false, ended: false, error: null, readyState: 2, currentTime: 50 };
assert.equal(classifyBufferWait(starving, 50), 'timeout');
assert.equal(classifyBufferWait(starving, 49.98), 'timeout');
assert.equal(classifyBufferWait(starving, 48), 'progress');
assert.equal(classifyBufferWait(starving, 60), 'progress');
for (const state of [
  { paused: true }, { ended: true }, { readyState: 3 }, { readyState: 4 },
  { currentTime: Number.NaN }, { error: { code: 3 } as MediaError },
]) assert.equal(classifyBufferWait({ ...starving, ...state }, 50), 'cancel');
const arm = provider.slice(provider.indexOf('const armStallWatch ='), provider.indexOf('const onWaiting ='));
assert.ok(arm.includes('if (armVersion !== sourceVersionRef.current) return;'));
assert.ok(arm.includes("if (outcome === 'progress') return armStallWatch();"));
assert.match(arm, /audio\.pause\(\);\s*publishRecoverableFailure\(failureFromMediaError\(\{ code: 2 \}\)\);/);
assert.ok(closePlayer.includes('clearStallWatch();'));
assert.ok(setTrackSource.includes('clearStallWatch();'));
assert.ok(onPauseBlock.includes('clearStallWatch();'));
assert.ok(provider.includes('if (!audio.ended || !currentTrackRef.current) return;'));
assert.ok(provider.includes("document.removeEventListener('visibilitychange', onVisibilityChange);\n      clearStallWatch();"));
console.log('Audio source lifecycle passed, including rapid replacement, late media events, progress and silent stalls.');
