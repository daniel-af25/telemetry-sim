/**
 * Issue #77: saving, opening, renaming and deleting trips (`src/ui/savedTrips.ts`), and what the
 * list says about them (`src/ui/savedTripLabels.ts`).
 *
 * Run:
 *   npx vitest run test/ui/savedTrips.test.ts
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppStore, type AppStore } from '../../src/state/appStore.ts';
import { createTripStorage, type TripStorage } from '../../src/state/sessionStorage.ts';
import { createTripRequests, type TripRequests } from '../../src/state/tripRequests.ts';
import {
  describeDate,
  describeDuration,
  describeEntry,
  describeSavedTrip,
} from '../../src/ui/savedTripLabels.ts';
import {
  createSavedTrips,
  findRecordedAtMs,
  type SavedTrips,
  type SavedTripsView,
} from '../../src/ui/savedTrips.ts';
import { processCsvToTrack } from '../../src/workers/telemetry.worker.ts';
import { BASE_MS, labsisCsv } from '../audit/helpers.ts';
import { createMemoryRecords, type MemoryRecords } from '../fixtures/tripRecords.ts';

const CSV = labsisCsv(1600);
const OTHER_CSV = labsisCsv(1600, () => ({ driver: 'Other' }));

let store: AppStore;
let trips: TripRequests;
let records: MemoryRecords;
let storage: TripStorage;
let saved: SavedTrips;
let view: SavedTripsView;
let requestCount: number;
const openGhost = vi.fn();

/** What `main.ts` does with a file, and with a trip that is opened again. */
function openMain(...file: Parameters<TripRequests['openFile']>): void {
  trips.openFile(...file);
  process();
}

function process(): void {
  requestCount += 1;
  trips.start(`r${requestCount}`);
  store.setState({ isLoading: true });
}

/** The answer of the worker to the latest request. */
function answer(): void {
  const accepted = trips.accept(`r${requestCount}`);
  if (!accepted) throw new Error('no request to answer');
  const { tripMode, surfaceGrip } = store.getState();
  const payload = processCsvToTrack(
    accepted.csvText,
    {
      tripMode,
      vehicleOverrides: {
        surfaceGrip,
        ...(accepted.payloadKg !== null ? { payloadKg: accepted.payloadKg } : {}),
      },
    },
    accepted.vehicle ? { id: accepted.vehicle.id, make: 'Car', model: '7' } : undefined,
  );
  store.setState({ isLoading: false, summary: payload.summary });
  saved.mainTripShown(payload, accepted);
}

function create(tripStorage: TripStorage | null): SavedTrips {
  return createSavedTrips({
    storage: tripStorage,
    store,
    panel: { render: (next) => (view = next) },
    openMain,
    openGhost,
    getChoices: () => trips.shownChoices(),
  });
}

const firstId = () => view.trips?.[0]?.id ?? '';

beforeEach(() => {
  vi.clearAllMocks();
  requestCount = 0;
  store = createAppStore();
  trips = createTripRequests(() => store.getState());
  records = createMemoryRecords();
  storage = createTripStorage(records);
  saved = create(storage);
});

async function saveTrip(csvText = CSV, fileName = 'Trip.CSV'): Promise<string> {
  openMain(csvText, fileName);
  answer();
  await saved.save();
  return firstId();
}

describe('saving', () => {
  it('saves nothing until the user asks', async () => {
    openMain(CSV, 'trip.csv');
    answer();
    await vi.waitFor(() => expect(view.shownId).not.toBeNull());
    expect(records.records.size).toBe(0);
    expect(view).toMatchObject({ hasTrip: true, trips: [] });
  });

  it('does nothing without a trip', async () => {
    await saved.save();
    expect(records.records.size).toBe(0);
  });

  it('keeps the car, the payload and a preview, and names the trip after its file', async () => {
    openMain(CSV, 'Trip.CSV');
    answer();
    trips.selectVehicle(7, 'Car 7');
    trips.setPayload(120);
    store.setState({ surfaceGrip: 0.55 });
    process();
    answer();
    await saved.save();
    expect(view.trips?.[0]?.info).toMatchObject({
      name: 'Trip',
      vehicle: { id: 7, name: 'Car 7' },
      payloadKg: 120,
      preview: { recordedAtMs: BASE_MS, carName: 'Car 7', surfaceGrip: 0.55 },
    });
    expect(view.message).toMatchObject({ isError: false });
    expect(view.shownId).toBe(firstId());
  });

  it('waits for a change that is still being graded', async () => {
    openMain(CSV, 'a.csv');
    answer();
    trips.setPayload(300);
    process();
    const saving = saved.save();
    await vi.waitFor(() => expect(view.saving).toBe(true));
    expect(records.records.size).toBe(0);
    answer();
    await saving;
    expect(view.trips?.[0]?.info?.payloadKg).toBe(300);
    expect(view.saving).toBe(false);
  });

  it('saves the trip that was on screen when another one takes its place', async () => {
    openMain(CSV, 'a.csv');
    answer();
    openMain(OTHER_CSV, 'b.csv');
    const saving = saved.save();
    answer();
    await saving;
    expect(view.trips?.map(({ info }) => info?.name)).toEqual(['a']);
  });

  it.each<[string, string]>([
    ['another trip', OTHER_CSV],
    ['the same file', CSV],
  ])('keeps an edit whose grade was cancelled by opening %s', async (_name, nextCsv) => {
    const id = await saveTrip();
    trips.selectVehicle(7, 'Car 7');
    trips.setPayload(300);
    process();
    const saving = saved.save();
    openMain(nextCsv, 'b.csv');
    answer();
    await saving;
    expect((await storage.load(id)).csvText).toBe(CSV);
    expect(view.trips?.find((entry) => entry.id === id)?.info).toMatchObject({
      vehicle: { id: 7 },
      payloadKg: 300,
      // The old grade was given with another car and payload
      preview: { carName: 'Car 7', grade: null },
    });
  });

  it('says that a trip was already saved', async () => {
    await saveTrip();
    await saveTrip();
    expect(view.trips).toHaveLength(1);
    expect(view.message?.text).toContain('já estava guardada');
  });

  it('a full disk leaves the app as it was, with the reason', async () => {
    records.writeError = new DOMException('full', 'QuotaExceededError');
    await saveTrip();
    expect(view).toMatchObject({ saving: false, trips: [], message: { isError: true } });
    expect(view.message?.text).toContain('Não há espaço');
  });
});

describe('opening', () => {
  it('as the main trip goes through the requests of a file, with its car and payload', async () => {
    openMain(CSV, 'a.csv');
    answer();
    trips.selectVehicle(7, 'Car 7');
    trips.setPayload(120);
    process();
    answer();
    await saved.save();
    const before = store.getState().summary;

    openMain(OTHER_CSV, 'b.csv');
    answer();
    await saved.open(firstId(), 'main');
    expect(trips.start('look')).toMatchObject({ csvText: CSV, vehicleId: 7, payloadKg: 120 });
    requestCount += 1;
    trips.start(`r${requestCount}`);
    answer();
    expect(store.getState().summary).toEqual(before);
  });

  it('as the ghost brings its own car and payload', async () => {
    const id = await saveTrip();
    await saved.open(id, 'ghost');
    expect(openGhost).toHaveBeenCalledWith(CSV, 'Trip', { vehicle: null, payloadKg: null });
    expect(requestCount).toBe(1);
  });

  it('gives way to what the user chose while the trip was read', async () => {
    const id = await saveTrip();
    const opening = saved.open(id, 'ghost');
    saved.cancelOpening('ghost');
    await opening;
    const first = saved.open(id, 'ghost');
    await Promise.all([first, saved.open(id, 'ghost')]);
    expect(openGhost).toHaveBeenCalledTimes(1);
  });

  it('a damaged trip changes nothing on screen, and says why', async () => {
    const id = await saveTrip();
    records.files.delete(id);
    await saved.open(id, 'main');
    expect(requestCount).toBe(1);
    expect(view.message).toMatchObject({ isError: true });
    expect(view.message?.text).toContain('danificada');
  });

  it('warns when the car of the trip is not in the catalog', async () => {
    openMain(CSV, 'a.csv', { vehicle: { id: 7, name: 'Gone Car' }, payloadKg: null });
    answer();
    expect(view.warning).toContain('Gone Car');
    openMain(OTHER_CSV, 'b.csv');
    answer();
    expect(view.warning).toBeNull();
  });
});

describe('the list', () => {
  it('renames and deletes', async () => {
    const id = await saveTrip();
    await saved.rename(id, 'Casa');
    expect(view.trips?.[0]?.info?.name).toBe('Casa');
    await saved.remove(id);
    expect(view.trips).toEqual([]);
    expect(records.files.size).toBe(0);
  });

  it('follows the changes of another tab', async () => {
    const id = await saveTrip();
    await createTripStorage(records).remove(id);
    records.otherTabChanged();
    await vi.waitFor(() => expect(view.trips).toEqual([]));
  });

  it('works without storage', async () => {
    saved = create(null);
    openMain(CSV, 'a.csv');
    answer();
    await saved.save();
    await saved.open('x', 'main');
    await saved.remove('x');
    expect(view).toMatchObject({ available: false, trips: null, hasTrip: true });
    expect(view.message?.text).toContain('não permite');
  });

  it('says when the browser refuses to read the trips', async () => {
    records.readAll = () => Promise.reject(new DOMException('no', 'InvalidStateError'));
    saved = create(createTripStorage(records));
    await vi.waitFor(() => expect(view.message?.isError).toBe(true));
    expect(view.trips).toBeNull();
  });
});

describe('the trip in words', () => {
  it('finds the first absolute time', () => {
    expect(findRecordedAtMs(CSV)).toBe(BASE_MS);
    expect(findRecordedAtMs(`# driver=A\r\n\r\ntimestamp_ms,lat\r\n,1\r\n200,1\r\n${BASE_MS},1`)).toBe(
      BASE_MS,
    );
    expect(findRecordedAtMs('timestamp_ms\n0\n200')).toBeNull();
    expect(findRecordedAtMs('lat\n1')).toBeNull();
    expect(findRecordedAtMs(`timestamp_ms\n9e15\n${BASE_MS}`)).toBe(BASE_MS);
    expect(findRecordedAtMs('')).toBeNull();
  });

  it('formats dates and durations', () => {
    expect(describeDate(BASE_MS, 'UTC')).toMatch(/17\/11\/2026.*17:21/);
    expect(describeDate(null)).toBe('Data desconhecida');
    expect(describeDate(9e15)).toBe('Data desconhecida');
    expect([42, 59.6, 1084, 3599, 3900].map(describeDuration)).toEqual([
      '42 s',
      '1 min',
      '18 min',
      '1 h 00 min',
      '1 h 05 min',
    ]);
  });

  it('shows the grade with its version and the settings behind it', async () => {
    store.setState({ surfaceGrip: 0.55, tripMode: 'competition' });
    await saveTrip();
    const info = view.trips![0]!.info!;
    const graded = {
      ...info,
      payloadKg: 82.4,
      preview: { ...info.preview, grade: { score: 88, letter: 'A', scoringVersion: 'v2.2' } },
    };
    const [, car, grade] = describeSavedTrip(graded, 'UTC');
    expect(car).toBe('CSV CAR · carga 82 kg');
    expect(grade).toBe('Nota ao guardar: 88/100 (A) · v2.2 · provisória · Competição · piso 0,55');
    const usual = { ...info.preview, grade: null, tripMode: 'road', surfaceGrip: 0.95 } as const;
    expect(describeSavedTrip({ ...info, preview: usual })[2]).toBe('Sem nota ao guardar');
  });

  it('an entry that cannot be described is shown as damaged instead of hiding the others', async () => {
    await saveTrip();
    const info = view.trips![0]!.info!;
    const broken = { ...info, preview: { ...info.preview, distanceKm: null as unknown as number } };
    const { name, lines } = describeEntry({ id: 'x', info: broken, problem: null });
    expect(name).toBe('Trip');
    expect(lines[0]).toContain('Danificada');
  });

  it('says why a trip cannot be opened', () => {
    const lines = (problem: 'damaged' | 'newer') =>
      describeEntry({ id: 'x', info: null, problem }).lines[0];
    expect(lines('damaged')).toContain('Danificada');
    expect(lines('newer')).toContain('mais recente');
  });
});
