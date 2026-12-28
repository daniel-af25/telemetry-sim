/**
 * Input validation and data quality beyond the audit acceptance tests (`docs/AUDIT.md`,
 * findings A-01, A-02 and A-06).
 *
 * Run:
 *   npx vitest run test/inputValidation.test.ts
 */
import { describe, expect, it } from 'vitest';
import { calibrateSamples } from '../src/core/calibration.ts';
import { runTelemetryPipeline } from '../src/core/pipeline.ts';
import { TRACK_FLAG } from '../src/core/soa.ts';
import { processCsvToTrack } from '../src/workers/telemetry.worker.ts';
import { BASE_MS, G, labsisCsv, type LabsisRow } from './audit/helpers.ts';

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

const NO_FIX = { lat: '', lon: '', speed_kmh: 0 };

describe('grade eligibility needs measured speed', () => {
  const driveThenLoseFix = (measuredRows: number) =>
    runTelemetryPipeline(
      labsisCsv(measuredRows + 1500, (i) => (i < measuredRows ? {} : NO_FIX)),
    ).summary;

  it('counts no moving time for a speed held after the last fix', () => {
    for (const seconds of [90, 20]) {
      const summary = driveThenLoseFix(seconds * 5);
      expect(summary.movingDurationSec).toBeCloseTo(seconds, 0);
      expect(summary.grade).toBe('N/A');
    }
  });

  it('adds no distance for a speed known on one side only', () => {
    const moving = (i: number) => ({ lat: 41.17 + i * 0.000025 });
    const measured = runTelemetryPipeline(labsisCsv(100, moving)).summary;
    const trailing = runTelemetryPipeline(
      labsisCsv(300, (i) => (i < 100 ? moving(i) : { ...moving(i), speed_kmh: '' })),
    ).summary;

    expect(trailing.totalDistanceKm).toBeCloseTo(measured.totalDistanceKm, 9);
  });

  /** 36 km/h due north with 30 s without a fix, during which the reports pause once. */
  const outageWithPause = (pauseMs: number) =>
    runTelemetryPipeline(
      labsisCsv(400, (i) => ({
        lat: 41.17 + (i * 2) / 111_057,
        speed_kmh: 36,
        ...(i >= 100 && i < 250 ? NO_FIX : {}),
        timestamp_ms: BASE_MS + i * 200 + (i >= 110 ? pauseMs : 0),
      })),
    ).summary;

  it('keeps the distance of an outage with a short report pause in it', () => {
    const summary = outageWithPause(900); // 1.1 s between two rows, as when only the GPS restarts

    expect(summary.totalDistanceKm * 1000).toBeGreaterThan(785);
    expect(summary.movingDurationSec).toBeGreaterThan(78);
  });

  it('control: does not estimate across a real recording gap inside an outage', () => {
    const summary = outageWithPause(60_000);

    // Only the 250 rows with a speed count
    expect(summary.totalDistanceKm * 1000).toBeCloseTo(498, 0);
    expect(summary.movingDurationSec).toBeCloseTo(50, 0);
  });

  it('still grades a trip with many short tunnels', () => {
    const { summary } = runTelemetryPipeline(
      labsisCsv(LONG_TRIP, (i) => (i % 50 >= 30 ? NO_FIX : {})),
    );
    expect(summary.grade).not.toBe('N/A');
    expect(summary.movingDurationSec).toBeGreaterThan(300);
  });

  it('needs 120 s of measured speed, whatever the estimates add', () => {
    const { summary } = runTelemetryPipeline(
      labsisCsv(LONG_TRIP, (i) => (i % 50 >= 15 ? NO_FIX : {})),
    );
    expect(summary.movingDurationSec).toBeGreaterThan(280);
    expect(summary.grade).toBe('N/A');
  });

  it('marks a stretch with no known speed between two gaps as estimated', () => {
    const csv = labsisCsv(30, (i) => {
      const gapMs = i >= 20 ? 120_000 : i >= 10 ? 60_000 : 0;
      const time = { timestamp_ms: BASE_MS + i * 200 + gapMs };
      return i >= 10 && i < 20 ? { ...time, ...NO_FIX } : time;
    });
    const { samplesIso, summary } = runTelemetryPipeline(csv);

    expect(samplesIso.map((s) => s.speedEstimated === true)).toEqual(
      samplesIso.map((_, i) => i >= 10 && i < 20),
    );
    expect(summary.movingDurationSec).toBeCloseTo(3.8, 6); // the row after a gap adds no time
  });
});

describe('estimated speed is not used for derivatives', () => {
  const raw = { calibrationMode: 'recalibrate_raw' } as const;
  const brakingWithoutFix = (from: number, to: number) =>
    labsisCsv(600, (i) =>
      i >= from && i < to ? { ...NO_FIX, accel_y_raw_g: -0.08 } : {},
    );

  it('does not turn braking in a tunnel into a slope', () => {
    const { samplesIso } = runTelemetryPipeline(brakingWithoutFix(200, 300), raw);

    expect(Math.min(...samplesIso.map((s) => s.roadGradePct))).toBeGreaterThan(-0.5);
    expect(samplesIso[290]!.ax).toBeCloseTo(-0.08 * G, 2);
  });

  it('leaves estimated rows out of the moving tare', () => {
    const { calibrationStats } = runTelemetryPipeline(brakingWithoutFix(20, 150), raw);

    expect(calibrationStats.method).toBe('moving_median_tare');
    expect(calibrationStats.initialPitchBiasY).toBeCloseTo(0, 6);
  });

  it('leaves estimated rows out of the compensated-column diagnostic', () => {
    const csv = labsisCsv(150, (i) =>
      i >= 20 && i < 130 ? { ...NO_FIX, accel_lon_comp_g: -0.2 } : {},
    );
    expect(runTelemetryPipeline(csv).calibrationStats.warning).toBeUndefined();
  });
});

describe('rows rejected because of the IMU', () => {
  const half = (cells: LabsisRow) =>
    runTelemetryPipeline(labsisCsv(3200, (i) => (i >= 1600 ? cells : {}))).summary;

  it('count towards the share that withholds the grade', () => {
    for (const cells of [{ accel_x_raw_g: 'NaN' }, { accel_z_raw_g: 99 }, { gyro_z_dps: 'x' }]) {
      const summary = half(cells);
      expect(summary.sampleCount).toBe(1600);
      expect(summary.grade).toBe('N/A');
      expect(summary.dataQuality.gradeWithheldReasons).toEqual(['imu_invalid']);
    }
  });

  it('do not include rows rejected for another cell', () => {
    expect(half({ speed_kmh: 'x' }).grade).not.toBe('N/A');
  });
});

describe('a file without a usable timeline', () => {
  it('earns no grade when every timestamp is blank', () => {
    const { summary, samplesIso } = runTelemetryPipeline(
      labsisCsv(1600, () => ({ timestamp_ms: '' })),
    );
    expect(samplesIso).toHaveLength(1600);
    expect(summary.grade).toBe('N/A');
    expect(summary.dataQuality.gradeWithheldReasons).toEqual(['gps_time_frozen']);
  });
});

describe('a stop of the GPS time that the samples fill', () => {
  const ROWS = 2000;
  const isStopped = (i: number): boolean => i >= 1000 && i < 1100;
  // The firmware repeats the last time; older versions also repeat the last speed
  const csv = labsisCsv(ROWS, (i) => ({
    speed_kmh: i < 1100 ? 50 : 70,
    ...(isStopped(i) ? { timestamp_ms: BASE_MS + 1000 * 200 } : {}),
  }));

  it('keeps the grade, without counting the stop as measured driving', () => {
    const { summary } = runTelemetryPipeline(csv);
    const whole = runTelemetryPipeline(labsisCsv(ROWS, () => ({ speed_kmh: 50 }))).summary;
    expect(summary.dataQuality.gradeWithheldReasons).toEqual([]);
    expect(summary.grade).not.toBe('N/A');
    expect(whole.measuredMovingSec - summary.measuredMovingSec).toBeCloseTo(20, 0);
  });

  it('estimates the speed instead of trusting the repeated one', () => {
    const { samplesIso } = runTelemetryPipeline(csv);
    expect(samplesIso[1000]!.speedEstimated).toBeFalsy();
    expect(samplesIso[1050]!.speedEstimated).toBe(true);
    expect(samplesIso[1050]!.speedMs * 3.6).toBeCloseTo(60, 0);
    expect(samplesIso[1100]!.speedEstimated).toBeFalsy();
  });
});

describe('stationary tare with an estimated speed', () => {
  it('does not take braking without a fix for standing still', () => {
    // 10 s of 0.2 g braking with no fix, and the first fix once the car has stopped
    const csv = labsisCsv(300, (i) => {
      if (i < 50) return { ...NO_FIX, accel_y_raw_g: -0.2 };
      return { speed_kmh: i < 100 ? 0 : 30 };
    });
    const { samplesIso, calibrationStats } = runTelemetryPipeline(csv, {
      calibrationMode: 'recalibrate_raw',
    });

    expect(calibrationStats.method).toBe('stationary_tare');
    expect(calibrationStats.initialPitchBiasY).toBeCloseTo(0, 6);
    expect(samplesIso[10]!.ax).toBeCloseTo(-0.2 * G, 2);
    expect(Math.max(...samplesIso.map((s) => Math.abs(s.roadGradePct)))).toBeLessThan(0.5);
  });

  it('does not end the search for stationary rows at an estimated speed', () => {
    const points = Array.from({ length: 30 }, (_, i) => ({
      timestamp: i * 0.2,
      lat: null,
      lon: null,
      speed: i < 10 ? 20 : 0,
      accelX: 0,
      accelY: 0,
      accelZ: 1,
      gyroZ: 0,
      ...(i < 10 ? { speedEstimated: true } : {}),
    }));
    const { stats } = calibrateSamples(points, { mode: 'recalibrate_raw' });

    expect(stats.method).toBe('stationary_tare');
    expect(stats.tareCount).toBe(20);
  });
});

describe('stationary tare after a late first fix', () => {
  it('counts its 30 s from the first measured speed', () => {
    // Parked 40 s, first fix at 35 s, 2 °/s gyro bias, then left turns at 0.42 g and 50 km/h
    const yawDps = ((0.42 * G) / (50 / 3.6)) * (180 / Math.PI);
    const csv = labsisCsv(1800, (i) => {
      if (i < 175) return { ...NO_FIX, gyro_z_dps: 2 };
      if (i < 200) return { speed_kmh: 0, gyro_z_dps: 2 };
      return i % 100 >= 80
        ? { accel_x_raw_g: -0.42, gyro_z_dps: 2 + yawDps }
        : { gyro_z_dps: 2 };
    });
    const { calibrationStats, summary } = runTelemetryPipeline(csv, {
      calibrationMode: 'recalibrate_raw',
    });

    expect(summary.incidentCount).toBe(0);
    expect(summary.finalScore).toBe(100);
    expect(calibrationStats.method).toBe('stationary_tare');
    expect(calibrationStats.biasGyroZ).toBeCloseTo(2, 6);
  });
});
