// basic.ts — the quickstart, typed, with synthetic frames so it runs
// anywhere with no footage handy.
//
//   npx tsx examples/basic.ts
//
// In a real pipeline you would decode a clip instead: <canvas> in the
// browser, ffmpeg on the command line, then hand Take grayscale frames
// (Float32Array, 0..1, row-major). Take starts where the pixels are.
// Track at ~320px wide or less; full-res tracking is slower and no
// more honest, and the path is reported in the pixels you tracked at.

import {
  computeStats,
  estimateMotion,
  exportCSV,
  generateSyntheticShot,
  handheldPath,
  smoothPath,
} from '../src/index';

// A synthetic "shot" with known ground truth: a slow drift with a
// handheld tremor on top — the shape of most real takes, minus the
// compression artefacts. Ground truth is camera displacement, the same
// terms estimateMotion returns, so the two compare directly.
const shot = generateSyntheticShot({
  frames: 40,
  w: 160,
  h: 90,
  fps: 24,
  seed: 7,
  path: handheldPath(40, { seed: 7 }),
});

// The whole take in one call. For streaming, the per-step form is
// estimateFrameMotion(prev, curr), which reports image-content
// displacement — negate dx/dy to accumulate a camera path.
const path = estimateMotion(shot.frames, shot.fps);

console.log('first steps (camera displacement from frame 0, pixels):');
for (const sample of path.samples.slice(0, 4)) {
  console.log(
    `  t=${sample.time.toFixed(3)}s  x=${sample.x.toFixed(2)} y=${sample.y.toFixed(2)}` +
      `  roll=${sample.rotation.toFixed(4)}rad scale=${sample.scale.toFixed(3)}` +
      `  confidence=${sample.confidence.toFixed(2)}`,
  );
}

// Check the estimate against ground truth. On synthetic frames this
// should be a fraction of a pixel; real footage will do worse — see
// the accuracy notes in the README before quoting numbers at anyone.
let sumSquares = 0;
path.samples.forEach((sample, i) => {
  const truth = shot.groundTruth.samples[i] as (typeof shot.groundTruth.samples)[number];
  sumSquares += (sample.x - truth.x) ** 2 + (sample.y - truth.y) ** 2;
});
console.log(
  `path error vs ground truth: ${Math.sqrt(sumSquares / path.samples.length).toFixed(3)}px RMS ` +
    `over ${path.samples.length} frames at ${path.width}x${path.height}`,
);

const stats = computeStats(path);
console.log(
  `distance ${stats.distance.toFixed(1)}px over ${stats.duration.toFixed(2)}s, ` +
    `jitter ${stats.jitterRMS.toFixed(2)}px RMS` +
    (stats.dominantFrequency > 0 ? ` at ${stats.dominantFrequency.toFixed(1)}Hz dominant` : ''),
);

// Smoothing is two-band: amount takes the slow wander out,
// preserveJitter puts a fraction of the tremor back. On handheld the
// tremor is the performance, so keep most of it — or don't smooth.
const smoothed = smoothPath(path.samples, 0.5, 0.8);
console.log(
  `smoothed frame 10 x: ${(smoothed[10] as (typeof smoothed)[number]).x.toFixed(2)} ` +
    `(raw ${(path.samples[10] as (typeof path.samples)[number]).x.toFixed(2)})`,
);

// CSV for Blender / Three.js / the next department:
// frame,time,x,y,dx,dy,rotation,scale,confidence
console.log('\nCSV (first rows):');
console.log(exportCSV(path).split('\n').slice(0, 5).join('\n'));
