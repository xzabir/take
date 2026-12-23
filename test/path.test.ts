// Path maths against paths whose answers are known in closed form.
//
// The fixture is a sine: amplitude, period and derivatives are exact,
// so smoothing can be judged on the two things it owes you — take the
// jitter out, leave the intended move where it was — and the stats
// can be checked against the maths rather than against themselves.

import { describe, expect, it } from 'vitest';

import {
  computeStats,
  differentiate,
  interpolateSample,
  resamplePath,
  smoothPath,
  wrapAngle,
} from '../src/core/path';
import type { CameraPath, CameraSample } from '../src/core/types';

const FPS = 24;
const AMPLITUDE = 10;
// One slow sway every 5 seconds: the intended move.
const PERIOD_SAMPLES = 120;
const N = 240;

function sample(time: number, x: number, y: number): CameraSample {
  return { time, x, y, rotation: 0, scale: 1, confidence: 1 };
}

/** Clean low-frequency sway, x only. */
function sinePath(): CameraSample[] {
  return Array.from({ length: N }, (_, i) =>
    sample(i / FPS, AMPLITUDE * Math.sin((2 * Math.PI * i) / PERIOD_SAMPLES), 0),
  );
}

/** The same sway with 8 Hz hand tremor riding on it. */
function jitteryPath(): CameraSample[] {
  return sinePath().map((s) => ({
    ...s,
    x: s.x + 1.2 * Math.sin(2 * Math.PI * 8 * s.time),
    y: 0.9 * Math.cos(2 * Math.PI * 8 * s.time),
  }));
}

const rmsError = (a: CameraSample[], b: CameraSample[]): number =>
  Math.sqrt(
    a.reduce((sum, s, i) => sum + (s.x - b[i]!.x) ** 2 + (s.y - b[i]!.y) ** 2, 0) / a.length,
  );

describe('smoothPath', () => {
  it('removes jitter without flattening the intended move', () => {
    const clean = sinePath();
    const noisy = jitteryPath();
    const smoothed = smoothPath(noisy, 0.5);

    expect(smoothed).toHaveLength(N);
    // Tremor RMS against the clean sway drops by most of itself
    // (measured ~1.06px -> ~0.26px on this fixture).
    expect(rmsError(smoothed, clean)).toBeLessThan(rmsError(noisy, clean) * 0.4);
    expect(rmsError(smoothed, clean)).toBeLessThan(0.4);
    // The sway itself survives: peak amplitude within 5% of truth.
    const peak = Math.max(...smoothed.map((s) => Math.abs(s.x)));
    expect(peak).toBeGreaterThan(AMPLITUDE * 0.95);
    expect(peak).toBeLessThanOrEqual(AMPLITUDE * 1.01);
  });

  it('leaves a clean low-frequency path nearly where it was', () => {
    const clean = sinePath();
    expect(rmsError(smoothPath(clean, 0.5), clean)).toBeLessThan(0.35);
  });

  it('leaves a steady drift exactly where it was, edges included', () => {
    const drift = Array.from({ length: 60 }, (_, i) => sample(i / FPS, 0.3 * i, -0.12 * i));
    const smoothed = smoothPath(drift, 0.8);
    smoothed.forEach((s, i) => {
      expect(s.x).toBeCloseTo(drift[i]!.x, 9);
      expect(s.y).toBeCloseTo(drift[i]!.y, 9);
    });
  });

  it('can put the tremor back while smoothing the wander', () => {
    const noisy = jitteryPath();
    const stabilised = smoothPath(noisy, 0.5, 0);
    const handKept = smoothPath(noisy, 0.5, 1);
    // Keeping the hand means staying close to the measured path and
    // keeping its jitter in the stats; removing it does neither.
    expect(rmsError(handKept, noisy)).toBeLessThan(rmsError(stabilised, noisy));
    expect(computeStats(handKept).jitterRMS).toBeGreaterThan(
      computeStats(stabilised).jitterRMS * 2,
    );
  });

  it('amount 0 is an unchanged copy, and the input is never mutated', () => {
    const noisy = jitteryPath();
    const before = noisy.map((s) => ({ ...s }));
    const copy = smoothPath(noisy, 0);
    expect(copy).toEqual(before);
    expect(copy).not.toBe(noisy);
    smoothPath(noisy, 1);
    expect(noisy).toEqual(before);
  });

  it('carries times and confidences through untouched', () => {
    const noisy = jitteryPath().map((s, i) => ({ ...s, confidence: i / N }));
    const smoothed = smoothPath(noisy, 0.5);
    smoothed.forEach((s, i) => {
      expect(s.time).toBe(noisy[i]!.time);
      expect(s.confidence).toBe(noisy[i]!.confidence);
    });
    expect(smoothPath([], 0.5)).toEqual([]);
  });
});

describe('computeStats on a sine path', () => {
  it('matches the closed-form distance, velocity and acceleration', () => {
    const stats = computeStats(sinePath());
    const duration = (N - 1) / FPS;
    const omega = (2 * Math.PI) / (PERIOD_SAMPLES / FPS); // rad/s

    expect(stats.duration).toBeCloseTo(duration, 12);
    // Two full periods of sway: path length tends to 4 * amplitude
    // per period (80px); the sampled chords land a touch under.
    expect(stats.distance).toBeGreaterThan(78);
    expect(stats.distance).toBeLessThan(80.5);
    expect(stats.meanVelocity).toBeCloseTo(stats.distance / duration, 9);
    // Peak acceleration of A*sin(wt) is A*w^2.
    expect(stats.peakAcceleration).toBeCloseTo(AMPLITUDE * omega * omega, 0);
    // A slow sway is not jitter.
    expect(stats.jitterRMS).toBeLessThan(0.3);
  });

  it('measures tremor amplitude and frequency when the hand is in it', () => {
    const stats = computeStats(jitteryPath());
    // Tremor is 1.2px in x, 0.9px in y: RMS of the pair ~1.06px
    // before the reference smooth eats a little of it.
    expect(stats.jitterRMS).toBeGreaterThan(0.8);
    expect(stats.jitterRMS).toBeLessThan(1.3);
    expect(stats.dominantFrequency).toBeCloseTo(8, 0);
    expect(stats.peakAcceleration).toBeGreaterThan(computeStats(sinePath()).peakAcceleration * 10);
  });

  it('reports zeros for an empty or single-sample path', () => {
    const zero = {
      distance: 0,
      meanVelocity: 0,
      peakAcceleration: 0,
      jitterRMS: 0,
      dominantFrequency: 0,
      duration: 0,
    };
    expect(computeStats([])).toEqual(zero);
    expect(computeStats([sample(0, 3, 4)])).toEqual(zero);
  });

  it('accepts a whole CameraPath as well as bare samples', () => {
    const samples = sinePath();
    const path: CameraPath = { samples, fps: FPS, width: 160, height: 90 };
    expect(computeStats(path)).toEqual(computeStats(samples));
  });
});

describe('derivatives, interpolation, resampling', () => {
  it('differentiates the sine to its analytic velocity', () => {
    const omega = (2 * Math.PI) / (PERIOD_SAMPLES / FPS);
    const derivatives = differentiate(sinePath());
    expect(derivatives).toHaveLength(N);
    const peakSpeed = Math.max(...derivatives.map((d) => d.speed));
    expect(peakSpeed).toBeCloseTo(AMPLITUDE * omega, 0);
    // At t=0 the sway is crossing zero at full speed.
    expect(derivatives[0]!.vx).toBeCloseTo(AMPLITUDE * omega, 0);
    expect(derivatives[0]!.vy).toBeCloseTo(0, 9);
  });

  it('interpolates between samples and clamps outside the take', () => {
    const samples = [sample(0, 0, 0), sample(1, 10, -4), sample(2, 10, 6)];
    const mid = interpolateSample(samples, 0.5);
    expect(mid.x).toBeCloseTo(5, 12);
    expect(mid.y).toBeCloseTo(-2, 12);
    expect(interpolateSample(samples, -5)).toEqual(samples[0]);
    expect(interpolateSample(samples, 99)).toEqual(samples[2]);
    expect(() => interpolateSample([], 0)).toThrow(RangeError);
  });

  it('resamples onto a new frame grid, keeping the last pose', () => {
    const samples = sinePath();
    const halved = resamplePath(samples, FPS / 2);
    // 239 steps at 24fps is 119.5 steps at 12fps, plus the exact
    // final sample the resampler refuses to drop.
    expect(halved).toHaveLength(121);
    expect(halved[0]).toEqual(samples[0]);
    expect(halved[halved.length - 1]!.time).toBeCloseTo(samples[N - 1]!.time, 12);
    expect(halved[halved.length - 1]!.x).toBeCloseTo(samples[N - 1]!.x, 12);
    for (let i = 1; i < halved.length; i++) {
      expect(halved[i]!.time).toBeGreaterThan(halved[i - 1]!.time);
    }
  });

  it('wraps angles to (-PI, PI]', () => {
    expect(wrapAngle(0)).toBe(0);
    expect(wrapAngle(Math.PI)).toBeCloseTo(Math.PI, 12);
    expect(wrapAngle(3 * Math.PI)).toBeCloseTo(Math.PI, 12);
    expect(wrapAngle(-3 * Math.PI)).toBeCloseTo(Math.PI, 12);
    expect(wrapAngle(Math.PI / 2 + 4 * Math.PI)).toBeCloseTo(Math.PI / 2, 12);
  });
});
