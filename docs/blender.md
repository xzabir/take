# Take paths in Blender

The short way in is `exportBlender(path)` — it writes a self-contained
Python script that creates or reuses a camera and keys it once per
sample. The CSV route is in
[`examples/blender-import.md`](../examples/blender-import.md). This
page is the judgement around both: what the numbers mean once they
land in a scene, and the four decisions you actually have to make.

## What you are importing

One sample per frame: where the camera had moved to, in pixels of the
tracked frames, relative to frame 0 — `x` right, `y` down, plus roll
in radians clockwise and a confidence. That is a 2D image-space
trajectory. It is not a camera position, it has no depth, and it does
not know your focal length. Everything below is about turning it into
a camera move that _feels_ like the shot, which is a different and
more useful goal than turning it into true coordinates.

The CSV shape is `frame,time,x,y,dx,dy,rotation,scale,confidence`.
The Blender script embeds `(frame, x, y, roll)` rows directly. Both
carry camera displacement already — see Decision 1 before flipping
anything out of habit.

## Decision 1: sign

Take reports **camera** displacement. A camera panning right gives
`x` increasing; the picture sliding left is the tracker's internal
business, negated once before you ever see it. Do not flip it again.

Blender is Z-up, and a camera at `rotation_euler (90°, 0, 0)` looks
along +Y with +X to its right, so the exporter's translate mode keys:

```
location = base + (x * scale, 0, -y * scale)
rotation_euler = (90°, roll, 0)
```

Camera-right stays +X; camera-down becomes −Z because Blender's up is
+Z. That vertical flip is down-vs-up, not picture-vs-camera. If you
adapt the script, change one flip at a time and test with a move you
can recognise — a deliberate tilt down should tilt the CG camera
down. `flipX`/`flipY` exporter options exist as an escape hatch for
paths measured some other way; a path from `estimateMotion` does not
need them.

## Decision 2: location or rotation

A pan is the camera turning in place. `mode: 'translate'` (the
default) keys `location`, sliding the camera sideways. For small
handheld drift this reads fine, arguably better than rotation: the
parallax against near CG geometry sells the hand. For a large pan it
reads wrong — the camera travels metres sideways and the perspective
shears.

`mode: 'rotate'` keeps the camera at `basePosition` and keys
pan/tilt through a focal length in pixels:

```
rotation_euler = (90° - atan2(y, focal), roll, -atan2(x, focal))
```

`focalLengthPx` defaults to roughly a 45° horizontal field of view at
the path's width. If you know the taking lens, pass the real number:
`focal_length_in_pixels = (image_width_px / 2) / tan(fov / 2)`.

Rule of thumb:

- **Handheld, locked-off-with-a-pulse, small corrections:** translate.
  Scale so the drift is a few centimetres.
- **Deliberate pans and tilts:** rotate, camera planted.
- **Both in one shot** (handheld pan, which is most real shots):
  split the path. `smoothPath(samples, 1, 0)` is the deliberate move —
  put it on rotation. The residual (path minus smoothed, or
  `smoothPath` with `preserveJitter` doing the split for you) goes on
  location at small scale. The deliberate move turns, the hand drifts.

## Decision 3: scale

`scale` is Blender units per pixel, default 0.01. There is no correct
value, because a pixel is not a length. What sets it:

- **Focal length.** The same 10px drift is a whisper of rotation on
  an 85mm and a real move on a 24mm. If you know the taking lens,
  match the Blender camera's focal length to it first, then scale
  until the move feels like the plate. Matching focal length matters
  more than matching scale.
- **Reference width.** Pixels are measured at whatever width the path
  was tracked at — the path records it as `width`, and the lab tracks
  at 320. A path tracked at 320 and one tracked at 1920 differ by 6×
  for the same move. Write the reference width in the filename or a
  comment. Future you, re-importing in six months, will not remember.
- **Subject distance.** Location-keyed drift parallaxes against
  whatever is in the scene. Scale against the hero geometry, not the
  background.

Start at 0.01, play it against the plate, adjust by eye. Two
iterations is normal. If you are on your fifth, the problem is
probably location-vs-rotation, not scale.

## Decision 4: frame rate and offset

- The exporter sets the scene frame rate to the path's fps by default
  (`setSceneFps`), including fractional rates like 23.976 via
  `fps_base`. Play the path at a different rate and the handheld
  rhythm — the thing you came for — plays at the wrong tempo.
  Slow-motion plates: import at capture rate, then retime the whole
  scene, camera included.
- Blender frames start at 1, and so does the export (`startFrame`
  defaults to 1). If the plate has handles or a slate, set
  `startFrame` to the handle length plus one and say so in the
  filename.
- One keyframe per frame is intentional, keyed linear. Do not
  decimate in the graph editor to "clean it up" — that density is the
  take. If the curve looks noisy at full zoom but plays right, it is
  right.
- Re-importing replaces the camera's existing animation by default
  (`clearExistingAnimation`), so a re-track does not stack keys on
  the old take.

## Low-confidence frames

Check the `confidence` column before importing (the lab shows mean
confidence and flags held frames). A sample at confidence 0 held the
previous position because nothing was trackable — a black frame, a
flash, a whip through a blank wall. Keyed as-is, the camera pauses
for a frame and jumps. Better: hold across the gap, or interpolate
`x`/`y` linearly between the last good sample before and the first
good sample after (`interpolateSample` does the pose maths). Short
gaps (1–3 frames) interpolate invisibly. A long low-confidence
stretch means that section of the shot was not measured; keying it
anyway invents a move, and invented moves are what this tool exists
to avoid.

Also watch for the opposite trap: a fast pan beyond the search
radius saturates short of the truth while still reporting decent
confidence (see [`method.md`](method.md)). If the plate whips and the
path politely strolls, believe the plate.

## A sane default workflow

1. Track in the lab (or the library at 320 wide). Export the Blender
   script, or CSV if your pipeline wants numbers first.
2. Glance at confidence; note any held or low frames.
3. In Blender: match focal length and frame rate to the plate first.
4. Run the script (Scripting workspace, or
   `blender --background --python take.py`).
5. Adjust `scale` by eye. If a big pan shears, switch that move to
   `mode: 'rotate'` or split smoothed/residual as above.
6. Save the export next to the `.blend`, with reference width and
   frame rate in the filename. The path is an asset; treat it like
   one.
