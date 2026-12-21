/**
 * Input validation and data quality beyond the audit acceptance tests (`docs/AUDIT.md`,
 * findings A-01, A-02 and A-06).
 *
 * Run:
 *   npx vitest run test/inputValidation.test.ts
 */
import { describe, expect, it } from 'vitest';
import { runTelemetryPipeline } from '../src/core/pipeline.ts';
import { TRACK_FLAG } from '../src/core/soa.ts';
import { processCsvToTrack } from '../src/workers/telemetry.worker.ts';
import { BASE_MS, labsisCsv } from './audit/helpers.ts';

const LONG_TRIP = 1550;

describe('IMU presence and health', () => {
  it('withholds the grade when the IMU values stop changing', () => {
    const csv = labsisCsv(LONG_TRIP, () => ({ accel_z_raw_g: 0.98 }));
    const { summary, samplesIso } = runTelemetryPipeline(csv);

    expect(summary.grade).toBe('N/A');
    expect(summary.dataQuality.gradeWithheldReasons).toEqual(['imu_frozen']);
    expect(summary.dataQuality.imuRows.frozen).toBe(LONG_TRIP);
    expect(samplesIso).toHaveLength(LONG_TRIP);
  });

  it('still grades a trip that misses a few readings, and counts them', () => {
    const csv = labsisCsv(LONG_TRIP, (i) => (i >= 100 && i < 110 ? { accel_z_raw_g: '' } : {}));
    const { summary, samplesIso } = runTelemetryPipeline(csv);

    expect(summary.grade).not.toBe('N/A');
    expect(summary.dataQuality.imuRows.missing).toBe(10);
    expect(samplesIso.every((s) => Number.isFinite(s.ax) && s.az > 9)).toBe(true);
  });

  it('counts rejected rows by reason', () => {
    const csv = labsisCsv(20, (i) => {
      if (i === 3) return { accel_x_raw_g: 'abc' };
      if (i === 4) return { gyro_z_dps: 5000 };
      return {};
    });
    const { summary } = runTelemetryPipeline(`${csv}\n1,2,3`);

    expect(summary.dataQuality.rejectedRows).toEqual({ incompleteRow: 1, invalidValue: 1, spike: 1 });
    expect(summary.sampleCount).toBe(18);
  });

  it('rejects a LABSIS file without the columns the physics needs', () => {
    expect(() => runTelemetryPipeline('timestamp_ms,speed_kmh\n1794936091800,50')).toThrow(
      /accel_x_raw_g/,
    );
  });
});

describe('speed without a GPS reading', () => {
  const noFix = (i: number) => i >= 20 && i < 30;

  it('keeps a row with a blank speed and no fix, and flags the estimate on the track', () => {
    const csv = labsisCsv(50, (i) =>
      noFix(i) ? { lat: '', lon: '', speed_kmh: '' } : { speed_kmh: i < 25 ? 36 : 72 },
    );
    const { track, summary } = processCsvToTrack(csv, undefined, undefined)!;

    expect(track.length).toBe(50);
    expect(summary.dataQuality.estimatedSpeedRows).toBe(10);
    expect(track.speedMs[20]).toBeGreaterThan(10);
    expect(track.speedMs[29]).toBeLessThan(20);
    for (let i = 0; i < 50; i++) {
      expect((track.flags[i]! & TRACK_FLAG.SPEED_ESTIMATED) !== 0).toBe(noFix(i));
    }
  });

  it('does not read a blank speed with a fix as a stop', () => {
    const csv = labsisCsv(10, (i) => (i === 5 ? { speed_kmh: '' } : {}));
    const { samplesIso } = runTelemetryPipeline(csv);
    expect(samplesIso[5]!.speedMs).toBeCloseTo(50 / 3.6, 6);
  });
});

describe('only LABSIS v2.2 at 5 Hz is supported', () => {
  const every = (ms: number) => labsisCsv(50, (i) => ({ timestamp_ms: BASE_MS + i * ms }));

  it('names the detected and the supported rate', () => {
    expect(() => runTelemetryPipeline(every(20))).toThrow(/50 Hz.*5 Hz/);
    expect(() => runTelemetryPipeline(every(1000))).toThrow(/ 1 Hz/);
    expect(() => runTelemetryPipeline(every(2000))).toThrow(/0\.5 Hz/);
  });

  it('accepts 5 Hz rows whose times only have 1 s resolution', () => {
    const csv = labsisCsv(50, (i) => ({ timestamp_ms: BASE_MS + Math.floor(i / 5) * 1000 }));
    expect(runTelemetryPipeline(csv).samplesIso).toHaveLength(50);
  });

  it('refuses the generic ISO 8855 CSV', () => {
    const csv = 'timestamp,lat,lon,speed,accelX,accelY,accelZ,gyroZ\n0.0,41.15,-8.61,40,0,0,1,0';
    expect(() => runTelemetryPipeline(csv)).toThrow(/LABSIS v2\.2/);
  });
});
