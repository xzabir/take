// Pyramidal block matching with sub-pixel parabolic refinement.
//
// Each block of the previous frame is searched in the current frame,
// coarse-to-fine: an exhaustive search at the top of the pyramid (where
// a 24px move is a 3px move), then a small refinement window at each
// finer level around the propagated estimate. Cost is mean absolute
// difference. Flat blocks are skipped — sky matches anywhere, and a
// confident wrong answer is worse than no answer.
//
// Sign convention (shared across Take): dx, dy describe how the image
// *content* moved, curr(x, y) ~= prev(x - dx, y - dy). Content shifting
// right gives dx > 0; a camera panning right moves content left.

import type { Frame } from './types';
import { buildPyramid, clamp, median, type PyramidLevel } from './pyramid';

export interface BlockMatchOptions {
  /** Block edge in pixels at full resolution. Default 16. */
  blockSize?: number;
  /** Grid spacing between block centres. Default: blockSize. */
  stride?: number;
  /** Largest motion to look for, in full-res pixels. Default 32. */
  searchRadius?: number;
  /** Pyramid depth cap. Default: as deep as the frame allows (max 5). */
  levels?: number;
  /** Blocks flatter than this (std-dev of luminance) are skipped. Default 5. */
  minStdDev?: number;
  /** Matches with mean absolute error above this are dropped. Default 32. */
  maxError?: number;
}

export interface BlockMatch {
  /** Block centre in the previous frame, full-res pixels. */
  x: number;
  y: number;
  /** Content displacement to the current frame, sub-pixel. */
  dx: number;
  dy: number;
  /** Mean absolute difference at the best match (0 = identical). */
  error: number;
}

export interface BlockMotion {
  dx: number;
  dy: number;
  /** 0..1. 0 when nothing trackable was found. */
  confidence: number;
  matches: BlockMatch[];
  /** Matches agreeing with the median motion (the background). */
  inliers: BlockMatch[];
}

/** Mean absolute difference between a prev patch and a curr patch. */
function patchCost(
  prev: PyramidLevel,
  curr: PyramidLevel,
  px: number,
  py: number,
  qx: number,
  qy: number,
  half: number,
  step: number,
  bestSoFar: number,
): number {
  // Patch must lie fully inside both frames; otherwise not a candidate.
  if (
    px - half < 0 ||
    py - half < 0 ||
    px + half >= prev.width ||
    py + half >= prev.height ||
    qx - half < 0 ||
    qy - half < 0 ||
    qx + half >= curr.width ||
    qy + half >= curr.height
  ) {
    return Infinity;
  }
  let sum = 0;
  let count = 0;
  for (let y = -half; y <= half; y += step) {
    const prow = (py + y) * prev.width + px;
    const qrow = (qy + y) * curr.width + qx;
    for (let x = -half; x <= half; x += step) {
      sum += Math.abs(prev.data[prow + x] - curr.data[qrow + x]);
      count++;
    }
    // Early exit: already worse than the incumbent, normalised.
    if (sum / count >= bestSoFar) return sum / count;
  }
  return sum / count;
}

/**
 * Vertex of the parabola through (-1, cm), (0, c0), (+1, cp), clamped to
 * [-1, 1]. This is the standard sub-pixel trick: the true minimum of a
 * smooth cost surface sits between integer samples, and three samples
 * pin down where. A flat or convex-up triple gives 0.
 */
export function parabolicOffset(cm: number, c0: number, cp: number): number {
  const denom = cm - 2 * c0 + cp;
  if (!(denom > 1e-12) || !Number.isFinite(cm) || !Number.isFinite(cp)) return 0;
  return clamp((0.5 * (cm - cp)) / denom, -1, 1);
}

export function matchBlocks(prev: Frame, curr: Frame, opts: BlockMatchOptions = {}): BlockMatch[] {
  if (prev.width !== curr.width || prev.height !== curr.height) {
    throw new RangeError('frames must have the same dimensions');
  }
  const blockSize = opts.blockSize ?? 16;
  const stride = opts.stride ?? blockSize;
  const searchRadius = opts.searchRadius ?? 32;
  const minStdDev = opts.minStdDev ?? 5;
  const maxError = opts.maxError ?? 32;

  const prevPyr = buildPyramid(prev, opts.levels);
  const currPyr = buildPyramid(curr, opts.levels);
  const depth = Math.min(prevPyr.length, currPyr.length);
  const top = depth - 1;

  const half0 = Math.floor(blockSize / 2);
  const matches: BlockMatch[] = [];

  for (let cy = half0 + 1; cy + half0 < prev.height; cy += stride) {
    for (let cx = half0 + 1; cx + half0 < prev.width; cx += stride) {
      // Texture check at full resolution.
      const fine = prevPyr[0];
      let mean = 0;
      let count = 0;
      for (let y = cy - half0; y <= cy + half0; y += 2) {
        for (let x = cx - half0; x <= cx + half0; x += 2) {
          mean += fine.data[y * fine.width + x];
          count++;
        }
      }
      mean /= count;
      let variance = 0;
      for (let y = cy - half0; y <= cy + half0; y += 2) {
        for (let x = cx - half0; x <= cx + half0; x += 2) {
          const d = fine.data[y * fine.width + x] - mean;
          variance += d * d;
        }
      }
      if (Math.sqrt(variance / count) < minStdDev) continue;

      // Coarse-to-fine search. (dx, dy) is in the current level's pixels.
      let dx = 0;
      let dy = 0;
      let bestCost = Infinity;
      for (let level = top; level >= 0; level--) {
        const p = prevPyr[level];
        const c = currPyr[level];
        const scale = p.scale;
        const px = Math.round(cx * scale);
        const py = Math.round(cy * scale);
        const half = Math.max(2, Math.round(half0 * scale));
        const step = half > 10 ? 2 : 1;
        // Exhaustive at the top; a +-2 window below it, since the
        // propagated estimate is already within a pixel or so.
        const radius = level === top ? Math.max(2, Math.ceil(searchRadius * scale)) : 2;
        let levelBest = Infinity;
        let levelDx = dx;
        let levelDy = dy;
        for (let oy = -radius; oy <= radius; oy++) {
          for (let ox = -radius; ox <= radius; ox++) {
            const candX = dx + ox;
            const candY = dy + oy;
            // Stay inside the promised search radius (full-res terms).
            if (
              Math.abs(candX / scale) > searchRadius + 1 ||
              Math.abs(candY / scale) > searchRadius + 1
            ) {
              continue;
            }
            const cost = patchCost(p, c, px, py, px + candX, py + candY, half, step, levelBest);
            if (cost < levelBest) {
              levelBest = cost;
              levelDx = candX;
              levelDy = candY;
            }
          }
        }
        if (!Number.isFinite(levelBest)) {
          bestCost = Infinity;
          break;
        }
        bestCost = levelBest;
        dx = levelDx;
        dy = levelDy;
        if (level > 0) {
          dx *= 2;
          dy *= 2;
        }
      }
      if (!Number.isFinite(bestCost) || bestCost > maxError) continue;

      // Sub-pixel refinement: parabola over the cost surface at the
      // integer optimum, one axis at a time.
      const p0 = prevPyr[0];
      const c0 = currPyr[0];
      const step0 = half0 > 10 ? 2 : 1;
      const costAt = (ox: number, oy: number) =>
        patchCost(p0, c0, cx, cy, cx + dx + ox, cy + dy + oy, half0, step0, Infinity);
      const subX = parabolicOffset(costAt(-1, 0), bestCost, costAt(1, 0));
      const subY = parabolicOffset(costAt(0, -1), bestCost, costAt(0, 1));

      matches.push({ x: cx, y: cy, dx: dx + subX, dy: dy + subY, error: bestCost });
    }
  }
  return matches;
}

/**
 * Dominant translation between two frames: median block motion, with
 * blocks that disagree (a crossing actor, a foreground pillar) treated
 * as outliers. The median is the whole trick — the camera is whatever
 * most of the frame agreed on.
 */
export function estimateBlockMotion(
  prev: Frame,
  curr: Frame,
  opts: BlockMatchOptions = {},
): BlockMotion {
  const matches = matchBlocks(prev, curr, opts);
  if (matches.length === 0) {
    return { dx: 0, dy: 0, confidence: 0, matches, inliers: [] };
  }
  const medDx = median(matches.map((m) => m.dx));
  const medDy = median(matches.map((m) => m.dy));
  let inliers = matches.filter(
    (m) => Math.abs(m.dx - medDx) <= 1.5 && Math.abs(m.dy - medDy) <= 1.5,
  );
  if (inliers.length === 0) inliers = matches;

  const dx = median(inliers.map((m) => m.dx));
  const dy = median(inliers.map((m) => m.dy));
  const meanError = inliers.reduce((s, m) => s + m.error, 0) / inliers.length;
  const inlierRatio = inliers.length / matches.length;
  const quality = clamp(1 - meanError / 40, 0, 1);
  const confidence = clamp(inlierRatio * (0.35 + 0.65 * quality), 0, 1);
  return { dx, dy, confidence, matches, inliers };
}
