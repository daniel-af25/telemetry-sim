/**
 * Audit regression: recorder sessions must not share state.
 * Finding A-08 in `docs/AUDIT.md`.
 *
 * Run:
 *   npx vitest run test/audit/videoRecorder.test.ts
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createTripVideoRecorder,
  type MediaRecorderLike,
  type TripVideoRecorder,
} from '../../src/ui/videoRecorder.ts';
import { knownDefect } from './helpers.ts';

describe('A-08 consecutive recordings stay separate', () => {
  let recorders: MediaRecorderLike[];
  let saved: Array<{ name: string; blob: Blob }>;
  let failOnStart: boolean;

  beforeEach(() => {
    recorders = [];
    saved = [];
    failOnStart = false;
    const context = new Proxy({} as Record<string, unknown>, {
      get: (target, key) => target[String(key)] ?? (() => ({ width: 1, addColorStop: () => undefined })),
    });
    vi.stubGlobal('document', {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => context,
        captureStream: () => ({ getTracks: () => [{ stop: () => undefined }] }),
      }),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** The browser delivers `onstop` later, so the fake recorder leaves that to the test. */
  function createFakeRecorder(): MediaRecorderLike {
    const fake = {
      state: 'inactive',
      ondataavailable: null,
      onstop: null,
      onerror: null,
      start() {
        if (failOnStart) throw new Error('encoder unavailable');
        fake.state = 'recording';
      },
      stop() {
        fake.state = 'inactive';
      },
    } as { state: RecordingState } & Omit<MediaRecorderLike, 'state'>;
    recorders.push(fake);
    return fake;
  }

  function createRecorder(): TripVideoRecorder {
    return createTripVideoRecorder({
      getSourceCanvas: () => ({ width: 320, height: 240 }) as HTMLCanvasElement,
      getOverlayData: () => ({
        sessionLabel: 'trip',
        vehicleName: 'car',
        is3D: true,
        speedKmh: 0,
        kammIndex: 0,
        latG: 0,
        lonG: 0,
        roadGradePct: 0,
        timeSec: 0,
        durationSec: 1,
      }),
      isTypeSupported: () => true,
      createMediaRecorder: createFakeRecorder,
      triggerDownload: (blob, name) => {
        saved.push({ name, blob });
      },
    });
  }

  it('control: a single recording saves its own data', async () => {
    const recorder = createRecorder();
    recorder.start();
    recorders[0]!.ondataavailable?.({ data: new Blob(['AAAA']) });
    const done = recorder.stopAndDownload('tripA');
    recorders[0]!.onstop?.();
    await done;
    expect(saved).toHaveLength(1);
    expect(await saved[0]!.blob.text()).toBe('AAAA');
  });

  knownDefect('a recording started before the previous one is saved does not replace its data', async () => {
    const recorder = createRecorder();
    recorder.start();
    recorders[0]!.ondataavailable?.({ data: new Blob(['AAAA']) });
    const done = recorder.stopAndDownload('tripA');
    recorder.start(); // may be refused or queued, but must not touch recording A
    recorders[1]?.ondataavailable?.({ data: new Blob(['BB']) });
    recorders[0]!.onstop?.();
    await done;
    expect(saved[0]!.name).toContain('tripA');
    expect(await saved[0]!.blob.text()).toBe('AAAA');
  });

  knownDefect('is not left recording when the encoder fails to start', () => {
    failOnStart = true;
    const recorder = createRecorder();
    try {
      recorder.start();
    } catch {
      // Throwing or returning false are both fine; the state afterwards is what matters
    }
    expect(recorder.isRecording()).toBe(false);
  });
});
