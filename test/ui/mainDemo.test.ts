/**
 * Issue #93: what `src/main.ts` does with the example and with made-up trips. It runs with the real
 * state and the panels replaced by stand-ins that keep what they were given.
 *
 * Run:
 *   npx vitest run test/ui/mainDemo.test.ts
 */
import { readFileSync } from 'node:fs';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { processCsvToTrack } from '../../src/workers/telemetry.worker.ts';
import { labsisCsv } from '../audit/helpers.ts';

const BRISK = readFileSync(new URL('../../public/demo/made-up-trip-algarve-brisk.csv', import.meta.url), 'utf-8');
const RECORDED = labsisCsv(1600);

const PANELS = [
  'blackboxPanel', 'carLookPanel', 'comparisonPanel', 'controlsBar', 'dataQualityPanel', 'ghostCar',
  'ghostPanel', 'ghostRoute', 'hudCanvas', 'labOverlay', 'limitSpeed', 'limitSpeedPanel', 'mapArea',
  'mapView', 'presentationMode', 'qualityHighlight', 'reportView', 'savedTrips', 'sessionsPanel',
  'terrainHeights', 'threeLayer', 'tripComparison', 'vehicleRigFactory', 'videoRecorder',
] as const;

type Calls = Record<string, (...args: never[]) => unknown>;
/** The options given to each `create…`, and the calls of what it returned. */
const options: Record<string, Calls> = {};
const calls: { name: string; args: unknown[] }[] = [];

/** Anything may be read or called on it. */
function standIn(name: string): unknown {
  return new Proxy(() => undefined, {
    get: (_target, key) => {
      if (key === 'then' || typeof key === 'symbol') return undefined;
      return (...args: unknown[]) => {
        calls.push({ name: `${name}.${key}`, args });
        return key === 'getMap' ? standIn('map') : key === 'handleResponse' ? false : key === 'getBasemap' ? 'offline' : '';
      };
    },
  });
}

const classes = new Set<string>();
const root = {
  append: () => {},
  classList: {
    toggle: (name: string, on: boolean) => (on ? classes.add(name) : classes.delete(name)),
  },
};
const posted: { type: string; requestId: string; csvText?: string }[] = [];
let answer: (message: { data: unknown }) => void = () => {};

/** Ends the oldest download that is still running. */
let downloads: ((response: Response) => void)[] = [];

beforeAll(async () => {
  vi.stubGlobal('document', {
    getElementById: () => root,
    createElement: () => {
      const node: Record<string, unknown> = {
        classList: { toggle: () => {} }, append: () => {}, addEventListener: () => {},
      };
      return node;
    },
  });
  vi.stubGlobal('window', { addEventListener: () => {} });
  vi.stubGlobal('requestAnimationFrame', () => 0);
  vi.stubGlobal('cancelAnimationFrame', () => {});
  vi.stubGlobal('fetch', () => new Promise<Response>((resolve) => downloads.push(resolve)));
  vi.stubGlobal('Worker', class {
    postMessage(message: (typeof posted)[number]) {
      posted.push(message);
    }
    addEventListener(type: string, listener: typeof answer) {
      if (type === 'message') answer = listener;
    }
  });
  for (const name of PANELS) {
    const path = `../../src/ui/${name}.ts`;
    vi.doMock(path, async () => {
      const actual = await vi.importActual<Record<string, unknown>>(path);
      return Object.fromEntries(
        Object.entries(actual).map(([key, value]) => [
          key,
          key.startsWith('create')
            ? (...args: unknown[]) => {
                options[key] = args.at(-1) as Calls;
                return standIn(name);
              }
            : value,
        ]),
      );
    });
  }
  await import('../../src/main.ts');
});

beforeEach(() => {
  posted.length = 0;
  calls.length = 0;
  downloads = [];
});

const settle = (): Promise<void> => new Promise((done) => setTimeout(done, 0));
const requests = (): (string | undefined)[] =>
  posted.filter(({ type }) => type === 'PROCESS_PRIMARY_CSV').map(({ csvText }) => csvText);
const openFile = (csvText: string): unknown =>
  (options['createControlsBar']!['onCsvFileLoaded'] as (csv: string, name: string) => void)(csvText, 'mine.csv');
const tryExample = (): unknown => (options['createControlsBar']!['onTryExample'] as () => Promise<void>)();

/** The worker answers the last request for a main trip. */
function process(): void {
  const { requestId, csvText } = posted.filter(({ type }) => type === 'PROCESS_PRIMARY_CSV').at(-1)!;
  const payload = processCsvToTrack(csvText!, undefined, undefined);
  answer({ data: { type: 'PROCESSED_TRACK', requestId, payload } });
}
const marks = () => ({
  badge: classes.has('is-made-up'),
  report: (calls.findLast(({ name }) => name === 'reportView.mainTripShown')!.args[0] as { madeUpNote: string | null }).madeUpNote,
  video: (options['createTripVideoRecorder']!['getOverlayData']!() as { vehicleName: string }).vehicleName,
});

describe('the marks of the trip on screen', () => {
  it('are in the top bar, the report and the video for an example, and gone for a recorded trip', async () => {
    void tryExample();
    downloads[0]!(new Response(BRISK));
    await settle();
    expect(requests()).toHaveLength(1);
    process();
    expect(marks()).toEqual({
      badge: true,
      report: expect.stringContaining('Made-up trip: nobody drove it.'),
      video: expect.stringMatching(/^MADE-UP TRIP · /),
    });

    openFile(RECORDED);
    process();
    expect(marks()).toEqual({ badge: false, report: null, video: expect.not.stringContaining('MADE-UP') });
  });
});

describe('an example that is still downloading', () => {
  it('does not replace a file that was opened meanwhile', async () => {
    void tryExample();
    openFile(RECORDED);
    downloads[0]!(new Response(BRISK));
    await settle();
    expect(requests().map((csv) => csv === RECORDED)).toEqual([true]);
  });

  it('does not show its error over a file that was opened meanwhile', async () => {
    void tryExample();
    openFile(RECORDED);
    calls.length = 0;
    downloads[0]!(new Response('', { status: 503 }));
    await settle();
    expect(calls.filter(({ name }) => name === 'controlsBar.syncState')).toEqual([]);
  });

  it('gives way to a newer ghost', async () => {
    const openGhost = options['createGhostPanel']!['onFile'] as (csv: string, name: string) => void;
    void tryExample();
    openGhost(RECORDED, 'ghost.csv');
    downloads[0]!(new Response(BRISK));
    await settle();
    expect(requests()).toEqual([]);
    expect(calls.filter(({ name }) => name === 'ghostCar.openFile')).toHaveLength(1);
  });
});
