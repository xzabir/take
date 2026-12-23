// Grayscale conversion, Gaussian pyramids and image gradients.
//
// Frames arrive as grayscale floats in 0..1 (see types.ts). Internally
// everything works in 0..255 luminance, where the error thresholds in
// block matching and Lucas-Kanade read as familiar grey levels.
// Conversion happens once, here. RGB/RGBA buffers are also accepted
// and converted, for callers holding canvas pixels.

import type { Frame } from './types';

export interface PyramidLevel {
  width: number;
  height: number;
  /** Luminance, 0..255, row-major, length width*height. */
  data: Float32Array;
  /** Size relative to the finest level: 1, 0.5, 0.25, ... */
  scale: number;
}

export interface Gradients {
  width: number;
  height: number;
  /** dI/dx and dI/dy per pixel (Sobel, normalised). */
  gx: Float32Array;
  gy: Float32Array;
}

type PixelData = ArrayLike<number>;

/** Convert a frame (gray 0..1 per types.ts; RGB/RGBA also accepted)
 *  to Float32 luminance 0..255. A grayscale buffer already in 0..255
 *  is detected by range and passed through unscaled. */
export function toGrayscale(frame: Frame): Float32Array {
  const { width, height } = frame;
  const data = frame.data as PixelData;
  const n = width * height;
  if (!data || typeof data.length !== 'number') {
    throw new TypeError('frame.data must be an array-like of pixel values');
  }
  const out = new Float32Array(n);
  if (data.length === n) {
    let max = 0;
    for (let i = 0; i < n; i++) if (data[i] > max) max = data[i];
    const scale = max <= 1.5 ? 255 : 1;
    for (let i = 0; i < n; i++) out[i] = data[i] * scale;
    return out;
  }
  if (data.length === n * 3 || data.length === n * 4) {
    const channels = data.length / n;
    let max = 0;
    for (let i = 0; i < data.length; i++) if (data[i] > max) max = data[i];
    const scale = max <= 1.5 ? 255 : 1;
    for (let i = 0, j = 0; i < n; i++, j += channels) {
      // Rec. 601 luma, matching what canvas/ffmpeg hand us most often.
      out[i] = scale * (0.299 * data[j] + 0.587 * data[j + 1] + 0.114 * data[j + 2]);
    }
    return out;
  }
  throw new RangeError(
    `frame length ${data.length} does not match ${width}x${height} grayscale, RGB or RGBA`,
  );
}

export function frameToLevel(frame: Frame): PyramidLevel {
  return { width: frame.width, height: frame.height, data: toGrayscale(frame), scale: 1 };
}

/**
 * Halve an image with the separable 5-tap binomial kernel
 * [1,4,6,4,1]/16 (the Burt-Adelson REDUCE operator). The blur before
 * decimation is what keeps coarse levels honest: without it, fine
 * texture aliases into shapes that match in the wrong place.
 * Borders replicate the edge pixel.
 */
export function downsample(level: PyramidLevel): PyramidLevel {
  const { width: w, height: h, data: src } = level;
  const ow = Math.max(1, Math.floor(w / 2));
  const oh = Math.max(1, Math.floor(h / 2));
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(ow * oh);
  const k0 = 1 / 16,
    k1 = 4 / 16,
    k2 = 6 / 16;

  // Horizontal pass.
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const xm2 = x - 2 < 0 ? 0 : x - 2;
      const xm1 = x - 1 < 0 ? 0 : x - 1;
      const xp1 = x + 1 >= w ? w - 1 : x + 1;
      const xp2 = x + 2 >= w ? w - 1 : x + 2;
      tmp[row + x] =
        k0 * (src[row + xm2] + src[row + xp2]) +
        k1 * (src[row + xm1] + src[row + xp1]) +
        k2 * src[row + x];
    }
  }
  // Vertical pass, keeping every second row and column.
  for (let y = 0; y < oh; y++) {
    const cy = Math.min(2 * y, h - 1);
    const ym2 = Math.max(0, cy - 2) * w;
    const ym1 = Math.max(0, cy - 1) * w;
    const yc = cy * w;
    const yp1 = Math.min(h - 1, cy + 1) * w;
    const yp2 = Math.min(h - 1, cy + 2) * w;
    const orow = y * ow;
    for (let x = 0; x < ow; x++) {
      const cx = Math.min(2 * x, w - 1);
      out[orow + x] =
        k0 * (tmp[ym2 + cx] + tmp[yp2 + cx]) +
        k1 * (tmp[ym1 + cx] + tmp[yp1 + cx]) +
        k2 * tmp[yc + cx];
    }
  }
  return { width: ow, height: oh, data: out, scale: level.scale / 2 };
}

/**
 * Build a pyramid, finest first. `levels` caps the depth; by default we
 * stop before the smaller dimension drops below ~32px, where blocks and
 * LK windows no longer fit, and never go past 5 levels.
 */
export function buildPyramid(frame: Frame, levels?: number): PyramidLevel[] {
  const maxLevels = levels ?? 5;
  const pyramid: PyramidLevel[] = [frameToLevel(frame)];
  while (pyramid.length < maxLevels) {
    const last = pyramid[pyramid.length - 1];
    if (Math.min(last.width, last.height) < 64) break;
    pyramid.push(downsample(last));
  }
  return pyramid;
}

/** Sobel gradients. The 1/8 normalisation makes gx read as dI/dx. */
export function gradients(level: PyramidLevel): Gradients {
  const { width: w, height: h, data: src } = level;
  const gx = new Float32Array(w * h);
  const gy = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const ym = (y > 0 ? y - 1 : 0) * w;
    const yc = y * w;
    const yp = (y < h - 1 ? y + 1 : h - 1) * w;
    for (let x = 0; x < w; x++) {
      const xm = x > 0 ? x - 1 : 0;
      const xp = x < w - 1 ? x + 1 : w - 1;
      gx[yc + x] =
        (src[ym + xp] +
          2 * src[yc + xp] +
          src[yp + xp] -
          src[ym + xm] -
          2 * src[yc + xm] -
          src[yp + xm]) /
        8;
      gy[yc + x] =
        (src[yp + xm] +
          2 * src[yp + x] +
          src[yp + xp] -
          src[ym + xm] -
          2 * src[ym + x] -
          src[ym + xp]) /
        8;
    }
  }
  return { width: w, height: h, gx, gy };
}

/** Bilinear sample; coordinates clamp to the border. */
export function sampleBilinear(
  data: ArrayLike<number>,
  width: number,
  height: number,
  x: number,
  y: number,
): number {
  const cx = x < 0 ? 0 : x > width - 1 ? width - 1 : x;
  const cy = y < 0 ? 0 : y > height - 1 ? height - 1 : y;
  const x0 = Math.floor(cx);
  const y0 = Math.floor(cy);
  const x1 = Math.min(x0 + 1, width - 1);
  const y1 = Math.min(y0 + 1, height - 1);
  const fx = cx - x0;
  const fy = cy - y0;
  const top = data[y0 * width + x0] * (1 - fx) + data[y0 * width + x1] * fx;
  const bottom = data[y1 * width + x0] * (1 - fx) + data[y1 * width + x1] * fx;
  return top * (1 - fy) + bottom * fy;
}

export function median(values: ArrayLike<number>): number {
  if (values.length === 0) return 0;
  const sorted = Array.from(values as ArrayLike<number>).sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}
