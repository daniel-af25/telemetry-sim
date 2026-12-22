/**
 * Issue #91: trips whose truth is known (`src/core/virtualDriver.ts`) and the virtual board that
 * records them (`src/core/virtualPcb.ts`). The recorded trips are not committed: without them the
 * comparison with LABSIS is skipped.
 *
 * Run:
 *   npx vitest run test/virtualTrips.test.ts
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { splitCsvLine } from '../src/core/csvUtils.ts';
import { reconstructKinematics } from '../src/core/kinematics.ts';
import { resolveLimitCar } from '../src/core/limitSpeed.ts';
import { runTelemetryPipeline } from '../src/core/pipeline.ts';
import { resolveVehicleSpecs, type ResolvedVehicleSpecs } from '../src/core/vehicleSpecs.ts';
import {
  buildRoad,
  DEFAULT_ORIGIN,
  DRIVER_PROFILES,
  driveRoad,
  MOTION_STEP_SEC,
  moveAlongRoad,
  roadFromPositions,
  type RoadElement,
  type TrueMotion,
} from '../src/core/virtualDriver.ts';
import {
  compareWithTruth,
  exportLabsisCsv,
  makeVirtualTrip,
  recordTrip,
  TYPICAL_EFFECTS,
  VIRTUAL_CAR,
  type BoardEffects,
  type BoardReport,
  type TripErrors,
  type VirtualTrip,
} from '../src/core/virtualPcb.ts';

const G = 9.80665;
const DEG = Math.PI / 180;
const RIGID: ResolvedVehicleSpecs = { ...VIRTUAL_CAR, rollRadPerG: 0, pitchRadPerG: 0 };

const constant = (ms: number, sec: number): Float64Array =>
  new Float64Array(Math.round(sec / MOTION_STEP_SEC)).fill(ms);
const middle = (values: Float64Array): number => values[values.length >> 1]!;
const peak = (values: ArrayLike<number>): number => Array.from(values).reduce((a, b) => Math.max(a, Math.abs(b)), 0);

/** The rows of a CSV, by column. */
function columns(csv: string): Record<string, string[]> {
  const [head = '', ...rows] = csv.trim().split(/\r?\n/).filter((line) => !line.startsWith('#'));
  const cells = rows.map((row) => splitCsvLine(row));
  return Object.fromEntries(splitCsvLine(head).map((name, i) => [name, cells.map((row) => row[i]!)]));
}

function errorsOf(trip: VirtualTrip): TripErrors {
  const { samplesIso } = runTelemetryPipeline(trip.csv);
  return compareWithTruth(trip, DEFAULT_ORIGIN, samplesIso, reconstructKinematics(samplesIso).points);
}

const BLOCK: RoadElement[] = [
  { kind: 'straight', lengthM: 220 },
  { kind: 'corner', radiusM: 15, angleDeg: 90 },
  { kind: 'straight', lengthM: 150 },
  { kind: 'light', redSec: 8 },
  { kind: 'straight', lengthM: 180 },
  { kind: 'corner', radiusM: 45, angleDeg: -70 },
];
const FLAT = buildRoad([...BLOCK, ...BLOCK, { kind: 'straight', lengthM: 200 }]);
const record = (effects: BoardEffects = {}, seed = 1, vehicle = RIGID): VirtualTrip =>
  makeVirtualTrip({ roadName: 'flat', road: FLAT, profile: DRIVER_PROFILES.brisk, seed, effects, vehicle });
const PERFECT = record();

describe('the true motion against closed forms', () => {
  it('holds v²/R, v/R and the steady lean on a constant radius', () => {
    const road = buildRoad([{ kind: 'corner', radiusM: 50, angleDeg: 300 }]);
    const m = moveAlongRoad(road, constant(10, 20), VIRTUAL_CAR);
    const lean = (4 / 2 / G) * VIRTUAL_CAR.rollRadPerG!;

    expect(middle(m.ay)).toBeCloseTo(2, 6);
    expect(middle(m.omegaZ)).toBeCloseTo(0.2, 6);
    expect(middle(m.rollRad)).toBeCloseTo(lean, 5);
    expect(middle(m.body.fy)).toBeCloseTo(2 * Math.cos(lean) + G * Math.sin(lean), 4);
    // The circle: the chord between two moments 5 s apart turns by 1 rad
    const a = 1600;
    const b = a + 1000;
    expect(Math.hypot(m.x[b]! - m.x[a]!, m.y[b]! - m.y[a]!)).toBeCloseTo(2 * 50 * Math.sin(0.5), 2);
    expect(m.yawRad[b]! - m.yawRad[a]!).toBeCloseTo(1, 4);
  });

  it('turns right with a negative angle', () => {
    const road = buildRoad([{ kind: 'corner', radiusM: 50, angleDeg: -120 }]);
    const m = moveAlongRoad(road, constant(10, 10), VIRTUAL_CAR);
    expect(middle(m.ay)).toBeCloseTo(-2, 6);
    expect(middle(m.omegaZ)).toBeLessThan(0);
    expect(middle(m.rollRad)).toBeLessThan(0);
  });

  it('stops in v²/2a under constant braking, with the nose down', () => {
    const speeds = Float64Array.from({ length: 1001 }, (_, i) => 20 - 4 * i * MOTION_STEP_SEC);
    const m = moveAlongRoad(buildRoad([{ kind: 'straight', lengthM: 200 }]), speeds, VIRTUAL_CAR);
    expect(m.distM[1000]).toBeCloseTo(50, 6);
    expect(middle(m.ax)).toBeCloseTo(-4, 6);
    expect(middle(m.pitchRad)).toBeCloseTo((4 / G) * VIRTUAL_CAR.pitchRadPerG!, 3);
  });

  it('climbs by the slope, and gravity pulls at the sensor', () => {
    const road = buildRoad([{ kind: 'straight', lengthM: 400, grade: 0.08 }]);
    const m = moveAlongRoad(road, constant(10, 30), VIRTUAL_CAR);
    const angle = Math.atan(0.08);
    expect(m.z[m.length - 1]! - m.z[0]!).toBeCloseTo(m.distM[m.length - 1]! * Math.sin(angle), 3);
    expect(middle(m.groundSpeedMs)).toBeCloseTo(10 * Math.cos(angle), 9);
    expect(middle(m.body.fx)).toBeCloseTo(G * Math.sin(angle), 6);
    expect(middle(m.body.fz)).toBeCloseTo(G * Math.cos(angle), 6);
  });

  it('follows a long bump: 2π²hv²/L²', () => {
    const road = buildRoad([
      { kind: 'straight', lengthM: 20 },
      { kind: 'bump', heightM: 0.2, lengthM: 60 },
      { kind: 'straight', lengthM: 40 },
    ]);
    const expected = (2 * Math.PI ** 2 * 0.2 * 100) / 60 ** 2;
    const { az, distM } = moveAlongRoad(road, constant(10, 11), VIRTUAL_CAR);
    // On top of the bump, once the springs have settled
    const top = az[distM.findIndex((m) => m >= 50)]!;
    expect(Math.abs(top / -expected - 1)).toBeLessThan(0.05);
  });

  it('makes a bump harder with height and with speed', () => {
    const shock = (heightM: number, ms: number): number => {
      const road = buildRoad([{ kind: 'straight', lengthM: 20 }, { kind: 'bump', heightM, lengthM: 3.7 }, { kind: 'straight', lengthM: 20 }]);
      return peak(moveAlongRoad(road, constant(ms, 40 / ms), VIRTUAL_CAR).az);
    };
    expect(shock(0.1, 8) / shock(0.05, 8)).toBeCloseTo(2, 6);
    expect(shock(0.1, 12)).toBeGreaterThan(shock(0.1, 5));
  });
});

describe('the signs of the rotation', () => {
  const at = (elements: RoadElement[], speeds: Float64Array, sec: number) => {
    const m = moveAlongRoad(buildRoad(elements), speeds, VIRTUAL_CAR);
    const r = recordTrip(m, DEFAULT_ORIGIN).find((x) => x.fixSec >= sec - 1e-9)!;
    return { m, i: Math.round(sec / MOTION_STEP_SEC), gyro: r.gyroDps };
  };

  it('pitches the nose down, a negative gyro X, when braking starts', () => {
    const speeds = Float64Array.from({ length: 1200 }, (_, i) => 20 - 4 * Math.max(0, i - 400) * MOTION_STEP_SEC);
    const { m, i, gyro } = at([{ kind: 'straight', lengthM: 200 }], speeds, 2.2);
    expect(m.body.wy[i]).toBeGreaterThan(0.01);
    expect(gyro[0]).toBeLessThan(-0.5);
  });

  it('rolls to the right, a positive gyro Y, when a left turn starts', () => {
    const { m, i, gyro } = at([{ kind: 'straight', lengthM: 20 }, { kind: 'corner', radiusM: 50, angleDeg: 90 }], constant(10, 6), 2.8);
    expect(m.body.wx[i]).toBeGreaterThan(0.005);
    expect(gyro[1]).toBeGreaterThan(0.3);
  });

  it('lifts the nose and presses into the seat where a climb starts', () => {
    const { m } = at([{ kind: 'straight', lengthM: 100, grade: 0 }, { kind: 'straight', lengthM: 100, grade: 0.08 }], constant(10, 19), 10);
    const i = m.distM.findIndex((d) => d >= 100);
    // The slope angle changes by atan(0.08) over 40 m
    const change = Math.atan(0.08) / 40;
    expect(m.body.wy[i]! / (-10 * change)).toBeCloseTo(1, 1);
    expect(m.az[i]! / (100 * change)).toBeCloseTo(1, 1);
  });
});

describe('the road', () => {
  it('goes through a list of positions', () => {
    const circle = Array.from({ length: 60 }, (_, i) => {
      const angle = (i * 6 - 90) * DEG;
      return { x: 100 * Math.cos(angle), y: 100 + 100 * Math.sin(angle), heightM: i * 0.2 };
    });
    const origin = { lat: 10, lon: -30 };
    const road = roadFromPositions(circle, { origin });
    expect(road.origin).toEqual(origin);
    expect(Math.abs(middle(road.curvature) * 100 - 1)).toBeLessThan(0.02);
    expect(middle(road.grade)).toBeCloseTo(0.2 / (200 * Math.sin(3 * DEG)), 3);
    const off = Array.from(road.x, (x, i) => Math.abs(Math.hypot(x, road.y[i]! - 100) - 100));
    expect(peak(off)).toBeLessThan(1);
  });

  it('refuses positions that make no road', () => {
    expect(() => roadFromPositions([{ x: 0, y: 0 }])).toThrow('positions');
  });

  it('starts in the open sea unless told otherwise', () => {
    expect(FLAT.origin).toEqual(DEFAULT_ORIGIN);
  });

  it('puts the trip at the origin it was given', () => {
    const origin = { lat: -35, lon: 5 };
    const road = buildRoad([{ kind: 'straight', lengthM: 200 }], { origin });
    const { reports } = makeVirtualTrip({ roadName: 'far', road, profile: DRIVER_PROFILES.brisk, seed: 1 });
    expect(reports[0]!.lat).toBeCloseTo(-35, 6);
    expect(reports[0]!.lon).toBeCloseTo(5, 6);
    const last = reports[reports.length - 1]!;
    expect((last.lon - 5) * 111_320 * Math.cos(35 * DEG)).toBeGreaterThan(190);
  });
});

describe('the driver', () => {
  const { car } = resolveLimitCar(VIRTUAL_CAR);
  const steady = (name: keyof typeof DRIVER_PROFILES) => ({ ...DRIVER_PROFILES[name], variation: 0 });
  const drive = (name: keyof typeof DRIVER_PROFILES): TrueMotion =>
    moveAlongRoad(FLAT, driveRoad(FLAT, car, 0.95, steady(name), 1), VIRTUAL_CAR);

  it.each(['calm', 'brisk', 'aggressive'] as const)('stays within the shares of %s', (name) => {
    const m = drive(name);
    const p = DRIVER_PROFILES[name];
    expect(peak(m.ay) / G / 0.95).toBeLessThan(p.cornerShare * 1.02);
    expect(peak(m.ay) / G / 0.95).toBeGreaterThan(p.cornerShare * 0.7);
    expect(-Math.min(...m.ax) / G / 0.95).toBeLessThan(p.brakeShare * 1.15);
    expect(Math.max(...m.ax) / G / 0.95).toBeLessThan(p.accelShare * 1.05);
  });

  it('waits at every red light, before the line', () => {
    const m = drive('brisk');
    const stops: number[] = [];
    for (let i = 1; i < m.length; i++) if (m.speedMs[i] === 0 && m.speedMs[i - 1]! > 0) stops.push(m.distM[i]!);
    const lines = [...FLAT.lights.map((l) => l.atM), FLAT.lengthM];
    expect(stops).toHaveLength(lines.length);
    stops.forEach((at, i) => {
      expect(at).toBeLessThan(lines[i]!);
      expect(at).toBeGreaterThan(lines[i]! - 15);
    });
  });

  it('drives differently with another seed, and alike with the same', () => {
    const speeds = (seed: number): Float64Array => driveRoad(FLAT, car, 0.95, DRIVER_PROFILES.brisk, seed);
    expect(speeds(5)).toEqual(speeds(5));
    expect(speeds(6)).not.toEqual(speeds(5));
  });

  it('is faster the more of the grip is used', () => {
    expect(drive('calm').length).toBeGreaterThan(drive('brisk').length);
    expect(drive('brisk').length).toBeGreaterThan(drive('aggressive').length);
  });
});

describe('without sensor errors', () => {
  it('gives the app the truth', () => {
    const e = errorsOf(PERFECT);
    expect(e.speedMs).toBeLessThan(0.01);
    expect(Math.abs(e.distancePct)).toBeLessThan(0.2);
    expect(e.accelLonG).toBeLessThan(0.003);
    expect(e.accelLatG).toBeLessThan(0.001);
    expect(e.accelVertG).toBeLessThan(0.001);
    expect(e.yawRateDps).toBeLessThan(0.05);
    expect(e.headingDeg).toBeLessThan(1.5);
    expect(e.positionM).toBeLessThan(0.05);
  });

  it('reads up to a tenth too much in corners when the body leans', () => {
    const trip = record({}, 1, VIRTUAL_CAR);
    const { samplesIso } = runTelemetryPipeline(trip.csv);
    const ratio = peak(samplesIso.map((s) => s.ay)) / peak(trip.motion.ay);
    expect(ratio).toBeGreaterThan(1.05);
    expect(ratio).toBeLessThan(1.1);
  });

  it('follows a slope within a point once the tracker has settled', () => {
    const road = buildRoad([{ kind: 'straight', lengthM: 200 }, { kind: 'straight', lengthM: 900, grade: 0.06 }]);
    const trip = makeVirtualTrip({ roadName: 'climb', road, profile: DRIVER_PROFILES.brisk, seed: 1 });
    const { samplesIso } = runTelemetryPipeline(trip.csv);
    const row = trip.reports.findIndex((r) => trip.motion.distM[r.motionIndex]! > 950);
    expect(Math.abs(samplesIso[row]!.roadGradePct - 6)).toBeLessThan(1);
  });
});

describe('each error alone', () => {
  const base = columns(PERFECT.csv);
  const changed = (effects: BoardEffects): string[] => {
    const now = columns(record(effects).csv);
    return Object.keys(base).filter((name) => now[name]!.join() !== base[name]!.join());
  };
  const RAW_ACCEL = ['accel_x_raw_g', 'accel_y_raw_g', 'accel_z_raw_g'];
  const GYRO = ['gyro_x_dps', 'gyro_y_dps', 'gyro_z_dps'];
  const COMPENSATED = ['accel_lat_comp_g', 'accel_lon_comp_g', 'road_grade_pct', 'kamm_index'];
  const IMU = [...RAW_ACCEL, ...COMPENSATED, ...GYRO];
  const SPEED = ['speed_kmh', 'speed_ms'];
  /** LABSIS takes the change in speed out of the slope. */
  const SLOPE = ['accel_lon_comp_g', 'road_grade_pct', 'kamm_index'];
  const PLACE = ['lat', 'lon', 'distance_cum_km', 'heading_deg'];

  it.each<[string, BoardEffects, string[]]>([
    ['noise', { imuNoise: 1 }, IMU],
    ['offset', { imuOffset: TYPICAL_EFFECTS.imuOffset }, IMU],
    ['scale', { imuScale: 0.03 }, IMU],
    ['resolution', { imuResolution: true }, IMU],
    ['tilt', { tiltDeg: TYPICAL_EFFECTS.tiltDeg }, IMU],
    ['position drift', { gpsDriftM: 2 }, PLACE],
    ['speed delay', { gpsSpeedDelaySec: 0.4 }, [...SPEED, ...SLOPE, 'distance_cum_km', 'heading_deg']],
    ['speed steps', { gpsSpeedSteps: true }, [...SPEED, ...SLOPE, 'distance_cum_km', 'heading_deg']],
    ['tunnel', { tunnels: [{ fromSec: 20, toSec: 30 }] }, [...PLACE, ...SPEED, ...SLOPE]],
    ['repeated times', { repeatedTimes: 0.05 }, [...PLACE, ...SPEED, ...SLOPE, 'timestamp', 'timestamp_ms', 'elapsed_s', 'dt_s']],
  ])('%s changes only what it should', (_, effects, allowed) => {
    const names = changed(effects);
    expect(names.length).toBeGreaterThan(0);
    expect(names.filter((name) => !allowed.includes(name))).toEqual([]);
  });

  it('leaves the other values of the app as they were', () => {
    const perfect = errorsOf(PERFECT);
    const drift = errorsOf(record({ gpsDriftM: 2 }));
    expect(drift.positionM).toBeGreaterThan(0.5);
    expect([drift.speedMs, drift.accelLonG, drift.accelLatG]).toEqual([perfect.speedMs, perfect.accelLonG, perfect.accelLatG]);
    const noise = errorsOf(record({ imuNoise: 1 }));
    expect(noise.accelLatG).toBeGreaterThan(0.01);
    expect([noise.speedMs, noise.positionM]).toEqual([perfect.speedMs, perfect.positionM]);
  });

  it('a gap takes rows away and changes none of the others', () => {
    const { reports } = record({ gaps: [{ fromSec: 20, toSec: 30 }] });
    expect(PERFECT.reports.length - reports.length).toBe(50);
    expect(PERFECT.reports).toEqual(expect.arrayContaining([reports[0], reports[99], reports[150]]));
    const { samplesIso } = runTelemetryPipeline(record({ gaps: [{ fromSec: 20, toSec: 30 }] }).csv);
    expect(samplesIso.filter((s) => s.isGap)).toHaveLength(1);
  });

  it('a tunnel sends zeros, as the firmware does', () => {
    const { reports, csv } = record({ tunnels: [{ fromSec: 20, toSec: 30 }] });
    const inside = reports.filter((r) => r.fixSec >= 20 && r.fixSec < 30);
    expect(inside.every((r) => r.lat === 0 && r.lon === 0 && r.speedKmh === 0 && !r.hasFix)).toBe(true);
    expect(runTelemetryPipeline(csv).summary.dataQuality.estimatedSpeedRows).toBe(50);
  });

  it('a repeated time is repaired and keeps its row', () => {
    const trip = record({ repeatedTimes: 0.05 });
    const times = trip.reports.map((r) => r.fixSec);
    const repeats = times.filter((t, i) => i > 0 && t === times[i - 1]).length;
    expect(repeats).toBeGreaterThan(0);
    const { summary } = runTelemetryPipeline(trip.csv);
    expect(summary.sampleCount).toBe(trip.reports.length);
    expect(summary.dataQuality.repairedTimestampCount).toBeGreaterThan(0);
  });
});

describe('the board', () => {
  const parked = moveAlongRoad(FLAT, constant(0, 10), VIRTUAL_CAR);
  const mean = (reports: BoardReport[], axis: 0 | 1 | 2): number =>
    reports.reduce((sum, r) => sum + r.accelG[axis], 0) / reports.length;

  it('averages the 40 samples of each 200 ms', () => {
    const { motion, reports } = PERFECT;
    const r = reports[200]!;
    const own = motion.body.fx.subarray(r.motionIndex - 39, r.motionIndex + 1);
    expect(r.accelG[1]).toBeCloseTo(own.reduce((a, b) => a + b, 0) / 40 / G, 9);
    expect(r.fixSec).toBeCloseTo(40.2, 9);
  });

  it('uses the axes of LABSIS: X right, Y forward, Z up', () => {
    const { motion } = record({}, 1, VIRTUAL_CAR);
    const left = motion.ay.indexOf(Math.max(...motion.ay));
    const r = recordTrip(motion, DEFAULT_ORIGIN).find((x) => x.motionIndex >= left)!;
    expect(r.accelG[0]).toBeLessThan(-0.2);
    expect(r.gyroDps[2]).toBeGreaterThan(5);
    expect(r.accelG[2]).toBeCloseTo(1, 1);
  });

  it('reads gravity on its axes when it is tilted', () => {
    const at = (roll: number, pitch: number, yaw: number) =>
      recordTrip(parked, DEFAULT_ORIGIN, { tiltDeg: { roll, pitch, yaw } });
    expect(mean(at(0, 10, 0), 1)).toBeCloseTo(-Math.sin(10 * DEG), 9);
    expect(mean(at(10, 0, 0), 0)).toBeCloseTo(-Math.sin(10 * DEG), 9);
    expect(mean(at(10, 10, 0), 2)).toBeCloseTo(Math.cos(10 * DEG) ** 2, 9);
    expect(mean(at(0, 0, 30), 2)).toBeCloseTo(1, 9);
  });

  it('has the noise it was given, after the average', () => {
    const moving = moveAlongRoad(buildRoad([{ kind: 'straight', lengthM: 3000 }]), constant(10, 240), RIGID);
    const reports = recordTrip(moving, DEFAULT_ORIGIN, { imuNoise: 1 }, 3);
    const sigma = Math.sqrt(reports.reduce((sum, r) => sum + r.accelG[0] ** 2, 0) / reports.length);
    expect(Math.abs(sigma / 0.02 - 1)).toBeLessThan(0.1);
  });

  it('saturates at 8 g and 1000 °/s', () => {
    const moved = moveAlongRoad(FLAT, constant(0, 1), VIRTUAL_CAR);
    moved.body.fz.fill(12 * G);
    moved.body.wz.fill(-1500 * DEG);
    const [r] = recordTrip(moved, DEFAULT_ORIGIN, { imuResolution: true });
    expect(r!.accelG[2]).toBeCloseTo(8, 9);
    expect(r!.gyroDps[2]).toBeCloseTo(-1000, 9);
  });

  it('cuts the speed like the firmware', () => {
    const at = (kmh: number): number =>
      recordTrip(moveAlongRoad(FLAT, constant(kmh / 3.6, 1), RIGID), DEFAULT_ORIGIN, { gpsSpeedSteps: true })[1]!.speedKmh;
    // 26.99 knots become 26.9, which are 49.81 km/h
    expect(at(49.99)).toBe(49.8);
    expect(at(1.1)).toBe(0);
  });
});

describe('the file', () => {
  it('says that it is synthetic, wherever a name can be read', () => {
    const { metadata, sessionVehicleMeta } = runTelemetryPipeline(PERFECT.csv);
    expect(metadata['synthetic']).toBe('true');
    expect(sessionVehicleMeta?.sessionId).toMatch(/^SYNTHETIC/);
    expect(sessionVehicleMeta?.driver).toMatch(/^SYNTHETIC/);
    expect(sessionVehicleMeta?.vehicle).toMatch(/^SYNTHETIC/);
  });

  it('stays near the origin, far from any land', () => {
    for (const r of PERFECT.reports) {
      expect(Math.abs(r.lat - DEFAULT_ORIGIN.lat)).toBeLessThan(0.05);
      expect(Math.abs(r.lon - DEFAULT_ORIGIN.lon)).toBeLessThan(0.05);
    }
  });

  it('is the same for the same seed only', () => {
    expect(record(TYPICAL_EFFECTS, 7).csv).toBe(record(TYPICAL_EFFECTS, 7).csv);
    expect(record(TYPICAL_EFFECTS, 8).csv).not.toBe(record(TYPICAL_EFFECTS, 7).csv);
  });

  it('gets a grade with every error of a typical board', () => {
    const road = buildRoad([...BLOCK, ...BLOCK, ...BLOCK, ...BLOCK, ...BLOCK, ...BLOCK]);
    const { csv } = makeVirtualTrip({ roadName: 'long', road, profile: DRIVER_PROFILES.calm, seed: 1, effects: TYPICAL_EFFECTS });
    const { summary, kammLimits } = runTelemetryPipeline(csv);
    expect(summary.isSufficientData).toBe(true);
    expect(summary.dataQuality.gradeWithheldReasons).toEqual([]);
    expect(summary.dataQuality.rejectedRows).toEqual({ incompleteRow: 0, invalidValue: 0, spike: 0 });
    // The limits that LABSIS wrote are those of the app for the same car
    expect(Number(columns(csv)['limit_lat_g']![0])).toBe(kammLimits.latLimit);
  });

  it('can leave the calibration out', () => {
    const { reports } = record({ tiltDeg: { roll: 5, pitch: 5, yaw: 0 } });
    const raw = columns(exportLabsisCsv(reports, { name: 'raw', seed: 1, vehicle: RIGID }, { compensation: 'none' }));
    expect(raw['accel_lat_comp_g']).toEqual(raw['accel_x_raw_g']);
    expect(raw['accel_lon_comp_g']).toEqual(raw['accel_y_raw_g']);
  });
});

describe('LABSIS', () => {
  const path = (id: string): string => resolve(process.cwd(), `tmp/csv/session_TRIP_20261117_${id}_telemetry.csv`);

  it.skipIf(!existsSync(path('172131'))).each(['172131', '175207'])('gives back the calculated columns of trip %s', (id) => {
    const recorded = columns(readFileSync(path(id), 'utf-8'));
    const at = (name: string, i: number): number => Number(recorded[name]![i]);
    const reports = recorded['lat']!.map((_, i): BoardReport => ({
      fixSec: (at('timestamp_ms', i) - at('timestamp_ms', 0)) / 1000,
      motionIndex: 0,
      lat: at('lat', i),
      lon: at('lon', i),
      hasFix: at('lat', i) !== 0,
      speedKmh: at('speed_kmh', i),
      accelG: [at('accel_x_raw_g', i), at('accel_y_raw_g', i), at('accel_z_raw_g', i)],
      gyroDps: [at('gyro_x_dps', i), at('gyro_y_dps', i), at('gyro_z_dps', i)],
    }));
    const vehicle = resolveVehicleSpecs(null, { payloadKg: at('payload_kg', 0) }, null, {
      curbMassKg: at('curb_weight_kg', 0),
      powerHp: at('power_hp', 0),
    });
    const copy = columns(exportLabsisCsv(reports, { name: 'copy', seed: 0, vehicle }));
    expect(Object.keys(copy)).toEqual(Object.keys(recorded));
    for (const name of ['elapsed_s', 'dt_s', 'speed_ms', 'distance_cum_km', 'heading_deg', 'accel_lat_comp_g', 'accel_lon_comp_g', 'road_grade_pct']) {
      const wrong = copy[name]!.filter((value, i) => Number(value) !== at(name, i));
      expect(wrong.length, name).toBe(0);
    }
  });
});

describe('the study', () => {
  it('says how many trips are behind each conclusion', () => {
    const text = readFileSync(resolve(process.cwd(), 'docs/VIRTUAL_STUDY.md'), 'utf-8');
    const parts = text.split(/^## /m).filter((part) => /^[1-4]\./.test(part));
    expect(parts).toHaveLength(4);
    for (const part of parts) expect(part).toMatch(/^\d+ (trips|crossings|gradings)/m);
    expect(text).toContain('issue 35');
  });
});
