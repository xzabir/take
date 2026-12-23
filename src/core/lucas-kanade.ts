// Shi-Tomasi corner detection and pyramidal Lucas-Kanade tracking.
//
// Corners are where the structure tensor has two large eigenvalues —
// texture that pins down motion in both directions, unlike an edge,
// which only pins down motion across itself (the aperture problem).
// LK then follows each corner by Gauss-Newton on brightness constancy:
// find the shift that makes the current patch match the previous one,
// linearised with image gradients, coarse-to-fine over the pyramid so
// moves larger than the window still converge.

import type { Frame } from './types';
import {
  buildPyramid,
  clamp,
  frameToLevel,
  gradients,
  median,
  sampleBilinear,
  type Gradients,
  type PyramidLevel,
} from './pyramid';

export interface FeaturePoint {
  x: number;
  y: number;
  /** Smaller eigenvalue of the structure tensor; higher is a better corner. */
  score: number;
}

export interface DetectOptions {
  maxFeatures?: number;
  /** Corners closer than this are suppressed, keeping the stronger. */
  minDistance?: number;
  /** Keep corners scoring at least this fraction of the best. Default 0.01. */
  qualityLevel?: number;
  /** Structure-tensor window edge. Default 5. */
  blockSize?: number;
  /** Border margin excluded from detection. Default 12. */
  margin?: number;
}

export function detectFeatures(frame: Frame, opts: DetectOptions = {}): FeaturePoint[] {
  const maxFeatures = opts.maxFeatures ?? 200;
  const minDistance = opts.minDistance ?? 8;
  const qualityLevel = opts.qualityLevel ?? 0.01;
  const half = Math.floor((opts.blockSize ?? 5) / 2);
  const margin = opts.margin ?? 12;

  const level = frameToLevel(frame);
  const { gx, gy } = gradients(level);
  const { width: w, height: h } = level;

  // Summed-area tables of gx^2, gx*gy, gy^2, so the structure tensor
  // over any window is four lookups instead of a window-sized loop.
  const iw = w + 1;
  const sxxT = new Float64Array(iw * (h + 1));
  const sxyT = new Float64Array(iw * (h + 1));
  const syyT = new Float64Array(iw * (h + 1));
  for (let y = 0; y < h; y++) {
    let runXX = 0;
    let runXY = 0;
    let runYY = 0;
    const row = y * w;
    const trow = (y + 1) * iw;
    const prow = y * iw;
    for (let x = 0; x < w; x++) {
      const ix = gx[row + x];
      const iy = gy[row + x];
      runXX += ix * ix;
      runXY += ix * iy;
      runYY += iy * iy;
      sxxT[trow + x + 1] = sxxT[prow + x + 1] + runXX;
      sxyT[trow + x + 1] = sxyT[prow + x + 1] + runXY;
      syyT[trow + x + 1] = syyT[prow + x + 1] + runYY;
    }
  }
  const boxSum = (table: Float64Array, x0: number, y0: number, x1: number, y1: number) =>
    table[y1 * iw + x1] - table[y0 * iw + x1] - table[y1 * iw + x0] + table[y0 * iw + x0];

  const candidates: FeaturePoint[] = [];
  let bestScore = 0;
  for (let y = margin; y < h - margin; y++) {
    for (let x = margin; x < w - margin; x++) {
      const x0 = x - half;
      const y0 = y - half;
      const x1 = x + half + 1;
      const y1 = y + half + 1;
      const sxx = boxSum(sxxT, x0, y0, x1, y1);
      const sxy = boxSum(sxyT, x0, y0, x1, y1);
      const syy = boxSum(syyT, x0, y0, x1, y1);
      // Smaller eigenvalue of [[sxx, sxy], [sxy, syy]] (Shi-Tomasi).
      const trace = sxx + syy;
      const disc = Math.sqrt(Math.max(0, (sxx - syy) * (sxx - syy) + 4 * sxy * sxy));
      const lambdaMin = (trace - disc) / 2;
      if (lambdaMin > 0) {
        candidates.push({ x, y, score: lambdaMin });
        if (lambdaMin > bestScore) bestScore = lambdaMin;
      }
    }
  }
  if (bestScore === 0) return [];

  const threshold = qualityLevel * bestScore;
  const strong = candidates.filter((c) => c.score >= threshold);
  strong.sort((a, b) => b.score - a.score);
  const kept: FeaturePoint[] = [];
  const minDist2 = minDistance * minDistance;
  // Grid buckets of cell size minDistance: a candidate can only be
  // suppressed by kept points in its own or neighbouring cells, which
  // keeps suppression near-constant-time instead of O(candidates*kept).
  const cell = Math.max(1, minDistance);
  const buckets = new Map<string, FeaturePoint[]>();
  for (const cand of strong) {
    if (kept.length >= maxFeatures) break;
    const cx = Math.floor(cand.x / cell);
    const cy = Math.floor(cand.y / cell);
    let suppressed = false;
    for (let by = cy - 1; by <= cy + 1 && !suppressed; by++) {
      for (let bx = cx - 1; bx <= cx + 1 && !suppressed; bx++) {
        const bucket = buckets.get(`${bx},${by}`);
        if (!bucket) continue;
        for (const k of bucket) {
          const ddx = k.x - cand.x;
          const ddy = k.y - cand.y;
          if (ddx * ddx + ddy * ddy < minDist2) {
            suppressed = true;
            break;
          }
        }
      }
    }
    if (!suppressed) {
      kept.push(cand);
      const key = `${cx},${cy}`;
      const bucket = buckets.get(key);
      if (bucket) bucket.push(cand);
      else buckets.set(key, [cand]);
    }
  }
  return kept;
}

export interface TrackOptions {
  /** LK window edge at each level. Default 15. */
  windowSize?: number;
  /** Pyramid depth cap. Default 4. */
  levels?: number;
  maxIterations?: number;
  /** Stop iterating once the update is below this many pixels. */
  epsilon?: number;
  /** Initial displacement guess per point (full-res pixels). */
  initialGuess?: { dx: number; dy: number };
}

export interface TrackedPoint {
  /** Position in the previous frame. */
  x: number;
  y: number;
  /** Position in the current frame. */
  x2: number;
  y2: number;
  dx: number;
  dy: number;
  status: 'ok' | 'lost' | 'out-of-frame';
  /** Mean absolute patch difference after tracking. */
  error: number;
}

/**
 * Track points from prev to curr. Deterministic: same frames in, same
 * tracks out. Points that leave the frame or whose window is too flat
 * to solve are reported with status != 'ok' rather than guessed at.
 */
export function trackFeatures(
  prev: Frame,
  curr: Frame,
  points: { x: number; y: number }[],
  opts: TrackOptions = {},
): TrackedPoint[] {
  if (prev.width !== curr.width || prev.height !== curr.height) {
    throw new RangeError('frames must have the same dimensions');
  }
  const half = Math.floor((opts.windowSize ?? 15) / 2);
  const maxIterations = opts.maxIterations ?? 20;
  const epsilon = opts.epsilon ?? 0.01;

  const prevPyr = buildPyramid(prev, opts.levels ?? 4);
  const currPyr = buildPyramid(curr, opts.levels ?? 4);
  const depth = Math.min(prevPyr.length, currPyr.length);
  const currGrads: Gradients[] = currPyr.map((l) => gradients(l));

  return points.map((point) => {
    let dx = opts.initialGuess?.dx ?? 0;
    let dy = opts.initialGuess?.dy ?? 0;
    let status: TrackedPoint['status'] = 'ok';
    let error = Infinity;

    for (let level = depth - 1; level >= 0 && status === 'ok'; level--) {
      const p: PyramidLevel = prevPyr[level];
      const c: PyramidLevel = currPyr[level];
      const g = currGrads[level];
      const scale = p.scale;
      const px = point.x * scale;
      const py = point.y * scale;
      // Displacement in this level's pixels.
      let lx = dx * scale;
      let ly = dy * scale;
      // Template patch, sampled once per level — it does not change
      // between Gauss-Newton iterations, only the warp does.
      const win = 2 * half + 1;
      const template = new Float32Array(win * win);
      const valid = new Uint8Array(win * win);
      for (let wy = -half; wy <= half; wy++) {
        for (let wx = -half; wx <= half; wx++) {
          const tx = px + wx;
          const ty = py + wy;
          if (tx < 0 || ty < 0 || tx > p.width - 1 || ty > p.height - 1) continue;
          const idx = (wy + half) * win + (wx + half);
          template[idx] = sampleBilinear(p.data, p.width, p.height, tx, ty);
          valid[idx] = 1;
        }
      }

      for (let iter = 0; iter < maxIterations; iter++) {
        let sxx = 0;
        let sxy = 0;
        let syy = 0;
        let bx = 0;
        let by = 0;
        let absSum = 0;
        let count = 0;
        for (let wy = -half; wy <= half; wy++) {
          for (let wx = -half; wx <= half; wx++) {
            const idx = (wy + half) * win + (wx + half);
            if (!valid[idx]) continue;
            const qx = px + wx + lx;
            const qy = py + wy + ly;
            if (qx < 1 || qy < 1 || qx > c.width - 2 || qy > c.height - 2) continue;
            const warped = sampleBilinear(c.data, c.width, c.height, qx, qy);
            const ix = sampleBilinear(g.gx, c.width, c.height, qx, qy);
            const iy = sampleBilinear(g.gy, c.width, c.height, qx, qy);
            const diff = template[idx] - warped;
            sxx += ix * ix;
            sxy += ix * iy;
            syy += iy * iy;
            bx += ix * diff;
            by += iy * diff;
            absSum += Math.abs(diff);
            count++;
          }
        }
        if (count < (2 * half + 1) * (2 * half + 1) * 0.4) {
          status = 'out-of-frame';
          break;
        }
        error = absSum / count;
        const det = sxx * syy - sxy * sxy;
        // Near-singular normal equations: an edge or flat patch. The
        // motion along the edge is unobservable; say so.
        if (Math.abs(det) < 1e-6 * (sxx + syy) * (sxx + syy) + 1e-9) {
          status = 'lost';
          break;
        }
        const stepX = (syy * bx - sxy * by) / det;
        const stepY = (sxx * by - sxy * bx) / det;
        lx += stepX;
        ly += stepY;
        if (Math.abs(stepX) < epsilon && Math.abs(stepY) < epsilon) break;
        if (
          !Number.isFinite(lx) ||
          !Number.isFinite(ly) ||
          Math.abs(lx) > c.width ||
          Math.abs(ly) > c.height
        ) {
          status = 'lost';
          break;
        }
      }
      dx = lx / scale;
      dy = ly / scale;
    }

    const x2 = point.x + dx;
    const y2 = point.y + dy;
    if (status === 'ok' && (x2 < 0 || y2 < 0 || x2 >= curr.width || y2 >= curr.height)) {
      status = 'out-of-frame';
    }
    return { x: point.x, y: point.y, x2, y2, dx, dy, status, error };
  });
}

export interface LKMotion {
  dx: number;
  dy: number;
  confidence: number;
  tracks: TrackedPoint[];
  inliers: TrackedPoint[];
}

/** Detect corners in prev, track them, and take the median motion. */
export function estimateLKMotion(
  prev: Frame,
  curr: Frame,
  opts: DetectOptions & TrackOptions & { maxError?: number } = {},
): LKMotion {
  const features = detectFeatures(prev, opts);
  if (features.length === 0) {
    return { dx: 0, dy: 0, confidence: 0, tracks: [], inliers: [] };
  }
  const tracks = trackFeatures(prev, curr, features, opts);
  const maxError = opts.maxError ?? 24;
  const ok = tracks.filter((t) => t.status === 'ok' && t.error <= maxError);
  if (ok.length === 0) {
    return { dx: 0, dy: 0, confidence: 0, tracks, inliers: [] };
  }
  const medDx = median(ok.map((t) => t.dx));
  const medDy = median(ok.map((t) => t.dy));
  let inliers = ok.filter((t) => Math.abs(t.dx - medDx) <= 1.5 && Math.abs(t.dy - medDy) <= 1.5);
  if (inliers.length === 0) inliers = ok;

  const dx = median(inliers.map((t) => t.dx));
  const dy = median(inliers.map((t) => t.dy));
  const meanError = inliers.reduce((s, t) => s + t.error, 0) / inliers.length;
  const inlierRatio = inliers.length / tracks.length;
  const quality = clamp(1 - meanError / 32, 0, 1);
  // A handful of corners is a guess; a few dozen agreeing is a measurement.
  const support = clamp(inliers.length / 24, 0, 1);
  const confidence = clamp(inlierRatio * support * (0.35 + 0.65 * quality), 0, 1);
  return { dx, dy, confidence, tracks, inliers };
}
