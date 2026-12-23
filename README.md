# Take

[![CI](https://github.com/xzabir/take/actions/workflows/ci.yml/badge.svg)](https://github.com/xzabir/take/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Camera motion capture from a finished shot. No markers, no rig, no
re-shoot — the move is already in the footage, Take writes it down.

A take has a hand in it. The operator breathes, settles, corrects a
fraction too late, finds the frame and holds it — almost. That small
imperfection is most of what separates a shot from a render, and it is
exactly what gets lost when you rebuild the move by eye with two
keyframes and an ease curve.

Take reads a shot frame by frame and records how the camera actually
moved: trajectory, roll, push-in, and the handheld tremor in between.
Put that path on a camera in Blender, Three.js, or After Effects and
the CG move inherits the hand of the original.

**Demo:** https://xzabir.github.io/take/ — drop a clip in, watch the
path draw itself against the synthetic truth, export JSON, CSV,
Blender, Three.js, or After Effects. Everything runs locally in the
page; your footage never leaves the machine.

No runtime dependencies. TypeScript, runs in Node and in the browser.
The estimator lives in [`src/core/`](src/core) — block matching and
Lucas-Kanade in the open, pooled and medianed — and everything public
is exported from [`src/index.ts`](src/index.ts).

## Quickstart

Take is not on npm yet. Clone it and import from source (or
`npm run build` and use `dist/`):

```sh
git clone https://github.com/xzabir/take.git
cd take
npm install
npm run dev     # the lab, locally
```

Feed it grayscale frames, in order. Getting frames out of a video file
is your job for now — a `<canvas>` in the browser, ffmpeg on the
command line, whatever is already in your pipeline. Take starts where
the pixels are.

```ts
import { computeStats, estimateMotion, exportBlender, smoothPath } from './src/index';

// frames: { width, height, data }[] — data is a Float32Array of
// width*height grayscale values, 0 (black) to 1 (white), row-major.
const path = estimateMotion(frames, 24);

console.log(path.samples[1]);
// { time: 0.0417, x: 2.0, y: -1.0, rotation: 0.001, scale: 1.0, confidence: 0.97 }

console.log(computeStats(path));
// { distance, meanVelocity, peakAcceleration, jitterRMS,
//   dominantFrequency, duration }

const script = exportBlender({
  ...path,
  samples: smoothPath(path.samples, 0.4, 0.8),
});
```

Downscale before you track. 320px wide is plenty for a move — the lab
analyses at 320 and reports pixels at that width. Full-res tracking is
slower and no more honest; the hand reads the same at 320. Whatever
width you track at, the path's `width`/`height` say so, because a
pixel count without its frame size is a number without units.

### Sign convention — read this once

The path is **camera displacement**, relative to frame 0, in pixels of
the frames you tracked: `+x` is the camera moved right, `+y` is the
camera moved down (image coordinates), `rotation` is roll in radians,
positive clockwise as seen by the viewer, and `scale` is the size
ratio against frame 0 (1 = unchanged, 1.1 = pushed in 10%).

Image content moves the opposite way — camera right means the picture
slid left. That negation happens once, inside the tracker.
`estimateFrameMotion`, the raw per-step unit, is the one exception: it
reports image-content displacement (`dx`/`dy`), for callers
accumulating their own path. Negate `dx`/`dy` there; its `rotation`
is already camera roll.

## How it works

Two estimators, pooled. Neither is trustworthy alone on every shot:
block matching is blunt but hard to fool, Lucas-Kanade corners are
precise to a fraction of a pixel but can all sit on the subject.

1. Each frame becomes a Gaussian pyramid. Block matching searches
   coarse-to-fine — a 24px move is a 3px move at the top level — with
   parabolic sub-pixel refinement, skipping flat blocks (sky, fog, a
   black frame) that match anywhere.
2. Shi-Tomasi corners are tracked with pyramidal Lucas-Kanade, seeded
   with the block estimate when there is one.
3. Every displacement vector both methods produce goes into one pool.
   The median decides which vectors are the background — a moving
   actor is a minority in both methods and gets outvoted twice — and
   the agreeing vectors are combined, LK weighted double when the two
   methods agree, because corners are the more precise instrument.
4. A RANSAC homography over the LK correspondences adds roll and
   push-in when the corners support it, inside sanity bounds so a
   degenerate fit cannot bend the path.
5. Steps accumulate into the path with a per-sample `confidence`:
   inlier agreement, match quality, and whether the two estimators
   agreed with each other. A frame with nothing trackable holds the
   previous position and says so with confidence 0, instead of
   quietly inventing a move.

No model, no training data, nothing to download. Which also means the
limits below are real limits, not fine print. The longer version,
with the failure modes spelled out, is in
[`docs/method.md`](docs/method.md).

## Accuracy, honestly

These numbers are from synthetic shots with known ground truth
(`generateSyntheticShot`), so the truth is not in dispute. Real
footage adds compression, motion blur, and parallax, and will do
worse. Anyone quoting you better numbers than these on real footage
is selling something.

- **Integer shifts come back exact.**
- **Sub-pixel shifts: 0.039px RMS** error per step.
- **Handheld, 40 frames at 160×90: 0.095px path RMS**, 0.021px per
  step.
- **Handheld, 60 frames at 320×240: 0.15px path RMS.**
- The known weak case is a **steady sub-pixel pan**: a slow constant
  drift carries a bias of roughly **0.05px per step**, and biases
  accumulate — that is 3px after a minute at 24fps if it never lets
  up. Handheld wander, which changes direction, does not accumulate
  the same way.

Errors do not compound much on ordinary takes because each frame is
measured against its neighbour, not against frame 0 — but they do not
cancel on principle either, and a long take can wander. Check the
`confidence` column: a frame the estimator could not read says so
instead of quietly bending the path.

## API

Everything below is exported from `src/index.ts`, with types.

### `estimateMotion(frames, fps = 24, opts?) → CameraPath`

The whole take in one call. `frames` is `Frame[]` — grayscale
`Float32Array` 0..1, same size throughout (a size change throws
`RangeError`). An options object may be passed as the second argument
instead of `fps`. Returns `{ samples, fps, width, height }`, one
sample per frame; frame 0 is the origin with confidence 1. Empty input
returns `{ samples: [], fps, width: 0, height: 0 }`.

Options (`TrackerOptions`): `fps`, `searchRadius`, `blockSize`,
`maxFeatures`, `minConfidence` (steps below it hold position),
`levels`, `windowSize`, `estimateHomography`, and
`useLucasKanade` / `useBlockMatch` to run one estimator alone.

### `estimateFrameMotion(prev, curr, opts?) → MotionEstimate`

One step, for streaming or your own accumulation loop. Returns
`{ dx, dy, rotation, scale, confidence }` where `dx`/`dy` are
**image-content** displacement (negate for camera motion), `rotation`
is camera roll change, and `scale > 1` is a push-in. Nothing
trackable returns zeros with confidence 0 rather than throwing: a
black frame mid-take is footage, not an error.

### Path maths

- `smoothPath(samples, amount = 0.5, preserveJitter = 0)` — two-band
  smoothing. `amount` 0..1 takes the slow wander out;
  `preserveJitter` 0..1 (or boolean) puts that fraction of the
  high-frequency tremor back on top. 1 keeps the hand at full strength
  while the slow move is steadied; 0 removes both. This is the
  difference between stabilising a shot and embalming it. Inputs are
  never mutated; rotation is smoothed unwrapped, scale in log space.
- `computeStats(path | samples) → PathStats` — `distance`,
  `meanVelocity`, `peakAcceleration`, `jitterRMS` (the tremor with
  the intended move removed, px), `dominantFrequency` (Hz, 0 when
  there is no measurable jitter), `duration`.
- `differentiate(samples)` — velocity/acceleration per sample.
- `interpolateSample(samples, time)` — the pose at an arbitrary time,
  shortest-arc rotation, log-space scale.
- `resamplePath(path | samples, fps)` — onto a uniform grid, final
  sample always included exactly.
- `wrapAngle(angle)` — to (−π, π].

### Exporters

Each takes a `CameraPath` and returns a string. Shared options:
`name`, `scale`, `flipX`, `flipY`, `startFrame`, `precision` — each
exporter ignores what it cannot use and documents its coordinate
conversion in its own header.

- `exportJSON(path, { pretty? })` / `parseJSON(text)` — the path as
  measured, round-trippable. JSON is the archive format.
- `exportCSV(path, { fps?, includeHeader? })` —
  `frame,time,x,y,dx,dy,rotation,scale,confidence`, one row per
  sample.
- `exportBlender(path, { mode?, focalLengthPx?, basePosition?, … })`
  — a self-contained Python script for Blender's Scripting workspace.
  `translate` keys location (`base + (x·scale, 0, −y·scale)`, scale
  default 0.01 units/px); `rotate` keys pan/tilt through a focal
  length in pixels. Roll keys in both modes. See
  [`docs/blender.md`](docs/blender.md).
- `exportThree(path, { mode?, exportName?, … })` — a TypeScript
  snippet: keyframe array plus an `applyTakeFrame` helper. No import
  of three itself.
- `exportAfterEffects(path, { compWidth?, invert?, … })` — a `.jsx`
  script keying a null's Position and Rotation. `invert: true` keys
  the image-content motion instead, for stabilising the footage layer.
- `downloadText(filename, text, mimeType?)` — hand an export to the
  browser as a file. Browser-only; throws elsewhere.
- `exporters` — all of the above as one namespace object.

### Synthetic shots and the estimators underneath

- `generateSyntheticShot({ frames, w, h, path?, seed?, fps?, noise? })`
  → `{ frames, groundTruth, width, height, fps }`, and
  `handheldPath(frames, { seed?, amplitude?, driftX?, driftY? })`.
  This is what the tests measure against; `makeSyntheticShot` is an
  alias.
- Block matching: `matchBlocks`, `estimateBlockMotion`,
  `parabolicOffset`. Lucas-Kanade: `detectFeatures`, `trackFeatures`,
  `estimateLKMotion` (its options type is exported as
  `FeatureTrackOptions`, to keep it distinct from the tracker's
  `TrackOptions`). Homography: `computeHomography`,
  `estimateHomographyRANSAC`, `homographyMotion`, `applyHomography`,
  `multiplyHomography`, `invertHomography`, `IDENTITY`,
  `seededRandom`. Pyramids: `buildPyramid`, `downsample`,
  `frameToLevel`, `toGrayscale`, `gradients`, `sampleBilinear`,
  `median`, `clamp`.

[`examples/basic.ts`](examples/basic.ts) is a typed, runnable version
of the quickstart on a synthetic shot, with the recovery error
printed. [`examples/blender-import.md`](examples/blender-import.md)
covers getting a path onto a Blender camera from CSV.

## Limits

Read this before trusting it on a real shot.

- **Texture is required.** Fog, a blank wall, an out-of-focus
  background: flat blocks and absent corners mean nothing to measure,
  and the frame comes back with confidence 0. That is the estimator
  being honest. Believe it.
- **The subject can win.** If most of the frame is one moving thing —
  a face filling the shot, a tracking shot glued to a car — the
  median follows the subject, not the camera. Sometimes that is even
  what you want. Know that it is happening.
- **Parallax is averaged, not modelled.** Near objects move more than
  far ones; the estimate lands where the texture-weighted majority
  sits. On a dolly past foreground pillars, expect the path to
  breathe as pillars enter and leave.
- **Roll and push-in need corners.** They come from the homography
  fit, which needs enough agreeing LK tracks; without them the sample
  reports rotation 0 and scale 1 rather than a guess. Large rolls and
  zooms also strain the translation estimators underneath.
- **Fast moves break it.** Beyond the search radius (32px per frame
  by default at analysis resolution) — a whip pan, a hard shake —
  matches saturate short of the truth. Track at higher resolution,
  raise `searchRadius`, or accept the gap; do not trust the number.
- **Steady sub-pixel pans bias.** Roughly 0.05px/step on a slow
  constant drift, accumulating over a long take (see Accuracy).
- **Pixels, not metres.** Turning the path into a real-world camera
  position needs focal length and depth, which Take does not know.
  Scale by eye at import; a pixel of drift means different things on a
  24mm and an 85mm.
- **Rolling shutter is not modelled.** On a fast pan the top and
  bottom of frame were exposed at different times, so there is no
  single true shift — Take reports the pooled estimate of a bent
  frame. Jello stays jello.
- **Lens behaviour is not modelled.** Focus breathing reads as scale
  change, distortion bends straight moves near the edges, and neither
  is separated from camera motion.

Within those limits — handheld, pans, tilts, locked-off shots with a
pulse — the shape of the move, which is the part your eye reads,
comes through faithfully.

## Roadmap

- **Direct video input** in the library, so the canvas plumbing stops
  being everyone's first commit. The lab already does this; the
  library should too.
- **Drift anchoring** for long takes: re-anchor against known frames
  and distribute the discrepancy, instead of letting bias wander.
- **Rolling-shutter skew**, estimated from how motion varies down the
  frame and reported alongside the path.
- **Lens breathing**, separated from camera scale instead of leaking
  into it.

## Working on Take

```sh
npm install
npm run dev        # the lab, locally
npm test           # synthetic ground truth, no footage fixtures
npm run typecheck
npm run lint
npm run build      # library into dist/
npm run build:demo # lab page into dist-demo/ (what Pages deploys)
```

The tests build synthetic shots with a known camera path and check
the estimate recovers it. If you change the estimator, the tests are
the ground truth; see [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT. See [LICENSE](LICENSE).
