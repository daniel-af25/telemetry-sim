/**
 * Audit regression: input validation, timeline integrity and unreadable files.
 * Findings A-01, A-02, A-06, A-07, A-20 and A-34 in `docs/AUDIT.md`.
 *
 * Run:
 *   npx vitest run test/audit/inputAndTiming.test.ts
 */
import { describe, expect, it } from 'vitest';
import { createInterpolator, type SampleFrame } from '../../src/core/interpolator.ts';
import { runTelemetryPipeline } from '../../src/core/pipeline.ts';
import { packToSoA, type TelemetryTrackSoA } from '../../src/core/soa.ts';
import { processCsvToTrack } from '../../src/workers/telemetry.worker.ts';
import { BASE_MS, G, knownDefect, labsisCsv } from './helpers.ts';

const LONG_TRIP = 1550; // 310 s at 5 Hz: enough samples and moving time to be graded

function trackOf(csv: string): TelemetryTrackSoA {
  const payload = processCsvToTrack(csv, undefined, undefined);
  if (!payload) throw new Error('processCsvToTrack returned null');
  return payload.track;
}

describe('A-01 a grade requires real IMU data', () => {
  const withoutImu = labsisCsv(LONG_TRIP, () => ({
    accel_x_raw_g: '',
    accel_y_raw_g: '',
    accel_z_raw_g: '',
    accel_lat_comp_g: '',
    accel_lon_comp_g: '',
    gyro_x_dps: '',
    gyro_y_dps: '',
    gyro_z_dps: '',
  }));

  it('control: a complete trip of the same length is graded', () => {
    expect(runTelemetryPipeline(labsisCsv(LONG_TRIP)).summary.grade).not.toBe('N/A');
  });

  it('keeps every row for playback when the IMU is missing', () => {
    expect(runTelemetryPipeline(withoutImu).samplesIso).toHaveLength(LONG_TRIP);
  });

  knownDefect('withholds the grade when every IMU cell is blank', () => {
    expect(runTelemetryPipeline(withoutImu).summary.grade).toBe('N/A');
  });

  // When the MPU6050 does not answer at boot, the firmware sends zeros instead of blanks.
  // A working accelerometer always measures about 1 g, so 0 g on every axis means no sensor.
  knownDefect('withholds the grade when the accelerometer reports 0 g on every axis', () => {
    const deadImu = labsisCsv(LONG_TRIP, () => ({ accel_z_raw_g: 0 }));
    expect(runTelemetryPipeline(deadImu).summary.grade).toBe('N/A');
  });
});

describe('A-02 one strictly increasing timeline', () => {
  // 0.0, 0.2, 0.4, 0.4 (duplicate), 0.6 s with a different speed on each side of the duplicate
  const offsets = [0, 200, 400, 400, 600];
  const speeds = [40, 45, 50, 60, 65];
  const duplicated = labsisCsv(offsets.length, (i) => ({
    timestamp_ms: BASE_MS + (offsets[i] ?? 0),
    speed_kmh: speeds[i] ?? 0,
  }));

  knownDefect('moving time never exceeds the observed time span', () => {
    const { summary } = runTelemetryPipeline(labsisCsv(LONG_TRIP, () => ({ timestamp_ms: BASE_MS })));
    expect(summary.movingDurationSec).toBeLessThanOrEqual(summary.totalElapsedSec + 0.2);
  });

  knownDefect('repairs duplicate and backward timestamps before playback', () => {
    const backward = [0, 200, 400, 300, 600];
    for (const stamps of [offsets, backward]) {
      const { t } = trackOf(labsisCsv(5, (i) => ({ timestamp_ms: BASE_MS + (stamps[i] ?? 0) })));
      for (let i = 1; i < t.length; i++) {
        expect(t[i]!).toBeGreaterThan(t[i - 1]!);
      }
    }
  });

  // The firmware reports every 200 ms on its own clock but sends the time of the latest GPS fix.
  // A repeated time is therefore a new IMU sample and must be moved, not deleted.
  knownDefect('keeps both IMU samples when the GPS time repeats', () => {
    const stamps = [0, 200, 600, 600, 1000, 1200]; // step pattern found in both recorded trips
    const { t } = trackOf(labsisCsv(6, (i) => ({ timestamp_ms: BASE_MS + (stamps[i] ?? 0) })));
    expect(t).toHaveLength(6);
    expect(t[5]).toBeCloseTo(1.2, 6);
    for (let i = 1; i < t.length; i++) {
      expect(t[i]!).toBeGreaterThan(t[i - 1]!);
    }
  });

  knownDefect('returns the same sample for a seek, whatever the previous position', () => {
    const track = trackOf(duplicated);
    const speedAt400ms = (previousSec: number): number => {
      const interpolator = createInterpolator(track);
      interpolator.sampleAt(previousSec);
      return interpolator.sampleAt(0.4).speedMs;
    };
    expect(speedAt400ms(0.5)).toBeCloseTo(speedAt400ms(0.3), 3);
  });

  knownDefect('reads a relative timestamp_ms column as milliseconds', () => {
    const { samplesIso } = runTelemetryPipeline(labsisCsv(3, (i) => ({ timestamp_ms: i * 200 })));
    expect(samplesIso[2]!.elapsedSec).toBeCloseTo(0.4, 6);
    expect(samplesIso.some((s) => s.isGap)).toBe(false);
  });

  knownDefect('does not count time twice around a missing timestamp', () => {
    const { samplesIso } = runTelemetryPipeline(
      labsisCsv(3, (i) => (i === 1 ? { timestamp: '', timestamp_ms: '' } : {})),
    );
    const integrated = samplesIso.slice(1).reduce((sum, s) => sum + s.dtSec, 0);
    expect(integrated).toBeCloseTo(samplesIso[2]!.elapsedSec, 6);
  });
});

describe('A-06 compensated channels are validated like raw ones', () => {
  knownDefect('does not mix an uncalibrated raw axis into a compensated trip', () => {
    // Constant 0.1 g mounting tilt on the raw axis, already removed in the compensated column
    const { samplesIso } = runTelemetryPipeline(
      labsisCsv(10, (i) => ({ accel_x_raw_g: 0.1, accel_lat_comp_g: i === 5 ? '' : 0 })),
    );
    for (const s of samplesIso) {
      expect(Math.abs(s.ay / G)).toBeLessThan(0.02);
    }
  });

  knownDefect('filters spikes in the compensated acceleration', () => {
    const { summary } = runTelemetryPipeline(
      labsisCsv(10, (i) => (i === 5 ? { accel_lat_comp_g: 999 } : {})),
    );
    expect(summary.peakLatG).toBeLessThan(25);
  });
});

describe('A-07 unreadable files are rejected instead of replacing the trip', () => {
  // The worker already turns a thrown error into an ERROR message, which keeps the current trip.
  knownDefect('rejects a CSV that has a header and no rows', () => {
    expect(() => trackOf(labsisCsv(0))).toThrow();
  });

  knownDefect('rejects a semicolon CSV with decimal commas (Portuguese Excel)', () => {
    const excelPt = labsisCsv(20, () => ({ speed_kmh: '50.5', accel_z_raw_g: '0.98' }))
      .replaceAll(',', ';')
      .replaceAll('.', ',');
    expect(() => trackOf(excelPt)).toThrow();
  });

  knownDefect('an empty track never repeats the previous trip frame', () => {
    const stale: SampleFrame = { ...createInterpolator(trackOf(labsisCsv(5))).sampleAt(0.4) };
    expect(stale.speedMs).toBeGreaterThan(10);
    expect(createInterpolator(packToSoA([])).sampleAt(0, stale).speedMs).toBe(0);
  });
});

describe('A-20 unsupported sample rates are rejected', () => {
  knownDefect('rejects a 50 Hz log instead of processing it with 5 Hz constants', () => {
    expect(() => trackOf(labsisCsv(200, (i) => ({ timestamp_ms: BASE_MS + i * 20 })))).toThrow();
  });
});

describe('A-34 speed is unknown, not zero, while the GPS has no fix', () => {
  /** 72 km/h heading north, with no fix on rows 40 to 59. The firmware sends speed 0.0 there. */
  const tunnel = labsisCsv(100, (i) => {
    const noFix = i >= 40 && i < 60;
    return {
      lat: noFix ? '' : (41.17 + (i * 4) / 111_057).toFixed(7),
      lon: noFix ? '' : -8.55,
      speed_kmh: noFix ? 0 : 72,
    };
  });

  knownDefect('keeps the car moving through a tunnel', () => {
    const { speedMs } = trackOf(tunnel);
    for (let i = 40; i < 60; i++) {
      expect(speedMs[i]!).toBeGreaterThan(18);
      expect(speedMs[i]!).toBeLessThan(22);
    }
  });

  it('keeps a parked car at 0 km/h when the fix is lost', () => {
    const parked = labsisCsv(60, (i) => ({
      lat: i >= 20 && i < 40 ? '' : 41.17,
      lon: i >= 20 && i < 40 ? '' : -8.55,
      speed_kmh: 0,
    }));
    expect(Math.max(...trackOf(parked).speedMs)).toBe(0);
  });
});
