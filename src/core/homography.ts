// Homography estimation: normalised DLT inside a deterministic RANSAC.
//
// A homography is the right model when the camera rotates or zooms, or
// the scene is roughly planar: it maps points between frames with
// rotation, scale and perspective, where a pure translation cannot.
// Translation is the special case H = [1 0 dx; 0 1 dy; 0 0 1].
//
// RANSAC sampling uses a seeded generator, so the same correspondences
// always produce the same answer — no run-to-run jitter in an export.

import { clamp } from './pyramid';

export interface Point2 {
  x: number;
  y: number;
}

/** Row-major 3x3 matrix, normalised so H[8] = 1 when possible. */
export type Mat3 = [number, number, number, number, number, number, number, number, number];

export const IDENTITY: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

/** Small deterministic PRNG (mulberry32). Seed in, same sequence out. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function applyHomography(H: Mat3, p: Point2): Point2 {
  const w = H[6] * p.x + H[7] * p.y + H[8];
  return {
    x: (H[0] * p.x + H[1] * p.y + H[2]) / w,
    y: (H[3] * p.x + H[4] * p.y + H[5]) / w,
  };
}

export function multiplyHomography(a: Mat3, b: Mat3): Mat3 {
  const out = new Array(9).fill(0) as Mat3;
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      out[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
    }
  }
  return normaliseScale(out);
}

export function invertHomography(H: Mat3): Mat3 | null {
  const [a, b, c, d, e, f, g, h, i] = H;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-15) return null;
  const inv: Mat3 = [
    A / det,
    (c * h - b * i) / det,
    (b * f - c * e) / det,
    B / det,
    (a * i - c * g) / det,
    (c * d - a * f) / det,
    C / det,
    (b * g - a * h) / det,
    (a * e - b * d) / det,
  ];
  return normaliseScale(inv);
}

function normaliseScale(H: Mat3): Mat3 {
  const s = Math.abs(H[8]) > 1e-12 ? H[8] : Math.hypot(...H) || 1;
  return H.map((v) => v / s) as Mat3;
}

/** Hartley normalisation: centroid to origin, mean distance sqrt(2). */
function normaliser(points: Point2[]): { T: Mat3; points: Point2[] } {
  const n = points.length;
  let cx = 0;
  let cy = 0;
  for (const p of points) {
    cx += p.x;
    cy += p.y;
  }
  cx /= n;
  cy /= n;
  let meanDist = 0;
  for (const p of points) meanDist += Math.hypot(p.x - cx, p.y - cy);
  meanDist /= n;
  const s = meanDist > 1e-12 ? Math.SQRT2 / meanDist : 1;
  const T: Mat3 = [s, 0, -s * cx, 0, s, -s * cy, 0, 0, 1];
  return {
    T,
    points: points.map((p) => ({ x: s * (p.x - cx), y: s * (p.y - cy) })),
  };
}

/**
 * Smallest-eigenvalue eigenvector of a symmetric matrix, by cyclic
 * Jacobi rotations. 9x9 here, so a few sweeps converge to machine
 * precision; no dependency on a linear-algebra library.
 */
function smallestEigenvector(input: number[][]): number[] {
  const n = input.length;
  const a = input.map((row) => [...row]);
  const v: number[][] = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)),
  );
  let diagScale = 0;
  for (let i = 0; i < n; i++) diagScale += Math.abs(a[i][i]);
  for (let sweep = 0; sweep < 60; sweep++) {
    let off = 0;
    for (let p = 0; p < n; p++) {
      for (let q = p + 1; q < n; q++) off += a[p][q] * a[p][q];
    }
    if (off < 1e-20 * diagScale * diagScale + 1e-30) break;
    for (let p = 0; p < n - 1; p++) {
      for (let q = p + 1; q < n; q++) {
        if (Math.abs(a[p][q]) < 1e-18) continue;
        const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const s = t * c;
        for (let k = 0; k < n; k++) {
          const akp = a[k][p];
          const akq = a[k][q];
          a[k][p] = c * akp - s * akq;
          a[k][q] = s * akp + c * akq;
        }
        for (let k = 0; k < n; k++) {
          const apk = a[p][k];
          const aqk = a[q][k];
          a[p][k] = c * apk - s * aqk;
          a[q][k] = s * apk + c * aqk;
        }
        for (let k = 0; k < n; k++) {
          const vkp = v[k][p];
          const vkq = v[k][q];
          v[k][p] = c * vkp - s * vkq;
          v[k][q] = s * vkp + c * vkq;
        }
      }
    }
  }
  let minIndex = 0;
  for (let i = 1; i < n; i++) {
    if (a[i][i] < a[minIndex][minIndex]) minIndex = i;
  }
  return v.map((row) => row[minIndex]);
}

/**
 * Direct Linear Transform: the homography mapping src -> dst in the
 * least-squares (algebraic) sense. Needs at least 4 correspondences.
 * Returns null for degenerate input (all points collinear, etc.).
 */
export function computeHomography(src: Point2[], dst: Point2[]): Mat3 | null {
  if (src.length !== dst.length || src.length < 4) return null;
  const ns = normaliser(src);
  const nd = normaliser(dst);

  // Build A^T A directly; each correspondence contributes two rows.
  const ata: number[][] = Array.from({ length: 9 }, () => new Array(9).fill(0));
  const addRow = (row: number[]) => {
    for (let i = 0; i < 9; i++) {
      if (row[i] === 0) continue;
      for (let j = 0; j < 9; j++) ata[i][j] += row[i] * row[j];
    }
  };
  for (let i = 0; i < src.length; i++) {
    const { x, y } = ns.points[i];
    const { x: u, y: v } = nd.points[i];
    addRow([-x, -y, -1, 0, 0, 0, u * x, u * y, u]);
    addRow([0, 0, 0, -x, -y, -1, v * x, v * y, v]);
  }
  const h = smallestEigenvector(ata);
  if (!h.every(Number.isFinite)) return null;
  const Hn = h as Mat3;
  const ndInv = invertHomography(nd.T);
  if (!ndInv) return null;
  // Denormalise: H = T_dst^-1 * Hn * T_src.
  const H = multiplyHomography(multiplyHomography(ndInv, Hn), ns.T);
  return H.every(Number.isFinite) ? H : null;
}

export interface RansacOptions {
  iterations?: number;
  /** Inlier threshold: reprojection error in pixels. Default 2. */
  threshold?: number;
  seed?: number;
}

export interface HomographyEstimate {
  H: Mat3;
  /** Indices into the input arrays. */
  inliers: number[];
  inlierRatio: number;
  /** RMS reprojection error over inliers, pixels. */
  rms: number;
  confidence: number;
}

export function estimateHomographyRANSAC(
  src: Point2[],
  dst: Point2[],
  opts: RansacOptions = {},
): HomographyEstimate | null {
  if (src.length !== dst.length || src.length < 4) return null;
  const iterations = opts.iterations ?? 256;
  const threshold = opts.threshold ?? 2;
  const random = seededRandom(opts.seed ?? 0x5eed);
  const n = src.length;

  const errorsFor = (H: Mat3): number[] =>
    src.map((p, i) => {
      const q = applyHomography(H, p);
      return Math.hypot(q.x - dst[i].x, q.y - dst[i].y);
    });

  let best: { H: Mat3; inliers: number[]; score: number } | null = null;
  const sampleCount = n === 4 ? 1 : iterations;
  for (let iter = 0; iter < sampleCount; iter++) {
    // Four distinct indices, drawn deterministically.
    const idx = new Set<number>();
    while (idx.size < 4) idx.add(Math.floor(random() * n));
    const sample = [...idx];
    const H = computeHomography(
      sample.map((i) => src[i]),
      sample.map((i) => dst[i]),
    );
    if (!H) continue;
    const errors = errorsFor(H);
    const inliers: number[] = [];
    let score = 0;
    for (let i = 0; i < n; i++) {
      if (errors[i] <= threshold) {
        inliers.push(i);
        // Prefer more inliers; break ties toward tighter fits.
        score += 1 - errors[i] / (threshold * 4);
      }
    }
    if (!best || score > best.score) best = { H, inliers, score };
    if (best.inliers.length === n) break;
    // A consensus this large after a fair number of draws is not going
    // to be beaten; stop early and spend the time on the refit.
    if (iter >= 31 && best.inliers.length >= 0.92 * n) break;
  }
  if (!best || best.inliers.length < 4) return null;

  // Refit on all inliers (least squares over the consensus set), then
  // recount once — the refit usually pulls a few borderline points in.
  let H = best.H;
  let inliers = best.inliers;
  for (let pass = 0; pass < 2; pass++) {
    const refit = computeHomography(
      inliers.map((i) => src[i]),
      inliers.map((i) => dst[i]),
    );
    if (!refit) break;
    H = refit;
    const errors = errorsFor(H);
    const next = errors.map((e, i) => (e <= threshold ? i : -1)).filter((i) => i >= 0);
    if (next.length < 4 || next.length === inliers.length) {
      if (next.length >= 4) inliers = next;
      break;
    }
    inliers = next;
  }

  const errors = errorsFor(H);
  const rms = Math.sqrt(inliers.reduce((s, i) => s + errors[i] * errors[i], 0) / inliers.length);
  const inlierRatio = inliers.length / n;
  const confidence = clamp(inlierRatio * clamp(1 - rms / (threshold * 2), 0, 1), 0, 1);
  return { H, inliers, inlierRatio, rms, confidence };
}

export interface HomographyMotion {
  /** Displacement of the frame centre, pixels (content motion). */
  dx: number;
  dy: number;
  /** In-plane rotation, radians. Positive = content rotated clockwise
   *  in image coordinates (y down). */
  rotation: number;
  /** Uniform scale factor; > 1 means content grew (push-in). */
  scale: number;
}

/** Read translation / rotation / scale back out of a homography. */
export function homographyMotion(H: Mat3, width: number, height: number): HomographyMotion {
  const centre = { x: width / 2, y: height / 2 };
  const moved = applyHomography(H, centre);
  // Local Jacobian at the centre captures rotation and scale without
  // the perspective terms confusing the reading.
  const eps = 1;
  const px = applyHomography(H, { x: centre.x + eps, y: centre.y });
  const py = applyHomography(H, { x: centre.x, y: centre.y + eps });
  const j00 = (px.x - moved.x) / eps;
  const j10 = (px.y - moved.y) / eps;
  const j01 = (py.x - moved.x) / eps;
  const j11 = (py.y - moved.y) / eps;
  const det = j00 * j11 - j01 * j10;
  return {
    dx: moved.x - centre.x,
    dy: moved.y - centre.y,
    rotation: Math.atan2(j10 - j01, j00 + j11),
    scale: Math.sqrt(Math.abs(det)),
  };
}
