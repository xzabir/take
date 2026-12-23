// Take — camera motion extraction from a finished shot.
//
// Pure functions, no DOM. Frames are grayscale arrays (one byte per pixel,
// row-major, length width*height). RGB/RGBA buffers of length
// width*height*3 or *4 are also accepted and converted to luminance.
//
// Sign convention: estimateMotion reports how the *image content* moved
// from prev to curr, i.e. curr(x, y) ~= prev(x - dx, y - dy). Content
// shifting right gives dx > 0. A camera panning right moves content left,
// so a camera path is the negated, accumulated image motion.

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function toGray(data, width, height) {
  if (data && typeof data === 'object' && data.data && data.length === undefined) {
    data = data.data; // ImageData-like
  }
  const n = width * height;
  if (!data || typeof data.length !== 'number') {
    throw new TypeError('frame must be an array-like of pixel values');
  }
  if (data.length === n) return data;
  if (data.length === n * 4 || data.length === n * 3) {
    const channels = data.length / n;
    const gray = new Float32Array(n);
    for (let i = 0, j = 0; i < n; i++, j += channels) {
      gray[i] = 0.299 * data[j] + 0.587 * data[j + 1] + 0.114 * data[j + 2];
    }
    return gray;
  }
  throw new RangeError(
    `frame length ${data.length} does not match ${width}x${height} grayscale, RGB or RGBA`,
  );
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// Bilinear sample; returns -1 outside the frame.
function sampleBilinear(img, width, height, x, y) {
  if (x < 0 || y < 0 || x > width - 1 || y > height - 1) return -1;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(x0 + 1, width - 1);
  const y1 = Math.min(y0 + 1, height - 1);
  const fx = x - x0;
  const fy = y - y0;
  const top = img[y0 * width + x0] * (1 - fx) + img[y0 * width + x1] * fx;
  const bottom = img[y1 * width + x0] * (1 - fx) + img[y1 * width + x1] * fx;
  return top * (1 - fy) + bottom * fy;
}

/**
 * Estimate the dominant translation between two grayscale frames by block
 * matching: the frame is split into blocks, each block is searched in the
 * next frame by sum of absolute differences, and the median block motion
 * wins — so a moving subject or a foreground pillar passing through frame
 * is outvoted by the background. A sub-pixel refinement pass then fits a
 * fractional offset over the inlier blocks only.
 *
 * @returns {{dx: number, dy: number, confidence: number}}
 *   dx, dy in pixels (content motion, see sign convention above);
 *   confidence in [0, 1], 0 when there is nothing trackable.
 */
export function estimateMotion(prev, curr, width, height) {
  // Whole-take form: estimateMotion(frames) where each frame is
  // {width, height, data}. Returns the accumulated path, frame by frame.
  if (Array.isArray(prev)) {
    if (prev.length === 0) return [];
    let x = 0, y = 0;
    return prev.map((frame, i) => {
      if (i === 0) return { frame: 0, x: 0, y: 0, dx: 0, dy: 0, confidence: 1 };
      const m = estimateMotion(prev[i - 1].data, frame.data, frame.width, frame.height);
      x += m.dx; y += m.dy;
      return { frame: i, x, y, dx: m.dx, dy: m.dy, confidence: m.confidence };
    });
  }
  const a = toGray(prev, width, height);
  const b = toGray(curr, width, height);
  if (width < 12 || height < 12) return { dx: 0, dy: 0, confidence: 0 };

  // Search radius and block size scale with the frame, capped so the
  // search stays fast on large inputs. Downscale before calling for
  // anything bigger than ~480px wide.
  let radius = clamp(Math.floor(Math.min(width, height) / 5), 4, 16);
  radius = Math.min(radius, Math.floor((width - 8) / 2), Math.floor((height - 8) / 2));
  let block = clamp(Math.round(Math.min(width, height) / 6), 10, 32);
  block = Math.min(block, width - 2 * radius, height - 2 * radius);
  if (radius < 1 || block < 6) return { dx: 0, dy: 0, confidence: 0 };

  const stride = Math.max(8, Math.round(block * 1.15));
  const step = Math.max(1, Math.round(block / 6));

  // Sample offsets inside a block, shared by every block and candidate.
  const offsets = [];
  for (let y = 0; y < block; y += step) {
    for (let x = 0; x < block; x += step) offsets.push(x, y);
  }
  const sampleCount = offsets.length / 2;

  const matches = []; // {bx, by, dx, dy, error} per textured block
  for (let by = radius; by + block <= height - radius; by += stride) {
    for (let bx = radius; bx + block <= width - radius; bx += stride) {
      // Skip flat blocks (sky, black frames): they match anywhere.
      let mean = 0;
      for (let s = 0; s < offsets.length; s += 2) {
        mean += a[(by + offsets[s + 1]) * width + bx + offsets[s]];
      }
      mean /= sampleCount;
      let variance = 0;
      for (let s = 0; s < offsets.length; s += 2) {
        const d = a[(by + offsets[s + 1]) * width + bx + offsets[s]] - mean;
        variance += d * d;
      }
      if (Math.sqrt(variance / sampleCount) < 4) continue;

      let bestDx = 0;
      let bestDy = 0;
      let bestSum = Infinity;
      for (let dy = -radius; dy <= radius; dy++) {
        for (let dx = -radius; dx <= radius; dx++) {
          let sum = 0;
          for (let s = 0; s < offsets.length; s += 2) {
            const px = bx + offsets[s];
            const py = by + offsets[s + 1];
            sum += Math.abs(a[py * width + px] - b[(py + dy) * width + px + dx]);
            if (sum >= bestSum) break; // early termination
          }
          if (sum < bestSum) {
            bestSum = sum;
            bestDx = dx;
            bestDy = dy;
          }
        }
      }
      const error = bestSum / sampleCount; // mean absolute difference
      if (error < 32) matches.push({ bx, by, dx: bestDx, dy: bestDy, error });
    }
  }

  if (matches.length === 0) return { dx: 0, dy: 0, confidence: 0 };

  // Median motion, then keep blocks that agree with it (the background).
  let medDx = median(matches.map((m) => m.dx));
  let medDy = median(matches.map((m) => m.dy));
  let inliers = matches.filter(
    (m) => Math.abs(m.dx - medDx) <= 1.5 && Math.abs(m.dy - medDy) <= 1.5,
  );
  if (inliers.length === 0) inliers = matches;
  medDx = median(inliers.map((m) => m.dx));
  medDy = median(inliers.map((m) => m.dy));

  // Sub-pixel refinement over inlier blocks: try fractional offsets around
  // the integer median with bilinear sampling, coarse then fine.
  const refineStep = Math.max(2, Math.round(block / 8));
  const points = [];
  for (const m of inliers) {
    for (let y = 0; y < block; y += refineStep) {
      for (let x = 0; x < block; x += refineStep) {
        points.push(m.bx + x, m.by + y);
      }
    }
  }
  const meanErrorAt = (dx, dy) => {
    let sum = 0;
    let count = 0;
    for (let s = 0; s < points.length; s += 2) {
      const px = points[s];
      const py = points[s + 1];
      const v = sampleBilinear(b, width, height, px + dx, py + dy);
      if (v < 0) continue;
      sum += Math.abs(a[py * width + px] - v);
      count++;
    }
    return count ? sum / count : Infinity;
  };

  let bestDx = medDx;
  let bestDy = medDy;
  let bestError = meanErrorAt(bestDx, bestDy);
  for (const grain of [0.5, 0.25]) {
    const span = grain === 0.5 ? 1 : 0.5;
    for (let dy = bestDy - span; dy <= bestDy + span + 1e-9; dy += grain) {
      for (let dx = bestDx - span; dx <= bestDx + span + 1e-9; dx += grain) {
        if (Math.abs(dx - medDx) > 1 || Math.abs(dy - medDy) > 1) continue;
        const error = meanErrorAt(dx, dy);
        if (error < bestError - 1e-9) {
          bestError = error;
          bestDx = dx;
          bestDy = dy;
        }
      }
    }
  }

  const inlierRatio = inliers.length / matches.length;
  const matchQuality = clamp(1 - bestError / 40, 0, 1);
  const confidence = clamp(inlierRatio * (0.35 + 0.65 * matchQuality), 0, 1);

  return { dx: bestDx, dy: bestDy, confidence };
}

/**
 * Moving-average smoothing of a path [{x, y, ...}, ...] with a triangular
 * window. Other fields are carried over from each centre point. Returns a
 * new array; the input is not modified.
 */
export function smoothPath(points, window = 5) {
  if (!Array.isArray(points) || points.length === 0) return [];
  if (window && typeof window === 'object') window = window.window ?? 5;
  const size = Math.max(1, Math.round(window));
  if (size <= 1) return points.map((p) => ({ ...p }));
  const radius = Math.floor(size / 2);
  return points.map((point, i) => {
    let sumX = 0;
    let sumY = 0;
    let sumW = 0;
    for (let j = Math.max(0, i - radius); j <= Math.min(points.length - 1, i + radius); j++) {
      const w = radius + 1 - Math.abs(j - i);
      sumX += points[j].x * w;
      sumY += points[j].y * w;
      sumW += w;
    }
    return { ...point, x: sumX / sumW, y: sumY / sumW };
  });
}

/**
 * Summary numbers for a camera path [{t, x, y}, ...] (t in seconds; if
 * absent, options.fps — default 24 — supplies the timing).
 *
 * shakeAmplitude is the RMS distance between the path and a smoothed
 * version of itself: the handheld wobble with the intended move removed.
 * drift is the net start-to-end displacement. smoothness is 0-100 from
 * mean acceleration (100 = locked off), scaled by options.width so the
 * score means the same thing at any resolution.
 */
export function pathStats(points, options = {}) {
  const fps = options.fps ?? 24;
  const width = options.width ?? 960;
  const empty = {
    frames: 0, duration: 0, shakeAmplitude: 0, peakShake: 0,
    drift: 0, driftX: 0, driftY: 0, rangeX: 0, rangeY: 0,
    pathLength: 0, distance: 0, meanSpeed: 0, peakSpeed: 0, maxSpeed: 0,
    bounds: { minX: 0, maxX: 0, minY: 0, maxY: 0 },
    meanAcceleration: 0, peakAcceleration: 0, smoothness: 100,
  };
  if (!Array.isArray(points) || points.length === 0) return empty;

  const timeOf = (p, i) => (typeof p.t === 'number' ? p.t : i / fps);
  const duration = points.length > 1
    ? timeOf(points[points.length - 1], points.length - 1) - timeOf(points[0], 0)
    : 0;

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of points) {
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
  }

  // Start/end averaged over a few frames so one shaky frame is not "drift".
  const edge = Math.min(3, points.length);
  const average = (slice) => ({
    x: slice.reduce((s, p) => s + p.x, 0) / slice.length,
    y: slice.reduce((s, p) => s + p.y, 0) / slice.length,
  });
  const start = average(points.slice(0, edge));
  const end = average(points.slice(-edge));
  const driftX = end.x - start.x;
  const driftY = end.y - start.y;

  const smoothWindow = Math.min(11, points.length % 2 ? points.length : points.length - 1);
  const smoothed = smoothPath(points, Math.max(1, smoothWindow));
  let shakeSum = 0;
  let peakShake = 0;
  points.forEach((p, i) => {
    const d = Math.hypot(p.x - smoothed[i].x, p.y - smoothed[i].y);
    shakeSum += d * d;
    peakShake = Math.max(peakShake, d);
  });
  const shakeAmplitude = Math.sqrt(shakeSum / points.length);

  let pathLength = 0;
  let peakSpeed = 0;
  let accelSum = 0;
  let accelCount = 0;
  let peakAcceleration = 0;
  for (let i = 1; i < points.length; i++) {
    const dt = Math.max(1e-6, timeOf(points[i], i) - timeOf(points[i - 1], i - 1));
    const step = Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
    pathLength += step;
    peakSpeed = Math.max(peakSpeed, step / dt);
    if (i > 1) {
      const dtPrev = Math.max(1e-6, timeOf(points[i - 1], i - 1) - timeOf(points[i - 2], i - 2));
      const ax = (points[i].x - points[i - 1].x) / dt - (points[i - 1].x - points[i - 2].x) / dtPrev;
      const ay = (points[i].y - points[i - 1].y) / dt - (points[i - 1].y - points[i - 2].y) / dtPrev;
      const accel = Math.hypot(ax, ay) / ((dt + dtPrev) / 2);
      accelSum += accel;
      accelCount++;
      peakAcceleration = Math.max(peakAcceleration, accel);
    }
  }
  const meanAcceleration = accelCount ? accelSum / accelCount : 0;
  const smoothness = 100 * Math.exp(-meanAcceleration / (600 * (width / 960)));

  return {
    frames: points.length,
    duration,
    shakeAmplitude,
    peakShake,
    drift: Math.hypot(driftX, driftY),
    driftX,
    driftY,
    rangeX: maxX - minX,
    rangeY: maxY - minY,
    pathLength,
    distance: pathLength,
    // Points timed in seconds report px/sec; frame-only paths (the
    // CSV/Blender shape) report px/frame, which is what an animator
    // keying frame by frame actually wants.
    meanSpeed: points.some((p) => typeof p.t === 'number')
      ? (duration > 0 ? pathLength / duration : 0)
      : (points.length > 1 ? pathLength / (points.length - 1) : 0),
    peakSpeed,
    maxSpeed: points.some((p) => typeof p.t === 'number') ? peakSpeed : peakSpeed / fps,
    bounds: { minX, maxX, minY, maxY },
    meanAcceleration,
    peakAcceleration,
    smoothness,
  };
}

/**
 * Camera path as CSV: t (seconds), x, y (pixels from the first frame),
 * dx, dy (movement since the previous frame), confidence (0-1, blank if
 * the point does not carry one).
 */
export function pathToCSV(points) {
  // Frame-keyed paths export in the plain frame,x,y,dx,dy shape the
  // Blender example reads; timed paths keep t and confidence.
  const frameKeyed = !Array.isArray(points) || points.length === 0 ||
    points.every((p) => typeof p.t !== 'number' && typeof p.confidence !== 'number');
  if (frameKeyed) {
    const num = (v) => String(Math.round(v * 1000) / 1000);
    const rows = ['frame,x,y,dx,dy'];
    (points || []).forEach((p, i) => {
      const dx = typeof p.dx === 'number' ? p.dx : i ? p.x - points[i - 1].x : 0;
      const dy = typeof p.dy === 'number' ? p.dy : i ? p.y - points[i - 1].y : 0;
      rows.push([p.frame ?? i, num(p.x), num(p.y), num(dx), num(dy)].join(','));
    });
    return rows.join('\n') + '\n';
  }
  const rows = ['t,x,y,dx,dy,confidence'];
  if (!Array.isArray(points)) return rows.join('\n') + '\n';
  points.forEach((p, i) => {
    const t = typeof p.t === 'number' ? p.t : i / 24;
    const dx = typeof p.dx === 'number' ? p.dx : i ? p.x - points[i - 1].x : 0;
    const dy = typeof p.dy === 'number' ? p.dy : i ? p.y - points[i - 1].y : 0;
    const confidence = typeof p.confidence === 'number' ? p.confidence.toFixed(3) : '';
    rows.push(
      [t.toFixed(3), p.x.toFixed(3), p.y.toFixed(3), dx.toFixed(3), dy.toFixed(3), confidence].join(','),
    );
  });
  return rows.join('\n') + '\n';
}
