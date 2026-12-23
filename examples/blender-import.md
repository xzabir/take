# Putting a Take path on a Blender camera

The short way: `exportBlender(path)` writes the whole script for you —
camera creation, location and roll keys, linear interpolation, scene
frame range and rate. Save its output as `take.py` and run it in
Blender's Scripting workspace (or `blender --background --python
take.py`):

```ts
import { estimateMotion, exportBlender } from '../src/index';

const path = estimateMotion(frames, 24);
const script = exportBlender(path, { scale: 0.01 }); // Blender units per pixel
// write `script` to take.py, run it in Blender
```

`mode: 'rotate'` keys pan/tilt instead of location for deliberate
pans. The judgement calls — sign, scale, location vs. rotation, frame
rate, low-confidence frames — are in
[`docs/blender.md`](../docs/blender.md).

## From CSV instead

If your pipeline already moves CSV around, `exportCSV(path)` writes
`frame,time,x,y,dx,dy,rotation,scale,confidence`, one row per sample.
This importer keys a camera from it. Note the sign: Take's `x`/`y`
are **camera** displacement already (`+x` right, `+y` down), so there
is no picture-vs-camera flip to apply — only image-y-down to
Blender-z-up.

```python
import csv
import math

import bpy

CSV_PATH = "/path/to/take.csv"  # camera displacement, px from frame 0
SCALE = 0.01                    # Blender units per pixel; tune by eye
START_FRAME = 1                 # add handle/slate length here if needed

scene = bpy.context.scene

cam_obj = bpy.data.objects.get("TakeCamera")
if cam_obj is None:
    cam_data = bpy.data.cameras.new("TakeCamera")
    cam_obj = bpy.data.objects.new("TakeCamera", cam_data)
    scene.collection.objects.link(cam_obj)
scene.camera = cam_obj
cam_obj.rotation_mode = "XYZ"

with open(CSV_PATH, newline="") as f:
    rows = list(csv.DictReader(f))

# Warn about frames the estimator could not read. They held the
# previous position; keyed as-is the camera pauses, then jumps. Hold
# or interpolate across them instead — see docs/blender.md.
low = [i for i, r in enumerate(rows)
       if r.get("confidence") not in (None, "") and float(r["confidence"]) < 0.5]
if low:
    print(f"Take: {len(low)} low-confidence frame(s) at rows {low[:10]}"
          f"{'…' if len(low) > 10 else ''} — check before trusting the move")

for i, row in enumerate(rows):
    frame = START_FRAME + int(float(row["frame"]))
    # Camera-right stays +X; camera-down becomes -Z (Blender is Z-up).
    # A camera at rotation_euler (90°, roll, 0) looks along +Y.
    cam_obj.location = (
        float(row["x"]) * SCALE,
        0.0,
        -float(row["y"]) * SCALE,
    )
    cam_obj.rotation_euler = (math.pi / 2, float(row["rotation"]), 0.0)
    cam_obj.keyframe_insert(data_path="location", frame=frame)
    cam_obj.keyframe_insert(data_path="rotation_euler", frame=frame)

if rows:
    scene.frame_start = START_FRAME
    scene.frame_end = START_FRAME + len(rows) - 1
```

Notes from the floor:

- **Scale is a judgement call.** Take measures pixels, not metres. A
  pixel of drift on a long lens is a whisper of rotation; on a wide
  lens it is a real move. Match the Blender camera's focal length to
  the taking lens first, then set `SCALE` so the move feels like the
  shot, not so the numbers look tidy. Also mind the reference width
  the pixels were measured at — a path tracked at 1920 is 6× a path
  tracked at 320, for the identical move. The path records its width;
  write it in the filename.
- **This keys location, not pan/tilt.** A pan is really the camera
  turning in place. Sliding it sideways reads fine for small handheld
  drift and wrong for a big pan — for those use
  `exportBlender(path, { mode: 'rotate', focalLengthPx })`, or split
  the path: smoothed path on rotation, residual on location. All of
  this is spelled out in [`docs/blender.md`](../docs/blender.md).
- **Match the frame rate** before you import: set the scene to the
  frame rate the shot was captured at, or the move plays at the wrong
  speed and the handheld rhythm goes with it.
- One keyframe per frame is intentional. That density _is_ the take;
  decimating it in the graph editor is how the hand disappears.
