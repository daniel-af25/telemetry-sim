/**
 * Native WebM video recorder and exporter (2D & 3D) with offscreen `<canvas>` compositor
 * + compact telemetry bar (`TELEMETRY-SIM`, 2D/3D mode, speed, Kamm, G, road grade, time,
 * the trip grade when there is one, and the difference to the ghost).
 * 100% native (`MediaRecorder` + `captureStream(30)`), zero external dependencies.
 *
 * Tests:
 *   npx vitest run test/ui/videoRecorder.test.ts
 */
import type { SlopeCheck } from '../core/slopeValidation.ts';
import { formatSlope, slopeTag } from './slopeLabel.ts';

const PREFERRED_VIDEO_MIMES = [
  'video/webm;codecs=vp9',
  'video/webm;codecs=vp8',
  'video/webm',
] as const;

const TARGET_FPS = 30;
/** How long to wait for `onstop` after an encoder error before saving what was captured. */
const ERROR_STOP_TIMEOUT_MS = 3000;
const VIDEO_BITRATE_BPS = 6_000_000;
const MAX_VIDEO_WIDTH = 1920;
const MAX_VIDEO_HEIGHT = 1080;

export interface VideoOverlaySnapshot {
  sessionLabel: string;
  vehicleName: string;
  is3D: boolean;
  speedKmh: number;
  kammIndex: number;
  latG: number;
  lonG: number;
  roadGradePct: number;
  /** Says whether the slope was corrected or is no fact; absent without a trip. */
  slope?: Pick<SlopeCheck, 'status' | 'trusted' | 'comparison'> | null;
  timeSec: number;
  durationSec: number;
  /** The trip grade and its scoring version; empty or absent when there is no grade. */
  gradeLine?: string;
  /** The time difference to the ghost, in words; empty or absent without a ghost. */
  ghostLine?: string;
}

export interface MediaRecorderLike {
  readonly state: string;
  ondataavailable: ((ev: { data: Blob }) => void) | null;
  onstop: (() => void) | null;
  onerror: ((ev: Event) => void) | null;
  start(timeslice?: number): void;
  stop(): void;
}

export interface TripVideoRecorderOptions {
  getSourceCanvas: () => HTMLCanvasElement;
  getOverlayData: () => VideoOverlaySnapshot;
  onStateChange?: (recording: boolean, elapsedSec: number) => void;
  onError?: (message: string) => void;
  isTypeSupported?: (mimeType: string) => boolean;
  createMediaRecorder?: (
    stream: MediaStream,
    options: MediaRecorderOptions,
  ) => MediaRecorderLike;
  triggerDownload?: (blob: Blob, filename: string) => void;
}

export interface TripVideoRecorder {
  start(): boolean;
  stopAndDownload(filenameBase?: string): Promise<string | null>;
  isRecording(): boolean;
  dispose(): void;
}

/**
 * Picks the highest-quality WebM MIME type supported by the browser's `MediaRecorder`.
 */
export function selectSupportedVideoMimeType(
  isTypeSupported?: (mime: string) => boolean,
): string | null {
  const checker =
    isTypeSupported ??
    (typeof MediaRecorder !== 'undefined' && typeof MediaRecorder.isTypeSupported === 'function'
      ? (mime: string) => MediaRecorder.isTypeSupported(mime)
      : null);

  if (!checker) return null;

  for (const mime of PREFERRED_VIDEO_MIMES) {
    try {
      if (checker(mime)) return mime;
    } catch {
      // Ignore individual MIME probe failures
    }
  }
  return null;
}

/**
 * Builds a filesystem-safe `.webm` filename from a session label and 2D/3D mode.
 */
export function buildVideoFilename(
  sessionLabel: string | null | undefined,
  is3D: boolean,
): string {
  const raw = (sessionLabel ?? '').trim();
  const sanitized = raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);

  const base = sanitized || 'trip';
  const modeTag = is3D ? '3d' : '2d';
  return `telemetry_${base}_${modeTag}.webm`;
}

function formatOverlayTime(sec: number): string {
  const safe = Number.isFinite(sec) && sec > 0 ? sec : 0;
  const mins = Math.floor(safe / 60);
  const wholeSec = Math.floor(safe % 60);
  return `${String(mins).padStart(2, '0')}:${String(wholeSec).padStart(2, '0')}`;
}

function computeEvenDimensions(
  srcW: number,
  srcH: number,
): { width: number; height: number } {
  const safeW = Math.max(320, Math.floor(srcW));
  const safeH = Math.max(180, Math.floor(srcH));
  const scale = Math.min(1, MAX_VIDEO_WIDTH / safeW, MAX_VIDEO_HEIGHT / safeH);
  const w = Math.max(2, Math.floor((safeW * scale) / 2) * 2);
  const h = Math.max(2, Math.floor((safeH * scale) / 2) * 2);
  return { width: w, height: h };
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function drawTelemetryWatermark(
  ctx: CanvasRenderingContext2D,
  canvasW: number,
  canvasH: number,
  data: VideoOverlaySnapshot,
): void {
  const pad = 16;
  const boxW = Math.min(canvasW - pad * 2, 560);
  const slopeText = slopeTag(data.slope ?? null);
  const slopeLine = slopeText && `SLOPE ${slopeText}`;
  const extraLines = [data.gradeLine, slopeLine, data.ghostLine].filter((line) => line);
  const boxH = 66 + extraLines.length * 20;
  const x = pad;
  const y = canvasH - boxH - pad;

  ctx.save();

  // Dark glass panel background
  drawRoundedRect(ctx, x, y, boxW, boxH, 10);
  ctx.fillStyle = 'rgba(7, 12, 24, 0.84)';
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.35)';
  ctx.stroke();

  // Top line: brand + mode pill + vehicle/session
  ctx.font = '700 11px ui-monospace, SFMono-Regular, Consolas, monospace';
  ctx.fillStyle = '#38bdf8';
  ctx.fillText(`TELEMETRY-SIM • ${data.is3D ? '3D' : '2D'}`, x + 12, y + 20);

  const headerInfo = data.vehicleName || data.sessionLabel || 'Session';
  ctx.font = '600 11px system-ui, -apple-system, sans-serif';
  ctx.fillStyle = '#cbd5e1';
  const maxLabelChars = Math.max(16, Math.floor((boxW - 180) / 6.5));
  const clippedLabel =
    headerInfo.length > maxLabelChars
      ? `${headerInfo.slice(0, maxLabelChars - 1)}…`
      : headerInfo;
  ctx.fillText(clippedLabel, x + 158, y + 20);

  // Bottom line: live metrics readout
  const latStr = `${data.latG >= 0 ? '+' : ''}${data.latG.toFixed(2)}G`;
  const lonStr = `${data.lonG >= 0 ? '+' : ''}${data.lonG.toFixed(2)}G`;
  const gradeStr = `${formatSlope(data.roadGradePct, data.slope ?? null)}%`;
  const timeStr = `${formatOverlayTime(data.timeSec)} / ${formatOverlayTime(data.durationSec)}`;

  ctx.font = '700 12px ui-monospace, SFMono-Regular, Consolas, monospace';
  ctx.fillStyle = '#f8fafc';
  ctx.fillText(`${data.speedKmh.toFixed(1)} km/h`, x + 12, y + 46);

  ctx.fillStyle =
    data.kammIndex > 1.0 ? '#f43f5e' : data.kammIndex >= 0.75 ? '#f59e0b' : '#10b981';
  ctx.fillText(`KAMM ${data.kammIndex.toFixed(2)}×`, x + 104, y + 46);

  ctx.fillStyle = '#94a3b8';
  ctx.fillText(`LAT ${latStr}  LON ${lonStr}  ${gradeStr}`, x + 196, y + 46);

  ctx.fillStyle = '#38bdf8';
  ctx.textAlign = 'right';
  ctx.fillText(timeStr, x + boxW - 12, y + 46);

  extraLines.forEach((line, i) => {
    ctx.textAlign = 'left';
    ctx.fillStyle = '#f8fafc';
    ctx.fillText(line ?? '', x + 12, y + 68 + i * 20);
  });

  ctx.restore();
}

function createNativeMediaRecorder(
  stream: MediaStream,
  opts: MediaRecorderOptions,
): MediaRecorderLike {
  const native = new MediaRecorder(stream, opts);
  const adapter: MediaRecorderLike = {
    get state() {
      return native.state;
    },
    ondataavailable: null,
    onstop: null,
    onerror: null,
    start(timeslice?: number) {
      native.ondataavailable = (ev: BlobEvent) => {
        adapter.ondataavailable?.({ data: ev.data });
      };
      native.onstop = () => {
        adapter.onstop?.();
      };
      native.onerror = (ev: Event) => {
        adapter.onerror?.(ev);
      };
      native.start(timeslice);
    },
    stop() {
      native.stop();
    },
  };
  return adapter;
}

function defaultTriggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 5000);
}

/** Everything that belongs to one recording, so consecutive recordings never share state. */
interface RecordingSession {
  recorder: MediaRecorderLike;
  stream: MediaStream;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  mimeType: string;
  chunks: Blob[];
  startedAtMs: number;
  lastReportedSec: number;
  rafId: number | null;
  stopping: boolean;
  stopPromise: Promise<string | null> | null;
  /** Resolves a pending save without downloading anything. */
  abortSave: (() => void) | null;
}

/**
 * Creates a browser-native WebM video recorder that composites the MapLibre
 * WebGL canvas and a telemetry HUD watermark at 30 FPS.
 */
export function createTripVideoRecorder(
  options: TripVideoRecorderOptions,
): TripVideoRecorder {
  /** The recording in progress or still being saved. */
  let session: RecordingSession | null = null;

  function stopStreamTracks(stream: MediaStream): void {
    for (const track of stream.getTracks()) {
      track.stop();
    }
  }

  function cancelRenderLoop(current: RecordingSession): void {
    if (current.rafId !== null && typeof globalThis.cancelAnimationFrame === 'function') {
      globalThis.cancelAnimationFrame(current.rafId);
    }
    current.rafId = null;
  }

  /** Frees the session's resources and lets a new recording start. */
  function release(current: RecordingSession): void {
    cancelRenderLoop(current);
    stopStreamTracks(current.stream);
    current.chunks = [];
    if (session === current) session = null;
  }

  /** Drops a recording without saving it. */
  function discard(current: RecordingSession): void {
    release(current);
    current.recorder.ondataavailable = null;
    current.recorder.onstop = null;
    current.recorder.onerror = null;
    try {
      if (current.recorder.state !== 'inactive') current.recorder.stop();
    } catch {
      // Ignore teardown errors
    }
  }

  function elapsedSecOf(current: RecordingSession): number {
    return Math.max(0, (performance.now() - current.startedAtMs) / 1000);
  }

  function renderCompositeFrame(
    canvas: HTMLCanvasElement,
    ctx: CanvasRenderingContext2D,
  ): boolean {
    const srcCanvas = options.getSourceCanvas();
    const w = canvas.width;
    const h = canvas.height;

    try {
      ctx.fillStyle = '#070c18';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(srcCanvas, 0, 0, w, h);
    } catch (err) {
      const msg =
        err instanceof Error
          ? `Canvas capture failed (CORS/WebGL): ${err.message}`
          : 'The map canvas could not be captured for video.';
      options.onError?.(msg);
      return false;
    }

    const overlay = options.getOverlayData();
    drawTelemetryWatermark(ctx, w, h, overlay);
    return true;
  }

  function start(): boolean {
    if (session) {
      if (!session.stopping) return true;
      options.onError?.(
        'The previous recording is still being saved. Wait a moment and try again.',
      );
      return false;
    }

    const mimeType = selectSupportedVideoMimeType(options.isTypeSupported);
    if (!mimeType) {
      options.onError?.(
        'This browser does not support WebM recording (MediaRecorder is not available).',
      );
      return false;
    }

    const srcCanvas = options.getSourceCanvas();
    const { width, height } = computeEvenDimensions(
      srcCanvas.width || srcCanvas.clientWidth || 1280,
      srcCanvas.height || srcCanvas.clientHeight || 720,
    );

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      options.onError?.('The 2D context of the video recorder could not be started.');
      return false;
    }

    if (typeof canvas.captureStream !== 'function') {
      options.onError?.('captureStream() is not supported in this browser.');
      return false;
    }

    // Draw initial frame before starting MediaRecorder
    if (!renderCompositeFrame(canvas, ctx)) {
      return false;
    }

    let stream: MediaStream;
    try {
      stream = canvas.captureStream(TARGET_FPS);
    } catch (err) {
      const msg =
        err instanceof Error
          ? `captureStream could not be started: ${err.message}`
          : 'The video stream could not be started.';
      options.onError?.(msg);
      return false;
    }

    const recorderFactory =
      options.createMediaRecorder ?? createNativeMediaRecorder;

    let recorder: MediaRecorderLike;
    try {
      recorder = recorderFactory(stream, {
        mimeType,
        videoBitsPerSecond: VIDEO_BITRATE_BPS,
      });
    } catch (err) {
      stopStreamTracks(stream);
      const msg =
        err instanceof Error
          ? `MediaRecorder could not be started: ${err.message}`
          : 'MediaRecorder could not be started.';
      options.onError?.(msg);
      return false;
    }

    const current: RecordingSession = {
      recorder,
      stream,
      canvas,
      ctx,
      mimeType,
      chunks: [],
      startedAtMs: performance.now(),
      lastReportedSec: 0,
      rafId: null,
      stopping: false,
      stopPromise: null,
      abortSave: null,
    };

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) {
        current.chunks.push(ev.data);
      }
    };

    recorder.onerror = () => {
      options.onError?.(
        'Error while encoding the WebM video. The saved video may be incomplete.',
      );
      // While saving, `onstop` still finishes the session
      if (session !== current || current.stopping) return;
      // The browser delivers the captured data and `onstop` after this event
      const elapsedSec = elapsedSecOf(current);
      void save(current, undefined, ERROR_STOP_TIMEOUT_MS);
      options.onStateChange?.(false, elapsedSec);
    };

    session = current;
    try {
      recorder.start(250);
    } catch (err) {
      discard(current);
      const msg =
        err instanceof Error
          ? `MediaRecorder could not be started: ${err.message}`
          : 'MediaRecorder could not be started.';
      options.onError?.(msg);
      return false;
    }
    options.onStateChange?.(true, 0);

    const tick = () => {
      current.rafId = null;
      if (session !== current || current.stopping) return;

      const ok = renderCompositeFrame(current.canvas, current.ctx);
      if (!ok) {
        void stopAndDownload();
        return;
      }

      const elapsed = elapsedSecOf(current);
      const wholeSec = Math.floor(elapsed);
      if (wholeSec !== current.lastReportedSec) {
        current.lastReportedSec = wholeSec;
        options.onStateChange?.(true, elapsed);
      }

      if (typeof globalThis.requestAnimationFrame === 'function') {
        current.rafId = globalThis.requestAnimationFrame(tick);
      }
    };

    if (typeof globalThis.requestAnimationFrame === 'function') {
      current.rafId = globalThis.requestAnimationFrame(tick);
    }

    return true;
  }

  function stopAndDownload(filenameBase?: string): Promise<string | null> {
    const current = session;
    if (!current) return Promise.resolve(null);
    if (current.stopping) return current.stopPromise ?? Promise.resolve(null);
    return save(current, filenameBase);
  }

  /**
   * Stops the session and downloads its data once `onstop` arrives. With `timeoutMs`, the
   * recorder has already failed: wait for `onstop`, but save without it after that long.
   */
  function save(
    current: RecordingSession,
    filenameBase?: string,
    timeoutMs?: number,
  ): Promise<string | null> {
    current.stopping = true;
    cancelRenderLoop(current);

    const { recorder } = current;
    const overlay = options.getOverlayData();
    const filename = buildVideoFilename(
      filenameBase ?? overlay.sessionLabel,
      overlay.is3D,
    );
    const elapsedSec = elapsedSecOf(current);

    current.stopPromise = new Promise<string | null>((resolve) => {
      let done = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finalize = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        const blob = new Blob(current.chunks, { type: current.mimeType });
        release(current);

        options.onStateChange?.(false, elapsedSec);

        if (blob.size > 0) {
          const downloader = options.triggerDownload ?? defaultTriggerDownload;
          try {
            downloader(blob, filename);
            resolve(filename);
          } catch (err) {
            const msg =
              err instanceof Error ? err.message : 'The video download could not be started.';
            options.onError?.(msg);
            resolve(null);
          }
        } else {
          resolve(null);
        }
      };

      current.abortSave = () => {
        done = true;
        clearTimeout(timer);
        options.onStateChange?.(false, elapsedSec);
        resolve(null);
      };

      recorder.onstop = finalize;
      if (timeoutMs !== undefined) timer = setTimeout(finalize, timeoutMs);
      try {
        if (recorder.state !== 'inactive') {
          recorder.stop();
        } else if (timeoutMs === undefined) {
          finalize();
        }
      } catch {
        finalize();
      }
    });

    return current.stopPromise;
  }

  function dispose(): void {
    const current = session;
    if (!current) return;
    discard(current);
    current.abortSave?.();
  }

  return {
    start,
    stopAndDownload,
    isRecording: () => session !== null && !session.stopping,
    dispose,
  };
}
