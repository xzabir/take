// How long does tracking actually take?
//
// One synthetic handheld take, 30 frames at 160x90 — half the lab's
// 320-wide analysis size, so the bench stays quick — tracked three ways: the pooled default, block
// matching alone, and Lucas-Kanade alone. Frames are generated once,
// outside the timed section; generation is not part of the claim.
//
// Run with: npx vitest bench

import { bench, describe } from 'vitest';

import { estimateMotion } from '../src/core/tracker';
import { generateSyntheticShot, handheldPath } from '../src/core/synth';

const shot = generateSyntheticShot({
  frames: 30,
  w: 160,
  h: 90,
  seed: 3,
  path: handheldPath(30, { seed: 7 }),
});

// A single run takes the better part of two seconds, so a handful of
// iterations is a measurement, not a rounding error. The default
// bench budget would spend longer warming up than reporting.
const options = { iterations: 2, warmupIterations: 1, time: 100 };

describe('estimateMotion, 30 frames at 160x90', () => {
  bench(
    'pooled (block matching + Lucas-Kanade)',
    () => {
      estimateMotion(shot.frames);
    },
    options,
  );

  bench(
    'block matching only',
    () => {
      estimateMotion(shot.frames, { useLucasKanade: false });
    },
    options,
  );

  bench(
    'Lucas-Kanade only',
    () => {
      estimateMotion(shot.frames, { useBlockMatch: false });
    },
    options,
  );
});
