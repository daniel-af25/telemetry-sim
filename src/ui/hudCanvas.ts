/**
 * 60+ FPS HiDPI Canvas Telemetry HUD (`src/ui/hudCanvas.ts`):
 * 1. Dual Asymmetric G-G Diagram (dashed inner safety ellipse `accelLimit`/`brakeLimit`/`±latLimit`,
 *    outer physical grip circle `gripLimitG`, last 2.0 s trail, visual edge clamping,
 *    ISO 8855 convention: `+ax` up, `-ax` down, `+ay` left).
 * 2. Fz Widget (4 wheels FL/FR/RL/RR in kN, friction utilization % on `RdYlGn_r` ramp,
 *    visual wheel-lift warning when `Fz == 0`).
 * 3. 5 Driving Skill Pillars, provisional, with the reason, when the trip has no grade.
 * 4. Real-time extra-channel sparkline (`extraChannels`) + built-in fallback channels.
 * 5. A strip with the live values, which stays when the charts are closed. No other panel repeats them.
 * 6. Strict XSS protection: CSV strings are only assigned as plain text (`textContent`, `title`).
 *
 * Tests:
 *   npx vitest run test/ui/sanitize.test.ts test/ui/hudCanvas.test.ts
 */
import type { SampleFrame } from '../core/interpolator.ts';
import type { DynamicKammLimitsResult } from '../core/kamm.ts';
import type { TelemetryPipelineSummary } from '../core/pipeline.ts';
import type { DrivingSkillPillar } from '../core/scoring.ts';
import type { SlopeCheck } from '../core/slopeValidation.ts';
import { TRACK_FLAG, type TelemetryTrackSoA } from '../core/soa.ts';
import type { ResolvedVehicleSpecs } from '../core/vehicleSpecs.ts';
import {
  describeMargin,
  formatInterval,
  gradeText,
  gradeVersionTag,
  missingGradeReason,
} from './gradeLabel.ts';
import type { ScoreUncertaintyState } from '../state/appStore.ts';
import { CANVAS_FONT } from './labTelemetryMath.ts';
import { RDYLGN_R_PALETTE } from './mapView.ts';
import { describeSlope, formatSlope, slopeTag, slopeTitle } from './slopeLabel.ts';

const GRAVITY_MS2 = 9.80665;
const RAD_TO_DEG = 180 / Math.PI;
const GG_TRAIL_WINDOW_SEC = 2.0;
const SPARKLINE_WINDOW_SEC = 30.0;
const WHEEL_LIFT_THRESHOLD_N = 0.5;

const GG_MAX_PX = 178;
const FZ_MAX_PX = 170;
const FZ_CSS_H = 168;
const SPARK_CSS_H = 112;
/** Narrower than this, the numbers on the charts would touch. */
const CHART_MIN_PX = 130;

export interface ClampedPoint2D {
  x: number;
  y: number;
  clamped: boolean;
}

/**
 * Clamps a `(xG, yG)` point to a circle of radius `maxRadiusG` so extreme peaks
 * remain visibly anchored to the outer rim of the G-G plot instead of disappearing.
 */
export function clampPointToCircle(
  xG: number,
  yG: number,
  maxRadiusG: number,
): ClampedPoint2D {
  const safeX = Number.isFinite(xG) ? xG : 0;
  const safeY = Number.isFinite(yG) ? yG : 0;
  const safeMax = Math.max(0.1, Number.isFinite(maxRadiusG) ? maxRadiusG : 1.2);
  const r = Math.hypot(safeX, safeY);
  if (r <= safeMax || r <= 1e-9) {
    return { x: safeX, y: safeY, clamped: false };
  }
  const scale = safeMax / r;
  return { x: safeX * scale, y: safeY * scale, clamped: true };
}

/**
 * Computes per-wheel friction utilization ratio (`0..1.5+`) and wheel-lift state (`Fz <= 0.5 N`).
 */
export function computeWheelFrictionUtilization(
  fzN: number,
  axMs2: number,
  ayMs2: number,
  gripLimitG: number,
): { ratio: number; isLifted: boolean } {
  const safeFz = Number.isFinite(fzN) ? Math.max(0, fzN) : 0;
  if (safeFz <= WHEEL_LIFT_THRESHOLD_N) {
    return { ratio: 0, isLifted: true };
  }
  const netG = Math.hypot(
    Number.isFinite(axMs2) ? axMs2 / GRAVITY_MS2 : 0,
    Number.isFinite(ayMs2) ? ayMs2 / GRAVITY_MS2 : 0,
  );
  const safeGrip = Math.max(0.15, Number.isFinite(gripLimitG) ? gripLimitG : 0.95);
  return { ratio: netG / safeGrip, isLifted: false };
}

/**
 * Formats external CSV metadata (`# key=value`, driver, vehicle, session_id) into a plain-text
 * summary. The result is NOT HTML-safe: assign it to `textContent` or `title` only.
 */
export function formatSessionMetadata(input: {
  sessionId?: string | null;
  driverName?: string | null;
  vehicleName?: string | null;
  metadata?: Record<string, string>;
}): string {
  const parts: string[] = [];
  if (input.sessionId) parts.push(input.sessionId);
  if (input.driverName) parts.push(input.driverName);
  if (input.vehicleName) parts.push(input.vehicleName);
  if (input.metadata) {
    let extrasShown = 0;
    for (const [k, v] of Object.entries(input.metadata)) {
      if (!k || !v) continue;
      if (extrasShown >= 2) break;
      parts.push(`${k}=${v}`);
      extrasShown += 1;
    }
  }
  return parts.join(' · ');
}

function colorForRdYlGnR(ratio: number): string {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0));
  const idx = Math.min(
    RDYLGN_R_PALETTE.length - 1,
    Math.floor(clamped * (RDYLGN_R_PALETTE.length - 1) + 1e-9),
  );
  return RDYLGN_R_PALETTE[idx] ?? '#10b981';
}

function setupHiDpiCanvas(
  canvas: HTMLCanvasElement,
  cssW: number,
  cssH: number,
  cache: { w: number; h: number; dpr: number },
): CanvasRenderingContext2D | null {
  const dpr =
    typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio)
      ? Math.min(2.5, Math.max(1, window.devicePixelRatio))
      : 1;

  if (cache.w !== cssW || cache.h !== cssH || cache.dpr !== dpr) {
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    // Whole pixels of the screen: at a ratio of 1.25 or 1.5 anything else blurs the text
    canvas.style.width = `${canvas.width / dpr}px`;
    canvas.style.height = `${canvas.height / dpr}px`;
    cache.w = cssW;
    cache.h = cssH;
    cache.dpr = dpr;
  }

  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

type BuiltinSparkChannel = 'builtin:speed' | 'builtin:kamm' | 'builtin:grade' | 'builtin:steer';

const BUILTIN_SPARK_OPTIONS: ReadonlyArray<{
  value: BuiltinSparkChannel;
  label: string;
  unit: string;
}> = [
  { value: 'builtin:speed', label: 'Velocidade', unit: 'km/h' },
  { value: 'builtin:kamm', label: 'Kamm Index', unit: '×' },
  { value: 'builtin:grade', label: 'Declive', unit: '%' },
  { value: 'builtin:steer', label: 'Direção', unit: '°' },
];

export interface HudSessionData {
  sessionId?: string | null;
  driverName?: string | null;
  vehicleName?: string | null;
  metadata?: Record<string, string>;
  vehicleSpecs: ResolvedVehicleSpecs;
  kammLimits: DynamicKammLimitsResult;
  pillars: readonly DrivingSkillPillar[];
  summary: TelemetryPipelineSummary;
  track: TelemetryTrackSoA;
  extraChannels?: readonly string[];
  extraChannelSeries?: Readonly<Record<string, Float32Array>>;
}

export interface HudCanvasOptions {
  container: HTMLElement;
  initialCollapsed?: boolean;
}

/** What the HUD says about the margin of the grade: beside the grade, and on demand. */
export function hudMarginTexts(
  summary: Parameters<typeof gradeText>[0],
  margin: ScoreUncertaintyState,
): { badge: string; title: string; pillarTitles: string[] } {
  return {
    badge: gradeText(summary, margin),
    title: describeMargin(margin).join('\n'),
    pillarTitles:
      margin.status === 'ready'
        ? margin.result.pillars.map((pillar) => `Margem de erro (90%): ${formatInterval(pillar)}`)
        : [],
  };
}

export interface HudCanvasController {
  /** `regraded`: the same trip with other limits, so the panel and the chart stay as they are. */
  setSessionData(data: HudSessionData, options?: { regraded?: boolean }): void;
  /** The margin of the grade on screen, also while it is being calculated. */
  setScoreUncertainty(margin: ScoreUncertaintyState): void;
  /** Shows another slope for the same trip: `track` differs from the session's in nothing else. */
  setSlope(track: TelemetryTrackSoA, check: SlopeCheck): void;
  updateFrame(tSec: number, frame: SampleFrame | null): void;
  /** Adds a row above the charts, which stays when they are closed. */
  addRow(row: HTMLElement): void;
  setCollapsed(collapsed: boolean): void;
  isCollapsed(): boolean;
  dispose(): void;
}

/**
 * Builds and manages the 60+ FPS HiDPI Canvas Telemetry HUD coupled to `PlaybackClock`:
 * Dual Asymmetric G-G Diagram, 4-wheel Fz bars with wheel-lift alert, 5 Driving Skill Pillars,
 * instantaneous KPIs, and dynamic extra-channel Sparklines — 100% XSS-safe.
 */
export function createHudCanvas(options: HudCanvasOptions): HudCanvasController {
  const { container } = options;
  let collapsed = options.initialCollapsed ?? true;
  let session: HudSessionData | null = null;
  let slope: SlopeCheck | null = null;
  let margin: ScoreUncertaintyState = { status: 'none' };
  let gradeOption: HTMLOptionElement | null = null;
  let lastTimeSec = 0;
  let lastFrame: SampleFrame | null = null;
  let selectedChannel: string = 'builtin:kamm';

  const ggCache = { w: 0, h: 0, dpr: 0 };
  const fzCache = { w: 0, h: 0, dpr: 0 };
  const sparkCache = { w: 0, h: 0, dpr: 0 };

  // -------------------------------------------------------------------------
  // DOM Layout (Dark Motorsport Glassmorphism, 100% textContent / sanitized)
  // -------------------------------------------------------------------------
  const shell = el('div', `hud-shell${collapsed ? ' is-collapsed' : ''}`);

  const strip = el('div', 'live-strip glass-panel');
  const toggleBtn = el('button', 'hud-toggle');
  toggleBtn.type = 'button';
  toggleBtn.title = 'Expandir / recolher HUD de Telemetria (G-G, Fz, 5 Pilares, Sparkline)';
  toggleBtn.setAttribute('aria-expanded', String(!collapsed));
  const toggleIcon = el('span', 'hud-toggle__icon', collapsed ? '▲' : '▼');
  const toggleText = el('span');
  toggleText.append(el('span', 'hud-toggle__long', 'TELEMETRY '), 'HUD');
  toggleBtn.append(toggleIcon, toggleText);

  // The widest text of each value is reserved, so that nothing moves during playback
  const liveSpeed = createLiveValue('Velocidade', '0.0', 'km/h', 4.5);
  const liveKamm = createLiveValue('Kamm', '0.00', '×', 3.5);
  const liveLat = createLiveValue('Lateral', '+0.00', 'G', 4.3);
  const liveLon = createLiveValue('Longitudinal', '+0.00', 'G', 4.3);
  const liveGrade = createLiveValue('Declive', '+0.0', '%', 5);
  const liveSteer = createLiveValue('Steer', '+0.0', '°', 4.3);
  const liveAttitude = createLiveValue('Roll / pitch', '+0.0° / +0.0°', '', 10);
  strip.append(
    toggleBtn,
    ...[liveSpeed, liveKamm, liveLat, liveLon, liveGrade, liveSteer, liveAttitude].map(
      ({ root }) => root,
    ),
  );

  const deck = el('section', 'hud-deck glass-panel');
  deck.setAttribute('aria-label', 'HUD de Telemetria em Tempo Real');

  // Column 1: Dual Asymmetric G-G Diagram (Canvas HiDPI)
  const ggCol = el('div', 'hud-col hud-col--gg');
  const ggHeader = el('div', 'hud-col__header');
  ggHeader.append(el('span', 'hud-col__title', 'DIAGRAMA G-G'));
  const ggReadout = el('span', 'hud-col__meta tabular-nums', '0.00 G');
  ggHeader.append(ggReadout);
  const ggCanvas = document.createElement('canvas');
  ggCanvas.className = 'hud-canvas';
  ggCol.append(ggHeader, ggCanvas);

  // Column 2: 4-Wheel Fz Widget (Canvas HiDPI)
  const fzCol = el('div', 'hud-col hud-col--fz');
  const fzHeader = el('div', 'hud-col__header');
  fzHeader.append(el('span', 'hud-col__title', 'CARGA Fz'));
  const fzTotalReadout = el('span', 'hud-col__meta tabular-nums', '— kN');
  fzHeader.append(fzTotalReadout);
  const fzCanvas = document.createElement('canvas');
  fzCanvas.className = 'hud-canvas';
  fzCol.append(fzHeader, fzCanvas, el('div', 'hud-col__note', '% de aderência e LIFT!: estimativas'));

  // Column 3: 5 Pillars & Live KPIs Card
  const pillarsCol = el('div', 'hud-col hud-col--pillars');
  const pillarsHeader = el('div', 'hud-col__header');
  pillarsHeader.append(el('span', 'hud-col__title', '5 PILARES'));
  const globalScoreBadge = el('span', 'hud-score-badge tabular-nums', '—');
  const scoreVersion = el('span', 'hud-score-version');
  const scoreGroup = el('span', 'hud-score');
  scoreGroup.append(scoreVersion, globalScoreBadge);
  pillarsHeader.append(scoreGroup);

  const metaLine = el('div', 'hud-meta-line', 'Sem sessão carregada');
  const pillarsNote = el('div', 'hud-pillars-note is-hidden');
  const pillarsList = el('div', 'hud-pillars-list');

  pillarsCol.append(pillarsHeader, metaLine, pillarsNote, pillarsList);

  // Column 4: Extra Channels Sparkline (Canvas HiDPI + Dynamic Selector)
  const sparkCol = el('div', 'hud-col hud-col--spark');
  const sparkHeader = el('div', 'hud-col__header');
  sparkHeader.append(el('span', 'hud-col__title', 'CANAIS EXTRAS'));
  const sparkValReadout = el('span', 'hud-col__meta tabular-nums', '—');
  sparkHeader.append(sparkValReadout);

  const sparkSelect = el('select', 'telemetry-select hud-spark-select');
  sparkSelect.setAttribute('aria-label', 'Canal do gráfico');
  sparkSelect.addEventListener('change', () => {
    selectedChannel = sparkSelect.value;
    drawSparkline(lastTimeSec);
  });

  const sparkCanvas = document.createElement('canvas');
  sparkCanvas.className = 'hud-canvas';
  const sparkBoundsRow = el('div', 'hud-spark-bounds tabular-nums');
  const sparkMinEl = el('span', undefined, 'min —');
  const sparkMaxEl = el('span', undefined, 'max —');
  sparkBoundsRow.append(sparkMinEl, sparkMaxEl);

  sparkCol.append(sparkHeader, sparkSelect, sparkCanvas, sparkBoundsRow);

  deck.append(ggCol, fzCol, pillarsCol, sparkCol);
  shell.append(strip, deck);
  container.append(shell);

  /** Drawn at the size on screen: scaling a canvas would shrink its text and blur it. */
  function chartWidth(column: HTMLElement, max: number): number {
    const { paddingRight } = getComputedStyle(column);
    return Math.max(CHART_MIN_PX, Math.min(max, Math.floor(column.clientWidth - parseFloat(paddingRight))));
  }

  const chartSizes = { gg: GG_MAX_PX, fz: FZ_MAX_PX, spark: 200 };
  const deckObserver = new ResizeObserver(() => {
    if (collapsed) return;
    chartSizes.gg = chartWidth(ggCol, GG_MAX_PX);
    chartSizes.fz = chartWidth(fzCol, FZ_MAX_PX);
    chartSizes.spark = chartWidth(sparkCol, Infinity);
    redrawAllCanvases(lastTimeSec, lastFrame);
  });
  deckObserver.observe(deck);

  function setCollapsed(nextCollapsed: boolean): void {
    collapsed = nextCollapsed;
    shell.classList.toggle('is-collapsed', collapsed);
    toggleIcon.textContent = collapsed ? '▲' : '▼';
    toggleBtn.setAttribute('aria-expanded', String(!collapsed));
    // The values were not kept up to date while the panel was closed
    if (!collapsed) updateFrame(lastTimeSec, lastFrame);
  }

  toggleBtn.addEventListener('click', () => {
    setCollapsed(!collapsed);
  });

  // -------------------------------------------------------------------------
  // Binary search helper for track time lookup (O(log n))
  // -------------------------------------------------------------------------
  function findIndexAtOrBefore(tArr: Float64Array, targetSec: number): number {
    const n = tArr.length;
    if (n === 0) return -1;
    if (targetSec <= (tArr[0] ?? 0)) return 0;
    if (targetSec >= (tArr[n - 1] ?? 0)) return n - 1;

    let lo = 0;
    let hi = n - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const tMid = tArr[mid] ?? 0;
      if (tMid <= targetSec) {
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return Math.max(0, hi);
  }

  // -------------------------------------------------------------------------
  // 1. Dual Asymmetric G-G Diagram (HiDPI Canvas)
  // -------------------------------------------------------------------------
  function drawGGDiagram(tSec: number, frame: SampleFrame | null): void {
    const ctx = setupHiDpiCanvas(ggCanvas, chartSizes.gg, chartSizes.gg, ggCache);
    if (!ctx) return;

    const w = chartSizes.gg;
    const h = w;
    const cx = w * 0.5;
    const cy = h * 0.5;
    const plotR = w * 0.5 - 18; // Around it, the names of the axes

    ctx.clearRect(0, 0, w, h);

    const limits = session?.kammLimits ?? {
      accelLimit: 0.45,
      brakeLimit: 0.55,
      latLimit: 0.50,
      gripLimitG: 0.95,
    };

    const maxScaleG = Math.max(
      1.1,
      limits.gripLimitG * 1.15,
      limits.brakeLimit * 1.25,
      limits.latLimit * 1.25,
    );
    const pxPerG = plotR / maxScaleG;

    // Background disc
    ctx.beginPath();
    ctx.arc(cx, cy, plotR, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(7, 12, 24, 0.85)';
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
    ctx.stroke();

    // Subtle 0.5G grid ring & crosshairs
    if (0.5 < maxScaleG) {
      ctx.beginPath();
      ctx.arc(cx, cy, 0.5 * pxPerG, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
      ctx.stroke();
    }

    ctx.beginPath();
    ctx.moveTo(cx - plotR, cy);
    ctx.lineTo(cx + plotR, cy);
    ctx.moveTo(cx, cy - plotR);
    ctx.lineTo(cx, cy + plotR);
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
    ctx.stroke();

    // Outer circle: Physical Grip Limit (radius = gripLimitG)
    const gripR = Math.min(plotR, limits.gripLimitG * pxPerG);
    ctx.beginPath();
    ctx.arc(cx, cy, gripR, 0, Math.PI * 2);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.55)';
    ctx.stroke();

    // Inner dashed ellipse: Asymmetric Safety Envelope
    // Upper half (+ax = accelLimit), lower half (-ax = brakeLimit), width = ±latLimit
    const latPx = Math.min(plotR, limits.latLimit * pxPerG);
    const accPx = Math.min(plotR, limits.accelLimit * pxPerG);
    const brkPx = Math.min(plotR, limits.brakeLimit * pxPerG);

    ctx.save();
    ctx.setLineDash([4, 3]);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#fbbf24';
    ctx.beginPath();
    const steps = 64;
    for (let i = 0; i <= steps; i++) {
      const theta = (i / steps) * Math.PI * 2;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);
      // ISO 8855: +ay is LEFT (-x_canvas), +ax is UP (-y_canvas)
      const px = cx - latPx * cosT;
      const py = sinT >= 0 ? cy - accPx * sinT : cy - brkPx * sinT;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.stroke();
    ctx.restore();

    // Axis labels (ISO 8855 visual convention: +ax UP, -ax DOWN, +ay LEFT, -ay RIGHT)
    ctx.fillStyle = '#94a3b8';
    ctx.font = `700 12px ${CANVAS_FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('ACC +', cx, 8);
    ctx.fillText('BRK -', cx, h - 8);
    ctx.fillText('L', 8, cy);
    ctx.fillText('R', w - 8, cy);

    // Physical grip label
    ctx.fillStyle = 'rgba(56, 189, 248, 0.85)';
    ctx.font = `600 12px ${CANVAS_FONT}`;
    ctx.textAlign = 'right';
    ctx.fillText(`μ ${limits.gripLimitG.toFixed(2)}`, w - 2, 8);

    // 2.0 s temporal trail from track SoA (stopping at IS_GAP boundaries)
    if (session && session.track.length > 0) {
      const track = session.track;
      const endIdx = findIndexAtOrBefore(track.t, tSec);
      const minTime = tSec - GG_TRAIL_WINDOW_SEC;
      let startIdx = endIdx;
      while (startIdx > 0 && (track.t[startIdx - 1] ?? 0) >= minTime) {
        if (((track.flags[startIdx] ?? 0) & TRACK_FLAG.IS_GAP) !== 0) {
          break;
        }
        startIdx -= 1;
      }

      const spanCount = endIdx - startIdx;
      if (spanCount >= 1) {
        for (let i = startIdx; i < endIdx; i++) {
          if (((track.flags[i + 1] ?? 0) & TRACK_FLAG.IS_GAP) !== 0) continue;

          const ay0 = (track.ay[i] ?? 0) / GRAVITY_MS2;
          const ax0 = (track.ax[i] ?? 0) / GRAVITY_MS2;
          const ay1 = (track.ay[i + 1] ?? 0) / GRAVITY_MS2;
          const ax1 = (track.ax[i + 1] ?? 0) / GRAVITY_MS2;

          const p0 = clampPointToCircle(-ay0, -ax0, maxScaleG);
          const p1 = clampPointToCircle(-ay1, -ax1, maxScaleG);

          const ageFrac = (i - startIdx + 1) / Math.max(1, spanCount);
          const kamm = track.kammIndex[i + 1] ?? 0;

          ctx.beginPath();
          ctx.moveTo(cx + p0.x * pxPerG, cy + p0.y * pxPerG);
          ctx.lineTo(cx + p1.x * pxPerG, cy + p1.y * pxPerG);
          ctx.lineWidth = 1.4 + ageFrac * 1.6;
          ctx.globalAlpha = 0.12 + ageFrac * 0.78;
          ctx.strokeStyle = colorForRdYlGnR(kamm / 1.15);
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
      }
    }

    // Current G point + visual clamp halo when exceeding full scale
    if (frame) {
      const axG = Number.isFinite(frame.ax) ? frame.ax / GRAVITY_MS2 : 0;
      const ayG = Number.isFinite(frame.ay) ? frame.ay / GRAVITY_MS2 : 0;
      const netG = Math.hypot(axG, ayG);
      ggReadout.textContent = `${netG.toFixed(2)} G`;

      // Canvas coords: +ay (left) -> negative X, +ax (accel) -> negative Y
      const clamped = clampPointToCircle(-ayG, -axG, maxScaleG);
      const px = cx + clamped.x * pxPerG;
      const py = cy + clamped.y * pxPerG;
      const dotColor = colorForRdYlGnR(frame.kammIndex / 1.15);

      // Vector line from origin to current G point
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(px, py);
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = dotColor;
      ctx.stroke();

      if (clamped.clamped) {
        ctx.beginPath();
        ctx.arc(px, py, 8.5, 0, Math.PI * 2);
        ctx.lineWidth = 2;
        ctx.strokeStyle = '#f43f5e';
        ctx.stroke();
      }

      ctx.beginPath();
      ctx.arc(px, py, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = dotColor;
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = '#f8fafc';
      ctx.stroke();
    } else {
      ggReadout.textContent = '0.00 G';
    }
  }

  // -------------------------------------------------------------------------
  // 2. 4-Wheel Fz Widget (HiDPI Canvas)
  // -------------------------------------------------------------------------
  function drawFzBars(frame: SampleFrame | null): void {
    const ctx = setupHiDpiCanvas(fzCanvas, chartSizes.fz, FZ_CSS_H, fzCache);
    if (!ctx) return;

    const w = chartSizes.fz;
    const h = FZ_CSS_H;
    ctx.clearRect(0, 0, w, h);

    const grossMass = session?.vehicleSpecs.grossMassKg ?? 1500;
    const gripLimitG = session?.kammLimits.gripLimitG ?? 0.95;
    const totalWeightN = grossMass * GRAVITY_MS2;
    const maxBarN = Math.max(1000, totalWeightN * 0.55);

    const wheels: ReadonlyArray<{ id: string; fzN: number }> = [
      { id: 'FL', fzN: frame ? frame.fzFL : totalWeightN * 0.29 },
      { id: 'FR', fzN: frame ? frame.fzFR : totalWeightN * 0.29 },
      { id: 'RL', fzN: frame ? frame.fzRL : totalWeightN * 0.21 },
      { id: 'RR', fzN: frame ? frame.fzRR : totalWeightN * 0.21 },
    ];

    const sumKn = (wheels[0]!.fzN + wheels[1]!.fzN + wheels[2]!.fzN + wheels[3]!.fzN) / 1000;
    fzTotalReadout.textContent = `${sumKn.toFixed(1)} kN`;

    const padX = 2;
    const topY = 20;
    const bottomY = h - 38;
    const barAreaH = bottomY - topY;
    const colW = (w - padX * 2) / 4;
    const barW = Math.min(22, colW - 10);

    // Subtle baseline & 50% guide line
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padX, bottomY);
    ctx.lineTo(w - padX, bottomY);
    ctx.moveTo(padX, topY + barAreaH * 0.5);
    ctx.lineTo(w - padX, topY + barAreaH * 0.5);
    ctx.stroke();

    const ax = frame ? frame.ax : 0;
    const ay = frame ? frame.ay : 0;

    for (let i = 0; i < 4; i++) {
      const wheel = wheels[i]!;
      const cx = padX + colW * (i + 0.5);
      const x0 = cx - barW * 0.5;
      const safeFz = Math.max(0, Number.isFinite(wheel.fzN) ? wheel.fzN : 0);
      const fzKn = safeFz / 1000;

      const { ratio, isLifted } = computeWheelFrictionUtilization(safeFz, ax, ay, gripLimitG);
      const utilPct = Math.round(Math.min(199, ratio * 100));
      const fillFrac = Math.max(0, Math.min(1, safeFz / maxBarN));
      const barH = fillFrac * barAreaH;
      const barColor = isLifted ? '#f43f5e' : colorForRdYlGnR(ratio);

      // Bar track background
      ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
      ctx.strokeStyle = isLifted ? '#f43f5e' : 'rgba(148, 163, 184, 0.2)';
      ctx.lineWidth = isLifted ? 1.8 : 1;
      ctx.fillRect(x0, topY, barW, barAreaH);
      ctx.strokeRect(x0, topY, barW, barAreaH);

      // Dynamic Fz fill bar
      if (!isLifted && barH > 0.5) {
        ctx.fillStyle = barColor;
        ctx.fillRect(x0 + 1, bottomY - barH, barW - 2, barH);
      }

      // Top readout: kN (or LIFT! warning when Fz == 0)
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      if (isLifted) {
        ctx.fillStyle = '#f43f5e';
        ctx.font = `700 12px ${CANVAS_FONT}`;
        ctx.fillText('LIFT!', cx, topY - 4);
      } else {
        ctx.fillStyle = '#f1f5f9';
        ctx.font = `700 12px ${CANVAS_FONT}`;
        ctx.fillText(`${fzKn.toFixed(1)}`, cx, topY - 4);
      }

      // Wheel label (FL, FR, RL, RR)
      ctx.textBaseline = 'top';
      ctx.fillStyle = '#cbd5e1';
      ctx.font = `700 12px ${CANVAS_FONT}`;
      ctx.fillText(wheel.id, cx, bottomY + 5);

      // Friction utilization % colored by RdYlGn_r
      ctx.fillStyle = isLifted ? '#fda4af' : barColor;
      ctx.font = `700 12px ${CANVAS_FONT}`;
      ctx.fillText(isLifted ? '0%' : `${utilPct}%`, cx, bottomY + 22);
    }
  }

  // -------------------------------------------------------------------------
  // 3. Extra Channels Sparkline (HiDPI Canvas)
  // -------------------------------------------------------------------------
  function getSparklineSeries(
    channelKey: string,
  ): { values: Float32Array; unit: string } | null {
    if (!session) return null;
    const track = session.track;

    if (channelKey.startsWith('extra:')) {
      const colName = channelKey.slice('extra:'.length);
      const series = session.extraChannelSeries?.[colName];
      return series ? { values: series, unit: '' } : null;
    }

    switch (channelKey) {
      case 'builtin:speed': {
        const out = new Float32Array(track.length);
        for (let i = 0; i < track.length; i++) out[i] = (track.speedMs[i] ?? 0) * 3.6;
        return { values: out, unit: ' km/h' };
      }
      case 'builtin:grade':
        return { values: track.roadGradePct, unit: '%' };
      case 'builtin:steer': {
        const out = new Float32Array(track.length);
        for (let i = 0; i < track.length; i++) out[i] = (track.steerRad[i] ?? 0) * RAD_TO_DEG;
        return { values: out, unit: '°' };
      }
      case 'builtin:kamm':
      default:
        return { values: track.kammIndex, unit: '×' };
    }
  }

  let cachedSparkKey = '';
  let cachedSparkData: { values: Float32Array; unit: string } | null = null;

  function drawSparkline(tSec: number): void {
    const ctx = setupHiDpiCanvas(sparkCanvas, chartSizes.spark, SPARK_CSS_H, sparkCache);
    if (!ctx) return;

    const w = chartSizes.spark;
    const h = SPARK_CSS_H;
    ctx.clearRect(0, 0, w, h);

    // Background box
    ctx.fillStyle = 'rgba(7, 12, 24, 0.85)';
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.2)';
    ctx.lineWidth = 1;
    ctx.fillRect(0.5, 0.5, w - 1, h - 1);
    ctx.strokeRect(0.5, 0.5, w - 1, h - 1);

    if (!session || session.track.length === 0) {
      sparkValReadout.textContent = '—';
      sparkMinEl.textContent = 'min —';
      sparkMaxEl.textContent = 'max —';
      return;
    }

    if (cachedSparkKey !== selectedChannel) {
      cachedSparkKey = selectedChannel;
      cachedSparkData = getSparklineSeries(selectedChannel);
    }

    const data = cachedSparkData;
    if (!data || data.values.length === 0) {
      sparkValReadout.textContent = '—';
      return;
    }

    const tArr = session.track.t;
    const flags = session.track.flags;
    const vals = data.values;
    const n = Math.min(tArr.length, vals.length);

    const curIdx = Math.min(n - 1, Math.max(0, findIndexAtOrBefore(tArr, tSec)));
    const halfWin = SPARKLINE_WINDOW_SEC * 0.5;
    const tStart = Math.max(tArr[0] ?? 0, tSec - halfWin);
    const tEnd = Math.max(tStart + 1, tStart + SPARKLINE_WINDOW_SEC);

    const iStart = findIndexAtOrBefore(tArr, tStart);
    const iEnd = Math.min(n - 1, findIndexAtOrBefore(tArr, tEnd) + 1);

    let minV = Infinity;
    let maxV = -Infinity;
    for (let i = iStart; i <= iEnd; i++) {
      const v = vals[i] ?? Number.NaN;
      if (Number.isFinite(v)) {
        if (v < minV) minV = v;
        if (v > maxV) maxV = v;
      }
    }

    if (!Number.isFinite(minV) || !Number.isFinite(maxV)) {
      sparkValReadout.textContent = '—';
      sparkMinEl.textContent = 'min —';
      sparkMaxEl.textContent = 'max —';
      return;
    }

    const spanV = maxV - minV < 1e-4 ? 1 : maxV - minV;
    const padX = 6;
    const padY = 10;
    const plotW = w - padX * 2;
    const plotH = h - padY * 2;

    // Horizontal mid-line
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
    ctx.beginPath();
    ctx.moveTo(padX, padY + plotH * 0.5);
    ctx.lineTo(w - padX, padY + plotH * 0.5);
    ctx.stroke();

    // Sparkline trace (splitting across IS_GAP / NaN)
    ctx.beginPath();
    let penDown = false;
    for (let i = iStart; i <= iEnd; i++) {
      const v = vals[i] ?? Number.NaN;
      const isGap = i > iStart && ((flags[i] ?? 0) & TRACK_FLAG.IS_GAP) !== 0;
      if (!Number.isFinite(v) || isGap) {
        penDown = false;
        continue;
      }
      const x = padX + (((tArr[i] ?? tStart) - tStart) / (tEnd - tStart)) * plotW;
      const y = padY + (1 - (v - minV) / spanV) * plotH;
      if (!penDown) {
        ctx.moveTo(x, y);
        penDown = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = '#38bdf8';
    ctx.stroke();

    // Playhead vertical cursor + current dot
    const curX = padX + Math.max(0, Math.min(1, (tSec - tStart) / (tEnd - tStart))) * plotW;
    ctx.beginPath();
    ctx.moveTo(curX, padY - 3);
    ctx.lineTo(curX, h - padY + 3);
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(248, 250, 252, 0.45)';
    ctx.stroke();

    const curVal = vals[curIdx] ?? Number.NaN;
    if (Number.isFinite(curVal)) {
      const curY = padY + (1 - (curVal - minV) / spanV) * plotH;
      ctx.beginPath();
      ctx.arc(curX, curY, 3.5, 0, Math.PI * 2);
      ctx.fillStyle = '#38bdf8';
      ctx.fill();
      ctx.strokeStyle = '#f8fafc';
      ctx.lineWidth = 1.2;
      ctx.stroke();
      // The slope reads exactly as in the header, with the mark of a value that is no fact
      sparkValReadout.textContent =
        selectedChannel === 'builtin:grade'
          ? `${formatSlope(lastFrame?.roadGradePct ?? curVal, slope)}%`
          : `${curVal.toFixed(2)}${data.unit}`;
    } else {
      sparkValReadout.textContent = '—';
    }

    sparkMinEl.textContent = `min ${minV.toFixed(1)}${data.unit}`;
    sparkMaxEl.textContent = `max ${maxV.toFixed(1)}${data.unit}`;
  }

  function redrawAllCanvases(tSec: number, frame: SampleFrame | null): void {
    drawGGDiagram(tSec, frame);
    drawFzBars(frame);
    drawSparkline(tSec);
  }

  // -------------------------------------------------------------------------
  // Cold Session Data Binding (Pillars, Metadata, Extra Channel Selector)
  // -------------------------------------------------------------------------
  function setSessionData(data: HudSessionData, { regraded = false } = {}): void {
    session = data;
    cachedSparkKey = '';
    cachedSparkData = null;

    // 1. Global Score Badge and, without a grade, the reason
    if (data.summary.isSufficientData) {
      globalScoreBadge.textContent = gradeText(data.summary);
      globalScoreBadge.classList.remove('is-insufficient');
    } else {
      globalScoreBadge.textContent = 'Sem nota';
      globalScoreBadge.classList.add('is-insufficient');
    }
    const missingReason = missingGradeReason(data.summary);
    pillarsNote.textContent = missingReason
      ? `Pilares provisórios, sem nota global: ${missingReason}.`
      : '';
    pillarsNote.classList.toggle('is-hidden', missingReason === '');
    pillarsList.classList.toggle('is-provisional', missingReason !== '');

    scoreVersion.textContent = gradeVersionTag(data.summary);

    // 2. CSV metadata line: plain text only (`textContent` and `title` never parse HTML)
    const summaryText = formatSessionMetadata(data);
    metaLine.textContent = summaryText || data.vehicleSpecs.name;
    metaLine.title = summaryText;

    // 3. Render 5 Driving Skill Pillars (100% textContent)
    pillarsList.replaceChildren();
    for (const pillar of data.pillars) {
      const row = el('div', 'hud-pillar-row');
      const label = el('span', 'hud-pillar-row__name', pillar.name);
      const trackBar = el('div', 'hud-pillar-row__track');
      const fill = el('div', 'hud-pillar-row__fill');
      fill.style.width = `${Math.max(0, Math.min(100, pillar.score))}%`;
      fill.style.backgroundColor = pillar.color;
      trackBar.append(fill);
      const val = el('span', 'hud-pillar-row__val tabular-nums', String(pillar.score));
      val.style.color = pillar.color;
      row.append(label, trackBar, val);
      pillarsList.append(row);
    }

    setScoreUncertainty(margin);

    if (regraded) return;

    // 4. Populate Extra Channels selector dynamically (sanitized via textContent)
    sparkSelect.replaceChildren();
    const extras = data.extraChannels ?? [];
    if (extras.length > 0) {
      const extraGroup = document.createElement('optgroup');
      extraGroup.label = `CSV Extras (${extras.length})`;
      for (const ch of extras) {
        const opt = document.createElement('option');
        opt.value = `extra:${ch}`;
        opt.textContent = ch;
        extraGroup.append(opt);
      }
      sparkSelect.append(extraGroup);
    }

    const builtinGroup = document.createElement('optgroup');
    builtinGroup.label = 'Telemetria Base';
    for (const b of BUILTIN_SPARK_OPTIONS) {
      const opt = document.createElement('option');
      opt.value = b.value;
      opt.textContent = `${b.label} (${b.unit})`;
      if (b.value === 'builtin:grade') gradeOption = opt;
      builtinGroup.append(opt);
    }
    sparkSelect.append(builtinGroup);

    // Auto-select first discovered extra channel when present, else Kamm Index
    selectedChannel = extras.length > 0 ? `extra:${extras[0]!}` : 'builtin:kamm';
    sparkSelect.value = selectedChannel;

    // Auto-expand HUD once a CSV session is loaded
    // A small window has room for the car or for the charts, not for both
    setCollapsed(window.innerHeight < 720);
  }

  function setScoreUncertainty(next: ScoreUncertaintyState): void {
    margin = next;
    if (!session?.summary.isSufficientData) {
      globalScoreBadge.title = '';
      return;
    }
    const texts = hudMarginTexts(session.summary, margin);
    globalScoreBadge.textContent = texts.badge;
    globalScoreBadge.title = texts.title;
    [...pillarsList.children].forEach((row, k) => {
      row.setAttribute('title', texts.pillarTitles[k] ?? '');
    });
  }

  function setSlope(track: TelemetryTrackSoA, check: SlopeCheck): void {
    slope = check;
    if (session) session = { ...session, track };
    cachedSparkKey = '';
    liveGrade.label.textContent = slopeTitle(check).replace('DECLIVE', 'Declive');
    liveGrade.root.title = describeSlope(check);
    liveGrade.root.classList.toggle('is-warn', !check.trusted);
    if (gradeOption) gradeOption.textContent = `Declive (%) · ${slopeTag(check)}`;
  }

  // -------------------------------------------------------------------------
  // 60 FPS Hot Path (`PlaybackClock.onTick`)
  // -------------------------------------------------------------------------
  function updateFrame(tSec: number, frame: SampleFrame | null): void {
    lastTimeSec = tSec;
    lastFrame = frame;

    if (frame) {
      const speedKmh = frame.speedMs * 3.6;
      const steerDeg = frame.steerRad * RAD_TO_DEG;
      const rollDeg = frame.rollRad * RAD_TO_DEG;
      const pitchDeg = frame.pitchRad * RAD_TO_DEG;

      const speedLabel = frame.isSpeedEstimated ? 'Velocidade (est.)' : 'Velocidade';
      if (liveSpeed.label.textContent !== speedLabel) liveSpeed.label.textContent = speedLabel;
      liveSpeed.val.textContent = speedKmh.toFixed(1);
      liveKamm.val.textContent = frame.kammIndex.toFixed(2);
      liveKamm.root.classList.toggle('is-danger', frame.kammIndex > 1.0);
      liveKamm.root.classList.toggle('is-warn', frame.kammIndex >= 0.75 && frame.kammIndex <= 1.0);
      liveLat.val.textContent = signed(frame.ay / GRAVITY_MS2, 2);
      liveLon.val.textContent = signed(frame.ax / GRAVITY_MS2, 2);
      liveGrade.val.textContent = formatSlope(frame.roadGradePct, slope);
      liveSteer.val.textContent = signed(steerDeg, 1);
      liveAttitude.val.textContent = `${signed(rollDeg, 1)}° / ${signed(pitchDeg, 1)}°`;
    }

    if (!collapsed) redrawAllCanvases(tSec, frame);
  }

  function dispose(): void {
    deckObserver.disconnect();
    shell.remove();
  }

  return {
    setSessionData,
    setScoreUncertainty,
    setSlope,
    updateFrame,
    addRow: (row) => strip.after(row),
    setCollapsed,
    isCollapsed: () => collapsed,
    dispose,
  };
}

function signed(value: number, digits: number): string {
  return `${value >= 0 ? '+' : ''}${value.toFixed(digits)}`;
}

function createLiveValue(
  name: string,
  initialVal: string,
  unit: string,
  widthCh: number,
): { root: HTMLElement; label: HTMLElement; val: HTMLElement } {
  const root = el('div', 'live-value');
  const label = el('div', 'live-value__label', name);
  const readout = el('div', 'live-value__readout');
  const val = el('span', 'live-value__val tabular-nums', initialVal);
  val.style.minWidth = `${widthCh}ch`;
  readout.append(val);
  if (unit) readout.append(el('span', 'live-value__unit', unit));
  root.append(label, readout);
  return { root, label, val };
}
