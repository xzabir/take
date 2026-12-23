// After Effects export: a .jsx script (File > Scripts > Run Script
// File) that adds a null layer to the active comp — creating a comp
// first if none is open — and keys its Position and Rotation once
// per sample. Parent the layers that should inherit the move to the
// null.
//
// Coordinate conversion (also written into the generated script):
//   Take's x/y are camera displacement in pixels from the first
//   frame, +x right, +y down (image coordinates; see core/types).
//   After Effects comp space is also +x right, +y down, so a null
//   standing in for the camera needs no axis flip at all, just an
//   offset from the comp centre and a pixel scale:
//       Position = centre + (x * scale, y * scale)
//   scale is comp pixels per measured pixel (default 1 — set it to
//   compWidth / sourceWidth when the comp is a different size from
//   the shot the path was measured on). Roll keys straight onto
//   Rotation: both are clockwise-positive, Take in radians, After
//   Effects in degrees.
//   With invert: true both signs flip and the keys describe the
//   image-content motion instead — what you want when keying the
//   footage layer to stabilise it, rather than a camera null to move
//   with. flipX/flipY negate single axes before conversion.
//
// Keyframe times are seconds from the first sample, plus
// startFrame / fps.

import type { CameraPath, ExportOptions } from '../core/types';

export interface AfterEffectsExportOptions extends ExportOptions {
  /** Frames per second. Defaults to the path's fps, then 24. */
  fps?: number;
  /** Size of the comp created when none is open. Defaults to the
   *  path's width/height, then 1920x1080. An already-open comp keeps
   *  its own size either way. */
  compWidth?: number;
  compHeight?: number;
  /** Name of a comp created when none is open. Default "Take". */
  compName?: string;
  /** Comp-space point the move is centred on. Defaults to the centre
   *  of whichever comp the script runs in. */
  center?: readonly [number, number];
  /** Key the image-content motion instead of the camera move, for
   *  stabilising the footage layer itself. Default false. */
  invert?: boolean;
}

export function exportAfterEffects(
  path: CameraPath,
  options: AfterEffectsExportOptions = {},
): string {
  const { samples, fps, width, height } = normalize(path, options);
  const scale = options.scale ?? 1;
  const precision = options.precision ?? 6;
  const num = (value: number): string => format(value, precision);
  const compWidth = Math.round(options.compWidth ?? width ?? 1920);
  const compHeight = Math.round(options.compHeight ?? height ?? 1080);
  const compName = options.compName ?? 'Take';
  const layerName = options.name ?? 'Take Camera';
  const sign = options.invert === true ? -1 : 1;
  const timeOffset = (options.startFrame ?? 0) / fps;
  const lastTime = samples.length > 0 ? samples[samples.length - 1]!.time : 0;
  const duration = Math.max(timeOffset + lastTime + 1 / fps, 1 / fps);

  if (!Number.isFinite(scale) || scale === 0) {
    throw new RangeError(`exportAfterEffects: scale must be a non-zero number, got ${scale}`);
  }
  if (compWidth <= 0 || compHeight <= 0) {
    throw new RangeError(
      `exportAfterEffects: comp size must be positive, got ${compWidth}x${compHeight}`,
    );
  }
  if (layerName.trim() === '' || compName.trim() === '') {
    throw new RangeError('exportAfterEffects: name and compName must not be empty');
  }

  const frameRows = samples
    .map((s) => `    [${num(timeOffset + s.time)}, ${num(s.x)}, ${num(s.y)}, ${num(s.rotation)}]`)
    .join(',\n');
  const centerX = options.center ? num(options.center[0]) : 'comp.width / 2';
  const centerY = options.center ? num(options.center[1]) : 'comp.height / 2';

  return `// Camera path from Take, keyed onto a null layer.
//
// Take's x/y are camera displacement in pixels from the first frame,
// +x right, +y down (image coordinates). Comp space is +x right,
// +y down too, so the null needs no axis flip:
//   Position = centre + (${sign < 0 ? '-x' : 'x'} * SCALE, ${sign < 0 ? '-y' : 'y'} * SCALE)
// SCALE is comp pixels per measured pixel -- if this comp is a
// different size from the shot the path was measured on, set SCALE to
// compWidth / sourceWidth. ${
    options.invert === true
      ? 'These keys describe the image-content\n// motion (invert), for stabilising the footage layer rather than\n// moving with the camera.'
      : 'Parent the layers that should inherit\n// the move to this null.'
  }
// Roll keys onto Rotation in degrees; both are clockwise-positive.
// One keyframe per frame, linear -- that density is the take, and
// easing between frames would smooth the hand out of it.

(function () {
    var SCALE = ${num(scale)};
    var FPS = ${num(fps)};
    var SIGN = ${sign};
    // [time_seconds, x_px, y_px, roll_rad]
    var FRAMES = [
${frameRows}
    ];

    app.beginUndoGroup("Take camera path");
    try {
        var comp = app.project.activeItem;
        if (!(comp instanceof CompItem)) {
            comp = app.project.items.addComp(
                ${JSON.stringify(compName)}, ${compWidth}, ${compHeight}, 1,
                ${num(duration)}, FPS
            );
            comp.openInViewer();
        }

        var layer = comp.layers.addNull();
        layer.name = ${JSON.stringify(layerName)};

        var centerX = ${centerX};
        var centerY = ${centerY};
        var transform = layer.property("ADBE Transform Group");
        var position = transform.property("ADBE Position");
        var rotation = transform.property("ADBE Rotate Z");

        for (var i = 0; i < FRAMES.length; i++) {
            var time = FRAMES[i][0];
            position.setValueAtTime(time, [
                centerX + SIGN * FRAMES[i][1] * SCALE,
                centerY + SIGN * FRAMES[i][2] * SCALE
            ]);
            // SIGN also flips roll when stabilising: counter-rotate.
            rotation.setValueAtTime(
                time, SIGN * FRAMES[i][3] * 180 / Math.PI
            );
        }

        // Linear between keys, as measured. Guarded: very old
        // versions name this differently, and the keys still land.
        try {
            var props = [position, rotation];
            for (var p = 0; p < props.length; p++) {
                for (var k = 1; k <= props[p].numKeys; k++) {
                    props[p].setInterpolationTypeAtKey(
                        k, KeyframeInterpolationType.LINEAR
                    );
                }
            }
        } catch (ignored) {}
    } finally {
        app.endUndoGroup();
    }
})();
`;
}

interface Sample {
  time: number;
  x: number;
  y: number;
  rotation: number;
}

function normalize(
  path: CameraPath,
  options: AfterEffectsExportOptions,
): { samples: Sample[]; fps: number; width: number | null; height: number | null } {
  const root: unknown = path;
  const raw = samplesOf(root);
  if (raw === null) {
    throw new TypeError(
      'exportAfterEffects: expected a camera path (an object with a ' +
        'samples array, or a bare array of samples)',
    );
  }
  const fps = positive(options.fps) ?? positive(field(root, 'fps')) ?? 24;
  const width = positive(field(root, 'width'));
  const height = positive(field(root, 'height'));
  const signX = options.flipX === true ? -1 : 1;
  const signY = options.flipY === true ? -1 : 1;

  const samples: Sample[] = [];
  let firstTime: number | null = null;
  raw.forEach((entry, index) => {
    if (!isRecord(entry)) {
      throw new TypeError(`exportAfterEffects: sample ${index} is not an object`);
    }
    const x = finite(entry.x);
    const y = finite(entry.y);
    if (x === null || y === null) {
      throw new TypeError(
        `exportAfterEffects: sample ${index} needs finite numeric x and y, ` +
          `got x=${String(entry.x)}, y=${String(entry.y)}`,
      );
    }
    const explicitFrame = finite(entry.frame);
    const rawTime = finite(entry.time) ?? finite(entry.t) ?? (explicitFrame ?? index) / fps;
    if (firstTime === null) firstTime = rawTime;
    samples.push({
      time: rawTime - firstTime,
      x: signX * x,
      y: signY * y,
      rotation: finite(entry.rotation) ?? finite(entry.roll) ?? 0,
    });
  });
  return { samples, fps, width, height };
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
