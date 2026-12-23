// CSV export for a camera path: one row per sample, plain numbers,
// readable by spreadsheets and every pipeline tool that has ever
// existed.
//
// Columns (conventions from core/types):
//   frame       frame number from the first sample, plus startFrame
//   time        seconds from the first sample
//   x, y        camera displacement in pixels from the first frame;
//               +x right, +y down (image coordinates). Image content
//               moves the opposite way.
//   dx, dy      camera movement since the previous sample, pixels
//   rotation    roll in radians, positive clockwise as seen by the
//               viewer; 0 when the path carries no roll
//   scale       unitless size ratio against the first frame (1 =
//               unchanged, > 1 pushed in); 1 when not measured
//   confidence  0-1 when measured, blank when the sample has none

import type { CameraPath, ExportOptions } from '../core/types';

export interface CsvExportOptions extends ExportOptions {
  /** Frames per second, for deriving frame numbers. Defaults to the
   *  path's fps, then 24. */
  fps?: number;
  /** Write the header row. Default true. */
  includeHeader?: boolean;
}

export function exportCSV(path: CameraPath, options: CsvExportOptions = {}): string {
  const { samples } = normalize(path, options);
  const precision = options.precision ?? 6;
  const rows: string[] = [];
  if (options.includeHeader !== false) {
    rows.push('frame,time,x,y,dx,dy,rotation,scale,confidence');
  }
  for (const sample of samples) {
    rows.push(
      [
        String(sample.frame),
        num(sample.time, precision),
        num(sample.x, precision),
        num(sample.y, precision),
        num(sample.dx, precision),
        num(sample.dy, precision),
        num(sample.rotation, precision),
        num(sample.scale, precision),
        sample.confidence === null ? '' : num(sample.confidence, precision),
      ].join(','),
    );
  }
  return rows.join('\n') + '\n';
}

interface Sample {
  frame: number;
  time: number;
  x: number;
  y: number;
  dx: number;
  dy: number;
  rotation: number;
  scale: number;
  confidence: number | null;
}

// Reads a path without assuming more of its shape than the export
// needs: { samples, fps, ... } canonically, a bare sample array
// tolerated. Sample times may arrive as time or t, frame numbers may
// be explicit or derived from time and fps, and dx/dy fall back to
// the difference from the previous sample.
function normalize(
  path: CameraPath,
  options: CsvExportOptions,
): { samples: Sample[]; fps: number } {
  const root: unknown = path;
  const raw = samplesOf(root);
  if (raw === null) {
    throw new TypeError(
      'exportCSV: expected a camera path (an object with a samples ' +
        'array, or a bare array of samples)',
    );
  }
  const fps = positive(options.fps) ?? positive(field(root, 'fps')) ?? 24;
  const startFrame = Math.round(options.startFrame ?? 0);
  const signX = options.flipX === true ? -1 : 1;
  const signY = options.flipY === true ? -1 : 1;

  const samples: Sample[] = [];
  let firstTime: number | null = null;
  raw.forEach((entry, index) => {
    if (!isRecord(entry)) {
      throw new TypeError(`exportCSV: sample ${index} is not an object`);
    }
    const rawX = finite(entry.x);
    const rawY = finite(entry.y);
    if (rawX === null || rawY === null) {
      throw new TypeError(
        `exportCSV: sample ${index} needs finite numeric x and y, ` +
          `got x=${String(entry.x)}, y=${String(entry.y)}`,
      );
    }
    const x = signX * rawX;
    const y = signY * rawY;
    const explicitFrame = finite(entry.frame);
    const rawTime = finite(entry.time) ?? finite(entry.t) ?? (explicitFrame ?? index) / fps;
    if (firstTime === null) firstTime = rawTime;
    const time = rawTime - firstTime;
    const previous = samples[samples.length - 1];
    samples.push({
      frame: startFrame + (explicitFrame ?? Math.round(time * fps)),
      time,
      x,
      y,
      dx: previous ? x - previous.x : 0,
      dy: previous ? y - previous.y : 0,
      rotation: finite(entry.rotation) ?? finite(entry.roll) ?? 0,
      scale: finite(entry.scale) ?? 1,
      confidence: finite(entry.confidence),
    });
  });
  return { samples, fps };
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

// Six decimals is past sub-pixel and past any sane frame rate, and it
// keeps the file diffable. Trailing zeros and negative zero go away.
function num(value: number, precision: number): string {
  const factor = 10 ** precision;
  const rounded = Math.round(value * factor) / factor;
  return String(rounded === 0 ? 0 : rounded);
}
