# Changelog

Notable changes to Take. Versions follow semver loosely — while this
is 0.x, the API may still move; when it does, it will be written down
here rather than discovered by whoever imports the CSV next.

## Unreleased

- Nothing on the slate yet.

## 0.2.0

The estimator grows up: a typed package, two estimators pooled, roll
and push-in, and exporters for the tools the path actually lands in.
This is a breaking API change from 0.1.0 — the old single-file module
(`src/take.js`, `pathStats`, `pathToCSV`) is gone.

### Added

- `estimateMotion(frames, fps, opts)` returns a `CameraPath`
  (`{ samples, fps, width, height }`); samples are camera displacement
  relative to frame 0 — `+x` right, `+y` down, roll in radians
  clockwise, scale against frame 0, confidence per sample. Frames are
  grayscale `Float32Array` 0..1. `estimateFrameMotion` is the raw
  per-step unit and reports image-content displacement.
- Block matching and pyramidal Lucas-Kanade pooled into one median
  vote, with a RANSAC homography over the LK tracks for roll and
  push-in when the corners support it. Either estimator can run alone
  (`useLucasKanade` / `useBlockMatch`).
- Path maths: two-band `smoothPath` (amount + preserveJitter),
  `computeStats` (distance, jitter RMS, dominant tremor frequency),
  `differentiate`, `interpolateSample`, `resamplePath`.
- Exporters: `exportJSON`/`parseJSON`, `exportCSV`
  (`frame,time,x,y,dx,dy,rotation,scale,confidence`),
  `exportBlender` (translate and rotate modes), `exportThree`,
  `exportAfterEffects`, `downloadText`, and an `exporters` namespace.
- `generateSyntheticShot` / `handheldPath`: synthetic shots with known
  ground truth, which is what the tests and the accuracy numbers in
  the README are measured against — integer shifts exact, sub-pixel
  0.039px RMS, handheld path RMS 0.095px at 160×90.
- The lab: synthetic take with truth overlay and recovery error,
  upload your own clip (sampled and tracked locally), smoothing
  slider that keeps a floor of jitter, stats readout, and all five
  export formats. Deployed to GitHub Pages from `dist-demo/`.
- Docs: method notes (`docs/method.md`) and a Blender guide
  (`docs/blender.md`); `examples/basic.ts` is a typed quickstart with
  a ground-truth error check.
- CI on Node 22: `npm ci`, typecheck, lint, tests, library and demo
  builds.

### Known limits

Texture is required, the subject can win the vote, parallax is
averaged rather than modelled, roll/scale need corners, moves beyond
the search radius saturate, and a steady sub-pixel pan biases roughly
0.05px per step. Rolling shutter and lens behaviour are not
modelled. Paths are in pixels at the tracked width, not metres. See
the README's Limits section and `docs/method.md`.

## 0.1.0

First cut. The estimator and the demo.

### Added

- `estimateMotion` — block-matching translation estimate between
  frame pairs, or a whole take from an array of
  `{ width, height, data }` frames. Median block displacement, so a
  moving subject is outvoted by the background; flat blocks skipped;
  quarter-pixel refinement over inliers; per-frame `confidence`.
  Grayscale, RGB, RGBA, and ImageData-like buffers accepted.
- `smoothPath` — triangular moving average over a path, input not
  mutated. For estimation jitter, not for fixing handheld.
- `pathStats` — duration, drift, shake amplitude, peak shake, range,
  bounds, path length, mean/peak speed, and a 0–100 smoothness score
  scaled by reference width.
- `pathToCSV` — `t,x,y,dx,dy,confidence` for timed/confidence
  points, `frame,x,y,dx,dy` for plain frame-keyed paths.
- Browser demo (`index.html`): drop a clip, track it locally at
  320px wide, see the path and stats, export CSV. Footage never
  leaves the machine.
- Blender import example: keys a camera from the CSV, one keyframe
  per frame.
- Tests on synthetic frames with known shifts (`node --test`) — no
  footage fixtures.

### Known limits

Translation only — no rotation, scale, or parallax. Moves beyond
±16px/frame at analysis resolution saturate short of the truth.
Rolling shutter and lens behaviour (breathing, distortion) are not
modelled. Paths are in pixels at a reference width, not metres.
See the README's Limits section and `docs/method.md` before trusting
a path on a real shot.
