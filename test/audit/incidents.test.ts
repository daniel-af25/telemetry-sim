/**
 * Audit regression: bump detection from the CSV, incident timing, clustering and location.
 * Findings A-03, A-10, A-15 and A-21 in `docs/AUDIT.md`.
 *
 * Run:
 *   npx vitest run test/audit/incidents.test.ts
 */
import { describe, expect, it } from 'vitest';
import type { CalibrationMode } from '../../src/core/calibration.ts';
import { runTelemetryPipeline } from '../../src/core/pipeline.ts';
import { processCsvToTrack } from '../../src/workers/telemetry.worker.ts';
import { knownDefect, labsisCsv, type LabsisRow } from './helpers.ts';

const MODES: readonly CalibrationMode[] = ['use_csv_compensated', 'recalibrate_raw'];
const HARD_BRAKING: LabsisRow = { accel_y_raw_g: -0.8, accel_lon_comp_g: -0.8 };

/** Categories detected when one sample at 50 km/h sees a 2 g vertical shock. */
function categoriesForShock(shock: LabsisRow, calibrationMode: CalibrationMode): string[] {
  const csv = labsisCsv(60, (i) => (i === 40 ? { accel_z_raw_g: 2, ...shock } : {}));
  return runTelemetryPipeline(csv, { calibrationMode }).incidents.map((inc) => inc.category);
}

// The firmware remaps the MPU6050 to X right, Y forward, Z up (MPU6050_Read_Raw), and both recorded
// trips agree. Pitch is the gyro X axis (ISO omegaY = -gyro_x), roll is gyro Y (ISO omegaX = +gyro_y).
describe('A-03 bumps are detected from the CSV with the correct gyro axis', () => {
  for (const mode of MODES) {
    it(`detects a 2 g shock with 25 °/s of pitch (${mode})`, () => {
      expect(categoriesForShock({ gyro_x_dps: 25 }, mode)).toEqual(['bump']);
    });

    it(`does not mistake roll for pitch (${mode})`, () => {
      expect(categoriesForShock({ gyro_y_dps: 25 }, mode)).not.toContain('bump');
    });

    it(`carries pitch and roll rates across the calibration boundary (${mode})`, () => {
      const csv = labsisCsv(60, (i) => (i === 40 ? { gyro_x_dps: 25, gyro_y_dps: 10 } : {}));
      const sample = runTelemetryPipeline(csv, { calibrationMode: mode }).samplesIso[40]!;
      expect(sample.omegaY).toBeCloseTo((-25 * Math.PI) / 180, 3);
      expect(sample.omegaX).toBeCloseTo((10 * Math.PI) / 180, 3);
    });

    it(`leaves a blank gyro cell unknown, never zero (${mode})`, () => {
      const csv = labsisCsv(60, (i) => (i === 40 ? { gyro_x_dps: '', gyro_y_dps: '' } : {}));
      const sample = runTelemetryPipeline(csv, { calibrationMode: mode }).samplesIso[40]!;
      expect(sample.omegaY).toBeUndefined();
      expect(sample.omegaX).toBeUndefined();
    });
  }

  it('subtracts the gyro X and Y bias of a stationary tare', () => {
    const csv = labsisCsv(60, (i) => ({
      speed_kmh: i < 20 ? 0 : 50,
      gyro_x_dps: i === 40 ? 27 : 2,
      gyro_y_dps: i === 40 ? 9 : -1,
    }));
    const result = runTelemetryPipeline(csv, { calibrationMode: 'recalibrate_raw' });
    expect(result.calibrationStats.method).toBe('stationary_tare');
    expect(result.samplesIso[40]!.omegaY).toBeCloseTo((-25 * Math.PI) / 180, 6);
    expect(result.samplesIso[40]!.omegaX).toBeCloseTo((10 * Math.PI) / 180, 6);
    expect(result.samplesIso[30]!.omegaY).toBeCloseTo(0, 6);
    expect(result.samplesIso[30]!.omegaX).toBeCloseTo(0, 6);
  });
});

describe('A-15 incident time and clustering', () => {
  /** Hard braking on the given samples of a 200-row trip, everything else quiet. */
  const brakingAt = (...indexes: number[]) =>
    runTelemetryPipeline(labsisCsv(200, (i) => (indexes.includes(i) ? HARD_BRAKING : {}))).incidents;

  knownDefect('keeps the fraction of a second in the event time', () => {
    expect(brakingAt(102)[0]!.elapsedSec).toBeCloseTo(20.4, 3);
  });

  it('merges two events 0.8 s apart into one incident', () => {
    expect(brakingAt(50, 54)).toHaveLength(1);
  });

  knownDefect('separates two events 1.2 s apart', () => {
    expect(brakingAt(50, 56)).toHaveLength(2);
  });
});

describe('A-21 incidents inside a tunnel can be shown on the map', () => {
  knownDefect('gives the incident the reconstructed position', () => {
    const csv = labsisCsv(60, (i) => ({
      lat: i >= 20 && i < 40 ? '' : (41.17 + i * 0.000025).toFixed(7),
      lon: i >= 20 && i < 40 ? '' : -8.55,
      ...(i === 30 ? HARD_BRAKING : {}),
    }));
    const incidents = processCsvToTrack(csv, undefined, undefined)!.incidents;
    expect(incidents).toHaveLength(1);
    expect(incidents[0]!.lat).not.toBeNull();
    expect(incidents[0]!.lat!).toBeCloseTo(41.17 + 30 * 0.000025, 4);
  });
});

describe('A-10 scoring version', () => {
  it.todo('stamps the scoring version on every grade (needs a new summary field)');
});
