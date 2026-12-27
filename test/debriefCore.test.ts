/**
 * Tests:
 *   npx vitest run test/debriefCore.test.ts
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildDebriefCore } from '../scripts/buildDebriefCore.ts';
import { computeDynamicKammLimits } from '../src/core/kamm.ts';
import { runTelemetryPipeline } from '../src/core/pipeline.ts';
import { parseVehiclesCsv } from '../src/core/vehicleCatalog.ts';
import { resolveVehicleSpecs } from '../src/core/vehicleSpecs.ts';
import { carLimits, scoreTrip } from '../src/debrief/debriefCore.ts';

const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const BRISK = read('public/demo/made-up-trip-algarve-brisk.csv');
const cars = parseVehiclesCsv(read('data/vehicles.csv'));

/** Sets columns of the rows that `rows` chooses. */
function change(csv: string, values: Record<string, string>, rows = (_: number) => true): string {
  const lines = csv.split('\n');
  const header = lines.findIndex((line) => line.startsWith('sample_index'));
  const names = lines[header]!.trim().split(',');
  return lines
    .map((line, i) => {
      if (i <= header || line === '' || !rows(i - header - 1)) return line;
      const cells = line.match(/("([^"]|"")*"|[^,]*)(,|$)/g)!.slice(0, names.length);
      return names
        .map((name, k) => values[name] ?? cells[k]!.replace(/,$/, ''))
        .join(',');
    })
    .join('\n');
}
const SENSORS = [
  'accel_x_raw_g', 'accel_y_raw_g', 'accel_z_raw_g', 'accel_lat_comp_g', 'accel_lon_comp_g',
  'gyro_x_dps', 'gyro_y_dps', 'gyro_z_dps',
];

describe('scoreTrip', () => {
  it('gives the score, incidents and limits of the app', () => {
    const app = runTelemetryPipeline(BRISK);
    const trip = scoreTrip(BRISK);
    expect(trip.score).toBe(app.summary.finalScore);
    expect(trip.grade).toBe(app.summary.grade);
    expect(trip.scoringVersion).toBe(app.summary.scoringVersion);
    expect(trip.pillars).toEqual(app.pillars);
    expect(trip.incidents.map((i) => [i.category, i.elapsedSec, i.points])).toEqual(
      app.incidents.map((i) => [i.category, i.elapsedSec, i.points]),
    );
    expect(trip.incidents.length).toBeGreaterThan(5);
    expect(trip.limits.latLimit).toBe(app.kammLimits.latLimit);
    expect(trip.distanceKm).toBe(app.summary.totalDistanceKm);
    expect(trip.margin!.score.low).toBeLessThan(trip.score!);
    expect(trip.margin!.text.join(' ')).toContain('provisional');
    const { peakLatG, peakAccelG, peakBrakeG, peakSpeedKmh } = app.summary;
    expect(trip.peaks).toEqual({
      latG: peakLatG, accelG: peakAccelG, brakeG: peakBrakeG, speedKmh: peakSpeedKmh,
    });
    expect(trip.noScoreReason).toBe('');
  });

  it.each([
    ['at zero', '0', '0 g'],
    ['missing', '', 'missing'],
    ['stuck', '0.98', 'stuck'],
  ])('gives no score to a trip whose sensor is %s, and says why', (_, value, reason) => {
    const trip = scoreTrip(change(BRISK, Object.fromEntries(SENSORS.map((name) => [name, value]))));
    expect(trip.score).toBeNull();
    expect(trip.margin).toBeNull();
    expect(trip.noScoreReason).toContain(reason);
    expect(trip.quality.level).toBe('insufficient');
  });

  it('reads an empty speed as unknown and not as a stop', () => {
    const tunnel = (row: number) => row >= 1000 && row < 1100;
    const known = scoreTrip(BRISK);
    const blind = scoreTrip(
      change(BRISK, { speed_kmh: '', speed_ms: '', lat: '', lon: '' }, tunnel),
    );
    expect(blind.movingSec).toBeGreaterThan(known.movingSec - 2);
    expect(blind.measuredMovingSec).toBeLessThan(known.measuredMovingSec - 15);
  });

  it('places an incident without a GPS fix on the reconstructed path, if there is one', () => {
    const [first] = scoreTrip(BRISK).incidents;
    const row = Math.round(first!.elapsedSec * 5);
    const near = (i: number) => Math.abs(i - row) < 10;
    const find = (trip: ReturnType<typeof scoreTrip>) =>
      trip.incidents.find((i) => Math.abs(i.elapsedSec - first!.elapsedSec) < 1)!;
    const placed = find(scoreTrip(change(BRISK, { lat: '', lon: '' }, near)));
    expect(placed.lat).toBeCloseTo(first!.lat!, 3);
    expect(placed.lon).toBeCloseTo(first!.lon!, 3);
    const blind = scoreTrip(change(BRISK, { lat: '', lon: '' }));
    expect(blind.incidents.every((incident) => incident.lat === null)).toBe(true);
  });

  it('uses the car of the database row', () => {
    const car = cars.get(25374)!;
    const row = { ...car, tire_size: null };
    const { limits, quality } = scoreTrip(BRISK, row);
    expect(limits).not.toEqual(scoreTrip(BRISK).limits);
    expect(quality.reasons.join()).toContain('tyres');
  });
});

describe('carLimits', () => {
  it('gives the limits of the app, also for cars with empty or impossible values', () => {
    const picked = [...cars.values()].filter((car, i) => i % 400 === 0 || car.weight_kg! > 11_000);
    expect(picked.length).toBeGreaterThan(60);
    for (const car of picked) {
      const row = Object.fromEntries(Object.entries(car).map(([key, value]) => [key, value ?? null]));
      const app = computeDynamicKammLimits(
        resolveVehicleSpecs(null, { payloadKg: 150 }, null, {
          curbMassKg: car.weight_kg,
          powerHp: car.power_hp,
          match: car,
        }),
        'road',
      );
      expect(
        carLimits({ curbMassKg: car.weight_kg, powerHp: car.power_hp, payloadKg: 150, catalogRow: row }),
        car.model,
      ).toEqual({
        latLimit: app.latLimit,
        accelLimit: app.accelLimit,
        brakeLimit: app.brakeLimit,
      });
    }
  });
});

describe('the packed file', () => {
  let directory = '';
  let file = '';
  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), 'debrief-core-'));
    file = await buildDebriefCore(directory, 'test');
  }, 60_000);
  afterAll(() => rmSync(directory, { recursive: true, force: true }));

  it('works alone in Node and gives the same result', () => {
    const packed = createRequire(import.meta.url)(file) as { scoreTrip: typeof scoreTrip };
    expect(packed.scoreTrip(BRISK)).toEqual(scoreTrip(BRISK));
  });

  it('needs no other file and says where it comes from', () => {
    const code = readFileSync(file, 'utf8');
    expect(code).not.toMatch(/\brequire\(|\bimport\(/);
    expect(code).toMatch(/^\/\* Made by "npm run build:debrief".*commit test\./);
    expect(code).toContain('Scoring v2.3');
  });
});
