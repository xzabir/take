// Tracker accuracy against synthetic ground truth.
//
// Every shot here is generated with a known camera path
// (core/synth), so the assertions are measurements, not vibes:
// integer shifts should come back exact, fractional shifts should
// land well inside half a pixel, and a handheld wander should be
// followed closely enough that the accumulated path — the thing you
// actually export — stays honest.
//
// Sign convention (core/types): estimateMotion returns camera
// displacement (+x camera right, +y camera down), which is what the
// synthetic ground truth records, so the two compare directly.
// estimateFrameMotion is the raw per-step unit and reports
// image-content displacement, the negation: camera right means the
// picture slid left.

import { describe, expect, it } from 'vitest';

import { estimateFrameMotion, estimateMotion } from '../src/core/tracker';
import { generateSyntheticShot, handheldPath } from '../src/core/synth';
import type { Frame } from '../src/core/types';

const W = 160;
const H = 90;
// Tracking a few dozen frames takes seconds, not milliseconds.
const SLOW = 30_000;

/** Two frames with the camera moved exactly (dx, dy) between them. */
function shiftedPair(dx: number, dy: number, seed = 11): Frame[] {
  return generateSyntheticShot({
    frames: 2,
    w: W,
    h: H,
    seed,
    path: [
      { x: 0, y: 0 },
      { x: dx, y: dy },
    ],
  }).frames;
}

const rms = (values: number[]): number =>
  Math.sqrt(values.reduce((sum, v) => sum + v * v, 0) / values.length);

const INTEGER_SHIFTS: [number, number][] = [
  [0, 0],
  [1, 0],
  [0, -7],
  [3, -2],
  [-2, -3],
  [4, 4],
  [-5, 4],
  [6, 0],
  [8, 6],
  [-8, -6],
];

describe('estimateFrameMotion: integer shifts', () => {
  it(
    'recovers whole-pixel camera shifts exactly',
    () => {
      for (const [dx, dy] of INTEGER_SHIFTS) {
        const [prev, curr] = shiftedPair(dx, dy);
        const step = estimateFrameMotion(prev!, curr!);
        // Content displacement is the negation of the camera move.
        expect(Math.abs(step.dx + dx), `dx for camera shift ${dx},${dy}`).toBeLessThan(0.01);
        expect(Math.abs(step.dy + dy), `dy for camera shift ${dx},${dy}`).toBeLessThan(0.01);
        expect(step.confidence).toBeGreaterThan(0.5);
        expect(step.confidence).toBeLessThanOrEqual(1);
        expect(step.scale).toBeCloseTo(1, 2);
        expect(step.rotation).toBeCloseTo(0, 2);
      }
    },
    SLOW,
  );

  it(
    'recovers them exactly with either estimator alone, too',
    () => {
      // Block matching quantises to whole pixels, which is exact
      // here by construction; Lucas-Kanade has no excuse either.
      // The pool is only worth having if neither half drags it.
      for (const opts of [{ useBlockMatch: false }, { useLucasKanade: false }]) {
        for (const [dx, dy] of INTEGER_SHIFTS) {
          const [prev, curr] = shiftedPair(dx, dy);
          const step = estimateFrameMotion(prev!, curr!, opts);
          expect(Math.hypot(step.dx + dx, step.dy + dy)).toBeLessThan(0.01);
        }
      }
    },
    SLOW,
  );
});

describe('estimateFrameMotion: sub-pixel shifts', () => {
  it(
    'lands fractional shifts with RMS error under half a pixel',
    () => {
      const shifts: [number, number][] = [
        [0.4, 0.2],
        [-0.6, -0.3],
        [0.25, -0.75],
        [1.1, 1.9],
        [-1.3, 0.7],
        [2.6, -1.4],
        [-3.5, -2.5],
        [5.2, 3.8],
      ];
      const errors = shifts.map(([dx, dy]) => {
        const [prev, curr] = shiftedPair(dx, dy);
        const step = estimateFrameMotion(prev!, curr!);
        return Math.hypot(step.dx + dx, step.dy + dy);
      });
      // Measured RMS on this fixture is ~0.04px; the bound is the
      // half-pixel promise, with headroom for estimator tweaks.
      expect(rms(errors)).toBeLessThan(0.5);
      expect(Math.max(...errors)).toBeLessThan(0.5);
    },
    SLOW,
  );

  it(
    'keeps sub-pixel accuracy under sensor noise',
    () => {
      const shot = generateSyntheticShot({
        frames: 2,
        w: W,
        h: H,
        seed: 11,
        noise: 3,
        path: [
          { x: 0, y: 0 },
          { x: 2.4, y: -1.6 },
        ],
      });
      const step = estimateFrameMotion(shot.frames[0]!, shot.frames[1]!);
      expect(Math.hypot(step.dx + 2.4, step.dy - 1.6)).toBeLessThan(0.5);
    },
    SLOW,
  );

  it(
    'is not dragged along by a subject moving against the camera',
    () => {
      // Camera moves (3, 1), so the background content slides
      // (-3, -1); a patch in the middle — the actor — slides the
      // other way. The median should outvote it.
      const background = shiftedPair(3, 1);
      const subject = shiftedPair(-4, -2);
      const composited = new Float32Array(background[1]!.data);
      const subjectData = subject[1]!.data;
      for (let y = 25; y < 65; y++) {
        for (let x = 50; x < 106; x++) {
          composited[y * W + x] = subjectData[y * W + x]!;
        }
      }
      const step = estimateFrameMotion(background[0]!, {
        width: W,
        height: H,
        data: composited,
      });
      expect(Math.hypot(step.dx + 3, step.dy + 1)).toBeLessThan(0.5);
    },
    SLOW,
  );
});

describe('estimateMotion: whole takes', () => {
  it(
    'follows a handheld path with sub-pixel RMS drift',
    () => {
      const frames = 40;
      const shot = generateSyntheticShot({
        frames,
        w: W,
        h: H,
        seed: 3,
        path: handheldPath(frames, { seed: 7 }),
      });
      const path = estimateMotion(shot.frames);
      const truth = shot.groundTruth.samples;

      expect(path.fps).toBe(24);
      expect(path.width).toBe(W);
      expect(path.height).toBe(H);
      expect(path.samples).toHaveLength(frames);
      expect(path.samples[0]).toEqual({
        time: 0,
        x: 0,
        y: 0,
        rotation: 0,
        scale: 1,
        confidence: 1,
      });

      const pathError = rms(
        path.samples.map((p, i) => Math.hypot(p.x - truth[i]!.x, p.y - truth[i]!.y)),
      );
      const stepError = rms(
        path.samples.slice(1).map((p, i) => {
          const prev = path.samples[i]!;
          return Math.hypot(
            p.x - prev.x - (truth[i + 1]!.x - truth[i]!.x),
            p.y - prev.y - (truth[i + 1]!.y - truth[i]!.y),
          );
        }),
      );
      // Per-step error is a few hundredths of a pixel; the path RMS
      // is what accumulation does to it over the take (~0.1px here).
      expect(stepError).toBeLessThan(0.1);
      expect(pathError).toBeLessThan(0.35);
      for (const sample of path.samples.slice(1)) {
        expect(sample.confidence).toBeGreaterThan(0.4);
        expect(sample.confidence).toBeLessThanOrEqual(1);
        expect(sample.scale).toBeGreaterThan(0.9);
        expect(sample.scale).toBeLessThan(1.1);
        expect(Math.abs(sample.rotation)).toBeLessThan(0.05);
      }
    },
    SLOW,
  );

  it(
    'accumulates a constant-velocity pan onto the truth',
    () => {
      const shot = generateSyntheticShot({
        frames: 11,
        w: W,
        h: H,
        seed: 5,
        path: (i) => ({ x: 2 * i, y: -i }),
      });
      const path = estimateMotion(shot.frames);
      const truth = shot.groundTruth.samples;
      const end = path.samples[path.samples.length - 1]!;
      expect(Math.abs(end.x - 20)).toBeLessThan(0.5);
      expect(Math.abs(end.y + 10)).toBeLessThan(0.5);
      expect(
        rms(path.samples.map((p, i) => Math.hypot(p.x - truth[i]!.x, p.y - truth[i]!.y))),
      ).toBeLessThan(0.25);
    },
    SLOW,
  );

  it(
    'reports a locked-off shot as still',
    () => {
      const shot = generateSyntheticShot({ frames: 4, w: W, h: H, seed: 4 });
      const frames = shot.frames.map(() => shot.frames[0]!);
      for (const sample of estimateMotion(frames).samples) {
        expect(Math.abs(sample.x)).toBeLessThan(0.05);
        expect(Math.abs(sample.y)).toBeLessThan(0.05);
      }
    },
    SLOW,
  );

  it(
    'timestamps samples at the given frame rate',
    () => {
      const shot = generateSyntheticShot({ frames: 3, w: W, h: H, seed: 2 });
      const path = estimateMotion(shot.frames, 30);
      expect(path.fps).toBe(30);
      expect(path.samples.map((s) => s.time)).toEqual([0, 1 / 30, 2 / 30]);
    },
    SLOW,
  );
});

describe('estimateMotion: degenerate input', () => {
  it('returns an empty path for no frames, the origin for one', () => {
    expect(estimateMotion([])).toEqual({ samples: [], fps: 24, width: 0, height: 0 });
    const single = estimateMotion(shiftedPair(0, 0).slice(0, 1));
    expect(single.samples).toEqual([{ time: 0, x: 0, y: 0, rotation: 0, scale: 1, confidence: 1 }]);
    expect(single.width).toBe(W);
    expect(single.height).toBe(H);
  });

  it('gives a flat frame zero confidence rather than inventing motion', () => {
    const flat: Frame = {
      width: W,
      height: H,
      data: new Float32Array(W * H).fill(0.5),
    };
    const step = estimateFrameMotion(flat, flat);
    expect(step.dx).toBe(0);
    expect(step.dy).toBe(0);
    expect(step.confidence).toBe(0);

    const held = estimateMotion([flat, flat]).samples[1]!;
    expect(held.x).toBe(0);
    expect(held.y).toBe(0);
    expect(held.confidence).toBe(0);
  });

  it('rejects frames that change size mid-take', () => {
    const [first] = shiftedPair(0, 0);
    const smaller: Frame = {
      width: 80,
      height: 45,
      data: new Float32Array(80 * 45),
    };
    expect(() => estimateMotion([first!, smaller])).toThrow(RangeError);
  });
});
