// Homography estimation against known transforms.
//
// Points are pushed through a chosen H to make correspondences, so
// recovery can be checked exactly: reprojection RMS at machine
// precision for clean points, and RANSAC keeping the inliers while
// throwing the planted outliers away.

import { describe, expect, it } from 'vitest';

import {
  applyHomography,
  computeHomography,
  estimateHomographyRANSAC,
  homographyMotion,
  IDENTITY,
  invertHomography,
  multiplyHomography,
  seededRandom,
  type Mat3,
  type Point2,
} from '../src/core/homography';

// A plausible inter-frame transform: slight rotation/scale, a dozen
// pixels of translation, a whisper of perspective.
const TRUE_H: Mat3 = [1.02, 0.03, 12, -0.02, 0.98, -7, 0.0004, -0.0003, 1];

function gridPoints(): Point2[] {
  const points: Point2[] = [];
  for (let row = 0; row < 5; row++) {
    for (let col = 0; col < 6; col++) {
      points.push({ x: 20 + col * 40, y: 15 + row * 35 });
    }
  }
  return points;
}

function reprojectionRms(H: Mat3, src: Point2[], dst: Point2[]): number {
  const squared = src.map((p, i) => {
    const q = applyHomography(H, p);
    return (q.x - dst[i]!.x) ** 2 + (q.y - dst[i]!.y) ** 2;
  });
  return Math.sqrt(squared.reduce((sum, v) => sum + v, 0) / squared.length);
}

describe('computeHomography', () => {
  it('recovers a known transform from clean correspondences', () => {
    const src = gridPoints();
    const dst = src.map((p) => applyHomography(TRUE_H, p));

    const H = computeHomography(src, dst);
    expect(H).not.toBeNull();
    expect(reprojectionRms(H!, src, dst)).toBeLessThan(1e-6);
    // Normalised to H[8] = 1, the entries themselves come back.
    H!.forEach((value, i) => expect(value).toBeCloseTo(TRUE_H[i]!, 6));
  });

  it('recovers identity and pure translation as special cases', () => {
    const src = gridPoints();

    const identity = computeHomography(src, src);
    expect(identity).not.toBeNull();
    identity!.forEach((value, i) => expect(value).toBeCloseTo(IDENTITY[i]!, 9));

    const shift: Mat3 = [1, 0, -14, 0, 1, 9, 0, 0, 1];
    const dst = src.map((p) => applyHomography(shift, p));
    const H = computeHomography(src, dst);
    expect(H).not.toBeNull();
    H!.forEach((value, i) => expect(value).toBeCloseTo(shift[i]!, 9));
  });

  it('works from the minimum four correspondences', () => {
    const src: Point2[] = [
      { x: 10, y: 10 },
      { x: 150, y: 20 },
      { x: 140, y: 80 },
      { x: 20, y: 75 },
    ];
    const dst = src.map((p) => applyHomography(TRUE_H, p));
    const H = computeHomography(src, dst);
    expect(H).not.toBeNull();
    expect(reprojectionRms(H!, src, dst)).toBeLessThan(1e-6);
  });

  it('stays close when the points carry measurement noise', () => {
    const random = seededRandom(99);
    const src = gridPoints();
    const clean = src.map((p) => applyHomography(TRUE_H, p));
    const noisy = clean.map((p) => ({
      x: p.x + (random() - 0.5) * 0.6,
      y: p.y + (random() - 0.5) * 0.6,
    }));
    const H = computeHomography(src, noisy);
    expect(H).not.toBeNull();
    // Judged against the clean destinations: fitting noise exactly
    // would be the failure, not the goal.
    expect(reprojectionRms(H!, src, clean)).toBeLessThan(0.3);
  });

  it('returns null for too few or mismatched correspondences', () => {
    const three = gridPoints().slice(0, 3);
    expect(computeHomography(three, three)).toBeNull();
    expect(computeHomography(gridPoints(), three)).toBeNull();
    expect(computeHomography([], [])).toBeNull();
  });
});

describe('estimateHomographyRANSAC', () => {
  /** 30 true correspondences plus 14 planted mismatches. */
  function withOutliers(noise = 0) {
    const random = seededRandom(42);
    const src = gridPoints();
    const dst = src.map((p) => {
      const q = applyHomography(TRUE_H, p);
      return {
        x: q.x + (random() - 0.5) * 2 * noise,
        y: q.y + (random() - 0.5) * 2 * noise,
      };
    });
    const outlierIndices: number[] = [];
    for (let k = 0; k < 14; k++) {
      src.push({ x: random() * 240, y: random() * 180 });
      dst.push({ x: random() * 240, y: random() * 180 });
      outlierIndices.push(src.length - 1);
    }
    return { src, dst, outlierIndices };
  }

  it('rejects outliers and recovers the transform from the inliers', () => {
    const { src, dst, outlierIndices } = withOutliers();
    const estimate = estimateHomographyRANSAC(src, dst, { threshold: 1.5, seed: 5 });

    expect(estimate).not.toBeNull();
    expect(estimate!.inliers).toHaveLength(30);
    for (const index of outlierIndices) {
      expect(estimate!.inliers).not.toContain(index);
    }
    expect(estimate!.inlierRatio).toBeCloseTo(30 / 44, 9);
    expect(estimate!.rms).toBeLessThan(1e-6);
    expect(reprojectionRms(estimate!.H, src.slice(0, 30), dst.slice(0, 30))).toBeLessThan(1e-6);
    estimate!.H.forEach((value, i) => expect(value).toBeCloseTo(TRUE_H[i]!, 6));
  });

  it('rejects outliers when the inliers are noisy too', () => {
    const { src, dst, outlierIndices } = withOutliers(0.2);
    const estimate = estimateHomographyRANSAC(src, dst, { threshold: 1.5, seed: 5 });

    expect(estimate).not.toBeNull();
    expect(estimate!.inliers.length).toBeGreaterThanOrEqual(28);
    const keptOutliers = estimate!.inliers.filter((i) => outlierIndices.includes(i));
    expect(keptOutliers).toHaveLength(0);
    const clean = src.slice(0, 30).map((p) => applyHomography(TRUE_H, p));
    expect(reprojectionRms(estimate!.H, src.slice(0, 30), clean)).toBeLessThan(0.2);
  });

  it('is deterministic for a given seed', () => {
    const { src, dst } = withOutliers(0.2);
    const a = estimateHomographyRANSAC(src, dst, { seed: 7 });
    const b = estimateHomographyRANSAC(src, dst, { seed: 7 });
    expect(a).toEqual(b);
  });

  it('returns null below four correspondences', () => {
    const three = gridPoints().slice(0, 3);
    expect(estimateHomographyRANSAC(three, three)).toBeNull();
    expect(estimateHomographyRANSAC([], [])).toBeNull();
  });
});

describe('homography algebra', () => {
  it('apply then invert returns the original point', () => {
    const inverse = invertHomography(TRUE_H);
    expect(inverse).not.toBeNull();
    for (const p of gridPoints()) {
      const roundTrip = applyHomography(inverse!, applyHomography(TRUE_H, p));
      expect(roundTrip.x).toBeCloseTo(p.x, 9);
      expect(roundTrip.y).toBeCloseTo(p.y, 9);
    }
  });

  it('multiplying by identity changes nothing; composition applies in order', () => {
    multiplyHomography(TRUE_H, IDENTITY).forEach((value, i) =>
      expect(value).toBeCloseTo(TRUE_H[i]!, 12),
    );
    const shift: Mat3 = [1, 0, 5, 0, 1, -3, 0, 0, 1];
    const composed = multiplyHomography(shift, TRUE_H);
    const p = { x: 80, y: 45 };
    const viaComposed = applyHomography(composed, p);
    const viaSteps = applyHomography(shift, applyHomography(TRUE_H, p));
    expect(viaComposed.x).toBeCloseTo(viaSteps.x, 9);
    expect(viaComposed.y).toBeCloseTo(viaSteps.y, 9);
  });

  it('reads translation, rotation and scale back out of a transform', () => {
    const translation = homographyMotion([1, 0, 6, 0, 1, -4, 0, 0, 1], 160, 90);
    expect(translation.dx).toBeCloseTo(6, 9);
    expect(translation.dy).toBeCloseTo(-4, 9);
    expect(translation.rotation).toBeCloseTo(0, 9);
    expect(translation.scale).toBeCloseTo(1, 9);

    const angle = 0.05;
    const zoom = 1.1;
    const cos = Math.cos(angle) * zoom;
    const sin = Math.sin(angle) * zoom;
    // Rotation about the frame centre, so dx/dy stay ~0.
    const cx = 80;
    const cy = 45;
    const H: Mat3 = [
      cos,
      -sin,
      cx - cos * cx + sin * cy,
      sin,
      cos,
      cy - sin * cx - cos * cy,
      0,
      0,
      1,
    ];
    const motion = homographyMotion(H, 160, 90);
    expect(motion.dx).toBeCloseTo(0, 6);
    expect(motion.dy).toBeCloseTo(0, 6);
    expect(motion.rotation).toBeCloseTo(angle, 6);
    expect(motion.scale).toBeCloseTo(zoom, 6);
  });
});
