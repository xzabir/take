// Exporters: every frame and every value has to survive the trip.
//
// A path with distinctive numbers goes in; the tests parse the
// output back and check frame numbers and values row by row, rather
// than trusting that a plausible-looking script contains the take.
// JSON gets the full round-trip: parse(export(path)) is the path.

import { describe, expect, it } from 'vitest';

import { exportAfterEffects } from '../src/exporters/after-effects';
import { exportBlender } from '../src/exporters/blender';
import { exportCSV } from '../src/exporters/csv';
import { exportJSON, parseJSON } from '../src/exporters/json';
import { exportThree } from '../src/exporters/three';
import type { CameraPath, CameraSample } from '../src/core/types';

const FPS = 24;

// Values chosen to be recognisable in any format and exact in
// decimal: halves and quarters, signs both ways.
const SAMPLES: CameraSample[] = [
  { time: 0, x: 0, y: 0, rotation: 0, scale: 1, confidence: 1 },
  { time: 1 / FPS, x: 2.5, y: -1.25, rotation: 0.01, scale: 1.002, confidence: 0.95 },
  { time: 2 / FPS, x: 5.75, y: -2.5, rotation: 0.025, scale: 1.005, confidence: 0.9 },
  { time: 3 / FPS, x: 5.25, y: 0.5, rotation: -0.005, scale: 0.998, confidence: 0.85 },
  { time: 4 / FPS, x: -3.5, y: 4.75, rotation: -0.02, scale: 0.99, confidence: 0.8 },
];

const PATH: CameraPath = { samples: SAMPLES, fps: FPS, width: 160, height: 90 };

describe('exportCSV', () => {
  it('writes a header and one row per frame with the measured values', () => {
    const lines = exportCSV(PATH).trimEnd().split('\n');
    expect(lines[0]).toBe('frame,time,x,y,dx,dy,rotation,scale,confidence');
    expect(lines).toHaveLength(SAMPLES.length + 1);

    lines.slice(1).forEach((line, i) => {
      const [frame, time, x, y, dx, dy, rotation, scale, confidence] = line.split(',').map(Number);
      const sample = SAMPLES[i]!;
      const prev = SAMPLES[i - 1];
      expect(frame).toBe(i);
      expect(time).toBeCloseTo(sample.time, 6);
      expect(x).toBeCloseTo(sample.x, 6);
      expect(y).toBeCloseTo(sample.y, 6);
      expect(dx).toBeCloseTo(prev ? sample.x - prev.x : 0, 6);
      expect(dy).toBeCloseTo(prev ? sample.y - prev.y : 0, 6);
      expect(rotation).toBeCloseTo(sample.rotation, 6);
      expect(scale).toBeCloseTo(sample.scale, 6);
      expect(confidence).toBeCloseTo(sample.confidence, 6);
    });
  });

  it('honours startFrame, axis flips and a missing header', () => {
    const lines = exportCSV(PATH, {
      startFrame: 100,
      flipX: true,
      includeHeader: false,
    })
      .trimEnd()
      .split('\n');
    expect(lines).toHaveLength(SAMPLES.length);
    const first = lines[0]!.split(',').map(Number);
    const second = lines[1]!.split(',').map(Number);
    expect(first[0]).toBe(100);
    expect(second[0]).toBe(101);
    expect(second[2]).toBeCloseTo(-SAMPLES[1]!.x, 6); // x flipped
    expect(second[4]).toBeCloseTo(-SAMPLES[1]!.x, 6); // dx flipped with it
    expect(second[3]).toBeCloseTo(SAMPLES[1]!.y, 6); // y untouched
  });

  it('exports an empty path as just the header', () => {
    expect(exportCSV({ ...PATH, samples: [] })).toBe(
      'frame,time,x,y,dx,dy,rotation,scale,confidence\n',
    );
  });
});

describe('exportJSON / parseJSON', () => {
  it('round-trips a path exactly', () => {
    const text = exportJSON(PATH);
    expect(parseJSON(text)).toEqual(PATH);
    // And it is plain JSON any other tool can read, not a dialect.
    expect(JSON.parse(text)).toEqual(PATH);
  });

  it('round-trips frame by frame, values intact', () => {
    const parsed = parseJSON(exportJSON(PATH));
    expect(parsed.fps).toBe(FPS);
    expect(parsed.width).toBe(160);
    expect(parsed.height).toBe(90);
    parsed.samples.forEach((sample, i) => {
      expect(sample).toEqual(SAMPLES[i]);
    });
  });

  it('writes one compact line when pretty is off, and still round-trips', () => {
    const text = exportJSON(PATH, { pretty: false });
    expect(text.trimEnd()).not.toContain('\n');
    expect(parseJSON(text)).toEqual(PATH);
  });

  it('rejects text that is not a path', () => {
    expect(() => parseJSON('not json')).toThrow(SyntaxError);
    expect(() => parseJSON('{"samples": [{"x": "left"}]}')).toThrow(TypeError);
    expect(() => parseJSON('42')).toThrow(TypeError);
  });
});

describe('exportBlender', () => {
  it('keys every frame with its x, y and roll', () => {
    const script = exportBlender(PATH);
    const rows = [...script.matchAll(/^\s*\((\d+), ([-\d.]+), ([-\d.]+), ([-\d.]+)\),$/gm)];
    expect(rows).toHaveLength(SAMPLES.length);
    rows.forEach((row, i) => {
      // Blender frames start at 1.
      expect(Number(row[1])).toBe(i + 1);
      expect(Number(row[2])).toBeCloseTo(SAMPLES[i]!.x, 6);
      expect(Number(row[3])).toBeCloseTo(SAMPLES[i]!.y, 6);
      expect(Number(row[4])).toBeCloseTo(SAMPLES[i]!.rotation, 6);
    });
    expect(script).toContain('import bpy');
    expect(script).toContain('TakeCamera');
  });

  it('honours startFrame and a custom camera name', () => {
    const script = exportBlender(PATH, { startFrame: 48, name: 'HandheldCam' });
    expect(script).toContain('HandheldCam');
    expect(script).toMatch(/^\s*\(48, 0, 0, 0\),$/m);
    expect(script).toMatch(/^\s*\(52, -3\.5, 4\.75, -0\.02\),$/m);
  });
});

describe('exportThree', () => {
  it('emits one keyframe per frame with position and rotation', () => {
    const snippet = exportThree(PATH);
    const rows = [
      ...snippet.matchAll(
        /\{ frame: (\d+), time: ([-\d.]+), position: \[([-\d.]+), ([-\d.]+), ([-\d.]+)\], rotation: \[([-\d.]+), ([-\d.]+), ([-\d.]+)\] \}/g,
      ),
    ];
    expect(rows).toHaveLength(SAMPLES.length);
    rows.forEach((row, i) => {
      const sample = SAMPLES[i]!;
      expect(Number(row[1])).toBe(i);
      expect(Number(row[2])).toBeCloseTo(sample.time, 6);
      // Default scale 0.01 units/px; y flips for the Y-up world.
      expect(Number(row[3])).toBeCloseTo(sample.x * 0.01, 6);
      expect(Number(row[4])).toBeCloseTo(-sample.y * 0.01, 6);
      expect(Number(row[5])).toBeCloseTo(0, 9);
      // Roll negates: positive rotation.z is counter-clockwise.
      expect(Number(row[8])).toBeCloseTo(-sample.rotation, 6);
    });
    expect(snippet).toContain('takeKeyframes');
    expect(snippet).toContain(`takeFps = ${FPS}`);
  });

  it('honours scale, startFrame and the export name', () => {
    const snippet = exportThree(PATH, {
      scale: 0.1,
      startFrame: 10,
      exportName: 'weddingKeys',
    });
    expect(snippet).toContain('weddingKeys');
    expect(snippet).toMatch(/\{ frame: 10, time: 0, position: \[0, 0, 0\]/);
    // Frame 11 is sample 1: x 2.5px at 0.1 units/px.
    expect(snippet).toMatch(/\{ frame: 11, [^}]*position: \[0\.25, 0\.125, 0\]/);
  });
});

describe('exportAfterEffects', () => {
  it('keys every frame by time with x, y and roll', () => {
    const script = exportAfterEffects(PATH);
    const rows = [...script.matchAll(/^\s*\[([-\d.]+), ([-\d.]+), ([-\d.]+), ([-\d.]+)\],?$/gm)];
    expect(rows).toHaveLength(SAMPLES.length);
    rows.forEach((row, i) => {
      const sample = SAMPLES[i]!;
      expect(Number(row[1])).toBeCloseTo(sample.time, 6);
      expect(Number(row[2])).toBeCloseTo(sample.x, 6);
      expect(Number(row[3])).toBeCloseTo(sample.y, 6);
      expect(Number(row[4])).toBeCloseTo(sample.rotation, 6);
    });
    expect(script).toContain('Take Camera');
  });

  it('honours comp size, layer name and invert', () => {
    const script = exportAfterEffects(PATH, {
      compWidth: 1920,
      compHeight: 1080,
      name: 'Toast Cam',
      invert: true,
    });
    expect(script).toContain('Toast Cam');
    expect(script).toContain('1920');
    expect(script).toContain('1080');
    // Inverted keys describe the content, against the camera move.
    expect(script).toContain('var SIGN = -1;');
  });
});

describe('all exporters', () => {
  it('carry every frame of a longer take', () => {
    const samples: CameraSample[] = Array.from({ length: 48 }, (_, i) => ({
      time: i / FPS,
      x: Math.sin(i / 5) * 8,
      y: Math.cos(i / 7) * 5,
      rotation: 0.001 * i,
      scale: 1,
      confidence: 0.9,
    }));
    const path: CameraPath = { samples, fps: FPS, width: 160, height: 90 };

    expect(exportCSV(path).trimEnd().split('\n')).toHaveLength(49);
    expect(parseJSON(exportJSON(path)).samples).toHaveLength(48);
    expect(exportBlender(path).match(/^\s*\(\d+,/gm)).toHaveLength(48);
    expect(exportThree(path).match(/\{ frame: \d+,/g)).toHaveLength(48);
    expect(exportAfterEffects(path).match(/^\s*\[[-\d.]+,/gm)).toHaveLength(48);
  });
});
