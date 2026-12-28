/**
 * Issue #75: the report on how far a trip can be trusted (`src/core/dataQuality.ts`).
 *
 * Run:
 *   npx vitest run test/dataQuality.test.ts
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MAX_DOUBTFUL_STRETCH_SEC,
  stretchSec,
  type DataQualityReport,
} from '../src/core/dataQuality.ts';
import { extractRoute } from '../src/core/ghostSync.ts';
import type { VehicleCatalogEntry } from '../src/core/vehicleCatalog.ts';
import { processCsvToTrack, processGhostCsv } from '../src/workers/telemetry.worker.ts';
import { BASE_MS, labsisCsv, type LabsisRow } from './audit/helpers.ts';

/** 6 min 40 s at 5 Hz. */
const ROWS = 2000;
/** Knows its tyres, so no value of it is a default. */
const CAR: Partial<VehicleCatalogEntry> = {
  id: 1,
  weight_kg: 1400,
  power_hp: 150,
  tire_size: '205/55 R16',
};
const NO_FIX: LabsisRow = { lat: '', lon: '', speed_kmh: 0 };
const NO_IMU: LabsisRow = {
  accel_x_raw_g: '',
  accel_y_raw_g: '',
  accel_z_raw_g: '',
  gyro_z_dps: '',
};

/** Drives north at 50 km/h, so that every position can be reached from the one before. */
const drive = (i: number): LabsisRow => ({ lat: (41 + (i * 2.778) / 111_000).toFixed(7) });

/** `null` keeps the car of the CSV. */
function process(csv: string, car: Partial<VehicleCatalogEntry> | null = CAR) {
  return processCsvToTrack(csv, undefined, car ?? undefined);
}

function assess(rowAt: (i: number) => LabsisRow = () => ({}), rows = ROWS): DataQualityReport {
  return process(labsisCsv(rows, (i) => ({ ...drive(i), ...rowAt(i) }))).dataQuality;
}

const within = (i: number, from: number, to: number): boolean => i >= from && i < to;

describe('a clean trip', () => {
  it('is good, with every row measured', () => {
    const report = assess();
    expect(report).toMatchObject({
      level: 'good',
      reasons: [],
      rows: { read: ROWS, used: ROWS, rejectedTotal: 0, repairedTimes: 0 },
      gps: { coverage: 1, droppedRows: 0, firstFixSec: 0, outages: { count: 0, longest: null } },
      speed: { estimatedRows: 0 },
      gaps: { count: 0, totalSec: 0 },
      imu: { rows: { missing: 0, dead: 0, frozen: 0, invalid: 0 }, faults: { count: 0 } },
      needs: { samples: ROWS, minSamples: 1500, minMovingSec: 120 },
      calibration: { method: 'csv_compensated', warning: null },
      vehicle: { defaults: [] },
      stretches: [],
    });
    expect(report.needs.measuredMovingSec).toBeCloseTo(ROWS * 0.2, 6);
  });
});

describe('problems and their duration', () => {
  it('measures tunnels, and finds the longest', () => {
    // 10 s and 40 s
    const report = assess((i) => (within(i, 300, 350) || within(i, 1000, 1200) ? NO_FIX : {}));
    expect(report.gps.coverage).toBeCloseTo(1 - 250 / ROWS, 9);
    expect(report.gps.outages.count).toBe(2);
    expect(report.gps.outages.totalSec).toBeCloseTo(50, 6);
    expect(report.gps.outages.longest).toMatchObject({ startRow: 1000, endRow: 1199 });
    expect(stretchSec(report.gps.outages.longest!)).toBeCloseTo(40, 6);
    expect(report.speed.estimatedRows).toBe(250);
    // The estimated speed has the same cause, so it is no reason of its own
    expect(report).toMatchObject({
      level: 'reservations',
      reasons: ['low_gps_coverage', 'long_gps_outage'],
    });
  });

  it('tolerates a short tunnel', () => {
    const report = assess((i) => (within(i, 300, 350) ? NO_FIX : {}));
    expect(report.level).toBe('good');
    expect(report.stretches).toHaveLength(1);
  });

  it('measures recording gaps from the last row before to the first row after', () => {
    // 5 s missing after row 499 and 60 s after row 999
    const report = assess((i) => ({
      timestamp_ms: BASE_MS + i * 200 + (i >= 500 ? 5000 : 0) + (i >= 1000 ? 60_000 : 0),
    }));
    expect(report.gaps.count).toBe(2);
    expect(report.gaps.totalSec).toBeCloseTo(65.4, 6);
    expect(report.gaps.longest).toMatchObject({ startRow: 1000, endRow: 1000 });
    expect(report.gps.outages.count).toBe(0);
    expect(report).toMatchObject({ level: 'reservations', reasons: ['recording_gaps'] });
  });

  it('does not count a recording gap as time without GPS, but keeps a report pause in it', () => {
    const at = (gapMs: number) =>
      assess((i) => ({
        ...(within(i, 500, 600) ? NO_FIX : {}),
        timestamp_ms: BASE_MS + i * 200 + (i >= 550 ? gapMs : 0),
      })).gps.outages;
    expect(at(60_000)).toMatchObject({ count: 2 });
    expect(at(60_000).totalSec).toBeCloseTo(20, 6);
    expect(at(1000)).toMatchObject({ count: 1 });
    expect(at(1000).totalSec).toBeCloseTo(21, 6);
  });

  it('counts an outage on both sides of a recording gap as one', () => {
    // 20 s without GPS, 15 s without recording and 20 s without GPS, in a long trip
    const at = (outageRows: number, gapMs: number) =>
      assess(
        (i) => ({
          ...(within(i, 500, 500 + 2 * outageRows) ? NO_FIX : {}),
          timestamp_ms: BASE_MS + i * 200 + (i >= 500 + outageRows ? gapMs : 0),
        }),
        6000,
      );
    const report = at(100, 15_000);
    expect(stretchSec(report.gps.outages.longest!)).toBeLessThan(MAX_DOUBTFUL_STRETCH_SEC);
    expect(stretchSec(report.gaps.longest!)).toBeLessThan(MAX_DOUBTFUL_STRETCH_SEC);
    expect(report.unmeasured).toMatchObject({ count: 1 });
    expect(report.unmeasured.totalSec).toBeCloseTo(55, 6);
    expect(report).toMatchObject({ level: 'reservations', reasons: ['long_gps_outage'] });

    expect(at(20, 15_000).level).toBe('good');
    // The gap alone is the reason here
    expect(at(20, 40_000).reasons).toEqual(['recording_gaps']);
  });

  it('has reservations about an estimated speed although every position was measured', () => {
    const withoutSpeed = (rows: number) =>
      assess((i) => (within(i, 300, 300 + rows) ? { speed_kmh: '' } : {}));
    const report = withoutSpeed(140);
    expect(report.gps.coverage).toBe(1);
    expect(report.speed.estimatedRows).toBe(140);
    expect(report).toMatchObject({ level: 'reservations', reasons: ['estimated_speed'] });
    expect(withoutSpeed(80).level).toBe('good');
  });

  it.each([
    ['missing', NO_IMU],
    ['dead', { accel_x_raw_g: 0, accel_y_raw_g: 0, accel_z_raw_g: 0 }],
    ['frozen', { accel_z_raw_g: 1.02 }],
  ] as const)('gives no grade for a %s IMU, and says for how long', (kind, row) => {
    const report = assess((i) => (within(i, 100, 200) ? row : {}));
    expect(report.imu.rows[kind]).toBe(100);
    expect(report.imu.faults).toMatchObject({ count: 1 });
    expect(report.imu.faults.totalSec).toBeCloseTo(20, 6);
    expect(report).toMatchObject({ level: 'insufficient', reasons: [`imu_${kind}`] });
    expect(report.stretches).toMatchObject([{ startRow: 100, endRow: 199 }]);
  });

  it('has reservations about an IMU fault too short to withhold the grade', () => {
    const report = assess((i) => (within(i, 100, 130) ? NO_IMU : {}), 4000);
    expect(report).toMatchObject({ level: 'reservations', reasons: ['some_imu_faults'] });
  });

  it('starts at the first fix when it comes late', () => {
    const report = assess((i) => (i < 200 ? NO_FIX : {}));
    expect(report.gps.firstFixSec).toBeCloseTo(40, 6);
    expect(report.gps.outages.longest).toMatchObject({ startRow: 0, endRow: 199, startSec: 0 });
    expect(report.reasons).toEqual(['low_gps_coverage', 'long_gps_outage']);
  });

  it('counts rejected rows by reason, among all the rows of the file', () => {
    const report = assess((i) => {
      if (within(i, 100, 120)) return { gyro_z_dps: 9999 };
      return i === 500 || i === 700 ? { speed_kmh: 'abc' } : {};
    });
    expect(report.rows).toEqual({
      read: ROWS,
      used: ROWS - 22,
      rejected: { incompleteRow: 0, invalidValue: 2, spike: 20 },
      rejectedTotal: 22,
      repairedTimes: 0,
    });
    // The 20 spikes in a row leave a hole
    expect(report.gaps.count).toBe(1);
    expect(report.gaps.totalSec).toBeCloseTo(4.2, 6);
    expect(report.reasons).toContain('rejected_rows');
  });

  it('counts positions that were dropped as impossible', () => {
    const report = assess((i) => (within(i, 700, 703) ? { lat: 45 } : {}));
    expect(report.gps.droppedRows).toBe(3);
    expect(report.gps.coverage).toBeCloseTo(1 - 3 / ROWS, 9);
    expect(report.stretches).toMatchObject([{ startRow: 700, endRow: 702 }]);
  });

  it('counts repaired times', () => {
    const report = assess((i) => (i % 10 === 5 ? { timestamp_ms: BASE_MS + (i - 1) * 200 } : {}));
    expect(report.rows.repairedTimes).toBe(ROWS / 10);
    expect(report).toMatchObject({ level: 'reservations', reasons: ['repaired_times'] });
  });

  it('does not take the last position for a measured one while the GPS time stands still', () => {
    const report = assess((i) =>
      within(i, 1000, 1100) ? { timestamp_ms: BASE_MS + 1000 * 200, lat: 41.025 } : {},
    );
    expect(report.gps.outages.count).toBe(1);
    expect(report.gps.coverage).toBeLessThan(0.96);
    // The samples fill the 20 s, so there is a grade, with the outage as a reservation
    expect(report).toMatchObject({ level: 'reservations', reasons: ['low_gps_coverage'] });
  });

  it('gives no grade when the samples do not fill a stop of the GPS time', () => {
    const report = assess((i) => ({
      timestamp_ms: BASE_MS + (within(i, 1000, 1100) ? 1000 * 200 : i * 200 + (i >= 1100 ? 30_000 : 0)),
    }));
    expect(report).toMatchObject({ level: 'insufficient' });
    expect(report.reasons[0]).toBe('gps_time_frozen');
  });

  it('merges neighbouring problems into the stretches for the map', () => {
    const report = assess((i) => ({
      ...(within(i, 500, 520) ? NO_FIX : {}),
      ...(within(i, 515, 530) ? NO_IMU : {}),
      timestamp_ms: BASE_MS + i * 200 + (i >= 530 ? 10_000 : 0),
    }));
    expect(report.stretches).toHaveLength(1);
    expect(report.stretches[0]).toMatchObject({ startRow: 500, endRow: 530 });
    expect(stretchSec(report.stretches[0]!)).toBeCloseTo(16.2, 6);
  });
});

describe('the conclusion', () => {
  it('is insufficient for a short trip', () => {
    expect(assess(undefined, 1000)).toMatchObject({
      level: 'insufficient',
      reasons: ['few_samples'],
    });
    expect(assess(undefined, 500).reasons).toEqual(['few_samples', 'little_movement']);
  });

  it('is insufficient for a trip without any fix', () => {
    const report = processCsvToTrack(labsisCsv(ROWS, () => NO_FIX), undefined, undefined).dataQuality;
    expect(report).toMatchObject({
      level: 'insufficient',
      reasons: ['little_movement', 'no_gps', 'default_vehicle_values'],
      gps: { coverage: 0, firstFixSec: null, outages: { count: 1 } },
    });
  });

  it('names the default values behind the limits, but accepts any geometry', () => {
    const csv = labsisCsv(ROWS, drive);
    expect(process(csv).dataQuality).toMatchObject({
      level: 'good',
      vehicle: { sources: { geometry: 'default' } },
    });
    expect(process(csv, { id: 1 }).dataQuality).toMatchObject({
      level: 'reservations',
      reasons: ['default_vehicle_values'],
      vehicle: { defaults: ['curbMass', 'power', 'tireSize'] },
    });
  });

  it('passes the warning of the calibration on', () => {
    const report = assess(() => ({ accel_lon_comp_g: 0.2 }));
    expect(report.calibration.warning).not.toBeNull();
    expect(report).toMatchObject({ level: 'reservations', reasons: ['calibration_warning'] });
  });

  it('comes with a ghost trip too', () => {
    const csv = labsisCsv(ROWS, drive);
    const ghost = processGhostCsv(csv, undefined, extractRoute(process(csv).track), CAR);
    expect(ghost.dataQuality).toEqual(process(csv).dataQuality);
    expect(ghost.dataQuality.level).toBe('good');
  });
});

/** Counts straight from the text of the CSV, without any code of the app. */
function countFromCsv(csv: string) {
  const [header = '', ...lines] = csv.split(/\r?\n/).filter((line) => line.trim() !== '');
  const names = header.split(',');
  // Only columns before the quoted text of `vehicle`, which can hold commas
  const cell = (line: string, name: string): string => line.split(',')[names.indexOf(name)] ?? '';
  const times = lines.map((line) => Number(cell(line, 'timestamp_ms')));
  const steps = times.slice(1).map((ms, i) => ms - times[i]!);
  const speeds = lines.map((line) => Number(cell(line, 'speed_kmh')));
  return {
    rows: lines.length,
    fixes: lines.filter((line) => Number(cell(line, 'lat')) !== 0 && Number(cell(line, 'lon')) !== 0)
      .length,
    gaps: steps.filter((ms) => ms > 1000),
    notAdvancing: steps.filter((ms) => ms <= 0).length,
    movingSec: steps.reduce((sum, ms, i) => sum + (speeds[i + 1]! > 2 && ms <= 1000 ? ms / 1000 : 0), 0),
  };
}

const recordedTrip = (id: string): string =>
  resolve(`tmp/csv/session_TRIP_20261117_${id}_telemetry.csv`);

describe('the recorded trips', () => {
  for (const { id, rows, gapSec, repaired } of [
    { id: '172131', rows: 5421, gapSec: 1.4, repaired: 9 },
    { id: '175207', rows: 3667, gapSec: 0, repaired: 3 },
  ]) {
    it.skipIf(!existsSync(recordedTrip(id)))(`${id} agrees with a separate count`, () => {
      const csv = readFileSync(recordedTrip(id), 'utf-8');
      const { dataQuality: report, summary } = process(csv, null);
      const counted = countFromCsv(csv);

      expect(counted).toMatchObject({ rows, fixes: rows });
      expect(report.rows).toMatchObject({ read: rows, used: rows, rejectedTotal: 0 });
      expect(report.gps).toMatchObject({ coverage: 1, droppedRows: 0, firstFixSec: 0 });
      expect(report.speed.estimatedRows).toBe(0);
      expect(report.imu.faults.count).toBe(0);
      expect(report.gaps.count).toBe(counted.gaps.length);
      expect(report.gaps.totalSec).toBeCloseTo(gapSec, 6);
      expect(counted.gaps.reduce((sum, ms) => sum + ms, 0)).toBeCloseTo(gapSec * 1000, 6);
      expect(Math.abs(report.needs.measuredMovingSec - counted.movingSec)).toBeLessThan(1);
      // A row next to a repeated time can move as well
      expect(report.rows.repairedTimes).toBe(repaired);
      expect(repaired).toBeGreaterThanOrEqual(counted.notAdvancing);

      expect(report).toMatchObject({ level: 'reservations', reasons: ['default_vehicle_values'] });
      expect(report.vehicle.defaults).toEqual(['tireSize']);
      expect(summary).toMatchObject({ finalScore: 100, incidentCount: 0 });
    });
  }
});
