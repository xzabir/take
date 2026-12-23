// Shared shapes for Take. Everything downstream — tracking, path maths,
// exporters, the demo — speaks in these types and no others.
//
// Conventions, settled here so no module has to guess:
//
// - A Frame is grayscale, one float per pixel, row-major, 0 (black) to
//   1 (white). data.length is always width * height.
// - A CameraSample describes where the camera was, relative to the first
//   frame of the take. x/y are in pixels of the source frame, in image
//   coordinates: +x is camera moved right, +y is camera moved down.
//   (Image content moves the opposite way; trackers negate at the
//   boundary, exporters flip again only if the target tool wants it.)
// - rotation is roll in radians, positive clockwise as seen by the
//   viewer. It is kept near 0 for ordinary handheld work; consumers
//   that interpolate should take the shortest arc (path.ts does).
// - scale is a unitless ratio against the first frame: 1 is unchanged,
//   1.1 is a push-in (or focus breathing) that made the picture 10%
//   bigger. Always > 0; interpolate it in log space.
// - confidence is 0..1, the tracker's own estimate of how much this
//   sample should be trusted. 0 means "nothing trackable here", not
//   "the camera was still".
// - time is seconds from the start of the take, strictly increasing
//   across a path.

/** One grayscale frame, values 0..1, row-major, length width * height. */
export interface Frame {
  width: number;
  height: number;
  data: Float32Array;
}

/** Camera pose at one instant, relative to the first frame. See header. */
export interface CameraSample {
  /** Seconds from the start of the take. */
  time: number;
  /** Horizontal camera displacement, pixels, + right. */
  x: number;
  /** Vertical camera displacement, pixels, + down (image coordinates). */
  y: number;
  /** Roll, radians, + clockwise as seen by the viewer. */
  rotation: number;
  /** Size ratio against the first frame; 1 = unchanged, > 1 = pushed in. */
  scale: number;
  /** Tracker confidence, 0..1. */
  confidence: number;
}

/** A whole take: samples plus the geometry they were measured in. */
export interface CameraPath {
  samples: CameraSample[];
  /** Nominal frame rate the samples were captured/resampled at. */
  fps: number;
  /** Source frame width in pixels; x is measured against this. */
  width: number;
  /** Source frame height in pixels; y is measured against this. */
  height: number;
}

/** Summary numbers for a path. Velocities/accelerations are per second. */
export interface PathStats {
  /** Total distance travelled in x/y, pixels (path length, not drift). */
  distance: number;
  /** distance / duration, pixels per second. */
  meanVelocity: number;
  /** Largest acceleration magnitude, pixels per second squared. */
  peakAcceleration: number;
  /**
   * RMS of the high-frequency residual — the path minus a smoothed copy
   * of itself. This is the handheld tremor with the intended move
   * removed, in pixels.
   */
  jitterRMS: number;
  /**
   * Strongest frequency in that residual, Hz. 0 when there is no
   * measurable jitter (locked off, or too few samples to say).
   */
  dominantFrequency: number;
  /** Seconds from first to last sample. */
  duration: number;
}

/** First and second derivatives of a sample, from differentiate(). */
export interface PathDerivative {
  time: number;
  /** Pixels per second. */
  vx: number;
  vy: number;
  /** Radians per second. */
  angularVelocity: number;
  /** d(log scale)/dt — fractional size change per second. */
  scaleRate: number;
  /** Pixels per second squared. */
  ax: number;
  ay: number;
  /** Radians per second squared. */
  angularAcceleration: number;
  /** hypot(vx, vy), pixels per second. */
  speed: number;
  /** hypot(ax, ay), pixels per second squared. */
  acceleration: number;
}

/** Options for the tracker. Every field has a working default. */
export interface TrackOptions {
  /** Frame rate of the incoming frames; sets sample times. Default 24. */
  fps?: number;
  /** Block/feature search radius in pixels, per frame step. */
  searchRadius?: number;
  /** Block size in pixels for block matching. */
  blockSize?: number;
  /** Cap on tracked features per frame pair. */
  maxFeatures?: number;
  /** Samples below this confidence are held/interpolated, not trusted. */
  minConfidence?: number;
}

/** Frame-to-frame motion estimate, before accumulation into a path. */
export interface MotionEstimate {
  /** Image-content displacement in pixels (negate for camera motion). */
  dx: number;
  dy: number;
  /** Roll change in radians, + clockwise. */
  rotation: number;
  /** Size ratio against the previous frame; 1 = unchanged. */
  scale: number;
  /** 0..1, as CameraSample.confidence. */
  confidence: number;
}

/** Options shared by the exporters. Each exporter ignores what it can't use. */
export interface ExportOptions {
  /** Name for the camera/object/null the exporter creates. */
  name?: string;
  /** Multiplier from pixels to target-tool units. Default 1. */
  scale?: number;
  /** Flip x (image motion vs camera motion) on the way out. */
  flipX?: boolean;
  /** Flip y (image coordinates vs y-up tools) on the way out. */
  flipY?: boolean;
  /** Frame number of the first sample in the target timeline. Default 0. */
  startFrame?: number;
  /** Decimal places for written numbers. */
  precision?: number;
}
