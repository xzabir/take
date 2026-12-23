// JSON export for a camera path.
//
// The path is written out exactly as it was handed in — no envelope, no
// renamed fields — so the file stays readable by anything that already
// understands the in-memory shape, and parseJSON(exportJSON(path)) gives
// back an equal path. Coordinates keep the convention from core/types:
// x/y are camera displacement in pixels from the first frame, +x right,
// +y down (image coordinates); rotation is roll in radians, clockwise
// positive. Axis flips for a target tool happen in the Blender /
// Three.js / After Effects exporters, not here; JSON is the archive
// format, so it keeps the measurement as measured.

import type { CameraPath } from '../core/types';

export interface JsonExportOptions {
  /** Indent with this many spaces, or false for one compact line. Default 2. */
  pretty?: number | false;
}

export function exportJSON(path: CameraPath, options: JsonExportOptions = {}): string {
  assertPathShape(path, 'exportJSON');
  const indent = options.pretty === false ? undefined : (options.pretty ?? 2);
  return JSON.stringify(path, null, indent) + '\n';
}

export function parseJSON(text: string): CameraPath {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new SyntaxError(`parseJSON: not valid JSON (${detail})`);
  }
  assertPathShape(value, 'parseJSON');
  return value as CameraPath;
}

// The canonical shape is { samples, fps, width, height }; a bare sample
// array is also accepted, since that is what some callers hold. Each
// sample needs finite numeric x and y. Anything else is rejected here
// rather than producing a quietly broken export downstream.
function assertPathShape(value: unknown, caller: string): void {
  const samples = samplesOf(value);
  if (samples === null) {
    throw new TypeError(
      `${caller}: expected a camera path (an object with a samples array, ` +
        `or a bare array of samples)`,
    );
  }
  samples.forEach((sample, index) => {
    if (!isRecord(sample)) {
      throw new TypeError(`${caller}: sample ${index} is not an object`);
    }
    if (!isFiniteNumber(sample.x) || !isFiniteNumber(sample.y)) {
      throw new TypeError(
        `${caller}: sample ${index} needs finite numeric x and y, ` +
          `got x=${String(sample.x)}, y=${String(sample.y)}`,
      );
    }
  });
}

function samplesOf(value: unknown): unknown[] | null {
  if (Array.isArray(value)) return value;
  if (!isRecord(value)) return null;
  for (const key of ['samples', 'frames', 'keyframes', 'points'] as const) {
    if (Array.isArray(value[key])) return value[key];
  }
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}
