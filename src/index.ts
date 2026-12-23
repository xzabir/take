// Take — motion capture for cinematography.
//
// Drop in a shot, get back how the camera actually moved: trajectory,
// roll, push-in, and the handheld tremor in between. Then put that path
// on a camera in Blender, Three.js, or After Effects and the CG move
// inherits the hand of the original.
//
//   import { estimateMotion, smoothPath, computeStats, exportBlender } from './src/index';
//
//   const path = estimateMotion(frames, 24);
//   console.log(computeStats(path));
//   const script = exportBlender({ ...path, samples: smoothPath(path.samples, 0.4, 0.8) });
//
// Frames are grayscale Float32Array, 0..1, row-major (core/types).
// The returned path is camera displacement: +x camera right, +y camera
// down, rotation roll in radians clockwise, scale 1 = unchanged.
// estimateFrameMotion is the raw per-step unit and reports image-content
// displacement instead — the negation — for callers accumulating their
// own path.

export type {
  CameraPath,
  CameraSample,
  ExportOptions,
  Frame,
  MotionEstimate,
  PathDerivative,
  PathStats,
  TrackOptions,
} from './core/types';

// The tracker: block matching and Lucas-Kanade, pooled and medianed,
// with a homography fit for roll and push-in.
export { estimateFrameMotion, estimateMotion } from './core/tracker';
export type { TrackerOptions } from './core/tracker';

// Path maths: two-band smoothing, derivatives, resampling, stats.
export {
  computeStats,
  differentiate,
  interpolateSample,
  resamplePath,
  smoothPath,
  wrapAngle,
} from './core/path';

// The estimators underneath, for anyone building their own pooling.
export { estimateBlockMotion, matchBlocks, parabolicOffset } from './core/blockmatch';
export type { BlockMatch, BlockMatchOptions, BlockMotion } from './core/blockmatch';
export { detectFeatures, estimateLKMotion, trackFeatures } from './core/lucas-kanade';
export type {
  DetectOptions,
  FeaturePoint,
  LKMotion,
  TrackedPoint,
  TrackOptions as FeatureTrackOptions,
} from './core/lucas-kanade';
export {
  applyHomography,
  computeHomography,
  estimateHomographyRANSAC,
  homographyMotion,
  IDENTITY,
  invertHomography,
  multiplyHomography,
  seededRandom,
} from './core/homography';
export type {
  HomographyEstimate,
  HomographyMotion,
  Mat3,
  Point2,
  RansacOptions,
} from './core/homography';
export {
  buildPyramid,
  clamp,
  downsample,
  frameToLevel,
  gradients,
  median,
  sampleBilinear,
  toGrayscale,
} from './core/pyramid';
export type { Gradients, PyramidLevel } from './core/pyramid';

// Synthetic shots with known ground truth, for tests and demos.
export { generateSyntheticShot, handheldPath, makeSyntheticShot } from './core/synth';
export type {
  PathPoint as SyntheticPathPoint,
  SyntheticShot,
  SyntheticShotOptions,
} from './core/synth';

// Handing the path to post.
export { exportJSON, parseJSON } from './exporters/json';
export type { JsonExportOptions } from './exporters/json';
export { exportCSV } from './exporters/csv';
export type { CsvExportOptions } from './exporters/csv';
export { exportBlender } from './exporters/blender';
export type { BlenderExportOptions } from './exporters/blender';
export { exportThree } from './exporters/three';
export type { ThreeExportOptions } from './exporters/three';
export { exportAfterEffects } from './exporters/after-effects';
export type { AfterEffectsExportOptions } from './exporters/after-effects';
export { downloadText } from './exporters/download';

import { exportAfterEffects } from './exporters/after-effects';
import { exportBlender } from './exporters/blender';
import { exportCSV } from './exporters/csv';
import { downloadText } from './exporters/download';
import { exportJSON, parseJSON } from './exporters/json';
import { exportThree } from './exporters/three';

/** The exporters as one namespace, for callers who prefer a bag. */
export const exporters = {
  exportJSON,
  parseJSON,
  exportCSV,
  exportBlender,
  exportThree,
  exportAfterEffects,
  downloadText,
};
