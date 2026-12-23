// Path maths: smoothing, derivatives, resampling, and the summary
// numbers. Pure functions over CameraSample[] — no DOM, no state, inputs
// are never mutated.
//
// The one idea worth knowing: smoothing here is two-band. The slow move
// (the pan the operator meant) and the tremor (the hand they couldn't
// help) live at different frequencies, so smoothPath can take one away
// without touching the other. preserveJitter puts a fraction of the
// high-frequency band back on top of the smoothed move.

import type { CameraPath, CameraSample, PathDerivative, PathStats } from './types';

const TAU = Math.PI * 2;

/** Wrap an angle to (-PI, PI]. */
export function wrapAngle(angle: number): number {
  const wrapped = ((((angle + Math.PI) % TAU) + TAU) % TAU) - Math.PI;
  return wrapped === -Math.PI ? Math.PI : wrapped;
}

function clamp(value: number, lo: number, hi: number): number {
  return value < lo ? lo : value > hi ? hi : value;
}

function validateSamples(samples: readonly CameraSample[], needIncreasingTime: boolean): void {
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i] as CameraSample;
    for (const key of ['time', 'x', 'y', 'rotation', 'scale', 'confidence'] as const) {
      if (!Number.isFinite(s[key])) {
        throw new RangeError(`sample ${i}: ${key} must be finite, got ${s[key]}`);
      }
    }
    if (s.scale <= 0) {
      throw new RangeError(`sample ${i}: scale must be > 0, got ${s.scale}`);
    }
    if (needIncreasingTime && i > 0 && s.time <= (samples[i - 1] as CameraSample).time) {
      throw new RangeError(
        `sample ${i}: time ${s.time} does not increase after ${(samples[i - 1] as CameraSample).time}`,
      );
    }
  }
}

/** Rotations made continuous, so smoothing/interpolation never sees the ±PI seam. */
function unwrapRotations(samples: readonly CameraSample[]): number[] {
  const out: number[] = new Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const rotation = (samples[i] as CameraSample).rotation;
    out[i] =
      i === 0
        ? rotation
        : (out[i - 1] as number) + wrapAngle(rotation - (samples[i - 1] as CameraSample).rotation);
  }
  return out;
}

interface Channels {
  x: number[];
  y: number[];
  rotation: number[]; // unwrapped
  logScale: number[];
}

function toChannels(samples: readonly CameraSample[]): Channels {
  return {
    x: samples.map((s) => s.x),
    y: samples.map((s) => s.y),
    rotation: unwrapRotations(samples),
    logScale: samples.map((s) => Math.log(s.scale)),
  };
}

/** Mirror index into [0, n) without repeating the endpoint. */
function reflectIndex(index: number, n: number): number {
  if (n === 1) return 0;
  const period = 2 * (n - 1);
  const m = ((index % period) + period) % period;
  return m < n ? m : period - m;
}

/**
 * Gaussian smoothing that leaves a steady move exactly where it was,
 * edges included — so a clean dolly measures zero jitter, as it should.
 * Plain reflection folds a pan back on itself at the ends and plain
 * extrapolation runs away when the edge slope contains tremor, so:
 * subtract the straight line between the endpoints, reflect-smooth the
 * residual, put the line back.
 */
function gaussianSmooth(values: readonly number[], sigma: number): number[] {
  const n = values.length;
  if (n === 0 || sigma <= 0) return [...values];
  const radius = Math.max(1, Math.ceil(sigma * 3));
  const weights: number[] = new Array(radius * 2 + 1);
  for (let k = -radius; k <= radius; k++) {
    weights[k + radius] = Math.exp(-(k * k) / (2 * sigma * sigma));
  }
  const start = values[0] as number;
  const slope = n > 1 ? ((values[n - 1] as number) - start) / (n - 1) : 0;
  const residual = values.map((v, i) => v - (start + slope * i));
  const out: number[] = new Array(n);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    let weightSum = 0;
    for (let k = -radius; k <= radius; k++) {
      const w = weights[k + radius] as number;
      sum += w * (residual[reflectIndex(i + k, n)] as number);
      weightSum += w;
    }
    out[i] = start + slope * i + sum / weightSum;
  }
  return out;
}

function smoothChannels(channels: Channels, sigma: number): Channels {
  return {
    x: gaussianSmooth(channels.x, sigma),
    y: gaussianSmooth(channels.y, sigma),
    rotation: gaussianSmooth(channels.rotation, sigma),
    logScale: gaussianSmooth(channels.logScale, sigma),
  };
}

/**
 * Smooth a path.
 *
 * @param amount 0..1 — how hard to smooth the slow move. 0 returns a
 *   copy unchanged; 1 is a Gaussian with sigma 8 samples (a third of a
 *   second at 24fps), enough to turn handheld into a slider move.
 * @param preserveJitter 0..1 (or boolean) — fraction of the
 *   high-frequency tremor to put back on top of the smoothed move.
 *   1 keeps the hand at full strength while the slow wander is taken
 *   out; 0 (default) removes both. This is the difference between
 *   stabilising a shot and embalming it.
 *
 * Times and confidences are carried over untouched; rotation is
 * smoothed unwrapped and wrapped back to (-PI, PI], scale in log space.
 */
export function smoothPath(
  samples: readonly CameraSample[],
  amount = 0.5,
  preserveJitter: number | boolean = 0,
): CameraSample[] {
  validateSamples(samples, false);
  const strength = clamp(amount, 0, 1);
  if (samples.length < 3 || strength === 0) return samples.map((s) => ({ ...s }));

  const preserve = clamp(
    preserveJitter === true ? 1 : preserveJitter === false ? 0 : preserveJitter,
    0,
    1,
  );
  const channels = toChannels(samples);
  // The tremor band is what a light smooth (sigma 1.5 samples) removes.
  // The base is smoothed at least that hard, so putting the tremor back
  // can never amplify it.
  const base = smoothChannels(channels, Math.max(strength * 8, preserve > 0 ? 1.5 : 0));
  const light = preserve > 0 ? smoothChannels(channels, 1.5) : null;

  const combine = (
    baseValues: number[],
    original: number[],
    lightValues: number[] | undefined,
    i: number,
  ) =>
    (baseValues[i] as number) +
    (lightValues ? preserve * ((original[i] as number) - (lightValues[i] as number)) : 0);

  return samples.map((sample, i) => ({
    time: sample.time,
    x: combine(base.x, channels.x, light?.x, i),
    y: combine(base.y, channels.y, light?.y, i),
    rotation: wrapAngle(combine(base.rotation, channels.rotation, light?.rotation, i)),
    scale: Math.exp(combine(base.logScale, channels.logScale, light?.logScale, i)),
    confidence: sample.confidence,
  }));
}

/**
 * Velocity and acceleration per sample, from the quadratic through each
 * sample and its neighbours (one-sided at the ends), so uneven sample
 * times are handled honestly. Rotation is differentiated unwrapped;
 * scale as d(log scale)/dt.
 */
export function differentiate(samples: readonly CameraSample[]): PathDerivative[] {
  validateSamples(samples, true);
  const n = samples.length;
  if (n === 0) return [];
  const channels = toChannels(samples);
  const times = samples.map((s) => s.time);

  // First and second derivative at index i of one channel.
  const derive = (values: number[], i: number): [number, number] => {
    if (n === 1) return [0, 0];
    if (n === 2) {
      const slope =
        ((values[1] as number) - (values[0] as number)) /
        ((times[1] as number) - (times[0] as number));
      return [slope, 0];
    }
    const start = clamp(i - 1, 0, n - 3);
    const [t0, t1, t2] = [
      times[start] as number,
      times[start + 1] as number,
      times[start + 2] as number,
    ];
    const [f0, f1, f2] = [
      values[start] as number,
      values[start + 1] as number,
      values[start + 2] as number,
    ];
    const t = times[i] as number;
    // Lagrange basis derivatives for the three points.
    const d0 = (2 * t - t1 - t2) / ((t0 - t1) * (t0 - t2));
    const d1 = (2 * t - t0 - t2) / ((t1 - t0) * (t1 - t2));
    const d2 = (2 * t - t0 - t1) / ((t2 - t0) * (t2 - t1));
    const first = f0 * d0 + f1 * d1 + f2 * d2;
    const second =
      2 *
      (f0 / ((t0 - t1) * (t0 - t2)) + f1 / ((t1 - t0) * (t1 - t2)) + f2 / ((t2 - t0) * (t2 - t1)));
    return [first, second];
  };

  return samples.map((sample, i) => {
    const [vx, ax] = derive(channels.x, i);
    const [vy, ay] = derive(channels.y, i);
    const [angularVelocity, angularAcceleration] = derive(channels.rotation, i);
    const [scaleRate] = derive(channels.logScale, i);
    return {
      time: sample.time,
      vx,
      vy,
      angularVelocity,
      scaleRate,
      ax,
      ay,
      angularAcceleration,
      speed: Math.hypot(vx, vy),
      acceleration: Math.hypot(ax, ay),
    };
  });
}

/** Interpolate the pose at an arbitrary time; clamps outside the take. */
export function interpolateSample(samples: readonly CameraSample[], time: number): CameraSample {
  validateSamples(samples, true);
  if (samples.length === 0) throw new RangeError('cannot interpolate an empty path');
  const first = samples[0] as CameraSample;
  const last = samples[samples.length - 1] as CameraSample;
  if (time <= first.time) return { ...first };
  if (time >= last.time) return { ...last };

  let lo = 0;
  let hi = samples.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if ((samples[mid] as CameraSample).time <= time) lo = mid;
    else hi = mid;
  }
  const a = samples[lo] as CameraSample;
  const b = samples[hi] as CameraSample;
  const u = (time - a.time) / (b.time - a.time);
  const lerp = (p: number, q: number) => p + (q - p) * u;
  return {
    time,
    x: lerp(a.x, b.x),
    y: lerp(a.y, b.y),
    rotation: wrapAngle(a.rotation + wrapAngle(b.rotation - a.rotation) * u),
    scale: Math.exp(lerp(Math.log(a.scale), Math.log(b.scale))),
    confidence: lerp(a.confidence, b.confidence),
  };
}

/**
 * Resample onto a uniform grid at `fps`, starting at the first sample's
 * time. The final sample is always included exactly, even when the
 * duration is not a whole number of new frames — dropping the last
 * pose would shorten the take. Linear interpolation, shortest-arc
 * rotation, log-space scale.
 */
export function resamplePath(path: CameraPath, fps: number): CameraPath;
export function resamplePath(samples: readonly CameraSample[], fps: number): CameraSample[];
export function resamplePath(
  input: CameraPath | readonly CameraSample[],
  fps: number,
): CameraPath | CameraSample[] {
  if (!Number.isFinite(fps) || fps <= 0) {
    throw new RangeError(`fps must be a positive number, got ${fps}`);
  }
  const isPath = !Array.isArray(input);
  const samples: readonly CameraSample[] = isPath ? (input as CameraPath).samples : input;
  validateSamples(samples, true);

  let resampled: CameraSample[];
  if (samples.length < 2) {
    resampled = samples.map((s) => ({ ...s }));
  } else {
    const start = (samples[0] as CameraSample).time;
    const end = (samples[samples.length - 1] as CameraSample).time;
    const steps = Math.floor((end - start) * fps + 1e-9);
    resampled = [];
    for (let k = 0; k <= steps; k++) {
      resampled.push(interpolateSample(samples, start + k / fps));
    }
    if (end - (resampled[resampled.length - 1] as CameraSample).time > 1e-9) {
      resampled.push({ ...(samples[samples.length - 1] as CameraSample) });
    }
  }
  return isPath ? { ...(input as CameraPath), samples: resampled, fps } : resampled;
}

/**
 * Strongest frequency in the jitter residual, by direct DFT over the
 * x/y residual power. Takes are short and this runs once per export,
 * so the O(n^2) transform (capped by striding long paths) is fine and
 * has no windowing surprises beyond the Hann window applied here.
 */
function dominantFrequency(residualX: number[], residualY: number[], dt: number): number {
  let xs = residualX;
  let ys = residualY;
  let step = dt;
  while (xs.length > 1024) {
    xs = xs.filter((_, i) => i % 2 === 0);
    ys = ys.filter((_, i) => i % 2 === 0);
    step *= 2;
  }
  const n = xs.length;
  if (n < 8) return 0;

  const meanX = xs.reduce((sum, v) => sum + v, 0) / n;
  const meanY = ys.reduce((sum, v) => sum + v, 0) / n;
  const windowedX = xs.map((v, i) => (v - meanX) * 0.5 * (1 - Math.cos((TAU * i) / (n - 1))));
  const windowedY = ys.map((v, i) => (v - meanY) * 0.5 * (1 - Math.cos((TAU * i) / (n - 1))));

  const powerAt = (bin: number): number => {
    let reX = 0;
    let imX = 0;
    let reY = 0;
    let imY = 0;
    for (let i = 0; i < n; i++) {
      const angle = (-TAU * bin * i) / n;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      reX += (windowedX[i] as number) * cos;
      imX += (windowedX[i] as number) * sin;
      reY += (windowedY[i] as number) * cos;
      imY += (windowedY[i] as number) * sin;
    }
    return reX * reX + imX * imX + reY * reY + imY * imY;
  };

  const maxBin = Math.floor(n / 2);
  const powers: number[] = new Array(maxBin + 1);
  let peakBin = 0;
  for (let bin = 1; bin <= maxBin; bin++) {
    powers[bin] = powerAt(bin);
    if ((powers[bin] as number) > (powers[peakBin] ?? 0)) peakBin = bin;
  }
  if (peakBin === 0 || (powers[peakBin] as number) <= 0) return 0;

  // Parabolic refinement on log power, so a 7.3Hz tremor doesn't have
  // to round to the nearest bin.
  let offset = 0;
  if (peakBin > 1 && peakBin < maxBin) {
    const left = Math.log(powers[peakBin - 1] as number);
    const centre = Math.log(powers[peakBin] as number);
    const right = Math.log(powers[peakBin + 1] as number);
    const denominator = left - 2 * centre + right;
    if (denominator !== 0) offset = clamp((0.5 * (left - right)) / denominator, -0.5, 0.5);
  }
  return (peakBin + offset) / (n * step);
}

/**
 * Summary numbers for a path (or bare samples). Jitter is measured
 * against a Gaussian smooth with sigma ~0.12s — slow enough that the
 * intended move is in the smooth copy, fast enough that tremor isn't.
 */
export function computeStats(input: CameraPath | readonly CameraSample[]): PathStats {
  const samples: readonly CameraSample[] = 'samples' in input ? input.samples : input;
  validateSamples(samples, true);
  const empty: PathStats = {
    distance: 0,
    meanVelocity: 0,
    peakAcceleration: 0,
    jitterRMS: 0,
    dominantFrequency: 0,
    duration: 0,
  };
  if (samples.length < 2) return empty;

  const duration =
    (samples[samples.length - 1] as CameraSample).time - (samples[0] as CameraSample).time;
  let distance = 0;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1] as CameraSample;
    const b = samples[i] as CameraSample;
    distance += Math.hypot(b.x - a.x, b.y - a.y);
  }

  const peakAcceleration = differentiate(samples).reduce(
    (peak, d) => Math.max(peak, d.acceleration),
    0,
  );

  const fps = (samples.length - 1) / duration;
  const sigma = clamp(fps * 0.12, 1, 12);
  const channels = toChannels(samples);
  const smoothX = gaussianSmooth(channels.x, sigma);
  const smoothY = gaussianSmooth(channels.y, sigma);
  const residualX = channels.x.map((v, i) => v - (smoothX[i] as number));
  const residualY = channels.y.map((v, i) => v - (smoothY[i] as number));
  const jitterRMS = Math.sqrt(
    residualX.reduce((sum, v, i) => sum + v * v + (residualY[i] as number) ** 2, 0) /
      samples.length,
  );

  return {
    distance,
    meanVelocity: duration > 0 ? distance / duration : 0,
    peakAcceleration,
    jitterRMS,
    dominantFrequency: jitterRMS < 1e-9 ? 0 : dominantFrequency(residualX, residualY, 1 / fps),
    duration,
  };
}
