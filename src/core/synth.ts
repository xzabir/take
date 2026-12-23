// Synthetic shots with known ground truth, for tests and demos.
//
// A textured scene is painted once on a canvas larger than the frame,
// then each frame is a window onto it, offset by the path. Because the
// scene is sampled with bilinear interpolation, fractional-pixel paths
// are real fractional shifts — which is what makes this useful for
// measuring sub-pixel accuracy rather than assuming it.
//
// Sign convention follows types.ts: path x/y is where the *camera*
// has moved to relative to frame 0 (+x camera right, +y camera down),
// so the content shifts the other way and frame i samples the scene
// at (x + path.x). Ground truth is a CameraPath in the same terms the
// tracker returns, so estimate and truth compare directly.

import type { CameraPath, Frame } from './types';
import { seededRandom } from './homography';
import { clamp, sampleBilinear } from './pyramid';

export interface PathPoint {
  x: number;
  y: number;
}

export interface SyntheticShotOptions {
  /** Number of frames to generate. */
  frames: number;
  w: number;
  h: number;
  /**
   * Camera displacement per frame, relative to frame 0 (types.ts
   * convention). Either an array of {x, y} (extra entries ignored,
   * missing ones hold the last position), a {points} object, a
   * CameraPath ({samples}), or a function of frame index.
   * Defaults to a gentle handheld wander.
   */
  path?: PathPoint[] | { points: PathPoint[] } | CameraPath | ((frame: number) => PathPoint);
  seed?: number;
  fps?: number;
  /** Per-frame Gaussian noise, std-dev in 0..1 luminance. Default 0. */
  noise?: number;
}

export interface SyntheticShot {
  frames: Frame[];
  groundTruth: CameraPath;
  width: number;
  height: number;
  fps: number;
}

/**
 * A handheld-ish path: a slow drift plus layered sine wander at the
 * frequencies a hand actually produces. Deterministic given the seed.
 */
export function handheldPath(
  frames: number,
  opts: { seed?: number; amplitude?: number; driftX?: number; driftY?: number } = {},
): PathPoint[] {
  const random = seededRandom(opts.seed ?? 7);
  const amplitude = opts.amplitude ?? 3;
  const driftX = opts.driftX ?? 0.15;
  const driftY = opts.driftY ?? -0.05;
  // Two oscillators per axis, phases drawn once from the seed.
  const osc = [0, 1, 2, 3].map(() => ({
    freq: 0.02 + random() * 0.09,
    phase: random() * Math.PI * 2,
  }));
  const points: PathPoint[] = [];
  for (let i = 0; i < frames; i++) {
    points.push({
      x:
        driftX * i +
        amplitude * Math.sin(2 * Math.PI * osc[0].freq * i + osc[0].phase) +
        amplitude * 0.4 * Math.sin(2 * Math.PI * osc[1].freq * i + osc[1].phase),
      y:
        driftY * i +
        amplitude * 0.8 * Math.sin(2 * Math.PI * osc[2].freq * i + osc[2].phase) +
        amplitude * 0.35 * Math.sin(2 * Math.PI * osc[3].freq * i + osc[3].phase),
    });
  }
  // Anchor frame 0 at the origin so ground truth starts where a
  // tracker's accumulated path starts.
  const origin = points[0] ?? { x: 0, y: 0 };
  return points.map((p) => ({ x: p.x - origin.x, y: p.y - origin.y }));
}

function resolvePath(opts: SyntheticShotOptions): PathPoint[] {
  const { frames } = opts;
  if (!opts.path) return handheldPath(frames, { seed: opts.seed });
  if (typeof opts.path === 'function') {
    return Array.from({ length: frames }, (_, i) => (opts.path as (f: number) => PathPoint)(i));
  }
  const list = Array.isArray(opts.path)
    ? opts.path
    : 'samples' in opts.path
      ? opts.path.samples
      : opts.path.points;
  if (list.length === 0) return Array.from({ length: frames }, () => ({ x: 0, y: 0 }));
  return Array.from({ length: frames }, (_, i) => {
    const p = list[Math.min(i, list.length - 1)];
    return { x: p.x ?? 0, y: p.y ?? 0 };
  });
}

/**
 * Paint the scene: multi-octave value noise for broad tonal structure,
 * then hard-edged rectangles and discs so there are real corners for
 * feature tracking to find. All from the seed; same seed, same scene.
 */
function paintScene(width: number, height: number, seed: number): Float32Array {
  const random = seededRandom(seed);
  const scene = new Float32Array(width * height).fill(128);

  // Value-noise octaves, coarse to fine. Smoothstep interpolation keeps
  // gradients continuous, which sub-pixel estimators rely on.
  const octaves: { cell: number; weight: number }[] = [
    { cell: 96, weight: 46 },
    { cell: 48, weight: 34 },
    { cell: 24, weight: 24 },
    { cell: 12, weight: 15 },
    { cell: 6, weight: 8 },
  ];
  for (const { cell, weight } of octaves) {
    const gw = Math.ceil(width / cell) + 2;
    const gh = Math.ceil(height / cell) + 2;
    const grid = new Float32Array(gw * gh);
    for (let i = 0; i < grid.length; i++) grid[i] = random() * 2 - 1;
    for (let y = 0; y < height; y++) {
      const gy = y / cell;
      const y0 = Math.floor(gy);
      const fy = gy - y0;
      const sy = fy * fy * (3 - 2 * fy);
      for (let x = 0; x < width; x++) {
        const gx = x / cell;
        const x0 = Math.floor(gx);
        const fx = gx - x0;
        const sx = fx * fx * (3 - 2 * fx);
        const top = grid[y0 * gw + x0] * (1 - sx) + grid[y0 * gw + x0 + 1] * sx;
        const bottom = grid[(y0 + 1) * gw + x0] * (1 - sx) + grid[(y0 + 1) * gw + x0 + 1] * sx;
        scene[y * width + x] += weight * (top * (1 - sy) + bottom * sy);
      }
    }
  }

  // Rectangles and discs: unambiguous corners and edges at several
  // scales, like windows, signs and furniture in a real shot.
  const shapes = Math.max(24, Math.floor((width * height) / 9000));
  for (let i = 0; i < shapes; i++) {
    const value = 30 + random() * 195;
    if (random() < 0.55) {
      const rw = 8 + random() * Math.min(90, width / 3);
      const rh = 8 + random() * Math.min(70, height / 3);
      const rx = random() * (width - rw);
      const ry = random() * (height - rh);
      for (let y = Math.floor(ry); y < ry + rh; y++) {
        for (let x = Math.floor(rx); x < rx + rw; x++) {
          scene[y * width + x] = value;
        }
      }
    } else {
      const r = 5 + random() * Math.min(42, width / 6);
      const cx = r + random() * (width - 2 * r);
      const cy = r + random() * (height - 2 * r);
      for (let y = Math.floor(cy - r); y <= cy + r; y++) {
        for (let x = Math.floor(cx - r); x <= cx + r; x++) {
          if (x < 0 || y < 0 || x >= width || y >= height) continue;
          if ((x - cx) * (x - cx) + (y - cy) * (y - cy) <= r * r) {
            scene[y * width + x] = value;
          }
        }
      }
    }
  }
  for (let i = 0; i < scene.length; i++) scene[i] = clamp(scene[i], 0, 255);
  return scene;
}

export function generateSyntheticShot(opts: SyntheticShotOptions): SyntheticShot {
  const { frames: frameCount, w, h } = opts;
  const seed = opts.seed ?? 1;
  const fps = opts.fps ?? 24;
  const noise = opts.noise ?? 0;
  if (frameCount < 0 || w < 8 || h < 8) {
    throw new RangeError('generateSyntheticShot needs frames >= 0 and w, h >= 8');
  }
  const path = resolvePath(opts);

  // Canvas margin covers the whole excursion of the path, plus slack
  // so bilinear sampling never reaches the scene border.
  let minX = 0;
  let maxX = 0;
  let minY = 0;
  let maxY = 0;
  for (const p of path) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
  }
  const marginX = Math.ceil(maxX - minX) + 16;
  const marginY = Math.ceil(maxY - minY) + 16;
  const sceneW = w + 2 * marginX;
  const sceneH = h + 2 * marginY;
  const scene = paintScene(sceneW, sceneH, seed);
  // Frame 0's window origin inside the scene.
  const originX = marginX - minX;
  const originY = marginY - minY;

  const noiseRandom = seededRandom(seed ^ 0x9e3779b9);
  const gaussian = () => {
    // Box-Muller, driven by the seeded generator.
    const u = Math.max(noiseRandom(), 1e-12);
    const v = noiseRandom();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  };

  // Noise is specified in 0..1; values above 0.5 are read as grey
  // levels out of 255, which is how people usually quote sensor noise.
  const noiseStd = noise > 0.5 ? noise : noise * 255;
  const frames: Frame[] = [];
  for (let i = 0; i < frameCount; i++) {
    const data = new Float32Array(w * h);
    const shiftX = path[i].x - (path[0]?.x ?? 0);
    const shiftY = path[i].y - (path[0]?.y ?? 0);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        // Camera moved by (shiftX, shiftY), so the window onto the
        // scene moves with it and the content appears to move back.
        let value = sampleBilinear(
          scene,
          sceneW,
          sceneH,
          originX + x + shiftX,
          originY + y + shiftY,
        );
        if (noiseStd > 0) value += noiseStd * gaussian();
        data[y * w + x] = clamp(value, 0, 255) / 255;
      }
    }
    frames.push({ width: w, height: h, data });
  }

  const groundTruth: CameraPath = {
    samples: path.map((p, i) => ({
      time: i / fps,
      x: p.x - (path[0]?.x ?? 0),
      y: p.y - (path[0]?.y ?? 0),
      rotation: 0,
      scale: 1,
      confidence: 1,
    })),
    fps,
    width: w,
    height: h,
  };

  return { frames, groundTruth, width: w, height: h, fps };
}

/** Alias matching the naming used elsewhere in Take. */
export const makeSyntheticShot = generateSyntheticShot;
