// Blender export: a self-contained Python script for Blender's
// Scripting workspace (or `blender --background --python take.py`).
// It creates — or reuses — a camera and keys location and
// rotation_euler once per sample, at real Blender frame numbers.
//
// Coordinate conversion (also written into the generated script):
//   Take's x/y are camera displacement in pixels from the first
//   frame, +x right, +y down (image coordinates; see core/types).
//   Blender is Z-up and a camera at rotation_euler (90deg, 0, 0)
//   looks along +Y with +X to its right, so in "translate" mode:
//       location = base + (x * scale, 0, -y * scale)
//   Camera-right stays +X; camera-down becomes -Z because Blender's
//   up is +Z. scale is Blender units per pixel (default 0.01).
//   In "rotate" mode the camera stays at the base position and the
//   pixels become pan/tilt instead, via a focal length in pixels:
//       rotation_euler = (90deg - atan2(y, focal), roll, -atan2(x, focal))
//   Panning right yaws the forward axis from +Y toward +X, which is
//   a negative rotation about Z; tilting down pitches it below the
//   horizon, a rotation_euler.x under 90deg. A pan is really a
//   rotation, so big pans read better this way; small handheld drift
//   reads fine either way. Roll (radians, clockwise as seen by the
//   viewer) keys on the Y component in both modes: a positive turn
//   about the forward axis tips the camera's up vector to its right.
//   flipX/flipY negate x/y before any of this — the escape hatch if
//   the path you hold is image-content motion rather than camera
//   motion.
//
// Frame numbers: the first sample lands on startFrame (default 1,
// because Blender frames start at 1), later samples at
// startFrame + round((time - firstTime) * fps).

import type { CameraPath, ExportOptions } from '../core/types';

export interface BlenderExportOptions extends ExportOptions {
  /** Frames per second. Defaults to the path's fps, then 24. */
  fps?: number;
  /** "translate" keys the move as location; "rotate" as pan/tilt.
   *  Default "translate". */
  mode?: 'translate' | 'rotate';
  /** Focal length in pixels, for "rotate" mode. Defaults to roughly a
   *  45-degree horizontal field of view at the path's width, or 1000
   *  when the width is unknown. */
  focalLengthPx?: number;
  /** Where the camera sits before the move is applied.
   *  Default [0, 0, 0]. */
  basePosition?: readonly [number, number, number];
  /** Clear any animation already on a reused camera before keying.
   *  Default true, so re-importing a take replaces the old one. */
  clearExistingAnimation?: boolean;
  /** Set the scene frame range to the take. Default true. */
  setSceneFrameRange?: boolean;
  /** Set the scene frame rate to the take's fps. Default true. */
  setSceneFps?: boolean;
}

export function exportBlender(path: CameraPath, options: BlenderExportOptions = {}): string {
  const { samples, fps, width } = normalize(path, options);
  const scale = options.scale ?? 0.01;
  const precision = options.precision ?? 6;
  const startFrame = Math.round(options.startFrame ?? 1);
  const cameraName = options.name ?? 'TakeCamera';
  const mode = options.mode ?? 'translate';
  const focal = options.focalLengthPx ?? (width !== null ? width * 1.207 : 1000);
  const base = options.basePosition ?? [0, 0, 0];

  if (!Number.isFinite(scale) || scale === 0) {
    throw new RangeError(`exportBlender: scale must be a non-zero number, got ${scale}`);
  }
  if (!Number.isFinite(focal) || focal <= 0) {
    throw new RangeError(`exportBlender: focalLengthPx must be positive, got ${focal}`);
  }
  if (cameraName.trim() === '') {
    throw new RangeError('exportBlender: name must not be empty');
  }

  const frameRows = samples
    .map(
      (s) =>
        `    (${startFrame + s.frame}, ${num(s.x, precision)}, ` +
        `${num(s.y, precision)}, ${num(s.rotation, precision)}),`,
    )
    .join('\n');

  return `# Camera path from Take, keyed onto a Blender camera.
#
# Take's x/y are camera displacement in pixels from the first frame,
# +x right, +y down (image coordinates). Blender is Z-up and a camera
# at rotation_euler (90deg, 0, 0) looks along +Y, +X to its right:
#   translate mode: location = BASE + (x * SCALE, 0, -y * SCALE)
#     (camera-right stays +X; camera-down becomes -Z. SCALE is
#     Blender units per pixel -- tune by eye, a pixel of drift means
#     different things on a 24mm and an 85mm lens)
#   rotate mode:    camera stays at BASE, pixels become pan/tilt,
#     rotation_euler = (90deg - atan2(y, FOCAL_PX), roll,
#                       -atan2(x, FOCAL_PX))
# Roll is radians, clockwise as seen by the viewer.
# One keyframe per frame is intentional -- that density is the take.
# Keys are linear; Bezier handles would smooth the hand out of it.

import math

import bpy

CAMERA_NAME = ${pyString(cameraName)}
MODE = ${pyString(mode)}  # "translate" or "rotate"
SCALE = ${num(scale, precision)}  # Blender units per pixel
FOCAL_PX = ${num(focal, precision)}  # focal length in pixels, rotate mode only
BASE = (${num(base[0], precision)}, ${num(base[1], precision)}, ${num(base[2], precision)})
FPS = ${num(fps, precision)}
CLEAR_EXISTING = ${options.clearExistingAnimation === false ? 'False' : 'True'}
SET_FRAME_RANGE = ${options.setSceneFrameRange === false ? 'False' : 'True'}
SET_FPS = ${options.setSceneFps === false ? 'False' : 'True'}

# (blender_frame, x_px, y_px, roll_rad)
FRAMES = [
${frameRows}
]


def main():
    scene = bpy.context.scene

    cam = bpy.data.objects.get(CAMERA_NAME)
    if cam is None or cam.type != "CAMERA":
        cam_data = bpy.data.cameras.new(CAMERA_NAME)
        cam = bpy.data.objects.new(CAMERA_NAME, cam_data)
        scene.collection.objects.link(cam)
    scene.camera = cam
    cam.rotation_mode = "XYZ"

    if CLEAR_EXISTING and cam.animation_data is not None:
        cam.animation_data_clear()

    for frame, x_px, y_px, roll in FRAMES:
        if MODE == "rotate":
            cam.location = BASE
            cam.rotation_euler = (
                math.pi / 2 - math.atan2(y_px, FOCAL_PX),
                roll,
                -math.atan2(x_px, FOCAL_PX),
            )
        else:
            cam.location = (
                BASE[0] + x_px * SCALE,
                BASE[1],
                BASE[2] - y_px * SCALE,
            )
            cam.rotation_euler = (math.pi / 2, roll, 0.0)
        cam.keyframe_insert(data_path="location", frame=frame)
        cam.keyframe_insert(data_path="rotation_euler", frame=frame)

    # Linear interpolation, so the keys play back as measured.
    # Best effort: the fcurve API moved around across Blender versions.
    try:
        action = cam.animation_data.action
        fcurves = getattr(action, "fcurves", None)
        if fcurves is None:  # layered actions, Blender 4.4+
            fcurves = []
            for layer in action.layers:
                for strip in layer.strips:
                    channelbag = getattr(strip, "channelbag", None)
                    if channelbag is not None:
                        fcurves.extend(channelbag.fcurves)
        for fcurve in fcurves:
            for point in fcurve.keyframe_points:
                point.interpolation = "LINEAR"
    except Exception:
        pass

    if FRAMES and SET_FRAME_RANGE:
        scene.frame_start = FRAMES[0][0]
        scene.frame_end = FRAMES[-1][0]
    if SET_FPS:
        # 23.976 and friends: integer fps over a base.
        scene.render.fps = max(1, round(FPS))
        scene.render.fps_base = scene.render.fps / FPS

    print("Take: keyed %d frames onto %s" % (len(FRAMES), cam.name))


main()
`;
}

interface Sample {
  frame: number;
  x: number;
  y: number;
  rotation: number;
}

function normalize(
  path: CameraPath,
  options: BlenderExportOptions,
): { samples: Sample[]; fps: number; width: number | null } {
  const root: unknown = path;
  const raw = samplesOf(root);
  if (raw === null) {
    throw new TypeError(
      'exportBlender: expected a camera path (an object with a samples ' +
        'array, or a bare array of samples)',
    );
  }
  const fps = positive(options.fps) ?? positive(field(root, 'fps')) ?? 24;
  const width = positive(field(root, 'width'));
  const signX = options.flipX === true ? -1 : 1;
  const signY = options.flipY === true ? -1 : 1;

  const samples: Sample[] = [];
  let firstTime: number | null = null;
  raw.forEach((entry, index) => {
    if (!isRecord(entry)) {
      throw new TypeError(`exportBlender: sample ${index} is not an object`);
    }
    const x = finite(entry.x);
    const y = finite(entry.y);
    if (x === null || y === null) {
      throw new TypeError(
        `exportBlender: sample ${index} needs finite numeric x and y, ` +
          `got x=${String(entry.x)}, y=${String(entry.y)}`,
      );
    }
    const explicitFrame = finite(entry.frame);
    const time = finite(entry.time) ?? finite(entry.t) ?? (explicitFrame ?? index) / fps;
    if (firstTime === null) firstTime = time;
    samples.push({
      frame: explicitFrame ?? Math.round((time - firstTime) * fps),
      x: signX * x,
      y: signY * y,
      rotation: finite(entry.rotation) ?? finite(entry.roll) ?? 0,
    });
  });
  return { samples, fps, width };
}

function samplesOf(value: unknown): unknown[] | null {
  if (Array.isArray(value)) return value;
  if (!isRecord(value)) return null;
  for (const key of ['samples', 'frames', 'keyframes', 'points'] as const) {
    if (Array.isArray(value[key])) return value[key];
  }
  return null;
}

function field(value: unknown, key: string): unknown {
  return isRecord(value) ? value[key] : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function positive(value: unknown): number | null {
  const n = finite(value);
  return n !== null && n > 0 ? n : null;
}

function num(value: number, precision: number): string {
  const factor = 10 ** precision;
  const rounded = Math.round(value * factor) / factor;
  return String(rounded === 0 ? 0 : rounded);
}

// JSON string syntax is close enough to Python's for names and modes,
// and it escapes quotes and control characters correctly for both.
function pyString(value: string): string {
  return JSON.stringify(value);
}
