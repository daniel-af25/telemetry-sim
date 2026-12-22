/**
 * Issue #77: trips saved in the browser (`src/state/sessionStorage.ts`). Node has no IndexedDB, so
 * most tests use maps, and those of the IndexedDB code a small fake.
 *
 * Run:
 *   npx vitest run test/sessionStorage.test.ts
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cleanTripName,
  compressText,
  createBrowserTripStorage,
  createTripStorage,
  decompressText,
  describeStorageError,
  MAX_NAME_LENGTH,
  TripStorageError,
  type TripStorage,
  type TripToSave,
} from '../src/state/sessionStorage.ts';
import { processCsvToTrack } from '../src/workers/telemetry.worker.ts';
import { labsisCsv } from './audit/helpers.ts';
import { createFakeIndexedDb, type FakeIndexedDb } from './fixtures/fakeIndexedDb.ts';
import { createMemoryRecords, type MemoryRecords } from './fixtures/tripRecords.ts';

const TRIP: TripToSave = {
  csvText: 'a,b\n1,ção\n',
  name: 'Viagem A',
  vehicle: { id: 7, name: 'Car 7' },
  payloadKg: 120,
  preview: {
    recordedAtMs: 1794936091800,
    durationSec: 1084,
    distanceKm: 9.2,
    carName: 'Car 7',
    grade: { score: 88, letter: 'A', scoringVersion: 'v2.3' },
    tripMode: 'road',
    surfaceGrip: 0.95,
    calibrationMode: 'auto',
  },
};

let records: MemoryRecords;
let storage: TripStorage;
let nowMs: number;

beforeEach(() => {
  records = createMemoryRecords();
  nowMs = 1000;
  storage = createTripStorage(records, () => nowMs);
});

describe('saving and loading', () => {
  it('gives back the exact text and everything the user set', async () => {
    const { id, isNew } = await storage.save(TRIP);
    expect(isNew).toBe(true);
    const { csvText, name, vehicle, payloadKg, preview } = await storage.load(id);
    expect({ csvText, name, vehicle, payloadKg, preview }).toEqual(TRIP);
  });

  it.each(['', '\uFEFFa,b\r\n1,2', 'emoji 🚗 e ç\0'])('keeps the text %j as it is', async (text) => {
    expect(await decompressText(await compressText(text))).toBe(text);
  });

  it('stores the CSV compressed, apart from the list', async () => {
    const csvText = labsisCsv(500);
    const { id } = await storage.save({ ...TRIP, csvText });
    const file = records.files.get(id) as ArrayBuffer;
    expect(file.byteLength).toBeLessThan(csvText.length / 5);
    expect(JSON.stringify(records.records.get(id))).not.toContain('timestamp_ms');
    expect((await storage.list())[0]?.info?.storedBytes).toBe(file.byteLength);
  });

  it('the same file saved twice stays one entry, with its name and the new choices', async () => {
    const { id } = await storage.save(TRIP);
    await storage.rename(id, 'Para casa');
    nowMs = 2000;
    const again = await storage.save({ ...TRIP, name: 'Outro', vehicle: null, payloadKg: 0 });
    expect(again).toEqual({ id, isNew: false });
    const entries = await storage.list();
    expect(entries).toHaveLength(1);
    expect(entries[0]?.info).toMatchObject({
      name: 'Para casa',
      savedAtMs: 1000,
      vehicle: null,
      payloadKg: 0,
    });
  });

  it('two tabs that save the same file at the same time make one entry', async () => {
    const otherTab = createTripStorage(records);
    await Promise.all([storage.save(TRIP), otherTab.save(TRIP)]);
    expect(await storage.list()).toHaveLength(1);
  });

  it('lists the latest saved first', async () => {
    await storage.save(TRIP);
    nowMs = 2000;
    await storage.save({ ...TRIP, csvText: 'other', name: 'B' });
    expect((await storage.list()).map(({ info }) => info?.name)).toEqual(['B', 'Viagem A']);
  });
});

describe('renaming and deleting', () => {
  it('renames only the entry', async () => {
    const { id } = await storage.save(TRIP);
    await storage.rename(id, '  <b>Casa</b> \n trabalho ');
    expect(await storage.load(id)).toMatchObject({
      name: '<b>Casa</b> trabalho',
      csvText: TRIP.csvText,
      payloadKg: 120,
    });
    await expect(storage.rename(id, '  ')).rejects.toThrow('vazio');
  });

  it('limits the length of a name without cutting a character', () => {
    expect(cleanTripName('🚗'.repeat(100))).toBe('🚗'.repeat(MAX_NAME_LENGTH));
    expect(cleanTripName(' \t')).toBeNull();
  });

  it('deleting leaves nothing of the trip, and leaves the others', async () => {
    const { id } = await storage.save(TRIP);
    const other = await storage.save({ ...TRIP, csvText: 'other' });
    await storage.remove(id);
    expect([...records.records.keys()]).toEqual([other.id]);
    expect([...records.files.keys()]).toEqual([other.id]);
    await expect(storage.load(id)).rejects.toThrow('já não está guardada');
  });

  it('a trip deleted in another tab does not come back when it is renamed', async () => {
    const { id } = await storage.save(TRIP);
    await createTripStorage(records).remove(id);
    await expect(storage.rename(id, 'X')).rejects.toThrow('já não está guardada');
    expect(records.records.size).toBe(0);
  });
});

describe('entries that cannot be read', () => {
  it.each<[string, (id: string) => void]>([
    ['cut file', (id) => records.files.set(id, (records.files.get(id) as ArrayBuffer).slice(0, 20))],
    ['missing file', (id) => records.files.delete(id)],
    ['file that is no ArrayBuffer', (id) => records.files.set(id, 'text')],
  ])('refuses a %s, and saving it again repairs it', async (_name, damage) => {
    const { id } = await storage.save(TRIP);
    damage(id);
    await expect(storage.load(id)).rejects.toThrow('danificada');
    await storage.save(TRIP);
    expect((await storage.load(id)).csvText).toBe(TRIP.csvText);
  });

  it('refuses the file of another trip', async () => {
    const { id } = await storage.save(TRIP);
    records.files.set(id, await compressText('other'));
    await expect(storage.load(id)).rejects.toThrow('danificada');
  });

  it('lists a damaged entry next to the good ones, and can delete or repair it', async () => {
    const { id } = await storage.save(TRIP);
    await storage.save({ ...TRIP, csvText: 'other' });
    records.records.set(id, { id, format: 1, name: 5 });
    expect(await storage.list()).toContainEqual({ id, info: null, problem: 'damaged' });
    expect(await storage.list()).toHaveLength(2);
    await expect(storage.load(id)).rejects.toThrow('danificada');

    expect(await storage.save(TRIP)).toEqual({ id, isNew: false });
    expect(await storage.load(id)).toMatchObject({ name: 'Viagem A' });
    await storage.remove(id);
    expect(await storage.list()).toHaveLength(1);
  });

  it('never opens or overwrites a trip of a newer format, but can delete it', async () => {
    const { id } = await storage.save(TRIP);
    const newer = { ...(records.records.get(id) as object), format: 2, extra: true };
    records.records.set(id, newer);
    expect(await storage.list()).toEqual([{ id, info: null, problem: 'newer' }]);
    await expect(storage.load(id)).rejects.toThrow('versão mais recente');
    await expect(storage.save(TRIP)).rejects.toThrow('versão mais recente');
    await expect(storage.rename(id, 'X')).rejects.toThrow('versão mais recente');
    expect(records.records.get(id)).toEqual(newer);
    await storage.remove(id);
    expect(await storage.list()).toEqual([]);
  });
});

describe('a browser that cannot save', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('has no storage without IndexedDB, CompressionStream or a secure page', () => {
    vi.stubGlobal('indexedDB', undefined);
    expect(createBrowserTripStorage()).toBeNull();
    vi.stubGlobal('indexedDB', {});
    expect(createBrowserTripStorage()).not.toBeNull();
    vi.stubGlobal('CompressionStream', undefined);
    expect(createBrowserTripStorage()).toBeNull();
    vi.unstubAllGlobals();
    vi.stubGlobal('indexedDB', {});
    vi.stubGlobal('crypto', {});
    expect(createBrowserTripStorage()).toBeNull();
  });

  it('has no storage when the browser blocks the data of the site', () => {
    Object.defineProperty(globalThis, 'indexedDB', {
      configurable: true,
      get: () => {
        throw new DOMException('Access denied', 'SecurityError');
      },
    });
    try {
      expect(createBrowserTripStorage()).toBeNull();
    } finally {
      Reflect.deleteProperty(globalThis, 'indexedDB');
    }
  });

  it('a full disk saves nothing and says so', async () => {
    records.writeError = new DOMException('full', 'QuotaExceededError');
    const error = await storage.save(TRIP).catch((reason: unknown) => reason);
    expect(describeStorageError(error)).toContain('Não há espaço');
    expect(records.records.size + records.files.size).toBe(0);
  });

  it('explains the errors of the browser in the words of the user', () => {
    const describeName = (name: string) => describeStorageError(new DOMException('raw text', name));
    expect(describeName('InvalidStateError')).toContain('janela privada');
    expect(describeName('VersionError')).toContain('Recarrega');
    expect(describeName('UnknownError')).not.toContain('raw text');
    expect(describeStorageError(new TripStorageError('Motivo.'))).toBe('Motivo.');
  });
});

describe('in IndexedDB', () => {
  let fake: FakeIndexedDb;
  const open = () => createBrowserTripStorage()!;
  const rows = () => [...fake.tables.values()].map((table) => table.rows.size);

  beforeEach(() => {
    fake = createFakeIndexedDb();
    vi.stubGlobal('indexedDB', fake.factory);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('saves, lists, renames and loads, also after a reload', async () => {
    const { id } = await open().save(TRIP);
    const reloaded = open();
    expect((await reloaded.list()).map(({ info }) => info?.name)).toEqual(['Viagem A']);
    await reloaded.rename(id, 'Casa');
    expect(await open().load(id)).toMatchObject({ csvText: TRIP.csvText, name: 'Casa' });
    expect(await open().save(TRIP)).toEqual({ id, isNew: false });
    expect(rows()).toEqual([1, 1]);
  });

  it('deletes from both tables, and only that trip', async () => {
    const trips = open();
    const { id } = await trips.save(TRIP);
    await trips.save({ ...TRIP, csvText: 'other' });
    await trips.remove(id);
    expect(rows()).toEqual([1, 1]);
    await expect(trips.load(id)).rejects.toThrow('já não está guardada');
    await expect(trips.rename(id, 'X')).rejects.toThrow('já não está guardada');
    expect(rows()).toEqual([1, 1]);
  });

  it.each(['trips', 'files'])('a disk that is full for %s leaves nothing half saved', async (table) => {
    const trips = open();
    await trips.list();
    fake.fullTable = table;
    const error = await trips.save(TRIP).catch((reason: unknown) => reason);
    expect(describeStorageError(error)).toContain('Não há espaço');
    expect(rows()).toEqual([0, 0]);
    fake.fullTable = null;
    expect(await trips.save(TRIP)).toMatchObject({ isNew: true });
  });

  it('tells the other tabs about a change', async () => {
    const changed = vi.fn();
    open().onOtherTabChange(changed);
    await open().save(TRIP);
    await vi.waitFor(() => expect(changed).toHaveBeenCalled());
  });

  it('leaves a newer database alone', async () => {
    vi.stubGlobal('indexedDB', createFakeIndexedDb(2).factory);
    const error = await open().list().catch((reason: unknown) => reason);
    expect(describeStorageError(error)).toContain('Recarrega');
  });
});

describe('results of a trip that is opened again', () => {
  async function expectSameResults(csvText: string, payloadKg: number | null): Promise<void> {
    const grade = (text: string, payload: number | null) =>
      processCsvToTrack(
        text,
        { vehicleOverrides: payload === null ? {} : { payloadKg: payload } },
        undefined,
      );
    const { id } = await storage.save({ ...TRIP, csvText, payloadKg });
    const loaded = await storage.load(id);
    expect(loaded.csvText).toBe(csvText);
    expect(grade(loaded.csvText, loaded.payloadKg)).toEqual(grade(csvText, payloadKg));
  }

  it('are the same for a synthetic trip with an edited payload', () =>
    expectSameResults(
      labsisCsv(1600, (i) => ({ accel_y_raw_g: i % 400 > 390 ? -0.9 : 0.01 })),
      320,
    ));

  // Recorded trips are not committed. Without them these tests are reported as skipped.
  it.for(['172131', '175207'])('are the same for recorded trip %s', async (id, context) => {
    const path = resolve(`tmp/csv/session_TRIP_20261117_${id}_telemetry.csv`);
    context.skip(!existsSync(path), 'recorded trip not available');
    await expectSameResults(readFileSync(path, 'utf-8'), null);
  });
});
