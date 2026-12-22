/**
 * Issue #76: grading the chosen trips one after the other and keeping the result up to date
 * (`src/ui/tripComparison.ts`).
 *
 * Run:
 *   npx vitest run test/ui/tripComparison.test.ts
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppStore, type AppStore } from '../../src/state/appStore.ts';
import { createTripStorage, type TripPreview, type TripStorage } from '../../src/state/sessionStorage.ts';
import { compareTrips } from '../../src/core/sessionComparison.ts';
import type { TripChoices } from '../../src/state/tripRequests.ts';
import {
  createTripComparison,
  type ComparisonView,
  type TripComparisonController,
} from '../../src/ui/tripComparison.ts';
import type { CompareTripsRequest, ProcessComparisonCsvRequest } from '../../src/workers/protocol.ts';
import { processCsvToTrack } from '../../src/workers/telemetry.worker.ts';
import { labsisCsv } from '../audit/helpers.ts';
import { createMemoryRecords, type MemoryRecords } from '../fixtures/tripRecords.ts';

/** Drives north at 50 km/h for 6 min, enough for a grade. */
const csv = (driver: string, rows = 1800): string =>
  labsisCsv(rows, (i) => ({ driver, lat: (41 + (i * 2.778) / 111_000).toFixed(7) }));
const PREVIEW: TripPreview = {
  recordedAtMs: null,
  durationSec: 360,
  distanceKm: 5,
  carName: 'CSV CAR',
  grade: null,
  tripMode: 'road',
  surfaceGrip: 0.95,
  calibrationMode: 'auto',
};

let store: AppStore;
let records: MemoryRecords;
let storage: TripStorage;
let comparison: TripComparisonController;
let view: ComparisonView;
/** The trips to grade. Comparing them is answered at once, unless a test holds it back. */
let sent: ProcessComparisonCsvRequest[];
let compared: CompareTripsRequest[];
let holdComparison: boolean;
let screenChoices: TripChoices;
let shownId: string | null;
const openMain = vi.fn();
const showAt = vi.fn();

function answerComparison(request = compared.at(-1)!): void {
  // The worker gets a copy
  const { trips, settings } = structuredClone(request);
  const { requestId } = request;
  comparison.handleResponse({
    type: 'TRIPS_COMPARED',
    requestId,
    comparison: compareTrips(trips, settings),
  });
}

async function saveTrip(name: string, choices: Partial<TripChoices> = {}, rows?: number) {
  const csvText = csv(name, rows);
  const trip = { csvText, name, vehicle: null, payloadKg: null, preview: PREVIEW, ...choices };
  return (await storage.save(trip)).id;
}

async function listTrips(): Promise<void> {
  comparison.setSavedTrips({ trips: await storage.list(), shownId });
}

/** Answers the latest request like the worker. */
function answer(request = sent.at(-1)!): void {
  const { csvText, options, requestId } = request;
  const payload = processCsvToTrack(csvText, options, undefined);
  comparison.handleResponse({ type: 'PROCESSED_COMPARISON', requestId, payload });
}

/** Answers the next requests, each as soon as it is sent. */
async function answerAll(count: number): Promise<void> {
  for (let i = 0; i < count; i++) {
    await vi.waitFor(() => expect(sent.length).toBeGreaterThan(answered));
    answer(sent[answered]!);
    answered++;
  }
  await vi.waitFor(() => expect(view.progress).toBeNull());
}
let answered: number;

beforeEach(() => {
  vi.clearAllMocks();
  store = createAppStore();
  records = createMemoryRecords();
  let clock = 0;
  storage = createTripStorage(records, () => 1000 - ++clock);
  sent = [];
  compared = [];
  holdComparison = false;
  answered = 0;
  shownId = null;
  screenChoices = { vehicle: null, payloadKg: null };
  let id = 0;
  comparison = createTripComparison({
    store,
    storage,
    panel: { render: (next) => (view = next) },
    post: (request) => {
      if (request.type === 'PROCESS_COMPARISON_CSV') {
        sent.push(request);
        return;
      }
      compared.push(request);
      if (!holdComparison) queueMicrotask(() => answerComparison(request));
    },
    nextRequestId: () => `comparison-${++id}`,
    getScreenChoices: () => screenChoices,
    openMain,
    showAt,
  });
});

async function compareSaved(...names: string[]): Promise<string[]> {
  const ids: string[] = [];
  for (const name of names) ids.push(await saveTrip(name));
  await listTrips();
  comparison.setOpen(true);
  ids.forEach((id) => comparison.toggleTrip(id));
  return ids;
}

describe('grading', () => {
  it('sends one trip at a time, each with its own car and payload', async () => {
    const a = await saveTrip('a', { payloadKg: 200 });
    const b = await saveTrip('b', { vehicle: { id: 9, name: 'Car 9' } });
    store.setState({ surfaceGrip: 0.55, tripMode: 'competition', calibrationMode: 'recalibrate_raw' });
    await listTrips();
    comparison.setOpen(true);
    comparison.toggleTrip(a);
    expect(view.progress).toBeNull();
    comparison.toggleTrip(b);

    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(view.progress).toEqual({ done: 0, total: 2 });
    const settings = { tripMode: 'competition', calibrationMode: 'recalibrate_raw' };
    expect(sent[0]).toMatchObject({
      csvText: csv('a'),
      options: { ...settings, vehicleOverrides: { surfaceGrip: 0.55, payloadKg: 200 } },
    });
    expect(sent[0]).not.toHaveProperty('vehicleId');
    answer();
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    expect(view.progress).toEqual({ done: 1, total: 2 });
    expect(sent[1]).toMatchObject({ csvText: csv('b'), vehicleId: 9, options: settings });
    expect(sent[1]!.options!.vehicleOverrides).toEqual({ surfaceGrip: 0.55 });
    answer();

    await vi.waitFor(() => expect(view.result?.trips.map(({ id }) => id)).toEqual([a, b]));
    expect(view.progress).toBeNull();
    // The answer without a catalog did not use the chosen car
    expect(view.result!.trips.map(({ warning }) => warning !== null)).toEqual([false, true]);
    // Nothing of the trip on screen was touched
    expect(store.getState()).toMatchObject({ summary: null, isLoading: false, errorMessage: null });
  });

  it('grades like the trip on screen, and ranks only what can be compared', async () => {
    const good = [await saveTrip('a'), await saveTrip('b')];
    const short = await saveTrip('short', {}, 600);
    await listTrips();
    comparison.setOpen(true);
    [...good, short].forEach((id) => comparison.toggleTrip(id));
    await answerAll(3);
    const { trips, comparison: result } = view.result!;
    expect(trips[0]!.summary).toEqual(processCsvToTrack(csv('a'), undefined, undefined).summary);
    expect(result.trips.map(({ rank }) => rank)).toEqual([1, 1, null]);
    expect(result.trips[2]!.exclusions).toEqual(['insufficient']);
    expect(result.road?.tripIds).toEqual(good);
  });

  it('takes the trip on screen from memory, first, with its latest car and payload', async () => {
    const saved = await saveTrip('a');
    comparison.mainTripShown({ newTrip: { fileName: 'Main.csv', vehicleDropped: false }, csvText: csv('m') });
    shownId = 'main-id';
    screenChoices = { vehicle: null, payloadKg: 321 };
    await listTrips();
    comparison.setOpen(true);
    expect(view.choices[0]).toMatchObject({ id: 'main-id', name: 'Main', isOnScreen: true });
    expect([...view.selected]).toEqual(['main-id']);
    comparison.toggleTrip(saved);
    expect(sent[0]).toMatchObject({
      csvText: csv('m'),
      options: { vehicleOverrides: { payloadKg: 321 } },
    });
    await answerAll(2);
    expect(view.result!.trips.map(({ id }) => id)).toEqual(['main-id', saved]);

    // Graded again with another payload: only this trip is sent
    screenChoices = { vehicle: null, payloadKg: 100 };
    comparison.mainTripShown({ newTrip: null, csvText: csv('m') });
    expect(sent).toHaveLength(3);
    await answerAll(1);
    expect(view.result!.trips[0]!.vehicleSpecs.payloadKg).toBe(100);
  });

  it('lists a trip that is on screen and saved only once', async () => {
    shownId = await saveTrip('a');
    comparison.mainTripShown({ newTrip: { fileName: 'x.csv', vehicleDropped: false }, csvText: csv('a') });
    await listTrips();
    expect(view.choices).toHaveLength(1);
    expect(view.choices[0]).toMatchObject({ name: 'a', isOnScreen: true });
  });

  it('grades again after another setting, and drops the answers of before', async () => {
    await compareSaved('a', 'b');
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    const [old] = sent;
    store.setState({ surfaceGrip: 0.55 });
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    answer(old);
    expect(sent).toHaveLength(2);
    answered = 1;
    await answerAll(2);
    expect(view.result!.settings.surfaceGrip).toBe(0.55);
    expect(view.result!.trips.every(({ vehicleSpecs }) => vehicleSpecs.surfaceGrip === 0.55)).toBe(true);
  });

  it('works nothing out while closed, and catches up when it opens', async () => {
    const [, b] = await compareSaved('a', 'b');
    await answerAll(2);
    const { result } = view;
    comparison.setOpen(false);
    comparison.setOpen(true);
    expect(view.result).toBe(result);
    comparison.setOpen(false);
    store.setState({ surfaceGrip: 0.55 });
    await storage.rename(b!, 'renamed');
    await listTrips();
    expect(sent).toHaveLength(2);
    comparison.setOpen(true);
    await answerAll(2);
    expect(view.result!.settings.surfaceGrip).toBe(0.55);
  });

  it('goes on where it stopped when it was closed too early', async () => {
    await compareSaved('a', 'b');
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    answer();
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    comparison.setOpen(false);
    expect(view.progress).toBeNull();
    answer();
    expect(view.result).toBeNull();
    comparison.setOpen(true);
    await vi.waitFor(() => expect(sent).toHaveLength(3));
    expect(sent[2]!.csvText).toBe(csv('b'));
    answered = 2;
    await answerAll(1);
    expect(view.result!.trips).toHaveLength(2);
  });
});

describe('trips that change or fail', () => {
  it('ignores a comparison that was replaced, and tries a failed one again', async () => {
    const [a, , c] = await compareSaved('a', 'b', 'c');
    holdComparison = true;
    for (let i = 0; i < 3; i++) {
      await vi.waitFor(() => expect(sent.length).toBeGreaterThan(i));
      answer(sent[i]);
    }
    await vi.waitFor(() => expect(compared).toHaveLength(1));
    expect(view.progress).toEqual({ done: 3, total: 3 });
    comparison.toggleTrip(c!);
    expect(compared).toHaveLength(2);
    answerComparison(compared[0]);
    expect(view.result).toBeNull();
    comparison.workerFailed();
    await vi.waitFor(() => expect(view.message).toContain('falhou'));
    expect(view).toMatchObject({ progress: null, result: null });

    holdComparison = false;
    comparison.setOpen(false);
    comparison.setOpen(true);
    await vi.waitFor(() => expect(view.result?.trips[0]!.id).toBe(a));
    expect(sent).toHaveLength(3);
  });

  it('drops a deleted trip without grading the others again', async () => {
    const [a, b, c] = await compareSaved('a', 'b', 'c');
    await answerAll(3);
    await storage.remove(b!);
    await listTrips();
    await vi.waitFor(() => expect(view.result!.trips.map(({ id }) => id)).toEqual([a, c]));
    expect(sent).toHaveLength(3);
    await storage.remove(c!);
    await listTrips();
    expect(view).toMatchObject({ result: null, progress: null });
    expect([...view.selected]).toEqual([a]);
  });

  it('goes on without a trip that disappears or cannot be read, and says why', async () => {
    const ids = [await saveTrip('a'), await saveTrip('b'), await saveTrip('c')];
    await listTrips();
    await storage.remove(ids[0]!);
    comparison.setOpen(true);
    ids.forEach((id) => comparison.toggleTrip(id));
    await answerAll(2);
    expect(view.failures).toEqual([{ id: ids[0], message: expect.stringContaining('já não está') }]);
    expect(view.result!.trips.map(({ id }) => id)).toEqual(ids.slice(1));
  });

  it('shows the reason of the worker, and leaves the errors of others alone', async () => {
    await compareSaved('a', 'b');
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    const error = { type: 'ERROR', code: 'X', message: 'Motivo.' } as const;
    expect(comparison.handleResponse({ ...error, requestId: 'primary-1' })).toBe(false);
    expect(comparison.handleResponse({ ...error, requestId: sent[0]!.requestId })).toBe(true);
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    comparison.workerFailed();
    await vi.waitFor(() => expect(view.progress).toBeNull());
    expect(view.failures.map(({ message }) => message)).toEqual([
      'Motivo.',
      'O processamento falhou. Tenta de novo.',
    ]);
    expect(view.result!.comparison.road).toBeNull();
  });

  it('takes at most six trips, and none that is damaged', async () => {
    const ids = [];
    for (const name of ['a', 'b', 'c', 'd', 'e', 'f', 'g']) ids.push(await saveTrip(name));
    records.records.set('bad', { id: 'bad', format: 1 });
    await listTrips();
    comparison.setOpen(true);
    comparison.toggleTrip('bad');
    ids.forEach((id) => comparison.toggleTrip(id));
    expect([...view.selected]).toEqual(ids.slice(0, 6));
    expect(view.choices.find(({ id }) => id === 'bad')).toMatchObject({ isReadable: false });
  });
});

describe('opening a part in the replay', () => {
  it('moves the trip on screen to it', async () => {
    comparison.mainTripShown({ newTrip: { fileName: 'm.csv', vehicleDropped: false }, csvText: 'm' });
    shownId = 'main-id';
    await listTrips();
    await comparison.replay('main-id', 42);
    expect(showAt).toHaveBeenCalledExactlyOnceWith(42);
    expect(openMain).not.toHaveBeenCalled();
  });

  it('opens another trip first, with its car and payload', async () => {
    const id = await saveTrip('a', { payloadKg: 200 });
    await listTrips();
    await comparison.replay(id, 42);
    expect(openMain).toHaveBeenCalledWith(csv('a'), 'a', { vehicle: null, payloadKg: 200 });
    expect(showAt).not.toHaveBeenCalled();
    const newTrip = { fileName: 'a', vehicleDropped: false };
    comparison.mainTripShown({ newTrip, csvText: csv('a') });
    expect(showAt).toHaveBeenCalledExactlyOnceWith(42);
    comparison.mainTripShown({ newTrip, csvText: csv('a') });
    expect(showAt).toHaveBeenCalledOnce();
  });

  it('does not move a trip that the user opened instead', async () => {
    const id = await saveTrip('a');
    await listTrips();
    await comparison.replay(id, 42);
    const newTrip = { fileName: 'b', vehicleDropped: false };
    comparison.mainTripShown({ newTrip, csvText: csv('b') });
    comparison.mainTripShown({ newTrip, csvText: csv('a') });
    expect(showAt).not.toHaveBeenCalled();
  });

  it('says so when the trip is gone', async () => {
    const id = await saveTrip('a');
    await listTrips();
    await storage.remove(id);
    await comparison.replay(id, 42);
    expect(view.message).toContain('já não está guardada');
    expect(openMain).not.toHaveBeenCalled();
  });
});
