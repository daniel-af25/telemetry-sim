/**
 * The shared browser index: equality with the full catalog, format version, car lookup, impossible
 * values, display names, and the worker waiting for the catalog.
 *
 * Run:
 *   npx vitest run test/vehicleIndex.test.ts
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { computeDynamicKammLimits } from '../src/core/kamm.ts';
import { runTelemetryPipeline } from '../src/core/pipeline.ts';
import type { TripMode } from '../src/core/types.ts';
import { parseVehiclesCsv, type VehicleCatalogEntry } from '../src/core/vehicleCatalog.ts';
import {
  buildVehicleIndexFile,
  createVehicleMatcher,
  decodeVehicleIndex,
  VEHICLE_INDEX_VERSION,
  vehicleSummaryToEntry,
  type VehicleIndexFile,
} from '../src/core/vehicleIndex.ts';
import { formatVehicleName, resolveVehicleSpecs } from '../src/core/vehicleSpecs.ts';
import type { WorkerRequest, WorkerResponse } from '../src/workers/protocol.ts';
import { labsisCsv } from './audit/helpers.ts';

const readIndex = (): VehicleIndexFile =>
  JSON.parse(readFileSync(resolve('public/data/vehicles.index.json'), 'utf-8')) as VehicleIndexFile;

const car = (over: Partial<VehicleCatalogEntry> & { id: number }): VehicleCatalogEntry => ({
  make: 'TEST',
  model: 'TEST Model',
  spec_summary: '1.0L (100 HP)',
  weight_kg: 1200,
  power_hp: 100,
  ...over,
});

describe('index and full catalog', () => {
  it('give the same limits and geometry for every car', () => {
    const full = parseVehiclesCsv(readFileSync(resolve('data/vehicles.csv'), 'utf-8'));
    const compact = decodeVehicleIndex(readIndex());
    expect(compact).toHaveLength(full.size);

    const physics = (entry: Partial<VehicleCatalogEntry>, mode: TripMode, surfaceGrip: number) => {
      const specs = resolveVehicleSpecs(entry, null, { surfaceGrip });
      const { accelLimit, brakeLimit, latLimit } = computeDynamicKammLimits(specs, mode);
      return [
        accelLimit,
        brakeLimit,
        latLimit,
        specs.curbMassKg,
        specs.powerHp,
        specs.wheelbaseL,
        specs.trackF,
        specs.trackR,
        specs.cgHeight,
        specs.frontWeightRatio,
        specs.frontRollShare,
        specs.maxSteerRad,
        specs.tireRadiusM,
      ].join();
    };

    const different: number[] = [];
    for (const summary of compact) {
      const entry = full.get(summary.id)!;
      const indexed = vehicleSummaryToEntry(summary);
      const same =
        physics(indexed, 'road', 0.95) === physics(entry, 'road', 0.95) &&
        physics(indexed, 'competition', 0.95) === physics(entry, 'competition', 0.95) &&
        physics(indexed, 'road', 0.55) === physics(entry, 'road', 0.55);
      if (!same) different.push(summary.id);
    }
    expect(different).toEqual([]);
  }, 30_000);

  it('refuses a format it was not written for', () => {
    const old = { ...readIndex(), version: VEHICLE_INDEX_VERSION - 1 };
    expect(() => decodeVehicleIndex(old)).toThrow(/formato 1 .*formato 2/);
  });
});

describe('looking up the car of a CSV', () => {
  const matcherFor = (...cars: VehicleCatalogEntry[]) =>
    createVehicleMatcher(decodeVehicleIndex(buildVehicleIndexFile(cars)));
  const TEXT = 'TEST Model // 1.0L (100 HP)';

  it('matches the exact "model // spec_summary" text only', () => {
    const match = matcherFor(car({ id: 1 }));
    expect(match({ vehicle: TEXT }).entry?.id).toBe(1);
    expect(match({ vehicle: `${TEXT} ` })).toEqual({ status: 'not_found' });
    expect(match({ vehicle: 'CSV CAR' })).toEqual({ status: 'not_found' });
    expect(match({})).toEqual({ status: 'not_found' });
  });

  it('takes a catalog_id on its own, but not one that contradicts the text', () => {
    const cars = [car({ id: 1 }), car({ id: 2, model: 'TEST Other', drivetrain: 'RWD' })];
    const identified = (catalogId: number, vehicle?: string) => {
      const [header, ...rows] = labsisCsv(5, () => ({ vehicle: vehicle ?? '' })).split('\n');
      const csv = [`${header},catalog_id`, ...rows.map((r) => `${r},${catalogId}`)].join('\n');
      const { vehicleSpecs } = runTelemetryPipeline(csv, {
        findCatalogVehicle: matcherFor(...cars),
      });
      return [vehicleSpecs.matchedCatalogId, vehicleSpecs.sources?.csvCar, vehicleSpecs.drivetrain];
    };

    expect(identified(1, TEXT)).toEqual([1, 'matched', undefined]);
    expect(identified(2)).toEqual([2, 'matched', 'RWD']);
    // Another car's id, an unknown id on a known car, a known id on an unknown car
    expect(identified(2, TEXT)).toEqual([undefined, 'conflict', undefined]);
    expect(identified(99, TEXT)).toEqual([undefined, 'conflict', undefined]);
    expect(identified(2, 'CSV CAR')).toEqual([undefined, 'conflict', undefined]);
    expect(identified(99, 'CSV CAR')).toEqual([undefined, 'not_found', undefined]);
  });

  it('uses a text shared by several cars only when their physics values are identical', () => {
    expect(matcherFor(car({ id: 1 }), car({ id: 2 }))({ vehicle: TEXT }).entry?.id).toBe(1);
    const differing = matcherFor(car({ id: 1 }), car({ id: 2, torque_nm: 200 }));
    expect(differing({ vehicle: TEXT })).toEqual({ status: 'not_found' });
    // The id says which of them it is
    expect(differing({ catalogId: 2, vehicle: TEXT }).entry?.id).toBe(2);
  });

  it('fails the build when two different texts share a hash', () => {
    // "costarring" and "liquid" are a known FNV-1a collision, and stay one with any common suffix
    const cars = [car({ id: 1, model: 'costarring' }), car({ id: 2, model: 'liquid' })];
    expect(() => buildVehicleIndexFile(cars)).toThrow(/hash collision/);
  });

  it('reads the catalog_id column of a CSV', () => {
    const [header, ...rows] = labsisCsv(5, () => ({ vehicle: TEXT })).split('\n');
    const csv = [`${header},catalog_id`, ...rows.map((r) => `${r},7`)].join('\n');
    const result = runTelemetryPipeline(csv, {
      findCatalogVehicle: matcherFor(car({ id: 7, drivetrain: 'RWD' })),
    });
    expect(result.vehicleSpecs.matchedCatalogId).toBe(7);
    expect(result.vehicleSpecs.drivetrain).toBe('RWD');
    expect(result.extraChannels).not.toContain('catalog_id');
  });
});

describe('impossible values', () => {
  it('reports them and says where the replacement came from', () => {
    const specs = resolveVehicleSpecs(null, null, null, {
      curbMassKg: 1,
      powerHp: 190150,
      match: car({ id: 1, weight_kg: 1300, power_hp: 9000 }),
    });
    expect(specs).toMatchObject({
      curbMassKg: 1300,
      powerHp: 150,
      sources: { curbMass: 'catalog', power: 'default' },
    });
    expect(specs.rejectedValues).toEqual([
      { field: 'curbMass', value: 1, from: 'csv' },
      { field: 'power', value: 190150, from: 'csv' },
      { field: 'power', value: 9000, from: 'catalog' },
    ]);
  });

  it('keeps the limits themselves: 300 kg, 7000 kg and 2500 hp', () => {
    expect(resolveVehicleSpecs({ weight_kg: 300, power_hp: 2500 })).toMatchObject({
      curbMassKg: 300,
      powerHp: 2500,
    });
    expect(resolveVehicleSpecs({ weight_kg: 7000 }).curbMassKg).toBe(7000);
    expect(resolveVehicleSpecs({ weight_kg: 299 }).curbMassKg).toBe(1400);
    expect(resolveVehicleSpecs({ weight_kg: 7001 }).curbMassKg).toBe(1400);
  });
});

describe('display names', () => {
  it.each([
    ['AC', 'AC Ace', 'AC Ace'],
    ['AC', 'Acura MDX', 'AC Acura MDX'],
    ['ACURA', '2013 Acura MDX', '2013 Acura MDX'],
    ['MERCEDES BENZ', '2019 Mercedes-Benz GLE', '2019 Mercedes-Benz GLE'],
    ['Volkswagen', 'Golf', 'Volkswagen Golf'],
    ['BMW', '', 'BMW'],
  ])('%s + %s', (make, model, name) => {
    expect(formatVehicleName(make, model)).toBe(name);
  });
});

describe('the worker and the catalog that is still loading', () => {
  const AUDI = 'AUDI A3 Sportback 40 TFSI e (2020-Present) // 1.4L 40 TFSI e S tronic (204 HP)';

  const trip = labsisCsv(5, () => ({ vehicle: AUDI }));

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  /** Starts the worker and asks for the catalog, whose download stays pending until told. */
  async function startWorker(download: (body: string) => Response) {
    const replies: WorkerResponse[] = [];
    let deliver!: (event: { data: WorkerRequest }) => void;
    vi.stubGlobal('self', {
      postMessage: (reply: WorkerResponse) => replies.push(reply),
      addEventListener: (_type: string, listener: typeof deliver) => {
        deliver = listener;
      },
    });
    let finishDownload!: () => void;
    let requestedUrl = '';
    const body = readFileSync(resolve('public/data/vehicles.index.json'), 'utf-8');
    vi.stubGlobal(
      'fetch',
      (url: string) => {
        requestedUrl = url;
        return new Promise<Response>((done) => (finishDownload = () => done(download(body))));
      },
    );
    vi.resetModules();
    await import('../src/workers/telemetry.worker.ts');

    const send = (data: WorkerRequest) => deliver({ data });
    send({ type: 'LOAD_CATALOG', requestId: 'catalog' });
    return {
      replies,
      finishDownload: () => finishDownload(),
      sendTrip: (requestId: string, csvText = trip) =>
        send({ type: 'PROCESS_PRIMARY_CSV', requestId, csvText }),
      search: (requestId: string, query: string) =>
        send({ type: 'SEARCH_VEHICLES', requestId, query, limit: 5 }),
      requestedUrl: () => requestedUrl,
      tracks: () => replies.filter((r) => r.type === 'PROCESSED_TRACK'),
    };
  }

  async function sendTripBeforeCatalog(download: (body: string) => Response) {
    const worker = await startWorker(download);
    worker.sendTrip('trip');
    expect(worker.tracks()).toEqual([]);
    worker.finishDownload();
    await vi.waitFor(() => expect(worker.tracks()).toHaveLength(1));
    const error = worker.replies.find((r) => r.type === 'ERROR');
    return { specs: worker.tracks()[0]!.payload.vehicleSpecs, error };
  }

  it('waits for it, so the trip still gets its car', async () => {
    const { specs, error } = await sendTripBeforeCatalog((body) => new Response(body));
    expect(specs.matchedCatalogId).toBe(25374);
    expect(error).toBeUndefined();
  });

  it('goes on without a match when loading fails', async () => {
    const { specs, error } = await sendTripBeforeCatalog(
      () => new Response('', { status: 404 }),
    );
    expect(specs.matchedCatalogId).toBeUndefined();
    expect(error).toMatchObject({ requestId: 'catalog' });
  });

  it('stops waiting after 8 s, and says the car was not looked up', async () => {
    const worker = await startWorker((body) => new Response(body));
    vi.useFakeTimers();
    worker.sendTrip('trip');
    expect(worker.replies).toMatchObject([
      { type: 'PROGRESS', requestId: 'trip', message: expect.stringContaining('catálogo') },
    ]);
    await vi.advanceTimersByTimeAsync(7_900);
    expect(worker.tracks()).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);
    expect(worker.tracks()).toHaveLength(1);
    expect(worker.tracks()[0]!.payload.vehicleSpecs).toMatchObject({
      sources: { csvCar: 'not_searched' },
    });

    // The same trip does not wait a second time
    worker.sendTrip('what-if');
    await vi.advanceTimersByTimeAsync(0);
    expect(worker.tracks()).toHaveLength(2);

    // The catalog arriving later processes nothing by itself; the next request gets the match
    vi.useRealTimers();
    worker.finishDownload();
    await vi.waitFor(() =>
      expect(worker.replies.some((r) => r.type === 'CATALOG_LOADED')).toBe(true),
    );
    expect(worker.tracks()).toHaveLength(2);
    worker.sendTrip('next');
    expect(worker.tracks()[2]!.payload.vehicleSpecs.matchedCatalogId).toBe(25374);
  });

  it('counts the 8 s per trip, and never shows a replaced upload', async () => {
    const worker = await startWorker((body) => new Response(body));
    vi.useFakeTimers();
    worker.sendTrip('first');
    await vi.advanceTimersByTimeAsync(5_000);
    worker.sendTrip('changed'); // a What-If change while waiting
    await vi.advanceTimersByTimeAsync(3_100);
    expect(worker.tracks().map((r) => r.requestId)).toEqual(['changed']);

    worker.sendTrip('replaced', labsisCsv(6));
    worker.sendTrip('second', labsisCsv(7));
    await vi.advanceTimersByTimeAsync(8_100);
    expect(worker.tracks().map((r) => r.requestId)).toEqual(['changed', 'second']);
  });

  it('answers a search made while the catalog loads once it is there', async () => {
    const worker = await startWorker((body) => new Response(body));
    worker.search('search', 'audi a3');
    expect(worker.replies).toEqual([]);
    worker.finishDownload();
    await vi.waitFor(() =>
      expect(worker.replies.find((r) => r.type === 'SEARCH_RESULTS')).toMatchObject({
        requestId: 'search',
        results: expect.arrayContaining([expect.objectContaining({ make: 'AUDI' })]),
      }),
    );
    expect(worker.replies.some((r) => r.type === 'ERROR')).toBe(false);
  });

  it('answers a search in Portuguese when the catalog cannot be loaded', async () => {
    const worker = await startWorker(() => new Response('', { status: 404 }));
    worker.search('search', 'audi');
    worker.finishDownload();
    await vi.waitFor(() =>
      expect(worker.replies).toContainEqual(
        expect.objectContaining({
          type: 'ERROR',
          requestId: 'search',
          message: expect.stringContaining('Catálogo de veículos indisponível'),
        }),
      ),
    );
  });

  it('is loaded from the folder the app is published in', async () => {
    vi.stubEnv('BASE_URL', '/telemetry-sim/');
    const worker = await startWorker((body) => new Response(body));
    expect(worker.requestedUrl()).toBe('/telemetry-sim/data/vehicles.index.json');
  });

  it('reports an index in another format and goes on without it', async () => {
    const { specs, error } = await sendTripBeforeCatalog(
      (body) => new Response(body.replace('"version":2', '"version":1')),
    );
    expect(specs.matchedCatalogId).toBeUndefined();
    expect(error).toMatchObject({ message: expect.stringContaining('formato 1') });
  });
});
