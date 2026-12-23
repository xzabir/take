# Putting a Take path on a Blender camera

Export a CSV from Take, then run this in Blender's Scripting workspace
(or `blender --background --python import_take.py`). It creates a camera
called `TakeCamera` — or reuses the one already in the scene — and keys
its location once per row.

```python
import csv
import bpy

CSV_PATH = "/path/to/take.csv"  # frame,x,y,dx,dy — pixels, see README
SCALE = 0.01                    # Blender units per pixel; tune by eye
FLIP = True                     # picture moves right = camera panned left

scene = bpy.context.scene

cam_obj = bpy.data.objects.get("TakeCamera")
if cam_obj is None:
    cam_data = bpy.data.cameras.new("TakeCamera")
    cam_obj = bpy.data.objects.new("TakeCamera", cam_data)
    scene.collection.objects.link(cam_obj)
scene.camera = cam_obj

with open(CSV_PATH, newline="") as f:
    rows = list(csv.DictReader(f))

sign = -1 if FLIP else 1
for row in rows:
    frame = int(row["frame"]) + 1  # Blender frames start at 1
    # Image x is right, image y is down; Blender z is up.
    cam_obj.location = (
        sign * float(row["x"]) * SCALE,
        0.0,
        -sign * float(row["y"]) * SCALE,
    )
    cam_obj.keyframe_insert(data_path="location", frame=frame)

if rows:
    scene.frame_start = 1
    scene.frame_end = int(rows[-1]["frame"]) + 1
```

Notes from the floor:

- **Scale is a judgement call.** Take measures pixels, not metres. A
  pixel of drift on a long lens is a whisper of rotation; on a wide
  lens it is a real move. Set `SCALE` so the move feels like the shot,
  not so the numbers look tidy.
- **This keys location, not rotation.** A pan is really the camera
  turning in place. Sliding it sideways reads fine for small handheld
  drift and wrong for a big pan — for those, key `rotation_euler`
  instead (z for pan, x for tilt, roughly `pixels / focal_length_in_pixels`
  radians) and keep the camera planted.
- **Match the frame rate** before you import: set the scene to the
  frame rate the shot was captured at, or the move plays at the wrong
  speed and the handheld rhythm goes with it.
- One keyframe per frame is intentional. That density *is* the take;
  decimating it in the graph editor is how the hand disappears.
