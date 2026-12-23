// Three.js export: a TypeScript snippet with the keyframes as a plain
// array, plus a small helper that puts a camera on the path at any
// (fractional) frame. No import of three itself — the helper takes
// anything shaped like a camera, so the snippet drops into a project
// without caring which version of three it runs.
//
// Coordinate conversion (also written into the generated snippet):
//   Take's x/y are camera displacement in pixels from the first
//   frame, +x right, +y down (image coordinates; see core/types).
//   Three.js is Y-up and a camera looks down its -Z, +X to its
//   right, so in "translate" mode:
//       camera.position = base + (x * scale, -y * scale, 0)
//   Camera-right stays +X; camera-down becomes -Y. scale is scene
//   units per pixel (default 0.01).
//   In "rotate" mode the camera stays at the base position and the
//   pixels become pan/tilt via a focal length in pixels:
//       camera.rotation = (-atan2(y, focal), -atan2(x, focal), -roll)
//   Panning right is a negative rotation.y (positive turns the
//   forward axis left), tilting down a negative rotation.x, and roll
//   — radians clockwise as seen by the viewer — negates because a
//   positive rotation.z is counter-clockwise on screen. In translate
//   mode rotation is (0, 0, -roll).
//   flipX/flipY negate x/y before any of this — the escape hatch if
//   the path you hold is image-content motion rather than camera
//   motion.
//
// Frame numbers are 0-based from the first sample, plus startFrame;
// time is seconds from the first sample.

import type { CameraPath, ExportOptions } from '../core/types';

export interface ThreeExportOptions extends ExportOptions {
  /** Frames per second. Defaults to the path's fps, then 24. */
  fps?: number;
  /** "translate" keys the move as position; "rotate" as pan/tilt.
   *  Default "translate". */
  mode?: 'translate' | 'rotate';
  /** Focal length in pixels, for "rotate" mode. Defaults to roughly a
   *  45-degree horizontal field of view at the path's width, or 1000
   *  when the width is unknown. */
  focalLengthPx?: number;
  /** Where the camera sits before the move is applied.
   *  Default [0, 0, 0]. */
  basePosition?: readonly [number, number, number];
  /** Name for the exported keyframe array. Default "takeKeyframes". */
  exportName?: string;
}

export function exportThree(path: CameraPath, options: ThreeExportOptions = {}): string {
  const { samples, fps, width } = normalize(path, options);
  const scale = options.scale ?? 0.01;
  const precision = options.precision ?? 6;
  const startFrame = Math.round(options.startFrame ?? 0);
  const mode = options.mode ?? 'translate';
  const focal = options.focalLengthPx ?? (width !== null ? width * 1.207 : 1000);
  const base = options.basePosition ?? [0, 0, 0];
  const exportName = options.exportName ?? 'takeKeyframes';
  const num = (value: number): string => format(value, precision);

  if (!Number.isFinite(scale) || scale === 0) {
    throw new RangeError(`exportThree: scale must be a non-zero number, got ${scale}`);
  }
  if (!Number.isFinite(focal) || focal <= 0) {
    throw new RangeError(`exportThree: focalLengthPx must be positive, got ${focal}`);
  }
  if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(exportName)) {
    throw new RangeError(
      `exportThree: exportName must be a valid identifier, got ${JSON.stringify(exportName)}`,
    );
  }

  const rows = samples.map((s) => {
    const position: [number, number, number] =
      mode === 'rotate'
        ? [base[0], base[1], base[2]]
        : [base[0] + s.x * scale, base[1] - s.y * scale, base[2]];
    const rotation: [number, number, number] =
      mode === 'rotate'
        ? [-Math.atan2(s.y, focal), -Math.atan2(s.x, focal), -s.rotation]
        : [0, 0, -s.rotation];
    return (
      `  { frame: ${num(startFrame + s.frame)}, time: ${num(s.time)}, ` +
      `position: [${position.map(num).join(', ')}], ` +
      `rotation: [${rotation.map(num).join(', ')}] },`
    );
  });

  return `// Camera path from Take, for a Three.js camera.
//
// Take's x/y are camera displacement in pixels from the first frame,
// +x right, +y down (image coordinates). Three.js is Y-up and a
// camera looks down -Z, so the conversion baked in below is:
//   ${
    mode === 'rotate'
      ? `rotate mode: position stays at the base, pixels become pan/tilt\n//     rotation = (-atan2(y, ${num(focal)}), -atan2(x, ${num(focal)}), -roll)`
      : `translate mode: position = base + (x * ${num(scale)}, -y * ${num(scale)}, 0)\n//     (${num(scale)} scene units per pixel; camera-down becomes -Y)`
  }
// Roll is radians clockwise as seen by the viewer; rotation.z negates
// it because positive rotation.z is counter-clockwise on screen.
// One keyframe per frame is intentional -- that density is the take.

export interface TakeKeyframe {
  frame: number;
  time: number; // seconds from the first frame
  position: [number, number, number];
  rotation: [number, number, number]; // Euler XYZ, radians
}

export const takeFps = ${num(fps)};

export const ${exportName}: TakeKeyframe[] = [
${rows.join('\n')}
];

// Anything shaped like a Three.js camera will do; no three import
// needed, so this file does not care which version you run.
export interface TakeCameraLike {
  position: { set(x: number, y: number, z: number): void };
  rotation: { set(x: number, y: number, z: number, order?: string): void };
}

// Put the camera on the path at a frame (fractional frames
// interpolate linearly between the neighbouring keys, which is how
// the move was measured -- no easing, the hand is already in it).
export function applyTakeFrame(camera: TakeCameraLike, frame: number): void {
  const keys = ${exportName};
  if (keys.length === 0) return;
  const first = keys[0] as TakeKeyframe;
  const last = keys[keys.length - 1] as TakeKeyframe;
  const clamped = Math.min(Math.max(frame, first.frame), last.frame);

  let a = first;
  let b = last;
  for (let i = 1; i < keys.length; i++) {
    const key = keys[i] as TakeKeyframe;
    if (key.frame >= clamped) {
      a = keys[i - 1] as TakeKeyframe;
      b = key;
      break;
    }
  }
  const span = b.frame - a.frame;
  const t = span > 0 ? (clamped - a.frame) / span : 0;
  const mix = (u: number, v: number): number => u + (v - u) * t;

  camera.position.set(
    mix(a.position[0], b.position[0]),
    mix(a.position[1], b.position[1]),
    mix(a.position[2], b.position[2]),
  );
  camera.rotation.set(
    mix(a.rotation[0], b.rotation[0]),
    mix(a.rotation[1], b.rotation[1]),
    mix(a.rotation[2], b.rotation[2]),
    "XYZ",
  );
}
`;
}

interface Sample {
  frame: number;
  time: number;
  x: number;
  y: number;
  rotation: number;
}

function normalize(
  path: CameraPath,
  options: ThreeExportOptions,
): { samples: Sample[]; fps: number; width: number | null } {
  const root: unknown = path;
  const raw = samplesOf(root);
  if (raw === null) {
    throw new TypeError(
      'exportThree: expected a camera path (an object with a samples ' +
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
      throw new TypeError(`exportThree: sample ${index} is not an object`);
    }
    const x = finite(entry.x);
    const y = finite(entry.y);
    if (x === null || y === null) {
      throw new TypeError(
        `exportThree: sample ${index} needs finite numeric x and y, ` +
          `got x=${String(entry.x)}, y=${String(entry.y)}`,
      );
    }
    const explicitFrame = finite(entry.frame);
    const rawTime = finite(entry.time) ?? finite(entry.t) ?? (explicitFrame ?? index) / fps;
    if (firstTime === null) firstTime = rawTime;
    const time = rawTime - firstTime;
    samples.push({
      frame: explicitFrame ?? Math.round(time * fps),
      time,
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

function format(value: number, precision: number): string {
  const factor = 10 ** precision;
  const rounded = Math.round(value * factor) / factor;
  return String(rounded === 0 ? 0 : rounded);
}
