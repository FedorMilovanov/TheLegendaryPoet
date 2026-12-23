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

console.log('Audio source lifecycle: 0 error(s), deferred close reset cannot clear a newer source guard.');
