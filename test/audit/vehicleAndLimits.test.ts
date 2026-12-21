/**
 * Audit regression: vehicle precedence, catalog plausibility and Kamm limits.
 * Findings A-04, A-05, A-11, A-12, A-14 and A-26 in `docs/AUDIT.md`.
 *
 * Run:
 *   npx vitest run test/audit/vehicleAndLimits.test.ts
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { computeDynamicKammLimits, type KammVehicleInput } from '../../src/core/kamm.ts';
import { runTelemetryPipeline } from '../../src/core/pipeline.ts';
import type { TripMode } from '../../src/core/types.ts';
import { parseVehiclesCsv, type VehicleCatalogEntry } from '../../src/core/vehicleCatalog.ts';
import { createVehicleMatcher, decodeVehicleIndex } from '../../src/core/vehicleIndex.ts';
import { resolveVehicleSpecs } from '../../src/core/vehicleSpecs.ts';
import type {
  ProcessedTrackPayload,
  WorkerRequest,
  WorkerResponse,
} from '../../src/workers/protocol.ts';
import { labsisCsv } from './helpers.ts';

function limitsFor(entry: Partial<VehicleCatalogEntry>, mode: TripMode, surfaceGrip = 0.95) {
  const input: KammVehicleInput = {
    ...resolveVehicleSpecs(entry, null, { surfaceGrip }),
    segment: entry.segment,
    bodyStyle: entry.body_style,
    torqueNm: entry.torque_nm,
    accel0100S: entry.accel_0_100_s,
  };
  return computeDynamicKammLimits(input, mode);
}

const HATCHBACK: Partial<VehicleCatalogEntry> = {
  id: 9001,
  make: 'TEST',
  model: 'TEST Hatch',
  segment: 'Compact',
  weight_kg: 1440,
  power_hp: 260,
  drivetrain: 'RWD',
  tire_size: '225/45 R17',
};

describe('A-04 vehicle precedence: manual, then selected car, then CSV, then defaults', () => {
  const csv = labsisCsv(5); // CSV CAR, 1635 kg, 204 hp, 150 kg payload

  it('uses the CSV vehicle when nothing is selected', () => {
    const { vehicleSpecs } = runTelemetryPipeline(csv);
    expect(vehicleSpecs).toMatchObject({ name: 'CSV CAR', grossMassKg: 1785, powerHp: 204 });
  });

  it('uses the mass, power and name of the selected car, with the CSV payload', () => {
    const { vehicleSpecs } = runTelemetryPipeline(csv, { catalogEntry: HATCHBACK });
    expect(vehicleSpecs.curbMassKg).toBe(1440);
    expect(vehicleSpecs.payloadKg).toBe(150);
    expect(vehicleSpecs.grossMassKg).toBe(1590);
    expect(vehicleSpecs.powerHp).toBe(260);
    expect(vehicleSpecs.name).toContain('Hatch');
  });

  it('lets a manual value win over the selected car', () => {
    const { vehicleSpecs } = runTelemetryPipeline(csv, {
      catalogEntry: HATCHBACK,
      vehicleOverrides: { curbMassKg: 1500, payloadKg: 80 },
    });
    expect(vehicleSpecs.grossMassKg).toBe(1580);
  });

  /** The car of both recorded trips, written as LABSIS exports it. */
  const AUDI = 'AUDI A3 Sportback 40 TFSI e (2020-Present) // 1.4L 40 TFSI e S tronic (204 HP)';
  const findCatalogVehicle = createVehicleMatcher(
    decodeVehicleIndex(
      JSON.parse(readFileSync(resolve('public/data/vehicles.index.json'), 'utf-8')),
    ),
  );

  it('finds the CSV vehicle in the catalog by "model // spec_summary"', () => {
    const { vehicleSpecs, kammLimits } = runTelemetryPipeline(
      labsisCsv(5, () => ({ vehicle: AUDI })),
      { findCatalogVehicle },
    );
    expect(vehicleSpecs.matchedCatalogId).toBe(25374);
    expect(vehicleSpecs).toMatchObject({
      name: AUDI,
      bodyStyle: 'Hatchback',
      torqueNm: 350,
      sources: { curbMass: 'csv', power: 'csv', geometry: 'catalog', tireSize: 'default' },
    });
    // The limits LABSIS computed for this car and load (the CSV columns of the recorded trips)
    expect(kammLimits).toMatchObject({ accelLimit: 0.48, brakeLimit: 0.52, latLimit: 0.47 });
  });

  it('takes nothing from the CSV car but the payload once a car is selected', () => {
    const { vehicleSpecs } = runTelemetryPipeline(labsisCsv(5, () => ({ vehicle: AUDI })), {
      catalogEntry: { ...HATCHBACK, weight_kg: undefined, power_hp: undefined },
      findCatalogVehicle,
    });
    expect(vehicleSpecs.matchedCatalogId).toBeUndefined();
    expect(vehicleSpecs).toMatchObject({
      name: 'TEST Hatch',
      curbMassKg: 1400,
      powerHp: 150,
      payloadKg: 150,
      sources: { curbMass: 'default', power: 'default', payload: 'csv' },
    });
  });

  it('fills only what the CSV lacks from the matched entry', () => {
    const { vehicleSpecs } = runTelemetryPipeline(
      labsisCsv(5, () => ({ vehicle: AUDI, curb_weight_kg: '' })),
      { findCatalogVehicle },
    );
    expect(vehicleSpecs).toMatchObject({
      curbMassKg: 1635,
      powerHp: 204,
      sources: { curbMass: 'catalog', power: 'csv' },
    });
  });

  // Recorded trips are not committed. Without them these tests are reported as skipped.
  it.for([
    ['172131', 0.48, 0.52, 0.47],
    ['175207', 0.49, 0.53, 0.47],
  ] as const)('gives recorded trip %s the limits that LABSIS calculated', ([id, accel, brake, lat], context) => {
    const path = resolve(`tmp/csv/session_TRIP_20261117_${id}_telemetry.csv`);
    context.skip(!existsSync(path), 'recorded trip not available');
    const { vehicleSpecs, kammLimits, sessionVehicleMeta } = runTelemetryPipeline(
      readFileSync(path, 'utf-8'),
      { findCatalogVehicle },
    );
    expect(vehicleSpecs.matchedCatalogId).toBe(25374);
    expect([kammLimits.accelLimit, kammLimits.brakeLimit, kammLimits.latLimit]).toEqual([
      accel,
      brake,
      lat,
    ]);
    expect([accel, brake, lat]).toEqual([
      sessionVehicleMeta?.limitAccelG,
      sessionVehicleMeta?.limitBrakeG,
      sessionVehicleMeta?.limitLatG,
    ]);
  });
});

describe('A-05 impossible catalog values never reach the physics', () => {
  it('ignores a 1 kg curb mass', () => {
    expect(resolveVehicleSpecs({ ...HATCHBACK, weight_kg: 1 }).curbMassKg).toBeGreaterThan(300);
  });

  it('ignores a 17,331,661 kg curb mass', () => {
    expect(resolveVehicleSpecs({ ...HATCHBACK, weight_kg: 17331661 }).curbMassKg).toBeLessThan(10000);
  });

  it('ignores a 190,150 hp engine', () => {
    expect(resolveVehicleSpecs({ ...HATCHBACK, power_hp: 190150 }).powerHp).toBeLessThan(2500);
  });

  it('keeps genuine outliers such as a 450 kg, 5 hp quadricycle', () => {
    const specs = resolveVehicleSpecs({ ...HATCHBACK, weight_kg: 450, power_hp: 5 });
    expect(specs).toMatchObject({ curbMassKg: 450, powerHp: 5 });
  });
});

describe('A-11 limits change smoothly with surface grip', () => {
  it('control: limits never rise when grip falls', () => {
    for (let mu = 110; mu > 20; mu--) {
      const high = limitsFor(HATCHBACK, 'road', mu / 100);
      const low = limitsFor(HATCHBACK, 'road', (mu - 1) / 100);
      expect(low.accelLimit).toBeLessThanOrEqual(high.accelLimit);
      expect(low.brakeLimit).toBeLessThanOrEqual(high.brakeLimit);
      expect(low.latLimit).toBeLessThanOrEqual(high.latLimit);
    }
  });

  it('a 0.01 change in grip moves no limit by more than 0.03 g', () => {
    for (let mu = 110; mu > 20; mu--) {
      const high = limitsFor(HATCHBACK, 'road', mu / 100);
      const low = limitsFor(HATCHBACK, 'road', (mu - 1) / 100);
      expect(high.accelLimit - low.accelLimit, `accel at mu ${mu / 100}`).toBeLessThan(0.03);
      expect(high.brakeLimit - low.brakeLimit, `brake at mu ${mu / 100}`).toBeLessThan(0.03);
      expect(high.latLimit - low.latLimit, `lateral at mu ${mu / 100}`).toBeLessThan(0.03);
    }
  });
});

describe('A-12 competition limits depend on the vehicle', () => {
  const van = { ...HATCHBACK, segment: 'Large MPV', body_style: 'Van', tire_size: '185/65 R15' };
  const supercar = { ...HATCHBACK, segment: 'Exotic', body_style: 'Coupé', tire_size: '305/30 R20' };

  it('control: road mode separates a van from a supercar', () => {
    expect(limitsFor(supercar, 'road').latLimit).toBeGreaterThan(limitsFor(van, 'road').latLimit);
  });

  it('competition mode separates a van from a supercar', () => {
    expect(limitsFor(supercar, 'competition').latLimit).toBeGreaterThan(
      limitsFor(van, 'competition').latLimit,
    );
  });
});

describe('A-14 the browser index gives the same limits as the full catalog', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  /** Runs the real worker message loop: loads the shipped index, then processes with a vehicle id. */
  async function processInWorker(csvText: string, vehicleId: number): Promise<ProcessedTrackPayload> {
    const replies: WorkerResponse[] = [];
    let deliver: ((event: { data: WorkerRequest }) => void) | undefined;
    vi.stubGlobal('self', {
      postMessage: (reply: WorkerResponse) => replies.push(reply),
      addEventListener: (_type: string, listener: typeof deliver) => {
        deliver = listener;
      },
    });
    const indexJson = readFileSync(resolve('public/data/vehicles.index.json'), 'utf-8');
    vi.stubGlobal('fetch', async () => new Response(indexJson));
    vi.resetModules();
    await import('../../src/workers/telemetry.worker.ts');

    deliver!({ data: { type: 'LOAD_CATALOG', requestId: 'catalog' } });
    await vi.waitFor(() => expect(replies.some((r) => r.type === 'CATALOG_LOADED')).toBe(true));
    deliver!({ data: { type: 'PROCESS_PRIMARY_CSV', requestId: 'trip', csvText, vehicleId } });
    const processed = replies.find((r) => r.type === 'PROCESSED_TRACK');
    if (!processed) throw new Error(`No track returned: ${JSON.stringify(replies.at(-1))}`);
    return processed.payload;
  }

  const pick = (r: Pick<ProcessedTrackPayload, 'kammLimits' | 'vehicleSpecs'>) => ({
    accel: r.kammLimits.accelLimit,
    brake: r.kammLimits.brakeLimit,
    lateral: r.kammLimits.latLimit,
    wheelbase: r.vehicleSpecs.wheelbaseL,
    cgHeight: r.vehicleSpecs.cgHeight,
  });
  // No vehicle columns filled in, so only the selected car decides the limits
  const csv = labsisCsv(5, () => ({ vehicle: '', power_hp: '', curb_weight_kg: '' }));

  it('control: the worker applies the selected vehicle', async () => {
    const { vehicleSpecs } = await processInWorker(csv, 1);
    expect(vehicleSpecs.id).toBe(1);
    expect(vehicleSpecs.curbMassKg).toBe(1440);
  });

  it('catalog vehicle 1 has equal limits and geometry in both formats', async () => {
    const full = parseVehiclesCsv(readFileSync(resolve('data/vehicles.csv'), 'utf-8')).get(1)!;
    const fromBrowser = await processInWorker(csv, 1);
    expect(pick(fromBrowser)).toEqual(pick(runTelemetryPipeline(csv, { catalogEntry: full })));
  });
});

describe('A-26 display names', () => {
  it('does not repeat a brand that the model already contains', () => {
    expect(resolveVehicleSpecs({ make: 'AC', model: 'AC Ace' }).name).toBe('AC Ace');
  });
});
