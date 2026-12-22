/**
 * Issue #18: what happens to the ghost, its car and its panel (`src/ui/ghostCar.ts`), its route, and
 * the worker's answer.
 *
 * Run:
 *   npx vitest run test/ui/ghostCar.test.ts
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DataQualityReport } from '../../src/core/dataQuality.ts';
import { alignTrips, extractRoute } from '../../src/core/ghostSync.ts';
import type { SampleFrame } from '../../src/core/interpolator.ts';
import type { TelemetryPipelineSummary } from '../../src/core/pipeline.ts';
import { createAppStore, type AppStore } from '../../src/state/appStore.ts';
import { createGhostCar, type GhostCar } from '../../src/ui/ghostCar.ts';
import { buildGhostRoute } from '../../src/ui/ghostRoute.ts';
import type { ProcessGhostCsvRequest } from '../../src/workers/protocol.ts';
import { processCsvToTrack, processGhostCsv } from '../../src/workers/telemetry.worker.ts';
import { labsisCsv } from '../audit/helpers.ts';
import { driveTrip, makeRoad, type Trip } from '../fixtures/ghostTrips.ts';
import { SPECS } from '../fixtures/vehicleModels.ts';

const ROAD = makeRoad([[0, 0], [2000, 0]]);
const MAIN = driveTrip(ROAD, { toM: 1500 });
const FASTER = driveTrip(ROAD, { pace: 1.1, fromM: 300 });
const mainSummary = { finalScore: 88 } as TelemetryPipelineSummary;
const ghostQuality = { level: 'good' } as DataQualityReport;
const ghostSummary = { finalScore: 70 } as TelemetryPipelineSummary;

let store: AppStore;
let ghost: GhostCar;
let sent: ProcessGhostCsvRequest[];
let nowSec: number;
const car = {
  setSpecs: vi.fn(),
  setVisible: vi.fn(),
  updateFrame: vi.fn((_frame: SampleFrame, _specs: unknown, _options: unknown) => {}),
};
const route = { show: vi.fn() };
const panel = { syncState: vi.fn(), setComparison: vi.fn(), update: vi.fn() };

function answer(trip: Trip = FASTER, requestId = sent.at(-1)!.requestId): boolean {
  return ghost.handleResponse({
    type: 'PROCESSED_GHOST',
    requestId,
    payload: {
      track: trip.track,
      vehicleSpecs: { ...SPECS, name: 'Ghost Car' },
      summary: ghostSummary,
      dataQuality: ghostQuality,
      alignment: alignTrips(MAIN.track, trip.track),
    },
  });
}

function refuse(requestId = sent.at(-1)!.requestId): boolean {
  return ghost.handleResponse({ type: 'ERROR', requestId, code: 'X', message: 'Motivo.' });
}

function showMain(isNew = true): void {
  const { calibrationMode } = store.getState();
  ghost.mainTripShown(MAIN.track, { isNew, calibrationMode });
}

const state = () => store.getState().ghostCar;

beforeEach(() => {
  vi.clearAllMocks();
  store = createAppStore({ summary: mainSummary });
  sent = [];
  nowSec = 0;
  let id = 0;
  ghost = createGhostCar({
    store,
    getTimeSec: () => nowSec,
    post: (request) => sent.push(request),
    nextRequestId: () => `ghost-${++id}`,
    car,
    route,
    panel,
  });
});

describe('loading', () => {
  it('sends a saved trip with the car and payload it was saved with, also when graded again', () => {
    showMain();
    ghost.openFile('csv', 'Casa', { vehicle: { id: 9, name: 'Ghost Car' }, payloadKg: 200 });
    const own = { vehicleId: 9, options: { vehicleOverrides: { payloadKg: 200 } } };
    expect(sent[0]).toMatchObject(own);
    answer();
    // The stubbed answer says nothing about the catalog
    expect(state().message).toContain('não foi encontrado no catálogo');
    store.setState({ surfaceGrip: 0.55 });
    showMain(false);
    expect(sent[1]).toMatchObject(own);
  });

  it('sends the ghost with the settings of the main trip, but never its car or payload', () => {
    store.setState({ surfaceGrip: 0.55, tripMode: 'competition' });
    showMain();
    ghost.openFile('csv', 'b.csv');

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      type: 'PROCESS_GHOST_CSV',
      csvText: 'csv',
      options: { tripMode: 'competition', vehicleOverrides: { surfaceGrip: 0.55 } },
    });
    expect(sent[0]!.options!.vehicleOverrides).toEqual({ surfaceGrip: 0.55 });
    expect(sent[0]).not.toHaveProperty('vehicleId');
    expect(state().isLoading).toBe(true);

    answer();
    expect(state()).toMatchObject({ trip: { fileName: 'b.csv' }, visible: true, isLoading: false });
    expect(store.getState().summary).toBe(mainSummary);
    expect(route.show).toHaveBeenLastCalledWith(FASTER.track);
  });

  it('changes nothing when a file is refused', () => {
    showMain();
    ghost.openFile('first', 'first.csv');
    answer();
    const { trip } = state();
    vi.clearAllMocks();

    ghost.openFile('bad', 'bad.csv');
    refuse();
    expect(state()).toMatchObject({ trip, isLoading: false, message: 'Erro: Motivo.' });
    expect(panel.setComparison).not.toHaveBeenCalled();
    expect(car.setVisible).not.toHaveBeenCalled();
    expect(sent).toHaveLength(2);
  });

  it('listens only to the newest request', () => {
    showMain();
    ghost.openFile('a', 'a.csv');
    ghost.openFile('b', 'b.csv');
    answer(FASTER, 'ghost-2');
    expect(state().trip).toBeNull();
    expect(refuse('ghost-2')).toBe(false);
    answer();
    expect(state().trip?.fileName).toBe('b.csv');
  });

  it('ignores an answer after the ghost was removed', () => {
    showMain();
    ghost.openFile('a', 'a.csv');
    ghost.remove();
    answer();
    expect(state()).toEqual({ trip: null, visible: true, isLoading: false, message: null });
  });

  it('leaves the answers of other requests alone', () => {
    expect(refuse('primary-1')).toBe(false);
  });
});

describe('other settings', () => {
  beforeEach(() => {
    showMain();
    ghost.openFile('b', 'b.csv');
    answer();
  });

  it.each([
    ['grip', { surfaceGrip: 0.25 }],
    ['mode', { tripMode: 'competition' }],
    ['calibration', { calibrationMode: 'recalibrate_raw' }],
  ] as const)('grades the ghost again after another %s', (_name, change) => {
    store.setState(change);
    showMain(false);
    expect(sent).toHaveLength(2);
    expect(sent[1]!.csvText).toBe('b');
    // The ghost on screen goes on meanwhile
    expect(state().trip).not.toBeNull();
    answer();
    expect(state()).toMatchObject({ isLoading: false, message: null });
  });

  it('leaves the ghost alone when only the car or payload of the main trip changed', () => {
    showMain(false);
    expect(sent).toHaveLength(1);
  });

  it('stays hidden when it is graded again, and a new ghost is shown', () => {
    ghost.setVisible(false);
    store.setState({ surfaceGrip: 0.25 });
    showMain(false);
    answer();
    expect(state().visible).toBe(false);
    expect(route.show).toHaveBeenLastCalledWith(null);
    ghost.openFile('c', 'c.csv');
    answer();
    expect(state().visible).toBe(true);
  });

  it('catches up with a change that a refused file held back', () => {
    ghost.openFile('bad', 'bad.csv');
    store.setState({ surfaceGrip: 0.25 });
    showMain(false);
    refuse();
    expect(sent.at(-1)).toMatchObject({
      csvText: 'b',
      options: { vehicleOverrides: { surfaceGrip: 0.25 } },
    });
    answer();
    expect(state()).toMatchObject({ trip: { fileName: 'b.csv' }, message: 'Erro: Motivo.' });
  });

  it('compares the ghost with another main trip, or removes it', () => {
    showMain();
    expect(sent).toHaveLength(2);
    expect(panel.setComparison).toHaveBeenLastCalledWith(null);
    answer();
    expect(state().trip).not.toBeNull();

    showMain();
    refuse();
    expect(state()).toMatchObject({ trip: null, message: 'Fantasma removido. Motivo.' });
    expect(route.show).toHaveBeenLastCalledWith(null);
    showMain(false);
    expect(sent).toHaveLength(3);
  });
});

describe('the car on the map', () => {
  const placeOf = () => car.updateFrame.mock.lastCall![0].x;

  beforeEach(() => {
    showMain();
    ghost.openFile('b', 'b.csv');
    answer();
    vi.clearAllMocks();
  });

  it('is hidden before the shared road, and starts there with the main car', () => {
    ghost.update(5, 0.02);
    expect(car.updateFrame).not.toHaveBeenCalled();
    expect(ghost.overlayLine()).toBe('FANTASMA: sem troço comum');

    const start = MAIN.timeAt(300);
    ghost.update(start + 0.8, 0.02);
    // Around 15 m/s, and the track of the ghost begins at the start of the shared road
    expect(placeOf()).toBeGreaterThan(5);
    expect(placeOf()).toBeLessThan(25);
    ghost.update(5, 0);
    expect(car.setVisible).toHaveBeenCalledExactlyOnceWith(false);
  });

  it('pulls ahead when it is faster, with its own car and without force arrows', () => {
    ghost.update(MAIN.timeAt(1200), 0.02);
    expect(placeOf() + 300).toBeGreaterThan(1260);
    expect(car.updateFrame.mock.lastCall![1]).toMatchObject({ name: 'Ghost Car' });
    expect(car.updateFrame.mock.lastCall![2]).toMatchObject({
      dtSec: 0.02,
      showForceVectors: false,
    });
    expect(ghost.overlayLine()).toMatch(/^Fantasma \d,\d s à frente$/);
  });

  it('waits with still wheels when its trip ends first', () => {
    answerShortGhost();
    ghost.update(MAIN.timeAt(960), 0.02);
    expect(car.updateFrame.mock.lastCall![2]).toMatchObject({ dtSec: 0 });
  });

  function answerShortGhost(): void {
    ghost.openFile('short', 'short.csv');
    answer(driveTrip(ROAD, { pace: 1.1, toM: 1000 }));
  }

  it('does nothing while hidden, and comes back at the current time', () => {
    nowSec = MAIN.timeAt(1000);
    ghost.setVisible(false);
    ghost.update(nowSec, 0.02);
    expect(car.updateFrame).not.toHaveBeenCalled();
    expect(ghost.overlayLine()).toBe('');
    ghost.setVisible(true);
    expect(car.updateFrame).toHaveBeenCalledOnce();
  });

  it('follows the suspension setting while paused', () => {
    nowSec = MAIN.timeAt(1000);
    store.setState({ exaggerate: 2 });
    expect(car.updateFrame.mock.lastCall![2]).toMatchObject({ exaggerate: 2, dtSec: 0 });
  });
});

it('draws no line across a recording gap', () => {
  const { track } = driveTrip(ROAD, { gaps: [{ fromM: 500, toM: 900 }] });
  const lines = buildGhostRoute(track);
  expect(lines).toHaveLength(2);
  const points = lines.reduce((sum, line) => sum + line.geometry.coordinates.length, 0);
  expect(points).toBe(track.length);
});

describe('the worker', () => {
  const north = labsisCsv(300, (i) => ({ lat: 41.17 + i * 0.000025 }));
  const south = labsisCsv(300, (i) => ({ lat: 41.18 - i * 0.000025 }));
  const main = processCsvToTrack(north, undefined, undefined);

  it('grades the ghost and compares it with the main trip', () => {
    const payload = processGhostCsv(north, { tripMode: 'road' }, extractRoute(main.track));
    expect(payload.alignment.stretches).toHaveLength(1);
    expect(payload.summary).toEqual(main.summary);
    expect(payload.vehicleSpecs).toEqual(main.vehicleSpecs);
  });

  it('refuses a trip without shared road, or that is not a trip, with a reason', () => {
    const route = extractRoute(main.track);
    const car = { id: 9, make: 'Ghost', model: 'Car', weight_kg: 1234 };
    const saved = processGhostCsv(north, undefined, route, car);
    expect(saved.vehicleSpecs).toMatchObject({ name: 'Ghost Car', curbMassKg: 1234 });
    expect(() => processGhostCsv(south, undefined, route)).toThrow(/não partilham estrada.*200 m/);
    expect(() => processGhostCsv('a;b\n1;2', undefined, route)).toThrow();
  });
});
