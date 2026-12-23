# Take

Motion capture for cinematography.

A take has a hand in it. The operator breathes, settles, corrects a
fraction too late, finds the frame and holds it — almost. That small
imperfection is most of what separates a shot from a render, and it is
exactly what gets lost when you rebuild the move by eye with two
keyframes and an ease curve.

Take reads a shot and writes down how the camera actually moved:
trajectory, velocity, the little accelerations and recoveries. Then you
put that path on a camera in Blender, Three.js, or your motion-graphics
tool of choice, and the CG move inherits the hand of the original.

```js
import { estimateMotion, smoothPath, pathToCSV, pathStats } from './src/take.js';

const path = estimateMotion(frames, { blockSize: 16, searchRadius: 12 });
const csv = pathToCSV(path);
console.log(pathStats(path));
```

No dependencies. Plain JavaScript, runs in Node and in the browser.

## What it measures

Feed it grayscale frames, in order:

```js
const frame = { width: 320, height: 180, data: Uint8Array /* width * height, 0–255 */ };
```

Getting frames out of a video file is your job for now — a `<canvas>`
in the browser, ffmpeg on the command line, whatever is already in your
pipeline. Take starts where the pixels are.

It returns one entry per frame:

```js
[
  { frame: 0, x: 0,   y: 0,   dx: 0, dy: 0 },
  { frame: 1, x: 2,   y: -1,  dx: 2, dy: -1 },
  { frame: 2, x: 4.5, y: -1,  dx: 2.5, dy: 0 },
  // …
]
```

- `dx`, `dy` — how far the picture moved since the previous frame, in
  pixels. Positive `dx` means the image content shifted right, which
  means the camera panned left. If you are driving a virtual camera,
  you usually want the opposite sign; flip it at import (the Blender
  example shows where).
- `x`, `y` — the running total: where the frame has drifted to,
  relative to frame 0. This is the trajectory.

## How it works, honestly

Block matching. The same unglamorous trick video codecs have used for
decades, because it works and because you can read every line of it.

1. Split a frame into blocks (`blockSize`, 16×16 by default).
2. For each block, search the neighbourhood (`searchRadius` pixels in
   every direction) of the next frame for the position that matches
   best — lowest sum of absolute differences.
3. Take the median displacement across all blocks. The median is the
   important part: an actor crossing frame, a passing car, a waving
   branch — those blocks disagree with the rest and get outvoted. What
   survives is the movement the whole frame agreed on, which is the
   camera.
4. Accumulate frame-to-frame displacements into a path.

That is all of it. There is no model, no training data, nothing to
download. Which also means the limits below are real limits, not
fine print.

## Output formats

### CSV

`pathToCSV(path)` gives you the lowest-common-denominator format every
tool on earth can read:

```csv
frame,x,y,dx,dy
0,0,0,0,0
1,2,-1,2,-1
2,4.5,-1,2.5,0
```

See [`examples/blender-import.md`](examples/blender-import.md) for
putting this on a Blender camera. In Three.js it is a few lines: parse
the rows, set `camera.position.x = -row.x * scale` per frame, done.

### JSON

The path is already plain objects, so JSON is `JSON.stringify(path)`.
Keep it if you want full precision or plan to process the path further;
use CSV when handing the move to another department.

## Smoothing, and when not to

`smoothPath(path, { window: 5 })` runs a moving average over `x`/`y`
and recomputes `dx`/`dy` from the result. The input path is not
modified.

Use it to take estimation jitter out of a locked-off or dolly shot.
Do not use it to "fix" handheld. The tremor is the performance. If you
smooth a handheld take into a slider move, you have thrown away the
thing you came for. `pathStats(path)` — frame count, total distance
travelled, mean and peak per-frame speed, and the bounding box of the
trajectory — is a quick way to check what kind of move you actually
captured before deciding.

## v0.1 limits

Read this before trusting it on a real shot.

- **Translation only.** Pan and tilt, as 2D pixel shift. No rotation,
  no scale, no dolly-in, no parallax. A push-in will read as mushy
  near-zero motion, because that is what it looks like to a translator.
- **Fast moves break it.** If the frame moves further than
  `searchRadius` between frames — a whip pan, a hard shake — blocks
  match the wrong thing or nothing. Raise the radius and pay for it in
  speed, or accept the gap.
- **Texture is required.** Fog, a blank wall, an out-of-focus
  background: blocks with nothing in them match anywhere, and the
  median can only outvote so many.
- **The subject can win.** If most of the frame is one moving thing —
  a face filling the shot, a tracking shot glued to a car — the median
  follows the subject, not the camera. Sometimes that is even what you
  want. Know that it is happening.
- **Pixels, not metres.** The path is in image space. Turning it into
  a real-world camera position needs focal length and depth, which
  Take does not know. Scale by eye at import; a pixel of drift means
  different things on a 24mm and an 85mm.
- **Rolling shutter is invisible to it.** Jello stays jello.

Within those limits — handheld, pans, tilts, locked-off shots with a
pulse — it is accurate to about a pixel, and the shape of the move,
which is the part your eye reads, comes through faithfully.

## Roadmap

- **Rotation and scale.** Fit an affine transform to the block
  displacement field instead of a single median shift, so roll and
  push-ins register as themselves.
- **Feature tracking.** Corners tracked frame to frame for shots where
  block matching starves — low texture, bigger moves, sub-pixel
  refinement on the matches that matter.
- **Lens behaviour.** Focus breathing shows up as a slow scale change
  locked to focus pulls; estimating it separately from camera scale
  would let you reproduce — or remove — the breath.
- **Confidence per frame**, so a bad estimate is flagged in the export
  instead of quietly bending the path.
- **Direct video input** in the browser, so the canvas plumbing stops
  being everyone's first commit.

## Tests

```sh
node --test
```

The tests build synthetic frames with a known shift and check the
estimate recovers it — no footage required, no fixtures to download.

## License

MIT. See [LICENSE](LICENSE).
