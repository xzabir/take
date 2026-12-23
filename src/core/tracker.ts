// The tracker: block matching and Lucas-Kanade, pooled and medianed.
//
// Neither estimator is trustworthy alone on every shot. Block matching
// is blunt but hard to fool — it sees the whole frame. LK corners are
// precise to a fraction of a pixel but can all sit on the subject.
// So both run, every displacement vector they produce goes into one
// pool, and the median of the pool is the frame's motion. A moving
// actor contributes a minority of vectors in both methods and gets
// outvoted twice over. A homography fit over the LK correspondences
// adds rotation and scale when the corners support it.
//
// Sign convention follows types.ts: the returned CameraPath is camera
// displacement (+x camera right, +y camera down, rotation + clockwise
// as seen by the viewer). Internally the estimators measure image
// content, which moves the opposite way; the negation happens once,
// at accumulation. estimateFrameMotion exposes the raw content
// displacement, matching MotionEstimate in types.ts.

import type { CameraPath, CameraSample, Frame, MotionEstimate, TrackOptions } from './types';
import { estimateBlockMotion } from './blockmatch';
import { estimateHomographyRANSAC, homographyMotion } from './homography';
import { estimateLKMotion } from './lucas-kanade';
import { clamp, median } from './pyramid';

export interface TrackerOptions extends TrackOptions {
  levels?: number;
  windowSize?: number;
  /** Fit rotation/scale from LK correspondences. Default true. */
  estimateHomography?: boolean;
  /** Set false to run block matching only (faster, coarser). */
  useLucasKanade?: boolean;
  /** Set false to run LK only. */
  useBlockMatch?: boolean;
}

interface StepEstimate {
  dx: number;
  dy: number;
  rotation: number;
  scale: number;
  confidence: number;
}

function estimateStep(prev: Frame, curr: Frame, opts: TrackerOptions): StepEstimate {
  const vectors: { dx: number; dy: number }[] = [];
  const confidences: number[] = [];
  let blockDx = 0;
  let blockDy = 0;
  let blockConfidence = 0;
  let lkDx = 0;
  let lkDy = 0;
  let lkConfidence = 0;
  let rotation = 0;
  let scale = 1;
  let homographyConfidence = 0;

  if (opts.useBlockMatch !== false) {
    const block = estimateBlockMotion(prev, curr, {
      blockSize: opts.blockSize,
      searchRadius: opts.searchRadius,
      levels: opts.levels,
    });
    blockDx = block.dx;
    blockDy = block.dy;
    blockConfidence = block.confidence;
    if (block.confidence > 0) {
      for (const m of block.inliers) vectors.push({ dx: m.dx, dy: m.dy });
      confidences.push(block.confidence);
    }
  }

  if (opts.useLucasKanade !== false) {
    const lk = estimateLKMotion(prev, curr, {
      maxFeatures: opts.maxFeatures ?? 160,
      windowSize: opts.windowSize,
      levels: opts.levels,
      // Seed LK with the block estimate when we have one: corners then
      // only need to refine, not to find, the motion.
      initialGuess: blockConfidence > 0.2 ? { dx: blockDx, dy: blockDy } : undefined,
    });
    lkDx = lk.dx;
    lkDy = lk.dy;
    lkConfidence = lk.confidence;
    if (lk.confidence > 0) {
      for (const t of lk.inliers) vectors.push({ dx: t.dx, dy: t.dy });
      confidences.push(lk.confidence);
    }

    if (opts.estimateHomography !== false && lk.inliers.length >= 12) {
      const fit = estimateHomographyRANSAC(
        lk.inliers.map((t) => ({ x: t.x, y: t.y })),
        lk.inliers.map((t) => ({ x: t.x2, y: t.y2 })),
        { iterations: 64, threshold: 1.5 },
      );
      if (fit && fit.inlierRatio >= 0.5) {
        const motion = homographyMotion(fit.H, prev.width, prev.height);
        // Sanity bounds: a wild homography from near-degenerate
        // corners must not bend the path. Real per-frame roll/zoom in
        // a shot is small.
        if (Math.abs(motion.rotation) < 0.2 && motion.scale > 0.8 && motion.scale < 1.25) {
          rotation = motion.rotation;
          scale = motion.scale;
          homographyConfidence = fit.confidence;
        }
      }
    }
  }

  if (vectors.length === 0) {
    return { dx: 0, dy: 0, rotation: 0, scale: 1, confidence: 0 };
  }

  // Median of the pooled vectors, then a trimmed mean of the vectors
  // that agree with it — the median rejects the subject, the trimmed
  // mean recovers sub-pixel precision the median alone would quantise.
  const medDx = median(vectors.map((v) => v.dx));
  const medDy = median(vectors.map((v) => v.dy));
  const agreeing = vectors.filter(
    (v) => Math.abs(v.dx - medDx) <= 1.25 && Math.abs(v.dy - medDy) <= 1.25,
  );
  const pool = agreeing.length > 0 ? agreeing : vectors;
  // The pool median decides *which* vectors are the background. For the
  // value itself, LK corners are the more precise instrument (block
  // matches carry a small parabolic-refinement bias), so when both
  // methods agree the LK estimate is weighted double. When they
  // disagree outright, the more confident one wins alone.
  let dx = pool.reduce((s, v) => s + v.dx, 0) / pool.length;
  let dy = pool.reduce((s, v) => s + v.dy, 0) / pool.length;
  if (blockConfidence > 0 && lkConfidence > 0) {
    const disagreement = Math.hypot(blockDx - lkDx, blockDy - lkDy);
    if (disagreement <= 2) {
      const wb = blockConfidence;
      const wl = 2 * lkConfidence;
      dx = (wb * blockDx + wl * lkDx) / (wb + wl);
      dy = (wb * blockDy + wl * lkDy) / (wb + wl);
    } else if (lkConfidence >= blockConfidence) {
      dx = lkDx;
      dy = lkDy;
    } else {
      dx = blockDx;
      dy = blockDy;
    }
  } else if (lkConfidence > 0) {
    dx = lkDx;
    dy = lkDy;
  } else if (blockConfidence > 0) {
    dx = blockDx;
    dy = blockDy;
  }

  const inlierRatio = pool.length / vectors.length;
  const baseConfidence =
    confidences.length > 0 ? confidences.reduce((s, c) => s + c, 0) / confidences.length : 0;
  // When both methods ran and disagree, something in the shot is
  // fooling one of them; say so in the confidence rather than hiding it.
  let agreement = 1;
  if (blockConfidence > 0 && lkConfidence > 0) {
    const disagreement = Math.hypot(blockDx - lkDx, blockDy - lkDy);
    agreement = clamp(1 - disagreement / 4, 0.25, 1);
  }
  const confidence = clamp(baseConfidence * (0.5 + 0.5 * inlierRatio) * agreement, 0, 1);

  return {
    dx,
    dy,
    rotation: homographyConfidence > 0 ? rotation : 0,
    scale: homographyConfidence > 0 ? scale : 1,
    confidence,
  };
}

/**
 * Frame-to-frame motion between two frames, as a MotionEstimate:
 * dx/dy are image-content displacement (negate for camera motion),
 * rotation is camera roll change (+ clockwise), scale > 1 is a
 * push-in. This is the per-step unit estimateMotion accumulates.
 */
export function estimateFrameMotion(
  prev: Frame,
  curr: Frame,
  opts: TrackerOptions = {},
): MotionEstimate {
  const step = estimateStep(prev, curr, opts);
  return {
    dx: step.dx,
    dy: step.dy,
    // Content rotation is the negative of camera roll.
    rotation: -step.rotation,
    scale: step.scale,
    confidence: step.confidence,
  };
}

/**
 * Estimate the camera path of a shot from its frames.
 *
 * @param frames Grayscale frames in order, same size (types.ts Frame).
 * @param fps    Frame rate for sample times. Default 24, or opts.fps.
 *               An options object may be passed here instead.
 * @returns CameraPath with one sample per frame; frame 0 is the
 *          origin. Samples whose step confidence falls below
 *          opts.minConfidence hold the previous position rather than
 *          trusting a guess, and keep their low confidence so
 *          downstream code can see the gap.
 */
export function estimateMotion(
  frames: Frame[],
  fps: number | TrackerOptions = 24,
  opts: TrackerOptions = {},
): CameraPath {
  if (typeof fps === 'object') {
    opts = fps;
    fps = opts.fps ?? 24;
  }
  const rate = fps > 0 ? fps : 24;
  const width = frames[0]?.width ?? 0;
  const height = frames[0]?.height ?? 0;
  if (!Array.isArray(frames) || frames.length === 0) {
    return { samples: [], fps: rate, width, height };
  }
  const minConfidence = opts.minConfidence ?? 0;
  const samples: CameraSample[] = [{ time: 0, x: 0, y: 0, rotation: 0, scale: 1, confidence: 1 }];
  let x = 0;
  let y = 0;
  let rotation = 0;
  let scale = 1;
  for (let i = 1; i < frames.length; i++) {
    const prev = frames[i - 1];
    const curr = frames[i];
    if (prev.width !== curr.width || prev.height !== curr.height) {
      throw new RangeError(`frame ${i} has different dimensions than frame ${i - 1}`);
    }
    const step = estimateStep(prev, curr, opts);
    if (step.confidence >= minConfidence && step.confidence > 0) {
      // Content displacement -> camera displacement: negate x/y and
      // roll; scale is the same either way round.
      x -= step.dx;
      y -= step.dy;
      rotation -= step.rotation;
      scale *= step.scale;
    }
    samples.push({
      time: i / rate,
      x,
      y,
      rotation,
      scale,
      confidence: step.confidence,
    });
  }
  return { samples, fps: rate, width, height };
}
