// Take lab — the playground.
//
// A synthetic handheld shot plays on the monitor; Analyze reads the move
// back out of the pixels and plots it against the truth it was shot with.
// Drop in a real video and the same pipeline samples it frame by frame.
// Everything the slider does to the path is what the exports hand to post.
//
// The lab speaks the library's own types throughout (../index): frames
// are grayscale Float32Array 0..1, paths are CameraSample[] in camera
// displacement (+x right, +y down), and the synthetic truth is a
// CameraPath in the same terms, so recovered and truth compare directly
// with no sign flips or shape adapters in between.

import {
  computeStats,
  estimateFrameMotion,
  exportAfterEffects,
  exportBlender,
  exportCSV,
  exportJSON,
  exportThree,
  generateSyntheticShot,
  handheldPath,
  smoothPath,
} from '../index';
import type { CameraPath, CameraSample, Frame } from '../index';
import { drawTrajectory } from './plot';
import type { PlotSeries } from './plot';

// ---------------------------------------------------------------- types

type Mode = 'synthetic' | 'upload';
type ExportFormat = 'json' | 'csv' | 'blender' | 'three' | 'ae';

interface Snapshot {
  frames: Frame[];
  analysisFrames: Frame[];
  truth: CameraSample[] | null;
  recovered: CameraSample[];
  fps: number;
  width: number;
  height: number;
  sourceName: string;
}

// ---------------------------------------------------------------- dom

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`missing #${id}`);
  return node as T;
}

const viewCanvas = el<HTMLCanvasElement>('viewCanvas');
const videoEl = el<HTMLVideoElement>('videoEl');
const viewport = el<HTMLDivElement>('viewport');
const plotCanvas = el<HTMLCanvasElement>('plotCanvas');
const playBtn = el<HTMLButtonElement>('playBtn');
const analyzeBtn = el<HTMLButtonElement>('analyzeBtn');
const cancelBtn = el<HTMLButtonElement>('cancelBtn');
const newTakeBtn = el<HTMLButtonElement>('newTakeBtn');
const syntheticBtn = el<HTMLButtonElement>('syntheticBtn');
const scrubRange = el<HTMLInputElement>('scrubRange');
const frameLabel = el<HTMLSpanElement>('frameLabel');
const speedSelect = el<HTMLSelectElement>('speedSelect');
const sampleFpsSelect = el<HTMLSelectElement>('sampleFpsSelect');
const fileInput = el<HTMLInputElement>('fileInput');
const progressWrap = el<HTMLDivElement>('progressWrap');
const progressBar = el<HTMLDivElement>('progressBar');
const progressLabel = el<HTMLSpanElement>('progressLabel');
const statusLine = el<HTMLParagraphElement>('statusLine');
const smoothRange = el<HTMLInputElement>('smoothRange');
const smoothOut = el<HTMLOutputElement>('smoothOut');
const jitterOut = el<HTMLParagraphElement>('jitterOut');
const statsGrid = el<HTMLDListElement>('statsGrid');
const statsMeta = el<HTMLParagraphElement>('statsMeta');
const exportSmoothed = el<HTMLInputElement>('exportSmoothed');
const copyJsonBtn = el<HTMLButtonElement>('copyJsonBtn');
const tcText = el<HTMLSpanElement>('tcText');
const timecodeBox = el<HTMLDivElement>('timecodeBox');

// ---------------------------------------------------------------- state

const ANALYSIS_W = 320;
const SYNTH_FPS = 24;
const SYNTH_FRAMES = 120; // 5 seconds at 24 — a held breath and a settle
const MAX_UPLOAD_SECONDS = 15;
const MAX_UPLOAD_FRAMES = 361;

const state = {
  mode: 'synthetic' as Mode,
  takeNo: 1,
  seed: 20261223,
  fps: SYNTH_FPS,
  width: ANALYSIS_W,
  height: 180,
  sourceName: 'synthetic handheld',
  frames: [] as Frame[], // display frames (synthetic) — empty for upload
  analysisFrames: [] as Frame[],
  frameCanvases: [] as HTMLCanvasElement[],
  truth: null as CameraSample[] | null,
  recovered: [] as CameraSample[],
  smoothed: [] as CameraSample[],
  playhead: 0, // float, in frames
  playing: false,
  speed: 1,
  busy: false,
  cancelRequested: false,
  videoUrl: '',
  sampledSeconds: 0,
  synthCache: null as Snapshot | null,
};

// ---------------------------------------------------------------- utils

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const pad2 = (n: number) => String(Math.floor(Math.abs(n))).padStart(2, '0');

function formatTimecode(seconds: number, fps: number): string {
  const total = Math.max(0, Math.floor(seconds * fps));
  const f = total % fps;
  const s = Math.floor(total / fps) % 60;
  const m = Math.floor(total / (fps * 60)) % 60;
  const h = Math.floor(total / (fps * 3600));
  return `${pad2(h)}:${pad2(m)}:${pad2(s)}:${pad2(f)}`;
}

function setStatus(html: string): void {
  statusLine.innerHTML = html;
}

function setProgress(fraction: number | null, label = ''): void {
  if (fraction === null) {
    progressWrap.hidden = true;
    return;
  }
  progressWrap.hidden = false;
  progressBar.style.width = `${Math.round(clamp(fraction, 0, 1) * 100)}%`;
  progressLabel.textContent = label || `${Math.round(clamp(fraction, 0, 1) * 100)}%`;
}

function setBusy(busy: boolean): void {
  state.busy = busy;
  analyzeBtn.disabled = busy;
  newTakeBtn.disabled = busy;
  cancelBtn.hidden = !busy;
  updateRec();
}

function updateRec(): void {
  timecodeBox.classList.toggle('live', state.playing || state.busy);
}

const nextTick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function download(filename: string, content: string, mime: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

// ------------------------------------------------------- monitor drawing

function hash(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
}

/**
 * A little street the camera can drift across, drawn only if a synthetic
 * frame canvas is missing. camX/camY are where the camera has drifted
 * to; the world slides the other way, nearer layers faster.
 */
function drawScene(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  camX: number,
  camY: number,
  seed: number,
): void {
  const sky = ctx.createLinearGradient(0, 0, 0, h);
  sky.addColorStop(0, '#2b2620');
  sky.addColorStop(0.55, '#57452c');
  sky.addColorStop(1, '#8a6a3e');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h);

  // Far rooftops.
  ctx.fillStyle = '#3a3128';
  const farOff = -camX * 0.25;
  for (let i = -1; i < 9; i++) {
    const bw = w / 6;
    const bh = h * (0.34 + hash(seed + i * 3) * 0.22);
    ctx.fillRect(i * bw + (farOff % bw), h * 0.72 - bh - camY * 0.25, bw - 4, bh);
  }

  // Mid buildings with lit windows — the texture block matching eats.
  const midOff = -camX * 0.6;
  const midY = -camY * 0.6;
  for (let i = -1; i < 7; i++) {
    const bw = w / 4.2;
    const x = i * bw + (midOff % bw);
    const bh = h * (0.52 + hash(seed + 40 + i * 7) * 0.2);
    const top = h * 0.78 - bh + midY;
    ctx.fillStyle = i % 2 ? '#241e18' : '#2e2620';
    ctx.fillRect(x, top, bw - 6, bh);
    for (let wy = 0; wy < 6; wy++) {
      for (let wx = 0; wx < 4; wx++) {
        const lit = hash(seed + i * 101 + wy * 13 + wx * 29) > 0.45;
        ctx.fillStyle = lit ? 'rgba(244, 197, 110, 0.9)' : 'rgba(20, 17, 14, 0.9)';
        ctx.fillRect(
          x + 10 + wx * ((bw - 26) / 4),
          top + 12 + wy * ((bh - 24) / 6),
          (bw - 26) / 4 - 7,
          (bh - 24) / 6 - 8,
        );
      }
    }
  }

  // Street, kerb markings, lamp posts in the near layer.
  ctx.fillStyle = '#1c1916';
  ctx.fillRect(0, h * 0.78 - camY, w, h * 0.22 + Math.abs(camY));
  ctx.fillStyle = 'rgba(237, 232, 220, 0.5)';
  const dashOff = -camX % 90;
  for (let x = dashOff - 90; x < w + 90; x += 90) {
    ctx.fillRect(x, h * 0.9 - camY, 44, 4);
  }
  const lampOff = -camX % (w / 2.4);
  for (let i = -1; i < 4; i++) {
    const x = i * (w / 2.4) + lampOff + w * 0.12;
    const base = h * 0.82 - camY;
    ctx.strokeStyle = '#100e0c';
    ctx.lineWidth = Math.max(3, w / 220);
    ctx.beginPath();
    ctx.moveTo(x, base);
    ctx.lineTo(x, base - h * 0.34);
    ctx.lineTo(x + w * 0.045, base - h * 0.34);
    ctx.stroke();
    const glow = ctx.createRadialGradient(
      x + w * 0.045,
      base - h * 0.33,
      0,
      x + w * 0.045,
      base - h * 0.33,
      w * 0.07,
    );
    glow.addColorStop(0, 'rgba(255, 214, 140, 0.85)');
    glow.addColorStop(1, 'rgba(255, 214, 140, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(x - w * 0.04, base - h * 0.44, w * 0.17, h * 0.22);
  }

  // A painted sign, because every street has one and trackers love edges.
  const signX = w * 0.62 - camX * 0.85;
  const signY = h * 0.3 - camY * 0.85;
  ctx.fillStyle = '#ede8dc';
  ctx.fillRect(signX, signY, w * 0.17, h * 0.085);
  ctx.fillStyle = '#171613';
  ctx.font = `700 ${Math.round(h * 0.045)}px ui-monospace, Menlo, monospace`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('TAKE ST', signX + w * 0.085, signY + h * 0.045);
}

/** Turn a grayscale 0..1 frame into a displayable canvas, warm-tinted. */
function frameToCanvas(frame: Frame): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = frame.width;
  canvas.height = frame.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;
  const img = ctx.createImageData(frame.width, frame.height);
  const { data } = frame;
  for (let i = 0; i < data.length; i++) {
    const g = clamp((data[i] as number) * 255, 0, 255);
    const dst = i * 4;
    // Duotone: cool shadow to warm paper, so a gray frame still
    // looks like it came off a monitor and not a spreadsheet.
    img.data[dst] = clamp(g * 1.06 + 6, 0, 255);
    img.data[dst + 1] = clamp(g * 0.98 + 3, 0, 255);
    img.data[dst + 2] = clamp(g * 0.84, 0, 255);
    img.data[dst + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

function frameCount(): number {
  if (state.mode === 'upload') return Math.max(1, state.analysisFrames.length);
  return Math.max(1, state.frames.length || state.truth?.length || 1);
}

function drawMonitor(): void {
  if (state.mode === 'upload') return; // the <video> is the monitor
  const ctx = viewCanvas.getContext('2d');
  if (!ctx) return;
  const w = viewCanvas.width;
  const h = viewCanvas.height;
  const idx = clamp(Math.floor(state.playhead), 0, frameCount() - 1);

  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, w, h);

  const still = state.frameCanvases[idx];
  if (still) {
    // Cover-fit the analysis frame onto the 16:9 monitor.
    const scale = Math.max(w / still.width, h / still.height);
    const dw = still.width * scale;
    const dh = still.height * scale;
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(still, (w - dw) / 2, (h - dh) / 2, dw, dh);
  } else {
    const p = state.truth?.[idx] ?? state.recovered[idx];
    const sx = state.width > 0 ? w / state.width : 3;
    drawScene(ctx, w, h, (p?.x ?? 0) * sx, (p?.y ?? 0) * sx, state.seed);
  }

  // Viewfinder furniture: thirds, centre cross, corner brackets.
  ctx.strokeStyle = 'rgba(237, 232, 220, 0.14)';
  ctx.lineWidth = 1;
  for (const fx of [1 / 3, 2 / 3]) {
    ctx.beginPath();
    ctx.moveTo(w * fx, 0);
    ctx.lineTo(w * fx, h);
    ctx.stroke();
  }
  for (const fy of [1 / 3, 2 / 3]) {
    ctx.beginPath();
    ctx.moveTo(0, h * fy);
    ctx.lineTo(w, h * fy);
    ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(232, 163, 61, 0.55)';
  ctx.beginPath();
  ctx.moveTo(w / 2 - 14, h / 2);
  ctx.lineTo(w / 2 + 14, h / 2);
  ctx.moveTo(w / 2, h / 2 - 14);
  ctx.lineTo(w / 2, h / 2 + 14);
  ctx.stroke();
  const corner = 26;
  const inset = 18;
  ctx.strokeStyle = 'rgba(237, 232, 220, 0.5)';
  ctx.lineWidth = 2;
  const corners: Array<[number, number, number, number]> = [
    [inset, inset, 1, 1],
    [w - inset, inset, -1, 1],
    [inset, h - inset, 1, -1],
    [w - inset, h - inset, -1, -1],
  ];
  for (const [cx, cy, sx, sy] of corners) {
    ctx.beginPath();
    ctx.moveTo(cx + corner * sx, cy);
    ctx.lineTo(cx, cy);
    ctx.lineTo(cx, cy + corner * sy);
    ctx.stroke();
  }

  // Burn-in.
  ctx.font = '15px ui-monospace, Menlo, Consolas, monospace';
  ctx.textBaseline = 'bottom';
  ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
  ctx.fillRect(0, h - 34, w, 34);
  ctx.fillStyle = '#ede8dc';
  ctx.textAlign = 'left';
  ctx.fillText(`CAM A  TC ${formatTimecode(idx / state.fps, state.fps)}`, 16, h - 10);
  ctx.textAlign = 'right';
  ctx.fillStyle = '#e8a33d';
  ctx.fillText(`TAKE ${pad2(state.takeNo)} · f ${idx}`, w - 16, h - 10);
}

// ------------------------------------------------------------- playback

let rafId = 0;
let lastTs = 0;
let lastDrawnFrame = -1;

function setPlayhead(frame: number, seekVideo = false): void {
  const max = frameCount() - 1;
  state.playhead = clamp(frame, 0, max);
  const idx = Math.floor(state.playhead);
  scrubRange.max = String(max);
  if (document.activeElement !== scrubRange) scrubRange.value = String(idx);
  frameLabel.textContent = `f ${idx} / ${max}`;
  tcText.textContent = formatTimecode(idx / state.fps, state.fps);
  if (seekVideo && state.mode === 'upload' && Number.isFinite(videoEl.duration)) {
    videoEl.currentTime = clamp(idx / state.fps, 0, Math.max(0, videoEl.duration - 0.01));
  }
  if (idx !== lastDrawnFrame) {
    lastDrawnFrame = idx;
    drawMonitor();
    drawPlot();
  }
}

function playbackLoop(ts: number): void {
  if (!state.playing) return;
  const dt = Math.min(0.1, (ts - lastTs) / 1000 || 0);
  lastTs = ts;
  if (state.mode === 'upload') {
    if (videoEl.currentTime >= state.sampledSeconds - 0.02 || videoEl.ended) {
      videoEl.currentTime = 0;
      void videoEl.play().catch(() => undefined);
    }
    setPlayhead(videoEl.currentTime * state.fps);
  } else {
    let next = state.playhead + dt * state.fps * state.speed;
    if (next >= frameCount()) next = 0; // loop the take, like dailies
    setPlayhead(next);
  }
  rafId = requestAnimationFrame(playbackLoop);
}

function setPlaying(playing: boolean): void {
  state.playing = playing;
  playBtn.textContent = playing ? '❚❚ Pause' : '▶ Play';
  updateRec();
  cancelAnimationFrame(rafId);
  if (state.mode === 'upload') {
    if (playing) void videoEl.play().catch(() => setPlaying(false));
    else videoEl.pause();
  }
  if (playing) {
    lastTs = performance.now();
    rafId = requestAnimationFrame(playbackLoop);
  }
}

// ------------------------------------------------------ plot + smoothing

function drawPlot(): void {
  const series: PlotSeries[] = [
    {
      label: 'Truth',
      color: '#e8a33d',
      points: state.truth ?? [],
      dashed: true,
      width: 1.8,
      visible: el<HTMLInputElement>('showTruth').checked,
    },
    {
      label: 'Recovered',
      color: '#4fb3a9',
      points: state.recovered,
      width: 1.8,
      visible: el<HTMLInputElement>('showRecovered').checked,
    },
    {
      label: 'Smoothed',
      color: '#f4eedd',
      points: state.smoothed,
      width: 2.2,
      visible: el<HTMLInputElement>('showSmoothed').checked,
    },
  ];
  drawTrajectory(plotCanvas, series, {
    playhead: Math.floor(state.playhead),
    emptyText: state.truth
      ? 'TRUTH LOADED — RUN ANALYZE TO RECOVER IT'
      : 'NO TRACK YET — RUN ANALYZE',
  });
}

/**
 * The slider smooths, but never all the way: smoothPath's preserveJitter
 * puts a floor of the original tremor back on top of the smoothed move,
 * because the tremor is the performance. At 100% smoothing, 20% of the
 * raw wobble still rides on the path.
 */
function applySmoothing(): void {
  const amount = Number(smoothRange.value) / 100;
  const keep = 1 - 0.8 * amount;
  smoothOut.textContent = `${Math.round(amount * 100)}%`;
  jitterOut.textContent =
    amount === 0
      ? 'Jitter kept: 100% — the tremor is the performance.'
      : `Jitter kept: ${Math.round(keep * 100)}% — smoothing takes the estimation ` +
        'noise, the hand stays.';

  if (state.recovered.length === 0) {
    state.smoothed = [];
    return;
  }
  const smoothed = smoothPath(state.recovered, amount, keep);
  // Smoothing can drag frame 0 off the origin; pin it back so the path
  // still starts where the shot started.
  const first = smoothed[0] as CameraSample;
  const origin = state.recovered[0] as CameraSample;
  const ox = first.x - origin.x;
  const oy = first.y - origin.y;
  state.smoothed = smoothed.map((sample) => ({
    ...sample,
    x: sample.x - ox,
    y: sample.y - oy,
  }));
}

// ---------------------------------------------------------------- stats

function localStats(path: CameraSample[]) {
  const n = path.length;
  const first = path[0] as CameraSample | undefined;
  const last = path[n - 1] as CameraSample | undefined;
  const duration = n > 1 && first && last ? last.time - first.time : 0;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let length = 0;
  let peakSpeed = 0;
  let confSum = 0;
  let lowConf = 0;
  path.forEach((sample, i) => {
    minX = Math.min(minX, sample.x);
    maxX = Math.max(maxX, sample.x);
    minY = Math.min(minY, sample.y);
    maxY = Math.max(maxY, sample.y);
    confSum += sample.confidence;
    if (sample.confidence < 0.35) lowConf++;
    if (i > 0) {
      const prev = path[i - 1] as CameraSample;
      const step = Math.hypot(sample.x - prev.x, sample.y - prev.y);
      length += step;
      const dt = Math.max(1e-6, sample.time - prev.time);
      peakSpeed = Math.max(peakSpeed, step / dt);
    }
  });
  const drift = n > 1 && first && last ? Math.hypot(last.x - first.x, last.y - first.y) : 0;
  return {
    frames: n,
    duration,
    drift,
    rangeX: n ? maxX - minX : 0,
    rangeY: n ? maxY - minY : 0,
    pathLength: length,
    meanSpeed: duration > 0 ? length / duration : 0,
    peakSpeed,
    meanConfidence: n ? confSum / n : null,
    lowConf,
  };
}

function recoveryError(): { rms: number; peak: number } | null {
  if (!state.truth || state.recovered.length < 2) return null;
  const n = Math.min(state.truth.length, state.recovered.length);
  const t0 = state.truth[0];
  const r0 = state.recovered[0];
  let sum = 0;
  let peak = 0;
  for (let i = 0; i < n; i++) {
    const d = Math.hypot(
      state.recovered[i].x - r0.x - (state.truth[i].x - t0.x),
      state.recovered[i].y - r0.y - (state.truth[i].y - t0.y),
    );
    sum += d * d;
    peak = Math.max(peak, d);
  }
  return { rms: Math.sqrt(sum / n), peak };
}

function exportPath(): CameraSample[] {
  return exportSmoothed.checked && state.smoothed.length ? state.smoothed : state.recovered;
}

/** The path as the exporters and stats expect it: samples plus geometry. */
function exportCameraPath(): CameraPath {
  return {
    samples: exportPath(),
    fps: state.fps,
    width: state.width,
    height: state.height,
  };
}

function updateStats(): void {
  const path = exportPath();
  const has = path.length > 1;
  document.querySelectorAll<HTMLButtonElement>('.export-btn').forEach((b) => {
    b.disabled = !has;
  });
  copyJsonBtn.disabled = !has;

  if (!has) {
    statsGrid.innerHTML = [
      ['Frames', '—'],
      ['Duration', '—'],
      ['Drift', '—'],
      ['Path length', '—'],
      ['Mean speed', '—'],
      ['Peak speed', '—'],
      ['Shake (RMS)', '—'],
      ['Tremor', '—'],
    ]
      .map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`)
      .join('');
    statsMeta.textContent = 'Run Analyze and the numbers land here.';
    return;
  }

  const local = localStats(path);
  // Core stats for the tremor numbers; local arithmetic for the plain
  // geometry so the readout never disagrees with the plot.
  const core = computeStats(exportCameraPath());
  const err = recoveryError();
  const conf = localStats(state.recovered).meanConfidence;

  const rows: Array<[string, string]> = [
    ['Frames', `${local.frames}`],
    ['Duration', `${local.duration.toFixed(2)} <small>s @ ${state.fps}fps</small>`],
    ['Drift', `${local.drift.toFixed(1)} <small>px</small>`],
    ['Range x / y', `${local.rangeX.toFixed(0)} / ${local.rangeY.toFixed(0)} <small>px</small>`],
    ['Path length', `${local.pathLength.toFixed(0)} <small>px</small>`],
    ['Mean speed', `${local.meanSpeed.toFixed(1)} <small>px/s</small>`],
    ['Peak speed', `${local.peakSpeed.toFixed(0)} <small>px/s</small>`],
    ['Shake (RMS)', `${core.jitterRMS.toFixed(2)} <small>px</small>`],
    [
      'Tremor',
      core.dominantFrequency > 0
        ? `${core.dominantFrequency.toFixed(1)} <small>Hz dominant</small>`
        : '—',
    ],
    ['Confidence', conf === null ? '—' : `${Math.round(conf * 100)}<small>% mean</small>`],
  ];
  if (err) {
    rows.push(['Recovery error', `${err.rms.toFixed(2)} <small>px RMS</small>`]);
    rows.push(['Worst frame', `${err.peak.toFixed(2)} <small>px off truth</small>`]);
  }
  statsGrid.innerHTML = rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('');
  statsMeta.textContent =
    `${state.sourceName} · ${exportSmoothed.checked ? 'smoothed' : 'raw recovered'} path · ` +
    `camera displacement in pixels at ${state.width}px analysis width.`;
}

// ------------------------------------------------------------- analysis

/**
 * Track the take frame by frame so progress and cancel stay honest.
 * estimateFrameMotion reports image-content displacement, so the camera
 * path accumulates its negation — the same accumulation estimateMotion
 * does for a whole take (x/y negated once, roll as reported, scale
 * multiplied). A step with no confidence holds the previous position
 * rather than trusting a guess, and keeps its low confidence.
 */
async function analyze(): Promise<void> {
  const frames = state.analysisFrames;
  if (state.busy) return;
  if (frames.length < 2) {
    setStatus('<span class="err">Nothing to analyze yet</span> — no frames on the monitor.');
    return;
  }
  setBusy(true);
  state.cancelRequested = false;
  setStatus(
    `Tracking <b>${escapeHtml(state.sourceName)}</b> — block matching and ` +
      'Lucas-Kanade, pooled, median wins…',
  );
  setProgress(0, `frame 0 / ${frames.length - 1}`);

  const recovered: CameraSample[] = [{ time: 0, x: 0, y: 0, rotation: 0, scale: 1, confidence: 1 }];
  let x = 0;
  let y = 0;
  let rotation = 0;
  let scale = 1;
  let cancelled = false;
  let budgetStart = performance.now();
  for (let i = 1; i < frames.length; i++) {
    if (state.cancelRequested) {
      cancelled = true;
      break;
    }
    const step = estimateFrameMotion(frames[i - 1] as Frame, frames[i] as Frame);
    if (step.confidence > 0) {
      x -= step.dx;
      y -= step.dy;
      rotation += step.rotation;
      scale *= step.scale;
    }
    recovered.push({
      time: i / state.fps,
      x,
      y,
      rotation,
      scale,
      confidence: step.confidence,
    });
    if (performance.now() - budgetStart > 14) {
      setProgress(i / (frames.length - 1), `frame ${i} / ${frames.length - 1}`);
      await nextTick();
      budgetStart = performance.now();
    }
  }

  setProgress(null);
  setBusy(false);

  if (recovered.length < 2) {
    setStatus(
      '<span class="err">The tracker came back empty.</span> ' +
        'Flat frames, fog, or a move faster than the search radius will do that.',
    );
    return;
  }

  state.recovered = recovered;
  applySmoothing();
  updateStats();
  drawPlot();

  const local = localStats(state.recovered);
  const err = recoveryError();
  const confNote =
    local.lowConf > 0
      ? ` · <b>${local.lowConf}</b> low-confidence frame${local.lowConf === 1 ? '' : 's'}`
      : '';
  setStatus(
    `${cancelled ? 'Cancelled — partial track kept. ' : 'Done. '}` +
      `<b>${state.recovered.length} frames</b> tracked from ${escapeHtml(state.sourceName)}` +
      (err ? ` · recovery error <b>${err.rms.toFixed(2)} px RMS</b> against truth` : '') +
      `${confNote}. Scrub the monitor — the plot marker rides along.`,
  );
}

// ------------------------------------------------------- synthetic takes

function loadSynthetic(): void {
  const shake = 0.85 + (state.takeNo % 4) * 0.18;
  const pan = state.takeNo % 2 ? 46 : -38;
  const shot = generateSyntheticShot({
    frames: SYNTH_FRAMES,
    w: ANALYSIS_W,
    h: 180,
    fps: SYNTH_FPS,
    seed: state.seed,
    path: handheldPath(SYNTH_FRAMES, {
      seed: state.seed,
      amplitude: 3 * shake,
      driftX: pan / SYNTH_FRAMES,
      driftY: 0.02,
    }),
  });

  state.mode = 'synthetic';
  state.fps = shot.fps;
  state.sourceName = `synthetic handheld, take ${pad2(state.takeNo)}`;
  // Ground truth is camera displacement in the same pixels the tracker
  // reports, anchored at frame 0 — overlay it as it stands.
  state.truth = shot.groundTruth.samples;
  state.recovered = [];
  state.smoothed = [];
  state.frames = shot.frames;
  state.analysisFrames = shot.frames;
  state.width = shot.width;
  state.height = shot.height;
  state.frameCanvases = state.frames.map(frameToCanvas);
  videoEl.hidden = true;
  viewCanvas.hidden = false;
  syntheticBtn.hidden = true;
  el<HTMLSpanElement>('sourceLabel').textContent = state.sourceName;
  el<HTMLElement>('slateScene').textContent = '01 — SYNTHETIC';
  el<HTMLElement>('slateTake').textContent = pad2(state.takeNo);
  el<HTMLElement>('slateFps').textContent = String(state.fps);
  lastDrawnFrame = -1;
  setPlayhead(0);
  applySmoothing();
  updateStats();
  drawPlot();
}

// ------------------------------------------------------------ uploading

function waitForEvent(target: HTMLVideoElement, event: string, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`timed out waiting for ${event}`));
    }, timeoutMs);
    const onEvent = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(new Error('the browser could not decode that video'));
    };
    const cleanup = () => {
      clearTimeout(timer);
      target.removeEventListener(event, onEvent);
      target.removeEventListener('error', onError);
    };
    target.addEventListener(event, onEvent);
    target.addEventListener('error', onError);
  });
}

async function seekTo(time: number): Promise<void> {
  if (Math.abs(videoEl.currentTime - time) < 0.001 && videoEl.readyState >= 2) return;
  const done = waitForEvent(videoEl, 'seeked', 8000);
  videoEl.currentTime = time;
  await done;
}

function snapshotSynthetic(): void {
  if (state.mode !== 'synthetic') return;
  state.synthCache = {
    frames: state.frames,
    analysisFrames: state.analysisFrames,
    truth: state.truth,
    recovered: state.recovered,
    fps: state.fps,
    width: state.width,
    height: state.height,
    sourceName: state.sourceName,
  };
}

async function handleFile(file: File): Promise<void> {
  if (state.busy) return;
  const looksVideo =
    file.type.startsWith('video/') || /\.(mp4|mov|webm|m4v|mkv|avi)$/i.test(file.name);
  if (!looksVideo) {
    setStatus(
      `<span class="err">${escapeHtml(file.name)} is not a video.</span> Drop a shot — mp4, mov or webm.`,
    );
    return;
  }
  snapshotSynthetic();
  setPlaying(false);
  setBusy(true);
  state.cancelRequested = false;

  if (state.videoUrl) URL.revokeObjectURL(state.videoUrl);
  state.videoUrl = URL.createObjectURL(file);
  videoEl.src = state.videoUrl;
  videoEl.hidden = false;
  viewCanvas.hidden = true;
  syntheticBtn.hidden = false;
  el<HTMLSpanElement>('sourceLabel').textContent = file.name;
  el<HTMLElement>('slateScene').textContent = '02 — UPLOAD';

  try {
    setStatus(`Loading <b>${escapeHtml(file.name)}</b>…`);
    setProgress(0.02, 'loading');
    await waitForEvent(videoEl, 'loadedmetadata', 20000);
    if (!videoEl.videoWidth || !Number.isFinite(videoEl.duration) || videoEl.duration <= 0) {
      throw new Error('no readable picture track in that file');
    }

    const sampleFps = Number(sampleFpsSelect.value) || 24;
    const seconds = Math.min(videoEl.duration, MAX_UPLOAD_SECONDS);
    let count = Math.floor(seconds * sampleFps) + 1;
    if (count > MAX_UPLOAD_FRAMES) count = MAX_UPLOAD_FRAMES;
    const effectiveFps = count > 1 ? (count - 1) / seconds : sampleFps;

    const w = ANALYSIS_W;
    const h = clamp(Math.round((ANALYSIS_W * videoEl.videoHeight) / videoEl.videoWidth), 90, 320);
    const grab = document.createElement('canvas');
    grab.width = w;
    grab.height = h;
    const gtx = grab.getContext('2d', { willReadFrequently: true });
    if (!gtx) throw new Error('canvas unavailable');

    const frames: Frame[] = [];
    for (let i = 0; i < count; i++) {
      if (state.cancelRequested) {
        setProgress(null);
        setBusy(false);
        backToSynthetic();
        setStatus('Sampling cancelled — synthetic take back on the monitor.');
        return;
      }
      await seekTo(Math.min(seconds - 0.001, i / effectiveFps));
      gtx.drawImage(videoEl, 0, 0, w, h);
      const rgba = gtx.getImageData(0, 0, w, h).data;
      const gray = new Float32Array(w * h);
      for (let px = 0; px < w * h; px++) {
        gray[px] =
          (0.299 * (rgba[px * 4] as number) +
            0.587 * (rgba[px * 4 + 1] as number) +
            0.114 * (rgba[px * 4 + 2] as number)) /
          255;
      }
      frames.push({ width: w, height: h, data: gray });
      if (i % 4 === 0 || i === count - 1) {
        setProgress(
          (i + 1) / count,
          `sampling frame ${i + 1} / ${count} @ ${Math.round(effectiveFps)}fps`,
        );
      }
    }

    state.mode = 'upload';
    state.fps = Math.round(effectiveFps);
    state.width = w;
    state.height = h;
    state.frames = [];
    state.frameCanvases = [];
    state.analysisFrames = frames;
    state.truth = null;
    state.recovered = [];
    state.smoothed = [];
    state.sourceName = file.name;
    state.sampledSeconds = seconds;
    el<HTMLElement>('slateFps').textContent = String(state.fps);
    lastDrawnFrame = -1;
    await seekTo(0);
    setPlayhead(0);
    applySmoothing();
    updateStats();
    drawPlot();
    setProgress(null);
    setBusy(false);

    const capped =
      videoEl.duration > MAX_UPLOAD_SECONDS
        ? ` First ${MAX_UPLOAD_SECONDS}s only — trim the shot for the rest.`
        : '';
    setStatus(
      `Sampled <b>${count} frames</b> from ${escapeHtml(file.name)}.${capped} Tracking now…`,
    );
    await analyze();
  } catch (err) {
    setProgress(null);
    setBusy(false);
    backToSynthetic();
    const message = err instanceof Error ? err.message : 'unknown error';
    setStatus(
      `<span class="err">Could not read that shot:</span> ${escapeHtml(message)}. ` +
        'H.264 mp4 or webm travels best; HEVC often needs a transcode first.',
    );
  }
}

function backToSynthetic(): void {
  if (state.busy) return;
  setPlaying(false);
  videoEl.pause();
  const cache = state.synthCache;
  if (!cache) {
    loadSynthetic();
    return;
  }
  state.mode = 'synthetic';
  state.frames = cache.frames;
  state.analysisFrames = cache.analysisFrames;
  state.truth = cache.truth;
  state.recovered = cache.recovered;
  state.fps = cache.fps;
  state.width = cache.width;
  state.height = cache.height;
  state.sourceName = cache.sourceName;
  state.frameCanvases = state.frames.map(frameToCanvas);
  videoEl.hidden = true;
  viewCanvas.hidden = false;
  syntheticBtn.hidden = true;
  el<HTMLSpanElement>('sourceLabel').textContent = state.sourceName;
  el<HTMLElement>('slateScene').textContent = '01 — SYNTHETIC';
  el<HTMLElement>('slateFps').textContent = String(state.fps);
  lastDrawnFrame = -1;
  setPlayhead(0);
  applySmoothing();
  updateStats();
  drawPlot();
  setStatus(
    state.recovered.length
      ? `Back on the synthetic take — its track is still here. <b>${state.recovered.length} frames</b>, truth and all.`
      : 'Back on the synthetic take. Hit <b>Analyze take</b> when ready.',
  );
}

// -------------------------------------------------------------- exports

const EXPORT_FILES: Record<ExportFormat, { suffix: string; mime: string; label: string }> = {
  json: { suffix: 'path.json', mime: 'application/json', label: 'JSON' },
  csv: { suffix: 'path.csv', mime: 'text/csv', label: 'CSV' },
  blender: { suffix: 'blender.py', mime: 'text/x-python', label: 'Blender script' },
  three: { suffix: 'three.js', mime: 'text/javascript', label: 'Three.js module' },
  ae: { suffix: 'after-effects.jsx', mime: 'text/javascript', label: 'After Effects script' },
};

function buildExport(format: ExportFormat): { filename: string; content: string; mime: string } {
  const path = exportCameraPath();
  const name = `take-${pad2(state.takeNo)}`;
  const content =
    format === 'json'
      ? exportJSON(path)
      : format === 'csv'
        ? exportCSV(path)
        : format === 'blender'
          ? exportBlender(path, { name: 'TakeCamera' })
          : format === 'three'
            ? exportThree(path)
            : exportAfterEffects(path, { name: 'Take Camera' });
  const meta = EXPORT_FILES[format];
  return { filename: `${name}-${meta.suffix}`, content, mime: meta.mime };
}

// ---------------------------------------------------------------- wiring

playBtn.addEventListener('click', () => setPlaying(!state.playing));
el<HTMLButtonElement>('restartBtn').addEventListener('click', () => setPlayhead(0, true));
el<HTMLButtonElement>('stepBackBtn').addEventListener('click', () => {
  setPlaying(false);
  setPlayhead(Math.floor(state.playhead) - 1, true);
});
el<HTMLButtonElement>('stepFwdBtn').addEventListener('click', () => {
  setPlaying(false);
  setPlayhead(Math.floor(state.playhead) + 1, true);
});
scrubRange.addEventListener('input', () => {
  setPlayhead(Number(scrubRange.value), true);
});
speedSelect.addEventListener('change', () => {
  state.speed = Number(speedSelect.value) || 1;
  videoEl.playbackRate = state.speed;
});

analyzeBtn.addEventListener('click', () => void analyze());
cancelBtn.addEventListener('click', () => {
  state.cancelRequested = true;
  setStatus('Cancelling — finishing the current frame…');
});
newTakeBtn.addEventListener('click', () => {
  if (state.busy) return;
  state.takeNo++;
  state.seed += 7919;
  loadSynthetic();
  setStatus(
    `Take ${pad2(state.takeNo)} on the monitor — fresh hand, same street. Tracking it now…`,
  );
  void analyze();
});
syntheticBtn.addEventListener('click', backToSynthetic);

el<HTMLLabelElement>('uploadBtn').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    fileInput.click();
  }
});
fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0];
  fileInput.value = '';
  if (file) void handleFile(file);
});

// Drag and drop anywhere on the monitor (or the page — shots get dropped
// wherever the hand lets go).
let dragDepth = 0;
window.addEventListener('dragenter', (e) => {
  e.preventDefault();
  dragDepth++;
  viewport.classList.add('dragging');
});
window.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) viewport.classList.remove('dragging');
});
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  viewport.classList.remove('dragging');
  const file = e.dataTransfer?.files?.[0];
  if (file) void handleFile(file);
});

smoothRange.addEventListener('input', () => {
  applySmoothing();
  updateStats();
  drawPlot();
});
for (const id of ['showTruth', 'showRecovered', 'showSmoothed']) {
  el<HTMLInputElement>(id).addEventListener('change', drawPlot);
}
exportSmoothed.addEventListener('change', updateStats);

document.querySelectorAll<HTMLButtonElement>('.export-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const format = btn.dataset.format as ExportFormat;
    if (!format || exportPath().length < 2) return;
    const out = buildExport(format);
    download(out.filename, out.content, out.mime);
    setStatus(
      `<b>${out.filename}</b> handed to post — ${exportPath().length} frames, ` +
        `${exportSmoothed.checked ? 'smoothed' : 'raw recovered'} path.`,
    );
  });
});

copyJsonBtn.addEventListener('click', () => {
  if (exportPath().length < 2) return;
  const { content } = buildExport('json');
  const done = () =>
    setStatus('Path JSON on the clipboard — paste it wherever the move is needed.');
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(content).then(done, () => {
      setStatus(
        '<span class="err">Clipboard said no.</span> The JSON download button still works.',
      );
    });
  } else {
    const ta = document.createElement('textarea');
    ta.value = content;
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
      done();
    } catch {
      setStatus(
        '<span class="err">Clipboard said no.</span> The JSON download button still works.',
      );
    }
    ta.remove();
  }
});

window.addEventListener('keydown', (e) => {
  const target = e.target as HTMLElement | null;
  if (target && ['INPUT', 'SELECT', 'TEXTAREA'].includes(target.tagName)) return;
  if (e.code === 'Space') {
    e.preventDefault();
    setPlaying(!state.playing);
  } else if (e.key === 'ArrowLeft') {
    setPlaying(false);
    setPlayhead(Math.floor(state.playhead) - 1, true);
  } else if (e.key === 'ArrowRight') {
    setPlaying(false);
    setPlayhead(Math.floor(state.playhead) + 1, true);
  } else if (e.key.toLowerCase() === 'a') {
    void analyze();
  }
});

new ResizeObserver(() => drawPlot()).observe(plotCanvas);

// ----------------------------------------------------------------- init

el<HTMLElement>('slateDate').textContent = new Date()
  .toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
  .toUpperCase();

loadSynthetic();
setPlaying(true);
void analyze().then(() => {
  if (state.recovered.length > 1) {
    setStatus(
      `Take ${pad2(state.takeNo)} tracked: <b>${state.recovered.length} frames</b>` +
        (recoveryError()
          ? `, <b>${recoveryError()?.rms.toFixed(2)} px RMS</b> from the truth it was shot with`
          : '') +
        '. Drag the smoothing slider, export the move, or drop your own shot on the monitor.',
    );
  }
});
