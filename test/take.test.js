import { test } from 'node:test';
import assert from 'node:assert/strict';

import { estimateMotion, smoothPath, pathToCSV, pathStats } from '../src/take.js';

// A fixed pseudo-random texture, big enough to crop shifted frames from.
// Seeded by hand so the test is identical on every machine and every run.
const TEXTURE = 96;
const texture = new Uint8Array(TEXTURE * TEXTURE);
let seed = 123456789;
for (let i = 0; i < texture.length; i++) {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  texture[i] = seed % 256;
}

// A frame whose picture has shifted by (shiftX, shiftY) pixels relative
// to the unshifted crop: positive shiftX moves the content to the right.
function makeFrame(shiftX, shiftY, width = 48, height = 48) {
  const data = new Uint8Array(width * height);
  const originX = 24 - shiftX;
  const originY = 24 - shiftY;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      data[y * width + x] = texture[(originY + y) * TEXTURE + (originX + x)];
    }
  }
  return { width, height, data };
}

test('estimateMotion recovers a known shift between frames', () => {
  const frames = [makeFrame(0, 0), makeFrame(2, 1), makeFrame(4, 2)];
  const path = estimateMotion(frames, { blockSize: 8, searchRadius: 6 });

  assert.equal(path.length, 3);
  assert.deepEqual(
    { frame: path[0].frame, x: path[0].x, y: path[0].y, dx: path[0].dx, dy: path[0].dy },
    { frame: 0, x: 0, y: 0, dx: 0, dy: 0 },
  );

  // Content moved right 2, down 1 per frame.
  for (const step of path.slice(1)) {
    assert.ok(Math.abs(step.dx - 2) < 0.51, `dx ${step.dx} should be ~2`);
    assert.ok(Math.abs(step.dy - 1) < 0.51, `dy ${step.dy} should be ~1`);
  }

  // x/y accumulate the per-frame shifts into a trajectory.
  assert.ok(Math.abs(path[2].x - 4) < 1.01, `x ${path[2].x} should be ~4`);
  assert.ok(Math.abs(path[2].y - 2) < 1.01, `y ${path[2].y} should be ~2`);
});

test('estimateMotion reports no movement for a locked-off shot', () => {
  const frame = makeFrame(0, 0);
  const path = estimateMotion([frame, frame, frame], { blockSize: 8, searchRadius: 6 });

  assert.equal(path.length, 3);
  for (const step of path) {
    assert.ok(Math.abs(step.dx) < 0.51, `dx ${step.dx} should be ~0`);
    assert.ok(Math.abs(step.dy) < 0.51, `dy ${step.dy} should be ~0`);
    assert.ok(Math.abs(step.x) < 0.51, `x ${step.x} should stay ~0`);
    assert.ok(Math.abs(step.y) < 0.51, `y ${step.y} should stay ~0`);
  }
});

test('estimateMotion handles negative shifts', () => {
  const frames = [makeFrame(0, 0), makeFrame(-3, -2)];
  const path = estimateMotion(frames, { blockSize: 8, searchRadius: 6 });

  assert.ok(Math.abs(path[1].dx - -3) < 0.51, `dx ${path[1].dx} should be ~-3`);
  assert.ok(Math.abs(path[1].dy - -2) < 0.51, `dy ${path[1].dy} should be ~-2`);
});

test('estimateMotion of no frames is an empty path', () => {
  assert.deepEqual(estimateMotion([]), []);
});

test('smoothPath takes the spike out without changing the length', () => {
  const path = [
    { frame: 0, x: 0, y: 0, dx: 0, dy: 0 },
    { frame: 1, x: 10, y: 0, dx: 10, dy: 0 },
    { frame: 2, x: 0, y: 0, dx: -10, dy: 0 },
    { frame: 3, x: 0, y: 0, dx: 0, dy: 0 },
  ];

  const smoothed = smoothPath(path, { window: 3 });

  assert.equal(smoothed.length, path.length);
  assert.ok(smoothed[1].x < 10, `spike should shrink, got ${smoothed[1].x}`);
  assert.ok(smoothed[1].x > 0, `spike should not vanish entirely, got ${smoothed[1].x}`);
  // The original path is left alone.
  assert.equal(path[1].x, 10);
});

test('smoothPath leaves a steady drift roughly where it was', () => {
  const path = [0, 1, 2, 3, 4].map((i) => ({
    frame: i,
    x: i * 2,
    y: i,
    dx: i === 0 ? 0 : 2,
    dy: i === 0 ? 0 : 1,
  }));

  const smoothed = smoothPath(path, { window: 3 });

  assert.ok(Math.abs(smoothed[2].x - 4) < 0.51, `x ${smoothed[2].x} should stay ~4`);
  assert.ok(Math.abs(smoothed[2].y - 2) < 0.51, `y ${smoothed[2].y} should stay ~2`);
});

test('pathToCSV writes a header and one row per frame', () => {
  const path = [
    { frame: 0, x: 0, y: 0, dx: 0, dy: 0 },
    { frame: 1, x: 2, y: -1, dx: 2, dy: -1 },
    { frame: 2, x: 4, y: -1, dx: 2, dy: 0 },
  ];

  const lines = pathToCSV(path).trim().split('\n');

  assert.equal(lines[0], 'frame,x,y,dx,dy');
  assert.equal(lines.length, path.length + 1);
  assert.equal(lines[1], '0,0,0,0,0');
  assert.equal(lines[2], '1,2,-1,2,-1');
});

test('pathToCSV of an empty path is just the header', () => {
  assert.equal(pathToCSV([]).trim(), 'frame,x,y,dx,dy');
});

test('pathStats summarises distance, speed, and bounds', () => {
  // Two 3-4-5 steps: 5px each, 10px in total.
  const path = [
    { frame: 0, x: 0, y: 0, dx: 0, dy: 0 },
    { frame: 1, x: 3, y: 4, dx: 3, dy: 4 },
    { frame: 2, x: 6, y: 8, dx: 3, dy: 4 },
  ];

  const stats = pathStats(path);

  assert.equal(stats.frames, 3);
  assert.ok(Math.abs(stats.distance - 10) < 1e-9, `distance ${stats.distance} should be 10`);
  assert.ok(Math.abs(stats.maxSpeed - 5) < 1e-9, `maxSpeed ${stats.maxSpeed} should be 5`);
  assert.ok(Math.abs(stats.meanSpeed - 5) < 1e-9, `meanSpeed ${stats.meanSpeed} should be 5`);
  assert.equal(stats.bounds.minX, 0);
  assert.equal(stats.bounds.maxX, 6);
  assert.equal(stats.bounds.minY, 0);
  assert.equal(stats.bounds.maxY, 8);
});

test('pathStats of an empty path is all zeros', () => {
  const stats = pathStats([]);
  assert.equal(stats.frames, 0);
  assert.equal(stats.distance, 0);
});
