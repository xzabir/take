// Trajectory plot for the Take lab.
//
// One job: draw camera paths (x right, y down — image space, so the plot
// reads like the frame drifted) on a dark graph-paper panel, with the
// truth, the recovered track and the smoothed track overlaid, a playhead
// marker synced to the viewport, and honest pixel axes. No chart library;
// the whole thing is a few dozen lines of canvas.

export interface PlotPoint {
  x: number;
  y: number;
}

export interface PlotSeries {
  label: string;
  color: string;
  points: PlotPoint[];
  dashed?: boolean;
  width?: number;
  visible?: boolean;
}

export interface PlotOptions {
  /** Index into each series to mark as "now" (the viewport playhead). */
  playhead?: number;
  /** Shown centred when there is nothing to draw yet. */
  emptyText?: string;
  /** Axis unit suffix, e.g. "px". */
  unit?: string;
}

const INK = '#a39c8d';
const GRID = 'rgba(237, 232, 220, 0.07)';
const GRID_STRONG = 'rgba(237, 232, 220, 0.16)';
const BG = '#141311';

/** Round a span up to a 1/2/5 × 10^n step so gridlines land on tidy numbers. */
function niceStep(span: number, targetLines = 5): number {
  if (!(span > 0) || !Number.isFinite(span)) return 10;
  const raw = span / targetLines;
  const pow = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / pow;
  const step = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10;
  return step * pow;
}

function fmtTick(v: number, step: number): string {
  const decimals = step < 1 ? Math.min(3, Math.ceil(-Math.log10(step))) : 0;
  const s = v.toFixed(decimals);
  return s === '-0' ? '0' : s;
}

/**
 * Draw the trajectory plot. The canvas is sized to its CSS box at device
 * pixel ratio, so callers just give it a width/height in CSS and redraw
 * on resize.
 */
export function drawTrajectory(
  canvas: HTMLCanvasElement,
  series: PlotSeries[],
  options: PlotOptions = {},
): void {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const cssW = canvas.clientWidth || 560;
  const cssH = canvas.clientHeight || 340;
  const W = Math.round(cssW * dpr);
  const H = Math.round(cssH * dpr);
  if (canvas.width !== W || canvas.height !== H) {
    canvas.width = W;
    canvas.height = H;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  ctx.fillStyle = BG;
  ctx.fillRect(0, 0, cssW, cssH);

  const visible = series.filter((s) => s.visible !== false && s.points.length > 0);
  const unit = options.unit ?? 'px';

  // Plot area leaves room for tick labels on the left and bottom.
  const padL = 44;
  const padR = 14;
  const padT = 14;
  const padB = 30;
  const plotW = Math.max(40, cssW - padL - padR);
  const plotH = Math.max(40, cssH - padT - padB);

  if (visible.length === 0) {
    ctx.strokeStyle = GRID_STRONG;
    ctx.strokeRect(padL + 0.5, padT + 0.5, plotW, plotH);
    ctx.fillStyle = INK;
    ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(
      options.emptyText ?? 'NO TRACK YET — RUN ANALYZE',
      padL + plotW / 2,
      padT + plotH / 2,
    );
    return;
  }

  // Bounds across every visible series, always including the origin so
  // drift reads against frame 0. A minimum span keeps a locked-off shot
  // from zooming into noise.
  let minX = 0;
  let maxX = 0;
  let minY = 0;
  let maxY = 0;
  for (const s of visible) {
    for (const p of s.points) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
  }
  const minSpan = 8;
  if (maxX - minX < minSpan) {
    const c = (maxX + minX) / 2;
    minX = c - minSpan / 2;
    maxX = c + minSpan / 2;
  }
  if (maxY - minY < minSpan) {
    const c = (maxY + minY) / 2;
    minY = c - minSpan / 2;
    maxY = c + minSpan / 2;
  }
  // Equal scale on both axes — a circle of shake must stay a circle.
  const scale = Math.min(plotW / (maxX - minX), plotH / (maxY - minY));
  const midX = (minX + maxX) / 2;
  const midY = (minY + maxY) / 2;
  const viewW = plotW / scale;
  const viewH = plotH / scale;
  const viewMinX = midX - viewW / 2;
  const viewMinY = midY - viewH / 2;

  const toPx = (p: PlotPoint): [number, number] => [
    padL + (p.x - viewMinX) * scale,
    padT + (p.y - viewMinY) * scale,
  ];

  // Grid + ticks.
  const stepX = niceStep(viewW);
  const stepY = niceStep(viewH);
  const step = Math.max(stepX, stepY);
  ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  ctx.lineWidth = 1;

  const firstGridX = Math.ceil(viewMinX / step) * step;
  for (let gx = firstGridX; gx <= viewMinX + viewW + 1e-9; gx += step) {
    const [px] = toPx({ x: gx, y: 0 });
    ctx.strokeStyle = gx === 0 ? GRID_STRONG : GRID;
    ctx.beginPath();
    ctx.moveTo(px, padT);
    ctx.lineTo(px, padT + plotH);
    ctx.stroke();
    ctx.fillStyle = INK;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(fmtTick(gx, step), px, padT + plotH + 6);
  }
  const firstGridY = Math.ceil(viewMinY / step) * step;
  for (let gy = firstGridY; gy <= viewMinY + viewH + 1e-9; gy += step) {
    const [, py] = toPx({ x: 0, y: gy });
    ctx.strokeStyle = gy === 0 ? GRID_STRONG : GRID;
    ctx.beginPath();
    ctx.moveTo(padL, py);
    ctx.lineTo(padL + plotW, py);
    ctx.stroke();
    ctx.fillStyle = INK;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText(fmtTick(gy, step), padL - 6, py);
  }

  // Axis captions.
  ctx.fillStyle = INK;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'bottom';
  ctx.fillText(`x ${unit} →`, padL + plotW, cssH - 2);
  ctx.save();
  ctx.translate(10, padT + plotH / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.textAlign = 'center';
  ctx.fillText(`y ${unit} ↓`, 0, 0);
  ctx.restore();

  // Frame border.
  ctx.strokeStyle = GRID_STRONG;
  ctx.strokeRect(padL + 0.5, padT + 0.5, plotW, plotH);

  // Origin cross — frame 0, where every path starts.
  const [ox, oy] = toPx({ x: 0, y: 0 });
  ctx.strokeStyle = 'rgba(237, 232, 220, 0.45)';
  ctx.beginPath();
  ctx.moveTo(ox - 6, oy);
  ctx.lineTo(ox + 6, oy);
  ctx.moveTo(ox, oy - 6);
  ctx.lineTo(ox, oy + 6);
  ctx.stroke();

  ctx.save();
  ctx.beginPath();
  ctx.rect(padL, padT, plotW, plotH);
  ctx.clip();

  for (const s of visible) {
    ctx.strokeStyle = s.color;
    ctx.lineWidth = s.width ?? 1.8;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.setLineDash(s.dashed ? [5, 4] : []);
    ctx.beginPath();
    s.points.forEach((p, i) => {
      const [px, py] = toPx(p);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();
    ctx.setLineDash([]);

    // Start dot (hollow) and end dot (filled).
    const [sx, sy] = toPx(s.points[0]);
    const [ex, ey] = toPx(s.points[s.points.length - 1]);
    ctx.beginPath();
    ctx.arc(sx, sy, 3, 0, Math.PI * 2);
    ctx.strokeStyle = s.color;
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(ex, ey, 3, 0, Math.PI * 2);
    ctx.fillStyle = s.color;
    ctx.fill();
  }

  // Playhead markers, one per series, ringed so they sit above the lines.
  const head = options.playhead;
  if (typeof head === 'number' && head >= 0) {
    for (const s of visible) {
      const p = s.points[Math.min(head, s.points.length - 1)];
      if (!p) continue;
      const [px, py] = toPx(p);
      ctx.beginPath();
      ctx.arc(px, py, 5, 0, Math.PI * 2);
      ctx.fillStyle = BG;
      ctx.fill();
      ctx.strokeStyle = s.color;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(px, py, 1.8, 0, Math.PI * 2);
      ctx.fillStyle = s.color;
      ctx.fill();
    }
  }

  ctx.restore();
}
