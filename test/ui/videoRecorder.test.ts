/**
 * Unit tests for the native video recorder (`src/ui/videoRecorder.ts`):
 * WebM MIME selection (vp9 -> vp8 -> webm), filename sanitization,
 * and full start() -> stopAndDownload() lifecycle with lightweight Node mocks.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildVideoFilename,
  createTripVideoRecorder,
  selectSupportedVideoMimeType,
  type MediaRecorderLike,
  type VideoOverlaySnapshot,
} from '../../src/ui/videoRecorder.ts';

function makeOverlay(is3D: boolean): VideoOverlaySnapshot {
  return {
    sessionLabel: 'TRIP_20261117_172131',
    vehicleName: 'AUDI A3 Sportback 40 TFSI e',
    is3D,
    speedKmh: 54.2,
    kammIndex: 0.42,
    latG: 0.18,
    lonG: -0.12,
    roadGradePct: 2.1,
    timeSec: 12.4,
    durationSec: 120.0,
  };
}

describe('videoRecorder — MIME selection & filename sanitization', () => {
  it('prefere vp9 -> vp8 -> video/webm e devolve null quando nenhum é suportado', () => {
    expect(
      selectSupportedVideoMimeType((m) => m === 'video/webm;codecs=vp9' || m === 'video/webm'),
    ).toBe('video/webm;codecs=vp9');

    expect(selectSupportedVideoMimeType((m) => m === 'video/webm;codecs=vp8')).toBe(
      'video/webm;codecs=vp8',
    );

    expect(selectSupportedVideoMimeType((m) => m === 'video/webm')).toBe('video/webm');
    expect(selectSupportedVideoMimeType(() => false)).toBeNull();
  });

  it('sanitiza o nome da sessão e aplica sufixo _3d.webm ou _2d.webm', () => {
    expect(buildVideoFilename('TRIP_20261117_172131', true)).toBe(
      'telemetry_TRIP_20261117_172131_3d.webm',
    );
    expect(buildVideoFilename('Porto / São João <script>', false)).toBe(
      'telemetry_Porto_Sao_Joao_script_2d.webm',
    );
    expect(buildVideoFilename('   ', true)).toBe('telemetry_trip_3d.webm');
    expect(buildVideoFilename(null, false)).toBe('telemetry_trip_2d.webm');
  });
});

describe('videoRecorder — start/stop lifecycle with mock MediaRecorder', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('executa start -> stopAndDownload, notifica onStateChange e dispara download com Blob', async () => {
    const fakeCtx = {
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      font: '',
      textAlign: 'left',
      fillRect: vi.fn(),
      drawImage: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      quadraticCurveTo: vi.fn(),
      closePath: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      fillText: vi.fn(),
    } as unknown as CanvasRenderingContext2D;

    const fakeTrackStop = vi.fn();
    const fakeStream = {
      getTracks: () => [{ stop: fakeTrackStop }],
    } as unknown as MediaStream;

    const fakeCanvas = {
      width: 1280,
      height: 720,
      clientWidth: 1280,
      clientHeight: 720,
      getContext: () => fakeCtx,
      captureStream: vi.fn(() => fakeStream),
    } as unknown as HTMLCanvasElement;

    vi.stubGlobal('document', {
      createElement: () => fakeCanvas,
    });

    const onStateChange = vi.fn();
    const triggerDownload = vi.fn();

    let mockRecorderRef: MediaRecorderLike | null = null;
    const createMediaRecorder = vi.fn((_stream: MediaStream, _opts: MediaRecorderOptions) => {
      const rec: MediaRecorderLike = {
        state: 'inactive',
        ondataavailable: null,
        onstop: null,
        onerror: null,
        start() {
          (this as { state: string }).state = 'recording';
          this.ondataavailable?.({ data: new Blob(['webm-chunk'], { type: 'video/webm' }) });
        },
        stop() {
          (this as { state: string }).state = 'inactive';
          this.onstop?.();
        },
      };
      mockRecorderRef = rec;
      return rec;
    });

    const recorder = createTripVideoRecorder({
      getSourceCanvas: () => fakeCanvas,
      getOverlayData: () => ({
        ...makeOverlay(true),
        slope: { status: 'unreliable', trusted: false, comparison: null },
      }),
      onStateChange,
      isTypeSupported: (m) => m === 'video/webm;codecs=vp9',
      createMediaRecorder,
      triggerDownload,
    });

    expect(recorder.start()).toBe(true);
    expect(recorder.isRecording()).toBe(true);
    expect(mockRecorderRef).not.toBeNull();
    expect(onStateChange).toHaveBeenCalledWith(true, 0);
    // An impossible slope is no fact in the video either (issue #73)
    const written = vi.mocked(fakeCtx.fillText).mock.calls.map(([text]) => text);
    expect(written.some((text) => text.includes('+2.1?%'))).toBe(true);
    expect(written).toContain('DECLIVE NÃO FIÁVEL');

    const filename = await recorder.stopAndDownload();
    expect(filename).toBe('telemetry_TRIP_20261117_172131_3d.webm');
    expect(recorder.isRecording()).toBe(false);
    expect(fakeTrackStop).toHaveBeenCalledTimes(1);
    expect(triggerDownload).toHaveBeenCalledTimes(1);
    expect(onStateChange).toHaveBeenLastCalledWith(false, expect.any(Number));
  });

  it('reporta erro limpo via onError quando MediaRecorder não é suportado', () => {
    const onError = vi.fn();
    const recorder = createTripVideoRecorder({
      getSourceCanvas: () => ({ width: 800, height: 600 }) as HTMLCanvasElement,
      getOverlayData: () => makeOverlay(false),
      isTypeSupported: () => false,
      onError,
    });

    expect(recorder.start()).toBe(false);
    expect(recorder.isRecording()).toBe(false);
    expect(onError).toHaveBeenCalledTimes(1);
  });
});

describe('videoRecorder — failures never leave the recorder stuck', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function setup() {
    const context = new Proxy({} as Record<string, unknown>, {
      get: (target, key) => target[String(key)] ?? (() => undefined),
    });
    const trackStop = vi.fn();
    vi.stubGlobal('document', {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => context,
        captureStream: () => ({ getTracks: () => [{ stop: trackStop }] }),
      }),
    });

    const recorders: MediaRecorderLike[] = [];
    const control = { failOnStart: false };
    const onError = vi.fn();
    const onStateChange = vi.fn();
    const triggerDownload = vi.fn();
    const recorder = createTripVideoRecorder({
      getSourceCanvas: () => ({ width: 320, height: 240 }) as HTMLCanvasElement,
      getOverlayData: () => makeOverlay(true),
      isTypeSupported: () => true,
      createMediaRecorder: () => {
        const fake: MediaRecorderLike = {
          state: 'inactive',
          ondataavailable: null,
          onstop: null,
          onerror: null,
          start() {
            if (control.failOnStart) throw new Error('encoder unavailable');
            (this as { state: string }).state = 'recording';
          },
          stop() {
            (this as { state: string }).state = 'inactive';
          },
        };
        recorders.push(fake);
        return fake;
      },
      onError,
      onStateChange,
      triggerDownload,
    });
    return { recorder, recorders, control, trackStop, onError, onStateChange, triggerDownload };
  }

  it('recusa um novo arranque enquanto a anterior está a ser guardada e aceita depois', async () => {
    const { recorder, recorders, onError } = setup();
    recorder.start();
    const done = recorder.stopAndDownload('a');

    expect(recorder.start()).toBe(false);
    expect(onError).toHaveBeenLastCalledWith(expect.stringContaining('ainda está a ser guardada'));
    expect(recorders).toHaveLength(1);

    recorders[0]!.onstop?.();
    await done;
    expect(recorder.start()).toBe(true);
  });

  it('devolve false, pára o stream e permite repetir quando start() lança', () => {
    const { recorder, control, trackStop, onError, onStateChange } = setup();
    control.failOnStart = true;

    expect(recorder.start()).toBe(false);
    expect(recorder.isRecording()).toBe(false);
    expect(trackStop).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(expect.stringContaining('encoder unavailable'));
    expect(onStateChange).not.toHaveBeenCalled();

    control.failOnStart = false;
    expect(recorder.start()).toBe(true);
  });

  /** A browser leaves the recorder inactive, then fires `error`, `dataavailable` and `stop`. */
  function fail(fake: MediaRecorderLike): void {
    (fake as { state: string }).state = 'inactive';
    fake.onerror?.(new Event('error'));
  }

  it('guarda o vídeo parcial quando o codificador reporta um erro durante a gravação', async () => {
    const { recorder, recorders, trackStop, onError, onStateChange, triggerDownload } = setup();
    recorder.start();
    fail(recorders[0]!);

    expect(recorder.isRecording()).toBe(false);
    expect(onStateChange).toHaveBeenLastCalledWith(false, expect.any(Number));
    expect(onError).toHaveBeenCalledWith(expect.stringContaining('pode estar incompleto'));
    expect(triggerDownload).not.toHaveBeenCalled();

    const done = recorder.stopAndDownload();
    recorders[0]!.ondataavailable?.({ data: new Blob(['partial']) });
    recorders[0]!.onstop?.();

    expect(await done).toContain('.webm');
    expect(triggerDownload).toHaveBeenCalledTimes(1);
    expect(await (triggerDownload.mock.calls[0]![0] as Blob).text()).toBe('partial');
    expect(trackStop).toHaveBeenCalledTimes(1);
    expect(recorder.start()).toBe(true);
  });

  it('guarda o que foi captado se `onstop` nunca chegar', () => {
    vi.useFakeTimers();
    const { recorder, recorders, trackStop, triggerDownload } = setup();
    recorder.start();
    recorders[0]!.ondataavailable?.({ data: new Blob(['partial']) });
    fail(recorders[0]!);

    vi.advanceTimersByTime(3000);
    expect(triggerDownload).toHaveBeenCalledTimes(1);
    expect(trackStop).toHaveBeenCalledTimes(1);
    expect(recorder.start()).toBe(true);
    vi.useRealTimers();
  });

  it('não descarrega nada quando o erro não deixa dados', () => {
    const { recorder, recorders, trackStop, triggerDownload } = setup();
    recorder.start();
    fail(recorders[0]!);
    recorders[0]!.onstop?.();

    expect(triggerDownload).not.toHaveBeenCalled();
    expect(trackStop).toHaveBeenCalledTimes(1);
    expect(recorder.start()).toBe(true);
  });

  it('dispose durante a gravação em disco não descarrega e pára o stream uma vez', async () => {
    const { recorder, recorders, trackStop, triggerDownload } = setup();
    recorder.start();
    const done = recorder.stopAndDownload();
    recorder.dispose();
    recorders[0]!.ondataavailable?.({ data: new Blob(['last']) });
    recorders[0]!.onstop?.();

    expect(await done).toBeNull();
    expect(triggerDownload).not.toHaveBeenCalled();
    expect(trackStop).toHaveBeenCalledTimes(1);
  });
});

describe('videoRecorder — overlay', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('writes the difference to the ghost below the grade, and nothing without a ghost', () => {
    const fillText = vi.fn();
    const context = new Proxy({ fillText }, {
      get: (target, key) => (key === 'fillText' ? target.fillText : () => {}),
      set: () => true,
    });
    const canvas = {
      getContext: () => context,
      captureStream: () => ({ getTracks: () => [] }),
    };
    vi.stubGlobal('document', { createElement: () => canvas });
    const record = (overlay: Partial<VideoOverlaySnapshot>): unknown[][] => {
      fillText.mockClear();
      const recorder = createTripVideoRecorder({
        getSourceCanvas: () => ({ width: 1280, height: 720 }) as HTMLCanvasElement,
        getOverlayData: () => ({ ...makeOverlay(true), ...overlay }),
        isTypeSupported: () => true,
        createMediaRecorder: () =>
          ({ state: 'inactive', start() {}, stop() {} }) as unknown as MediaRecorderLike,
      });
      expect(recorder.start()).toBe(true);
      const calls = [...fillText.mock.calls];
      recorder.dispose();
      return calls;
    };

    const plain = record({ gradeLine: '', ghostLine: '' });
    const calls = record({ gradeLine: 'NOTA', ghostLine: 'Fantasma 2,3 s à frente' });
    expect(calls).toHaveLength(plain.length + 2);
    const [grade, ghost] = calls.slice(-2);
    expect([grade![0], ghost![0]]).toEqual(['NOTA', 'Fantasma 2,3 s à frente']);
    expect(ghost![2]).toBe((grade![2] as number) + 20);
  });
});
