/**
 * Audit regression: distances, cold GPS start, schema 6 export and agreement with LABSIS.
 * Findings A-13, A-16 and A-27 in `docs/AUDIT.md`.
 *
 * Run:
 *   npx vitest run test/audit/trajectoryAndExport.test.ts
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { computeLoadTransfer } from '../../src/core/loadTransfer.ts';
import {
  exportSchema6Csv,
  extractSchema6FramesFromSoA,
  SCHEMA6_COLUMNS,
} from '../../src/core/schema6Export.ts';
import { resolveVehicleSpecs } from '../../src/core/vehicleSpecs.ts';
import { processCsvToTrack } from '../../src/workers/telemetry.worker.ts';
import { BASE_MS, G, knownDefect, labsisCsv, type LabsisRow } from './helpers.ts';

const METERS_PER_DEG_LAT = 111_057; // WGS84 meridian at 41°N

function distances(count: number, rowAt: (i: number) => LabsisRow) {
  const { track, summary } = processCsvToTrack(labsisCsv(count, rowAt), undefined, undefined)!;
  return { trackM: track.distM[track.length - 1]!, summaryM: summary.totalDistanceKm * 1000, track };
}

describe('A-16 one definition of distance', () => {
  it('control: summary and track agree on an uninterrupted drive', () => {
    const { trackM, summaryM } = distances(100, (i) => ({ lat: 41.17 + (i * 2) / METERS_PER_DEG_LAT, speed_kmh: 36 }));
    expect(trackM).toBeCloseTo(198, 0);
    expect(Math.abs(trackM - summaryM)).toBeLessThan(2);
  });

  knownDefect('summary and track agree across a 10 s recording gap', () => {
    const { trackM, summaryM } = distances(2, (i) => ({ lat: 41.17 + i * 0.001, timestamp_ms: BASE_MS + i * 10_000 }));
    expect(Math.abs(trackM - summaryM)).toBeLessThan(2);
  });

  knownDefect('summary and track both reject an impossible GPS jump', () => {
    // One fix 4.2 km away, then back on the route
    const { trackM, summaryM } = distances(20, (i) => ({
      lat: 41.17 + (i * 2) / METERS_PER_DEG_LAT + (i === 10 ? 0.038 : 0),
      speed_kmh: 36,
    }));
    expect(Math.abs(trackM - summaryM)).toBeLessThan(10);
  });

  knownDefect('keeps the distance driven before the first GPS fix', () => {
    // 20 s at 36 km/h without a fix (200 m), then a fix heading north
    const { track } = distances(200, (i) => ({
      lat: i < 100 ? '' : 41.17 + ((i - 100) * 2) / METERS_PER_DEG_LAT,
      lon: i < 100 ? '' : -8.55,
      speed_kmh: 36,
    }));
    expect(track.distM[100]!).toBeGreaterThan(180);
    expect(track.distM[100]!).toBeLessThan(220);
  });
});

describe('A-13 the schema 6 export agrees with the physics core', () => {
  const specs = resolveVehicleSpecs(null, null, null);
  const speedMs = 15;
  const ax = 0.2 * G;
  const ay = 0.4 * G;
  const core = computeLoadTransfer(ax, ay, speedMs, (15 * Math.PI) / 180, specs);
  const limits = { accelLimit: 0.45, brakeLimit: 0.55, latLimit: 0.5, gripLimitG: 0.95 };

  // Same fields that extractSchema6FramesFromSoA provides: no explicit wheel forces or moment
  const csv = exportSchema6Csv(
    [
      {
        t: 0, x: 0, y: 0, yaw: 0, speedMs, ax, ay,
        steerRad: core.steerRad, rollRad: core.rollRad, pitchRad: core.pitchRad,
        fzFL: core.fzFL, fzFR: core.fzFR, fzRL: core.fzRL, fzRR: core.fzRR,
      },
    ],
    specs,
    limits,
  );
  const values = csv.trim().split('\n')[2]!.split(',').map(Number);
  const column = (name: (typeof SCHEMA6_COLUMNS)[number]): number => values[SCHEMA6_COLUMNS.indexOf(name)]!;

  knownDefect('exports the same yaw moment as computeLoadTransfer', () => {
    expect(column('yaw_moment')).toBeCloseTo(core.yawMoment, 1);
  });

  knownDefect('writes front forces in the wheel frame, so they add up to m·a', () => {
    // view3d.py turns each front force by the steering angle before adding them
    const sin = Math.sin(core.steerRad);
    const cos = Math.cos(core.steerRad);
    const frontX = column('wheel.FL.Fx') + column('wheel.FR.Fx');
    const frontY = column('wheel.FL.Fy') + column('wheel.FR.Fy');
    const bodyX = frontX * cos - frontY * sin + column('wheel.RL.Fx') + column('wheel.RR.Fx');
    const bodyY = frontX * sin + frontY * cos + column('wheel.RL.Fy') + column('wheel.RR.Fy');
    expect(bodyX).toBeCloseTo(specs.grossMassKg * ax, 1);
    expect(bodyY).toBeCloseTo(specs.grossMassKg * ay, 1);
  });
});

describe('A-27 weight is conserved after packing and export', () => {
  it('exported wheel loads add up to m·g within 0.01 N', () => {
    for (const curb of [450, 1337, 1635, 2411, 6078]) {
      const payload = processCsvToTrack(
        labsisCsv(20, (i) => ({
          curb_weight_kg: curb,
          accel_lat_comp_g: (i - 10) * 0.05,
          accel_lon_comp_g: (10 - i) * 0.04,
        })),
        undefined,
        undefined,
      )!;
      const exported = exportSchema6Csv(
        extractSchema6FramesFromSoA(payload.track),
        payload.vehicleSpecs,
        payload.kammLimits,
      );
      const weightN = payload.vehicleSpecs.grossMassKg * G;
      const rows = exported.trim().split('\n').slice(2);
      expect(rows).toHaveLength(20);
      for (const row of rows) {
        const v = row.split(',').map(Number);
        const sum = (['FL', 'FR', 'RL', 'RR'] as const).reduce(
          (acc, w) => acc + v[SCHEMA6_COLUMNS.indexOf(`wheel.${w}.Fz`)]!,
          0,
        );
        expect(Math.abs(sum - weightN)).toBeLessThan(0.01);
      }
    }
  });
});

describe('reconstruction agrees with the columns LABSIS recorded (local trips only)', () => {
  const quantile = (values: number[], q: number): number =>
    [...values].sort((a, b) => a - b)[Math.floor(values.length * q)] ?? Number.NaN;

  for (const id of ['172131', '175207']) {
    const path = resolve('tmp/csv', `session_TRIP_20261117_${id}_telemetry.csv`);

    it.skipIf(!existsSync(path))(`trip ${id}: heading, distance and Kamm index`, () => {
      const csv = readFileSync(path, 'utf-8');
      const [header = '', ...lines] = csv.trim().split(/\r?\n/);
      const names = header.split(',');
      const rows = lines.map((l) => l.split(','));
      const read = (row: string[] | undefined, name: string): number => {
        const raw = row?.[names.indexOf(name)] ?? '';
        return raw === '' ? Number.NaN : Number(raw);
      };
      const { track } = processCsvToTrack(csv, undefined, undefined)!;

      // Match by time, because repairing duplicate timestamps (A-02) removes a few rows
      const startMs = read(rows[0], 'timestamp_ms');
      const indexByMs = new Map(Array.from(track.t, (t, i) => [Math.round(t * 1000), i]));
      const headingErrors: number[] = [];
      const kammErrors: number[] = [];
      rows.forEach((row) => {
        const i = indexByMs.get(read(row, 'timestamp_ms') - startMs);
        if (i === undefined) return;
        kammErrors.push(Math.abs(track.kammIndex[i]! - read(row, 'kamm_index')));
        const heading = read(row, 'heading_deg');
        if (!Number.isFinite(heading) || read(row, 'speed_kmh') < 15) return;
        const delta = 90 - (track.yaw[i]! * 180) / Math.PI - heading;
        headingErrors.push(Math.abs(((((delta + 540) % 360) + 360) % 360) - 180));
      });
      const labsisKm = read(rows.at(-1), 'distance_cum_km');

      expect(kammErrors.length).toBeGreaterThan(rows.length * 0.99);
      expect(quantile(headingErrors, 0.5)).toBeLessThan(2);
      expect(quantile(kammErrors, 0.95)).toBeLessThan(0.02);
      expect(Math.abs(track.distM[track.length - 1]! / 1000 / labsisKm - 1)).toBeLessThan(0.02);
    });
  }
});
