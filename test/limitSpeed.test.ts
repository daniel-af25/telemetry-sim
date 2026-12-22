/**
 * Issue #89: the highest speed the car could hold at each point of the route
 * (`src/core/limitSpeed.ts`). Recorded trips are not committed: without them their tests are skipped.
 *
 * Run:
 *   npx vitest run test/limitSpeed.test.ts
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createInterpolator } from '../src/core/interpolator.ts';
import { computeDynamicKammLimits } from '../src/core/kamm.ts';
import {
  brakeAccel,
  compareWithSimulation,
  cornerSpeed,
  driveAccel,
  limitGrip,
  limitUsePct,
  resolveLimitCar,
  simulatedTrack,
  simulateLimitSpeed,
  solveLimitSpeed,
  type LimitCar,
  type LimitGrip,
  type LimitSpeedInput,
  type LimitSpeedResult,
} from '../src/core/limitSpeed.ts';
import { resolveVehicleSpecs } from '../src/core/vehicleSpecs.ts';
import { processCsvToTrack } from '../src/workers/telemetry.worker.ts';
import { driveRoad, roadOfPieces, roadWithCorners, type Drive } from './fixtures/limitTrips.ts';

const G = 9.80665;
const DRY: LimitGrip = { surfaceG: 0.95, mode: null };
/** Nothing but tyres: no drag, no rolling resistance, power without end. */
const IDEAL: LimitCar = {
  massKg: 1500,
  wheelPowerW: 1e9,
  dragAreaM2: 0,
  rollingResistance: 0,
  drivetrain: 'AWD',
  frontWeightRatio: 0.6,
  cgHeightM: 0.53,
  wheelbaseM: 2.65,
};
const REAL: LimitCar = {
  ...IDEAL,
  wheelPowerW: 100_000,
  dragAreaM2: 0.68,
  rollingResistance: 0.0125,
  drivetrain: 'FWD',
};
const FREE = { entryMs: Infinity, exitMs: Infinity };

/** Every metre, unless told otherwise. */
function road(lengthM: number, curvatureAt: (m: number) => number, grade = 0, step = 1) {
  const distM = Array.from({ length: Math.round(lengthM / step) + 1 }, (_, i) => i * step);
  return { distM, curvature: distM.map(curvatureAt), grade: distM.map(() => grade) };
}

const WINDING = road(900, (m) => (Math.sin(m / 40) ** 3) / 18, 0, 2.5);

describe('closed-form cases', () => {
  it.each([15, 50, 200])('holds sqrt(grip g R) on a circle of %i m, within 1%', (radius) => {
    const speed = Math.sqrt(0.95 * G * radius);
    for (const car of [IDEAL, REAL]) {
      const { speedMs } = solveLimitSpeed(road(400, () => 1 / radius), car, DRY, FREE);
      for (const v of speedMs.slice(20)) expect(Math.abs(v / speed - 1)).toBeLessThan(0.01);
    }
  });

  it('brakes from a straight into a corner where the analytic solution does', () => {
    const cornerM = 300;
    const radius = 30;
    const entryMs = 40;
    const shape = road(400, (m) => (m >= cornerM ? 1 / radius : 0), 0, 2.5);
    // Entering at 40 m/s with no power, the car rolls until it has to brake
    const { speedMs } = solveLimitSpeed(shape, { ...IDEAL, wheelPowerW: 0 }, DRY, { entryMs, exitMs: Infinity });
    const cornerSq = 0.95 * G * radius;
    const brakingM = (entryMs ** 2 - cornerSq) / (2 * 0.95 * G);
    const firstBraked = shape.distM[speedMs.findIndex((v) => v < entryMs - 1e-3)]!;
    // The step into the corner already counts as corner
    expect(Math.abs(firstBraked - (cornerM - brakingM))).toBeLessThan(2 * 2.5);
    const at200 = speedMs[80]!;
    expect(at200).toBeCloseTo(entryMs, 3);
    const at280 = speedMs[112]!;
    expect(at280 ** 2).toBeCloseTo(cornerSq + 2 * 0.95 * G * (cornerM - 280 - 2.5), 1);
  });

  it('accelerates with constant power as v³ = v0³ + 3 P s / m', () => {
    const { speedMs } = solveLimitSpeed(road(500, () => 0), { ...IDEAL, wheelPowerW: 90_000 }, DRY, {
      entryMs: 15,
      exitMs: Infinity,
    });
    const expected = Math.cbrt(15 ** 3 + (3 * 90_000 * 500) / 1500);
    expect(Math.abs(speedMs[500]! / expected - 1)).toBeLessThan(0.005);
  });

  it('pulls away with the weight on the driven wheels only', () => {
    const flat = { curvature: 0, grade: 0 };
    const pull = (drivetrain: LimitCar['drivetrain']) => driveAccel({ ...IDEAL, drivetrain }, flat, DRY, 5) / G;
    const shift = (0.95 * 0.53) / 2.65;
    expect(pull('AWD')).toBeCloseTo(0.95, 6);
    expect(pull('FWD')).toBeCloseTo((0.95 * 0.6) / (1 + shift), 6);
    expect(pull('RWD')).toBeCloseTo((0.95 * 0.4) / (1 - shift), 6);
  });
});

describe('the friction ellipse', () => {
  /** Tyre force along and across the road for every step, as a share of the grip. */
  function peakUse(speedMs: Float64Array, shape: typeof WINDING, car: LimitCar): number {
    let peak = 0;
    for (let i = 1; i < speedMs.length; i++) {
      const [v0, v1] = [speedMs[i - 1]!, speedMs[i]!];
      const accel = (v1 ** 2 - v0 ** 2) / (2 * (shape.distM[i]! - shape.distM[i - 1]!));
      for (const [v, k] of [[v0, shape.curvature[i - 1]!], [v1, shape.curvature[i]!]] as const) {
        const drag = (0.5 * 1.2 * car.dragAreaM2 * Math.max(v0, v1) ** 2) / car.massKg;
        const tyres = accel < 0 ? Math.max(0, -accel - drag) : accel;
        peak = Math.max(peak, Math.hypot(tyres, v ** 2 * k) / (0.95 * G));
      }
    }
    return peak;
  }

  it('is never left, at either end of any step', () => {
    for (const car of [IDEAL, REAL]) {
      const { speedMs } = solveLimitSpeed(WINDING, car, DRY, FREE);
      const use = peakUse(speedMs, WINDING, car);
      expect(use).toBeLessThanOrEqual(1 + 1e-3);
      expect(use).toBeGreaterThan(0.98);
    }
  });

  it('would be left if braking ignored the corner', () => {
    // The same passes with all of the grip along the road
    const speedMs = Float64Array.from(WINDING.curvature, (curvature) =>
      Math.min(60, cornerSpeed({ curvature, grade: 0 }, DRY)),
    );
    for (let i = speedMs.length - 2; i >= 0; i--) {
      speedMs[i] = Math.min(speedMs[i]!, Math.sqrt(speedMs[i + 1]! ** 2 + 2 * 2.5 * 0.95 * G));
    }
    expect(peakUse(speedMs, WINDING, IDEAL)).toBeGreaterThan(1.1);
    const right = solveLimitSpeed(WINDING, IDEAL, DRY, FREE).speedMs;
    expect(right.some((v, i) => v < speedMs[i]! - 0.5)).toBe(true);
  });

  it.each([0.95, 0.55, 0.25, 0.15])('holds on steep winding slopes too, up and down, at grip %d', (surfaceG) => {
    const limits: LimitGrip[] = [
      { surfaceG, mode: null },
      limitGrip(computeDynamicKammLimits({ ...SPECS, surfaceGrip: surfaceG }, 'road'), 'mode'),
    ];
    for (const grip of limits) {
      const most = grip.mode ?? { accelG: surfaceG, brakeG: surfaceG, latG: surfaceG };
      for (const drivetrain of ['FWD', 'RWD', 'AWD'] as const) {
        for (let k = 0; k < 12; k++) {
          const car = { ...REAL, drivetrain };
          const shape = road(600, (m) => Math.sin(m / (18 + 4 * k)) ** 3 / (10 + 6 * k), 0, 2.5);
          const grade = shape.distM.map((m) => 0.18 * Math.sin(m / 70 + k));
          const { speedMs, impassable } = solveLimitSpeed({ ...shape, grade }, car, grip, FREE);
          for (let i = 1; i < speedMs.length; i++) {
            if (impassable[i - 1] || impassable[i]) continue;
            const [v0, v1] = [speedMs[i - 1]!, speedMs[i]!];
            const slope = (grade[i - 1]! + grade[i]!) / 2;
            const cos = 1 / Math.hypot(1, slope);
            const drag = (0.6 * car.dragAreaM2 * Math.max(v0, v1) ** 2) / car.massKg;
            const others = drag + G * cos * slope;
            const accel = (v1 ** 2 - v0 ** 2) / 5;
            const braking = Math.max(0, -accel - others);
            const driving = Math.max(0, accel + others + G * cos * car.rollingResistance);
            for (const [v, j] of [[v0, i - 1], [v1, i]] as const) {
              const lat = v ** 2 * Math.abs(shape.curvature[j]!);
              for (const [force, axisG] of [[braking, most.brakeG], [driving, most.accelG]] as const) {
                if (force === 0) continue;
                expect(Math.hypot(force / (axisG * G), lat / (most.latG * G))).toBeLessThan(1 + 1e-3 + (1 / cos - 1));
              }
            }
          }
        }
      }
    }
  });

  it('leaves 60% along the road when cornering takes 80%', () => {
    const v = 10;
    const point = { curvature: (0.8 * 0.95 * G) / v ** 2, grade: 0 };
    expect(brakeAccel(IDEAL, point, DRY, v)).toBeCloseTo(0.6 * 0.95 * G, 6);
    expect(driveAccel(IDEAL, point, DRY, v)).toBeCloseTo(0.6 * 0.95 * G, 6);
  });
});

describe('monotony', () => {
  const HILLY = { ...WINDING, grade: WINDING.distM.map((m) => 0.12 * Math.sin(m / 90)) };
  const ends = { entryMs: 8, exitMs: 3 };
  const solve = (car: LimitCar, grip: LimitGrip) => solveLimitSpeed(HILLY, car, grip, ends).speedMs;
  const expectNowhereFaster = (slow: Float64Array, fast: Float64Array) =>
    slow.forEach((v, i) => expect(v).toBeLessThanOrEqual(fast[i]! + 1e-5));

  it.each(['FWD', 'RWD', 'AWD'] as const)('less grip is nowhere faster (%s)', (drivetrain) => {
    const car = { ...REAL, drivetrain };
    let faster = solve(car, { surfaceG: 1.2, mode: null });
    for (let surfaceG = 1.1; surfaceG > 0.05; surfaceG -= 0.1) {
      const slower = solve(car, { surfaceG, mode: null });
      expectNowhereFaster(slower, faster);
      faster = slower;
    }
  });

  it.each(['road', 'competition'] as const)('less grip is nowhere faster within the limits of the mode (%s)', (mode) => {
    const gripFor = (surfaceGrip: number) =>
      limitGrip(computeDynamicKammLimits({ ...SPECS, surfaceGrip }, mode), 'mode');
    let faster = solve(REAL, gripFor(1.1));
    for (const surfaceG of [0.95, 0.8, 0.55, 0.4, 0.25, 0.1]) {
      const slower = solve(REAL, gripFor(surfaceG));
      expectNowhereFaster(slower, faster);
      faster = slower;
    }
  });

  it('a little less grip is nowhere faster on any slope and in any corner', () => {
    for (let k = 0; k < 12; k++) {
      const shape = road(500, (m) => Math.sin(m / (15 + 5 * k)) ** 3 / (8 + 9 * k), 0, 2.5);
      const hilly = { ...shape, grade: shape.distM.map((m) => 0.2 * Math.sin(m / 60 + k)) };
      let faster: Float64Array | null = null;
      for (let surfaceG = 0.6; surfaceG > 0.1; surfaceG -= 0.02) {
        const slower: Float64Array = solveLimitSpeed(hilly, REAL, { surfaceG, mode: null }, FREE).speedMs;
        if (faster) expectNowhereFaster(slower, faster);
        faster = slower;
      }
    }
  });

  it('more power is nowhere slower', () => {
    let slower = solve({ ...REAL, wheelPowerW: 20_000 }, DRY);
    for (const wheelPowerW of [40_000, 80_000, 160_000, 320_000]) {
      const faster = solve({ ...REAL, wheelPowerW }, DRY);
      expectNowhereFaster(slower, faster);
      slower = faster;
    }
  });
});

describe('slope', () => {
  const along = (grade: number, ends: { entryMs: number; exitMs: number }) =>
    solveLimitSpeed(road(400, () => 0, grade), REAL, DRY, ends).speedMs;

  it('makes the car slower uphill and longer to stop downhill', () => {
    const start = { entryMs: 5, exitMs: Infinity };
    expect(along(0.1, start)[200]!).toBeLessThan(along(0, start)[200]! - 0.5);
    expect(along(-0.1, start)[200]!).toBeGreaterThan(along(0, start)[200]! + 0.5);
    const stop = { entryMs: Infinity, exitMs: 1 };
    // A lower speed 40 m before the stop means that braking takes longer
    expect(along(-0.1, stop)[360]!).toBeLessThan(along(0, stop)[360]! - 0.5);
    const mode: LimitGrip = { surfaceG: 0.25, mode: { accelG: 0.13, brakeG: 0.15, latG: 0.12 } };
    const flat = { curvature: 0, grade: 0 };
    expect(brakeAccel(REAL, { ...flat, grade: -0.1 }, mode, 10)).toBeLessThan(
      brakeAccel(REAL, flat, mode, 10),
    );
  });

  it('says where an icy slope cannot be held, and stays finite', () => {
    const ice: LimitGrip = { surfaceG: 0.1, mode: null };
    const { speedMs, impassable } = solveLimitSpeed(road(100, () => 0, 0.2), REAL, ice, { entryMs: 5, exitMs: 5 });
    expect(impassable.some((flag) => flag === 1)).toBe(true);
    expect(speedMs.every((v) => Number.isFinite(v) && v > 0)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Trips
// ---------------------------------------------------------------------------

const SPECS = resolveVehicleSpecs(
  { weight_kg: 1400, power_hp: 150, drivetrain: 'FWD', body_style: 'Hatchback', segment: 'Compact', drag_cd: 0.3 },
  { payloadKg: 100 },
);

function simulate(drive: Drive, input: Partial<LimitSpeedInput> = {}): LimitSpeedResult {
  return simulateLimitSpeed({
    track: drive.track,
    gradePct: null,
    unknownRows: [],
    vehicleSpecs: SPECS,
    kammLimits: computeDynamicKammLimits(SPECS, 'road'),
    ...input,
  });
}

const RADII = [25, 60, 15, 100, 40, 20, 150, 30];
const ROAD = roadWithCorners(RADII);
const NOISY = { driftM: 5, gyroNoiseDps: 0.9, gyroOffsetDps: 0.3 };

/** The error of the corner speed at every corner, as a share. */
function cornerErrors(drive: Drive): number[] {
  const { road: found } = simulate(drive);
  // The driven distance starts at zero, as the true one
  return ROAD.corners.map(({ atM, radiusM }) => {
    const near = [...found.curvature].filter((_, i) => Math.abs(found.distM[i]! - atM) < radiusM * 0.6 + 5);
    return Math.sqrt(1 / radiusM / Math.max(...near.map(Math.abs))) - 1;
  });
}

const rms = (values: number[]): number =>
  Math.sqrt(values.reduce((sum, v) => sum + v * v, 0) / values.length);

describe('the recorded route', () => {
  it('finds the corner speeds within the margin of the README despite the errors of GPS and gyro', () => {
    for (const [speedMs, margin] of [[10, 0.07], [4, 0.12]] as const) {
      const errors = Array.from({ length: 6 }, (_, seed) =>
        cornerErrors(driveRoad(ROAD, { ...NOISY, speedMs, seed: seed + 1 })),
      ).flat();
      expect(rms(errors)).toBeLessThan(0.05);
      const sorted = errors.map(Math.abs).sort((a, b) => a - b);
      expect(sorted[Math.floor(0.95 * sorted.length)]).toBeLessThan(margin);
    }
    expect(rms(cornerErrors(driveRoad(ROAD)))).toBeLessThan(0.02);
  });

  it('does not flatten junction turns, and changes smoothly with the radius', () => {
    const cornerSpeedFor = (radiusM: number): number => {
      const turn = roadWithCorners([radiusM]);
      const { corners } = simulate(driveRoad(turn, { speedMs: 5 }));
      return corners[0]!.simulated.physical.lowestMs;
    };
    // The margins of the README. The gentle start and end of so short a turn leave little of it.
    for (const [radiusM, margin] of [[7, 0.15], [8, 0.12], [10, 0.08], [12, 0.08]] as const) {
      expect(cornerSpeedFor(radiusM) / Math.sqrt(0.95 * G * radiusM) - 1).toBeLessThan(margin);
    }
    let before = cornerSpeedFor(8);
    for (let radiusM = 9; radiusM <= 40; radiusM++) {
      const speed = cornerSpeedFor(radiusM);
      expect(Math.abs(speed / before - 1)).toBeLessThan(0.12);
      before = speed;
    }
  });

  /** Errors of the corner speed in one piece of a road, which starts at another place in every run. */
  function pieceErrors(
    pieces: readonly (readonly [lengthM: number, curvature: number])[],
    piece: number,
    speedMs: number,
  ): number[] {
    return Array.from({ length: 20 }, (_, seed) => {
      const all = [[116 + (seed % 10) / 2, 0] as const, ...pieces, [150, 0] as const];
      const startM = all.slice(0, piece + 1).reduce((sum, [lengthM]) => sum + lengthM, 0);
      const [lengthM, curvature] = pieces[piece]!;
      const { road: found } = simulate(driveRoad(roadOfPieces(all), { ...NOISY, speedMs, seed: seed + 1 }));
      const inside = [...found.curvature].filter(
        (_k, i) => found.distM[i]! >= startM && found.distM[i]! <= startM + lengthM,
      );
      return Math.sqrt(Math.abs(curvature) / Math.max(...inside.map(Math.abs))) - 1;
    }).sort((a, b) => a - b);
  }

  it('does not flatten a short gentle bend', () => {
    const errors = pieceErrors([[30, 1 / 300]], 0, 10);
    expect(errors[10]!).toBeLessThan(0.08);
    expect(errors[19]!).toBeLessThan(0.4);
  });

  it('does not lose the entry of a roundabout, where opposite turns follow each other', () => {
    const errors = pieceErrors([[10, -1 / 20], [30, 1 / 20], [10, -1 / 20]], 0, 7);
    expect(errors[10]!).toBeLessThan(0.2);
    expect(errors[19]!).toBeLessThan(0.35);
  });

  it('marks a corner whose speed is set by a stop nearby, and no other', () => {
    const stopM = ROAD.corners[0]!.atM - 32;
    const { corners } = simulate(driveRoad(ROAD, { stop: { atM: stopM, sec: 5 } }));
    const [near] = corners;
    expect(near).toMatchObject({ isHeldBack: { physical: true, mode: true } });
    const free = simulate(driveRoad(ROAD)).corners[0]!;
    expect(near!.simulated.physical.lowestMs).toBeLessThan(0.97 * free.simulated.physical.lowestMs);
    for (const corner of corners.slice(1)) expect(corner.isHeldBack).toEqual({ physical: false, mode: false });
  });

  it('finds the corners, with the recorded and the simulated speed and time', () => {
    const { corners } = simulate(driveRoad(ROAD, NOISY));
    expect(corners.map(({ kind }) => kind)).toEqual(RADII.map((_, i) => (i % 2 === 0 ? 'left' : 'right')));
    for (const { recorded, simulated, isPartial } of corners) {
      expect(isPartial).toBe(false);
      expect(recorded.lowestMs).toBeCloseTo(10, 1);
      expect(simulated.mode.lowestMs).toBeLessThanOrEqual(simulated.physical.lowestMs);
      expect(simulated.physical.sec).toBeLessThanOrEqual(simulated.mode.sec);
    }
    const tight = corners[2]!.simulated.physical.lowestMs;
    expect(Math.abs(tight / Math.sqrt(0.95 * G * 15) - 1)).toBeLessThan(0.1);
  });

  it('never makes the limit of the mode faster than the physical one', () => {
    const { levels } = simulate(driveRoad(ROAD, NOISY));
    levels.mode.speedMs.forEach((v, i) => expect(v).toBeLessThanOrEqual(levels.physical.speedMs[i]! + 1e-5));
  });

  it('stops where the driver stopped, for as long', () => {
    const drive = driveRoad(ROAD, { stop: { atM: 60, sec: 12 } });
    const { levels, road: found, recordedKnownSec } = simulate(drive);
    const row = drive.track.speedMs.findIndex((v) => v === 0);
    const { rowSec, rowSpeedMs, rowLimitMs } = levels.physical;
    expect(rowSpeedMs[row]).toBeLessThan(0.6);
    expect(rowLimitMs[row + 20]).toBeNaN();
    const last = drive.track.speedMs.findLastIndex((v) => v === 0);
    expect(rowSec[last]! - rowSec[row]!).toBeCloseTo(drive.track.t[last]! - drive.track.t[row]!, 6);
    expect(found.starts).toHaveLength(2);
    expect(levels.physical.knownSec).toBeLessThan(recordedKnownSec);
    // It brakes for the stop and does not fly past it
    const before = found.distM.findIndex((m) => m > 50);
    expect(levels.physical.speedMs[before]).toBeLessThan(Math.sqrt(2 * 1.05 * G * 12));
  });

  it.each([
    ['tunnel', { tunnel: { fromM: 40, toM: 90 } }],
    ['recording gap', { gap: { fromM: 40, toM: 90 } }],
  ])('knows no limit in a %s, and passes its edges at the recorded speed at most', (_name, hole) => {
    const drive = driveRoad(ROAD, hole);
    const { levels, road: found } = simulate(drive);
    const inside = [...found.distM].filter((m) => m > 45 && m < 85);
    if ('tunnel' in hole) {
      expect(inside).toHaveLength(0);
      expect(found.knownM).toBeLessThan(found.totalM - 40);
      const row = drive.placeM.findIndex((m) => m > 65);
      expect(levels.physical.rowLimitMs[row]).toBeNaN();
    }
    const second = found.starts[1]!;
    for (const i of [second - 1, second]) expect(levels.physical.speedMs[i]).toBeLessThanOrEqual(10 + 1e-6);
  });

  it('knows no limit where the data is faulty or the gyro contradicts the GPS', () => {
    const drive = driveRoad(ROAD, NOISY);
    const { levels } = simulate(drive, { unknownRows: [{ startRow: 50, endRow: 80 }] });
    expect(levels.mode.rowLimitMs.slice(50, 81).every(Number.isNaN)).toBe(true);
    const missing = Float32Array.from(drive.track.omegaZ).fill(Number.NaN, 50, 81);
    const without = simulate({ ...drive, track: { ...drive.track, omegaZ: missing } });
    expect(without.levels.mode.rowLimitMs.slice(50, 81).every(Number.isNaN)).toBe(true);

    // A dead gyro would turn every corner into a straight
    const dead = simulate(driveRoad(ROAD, { driftM: 5, deadGyro: true }));
    for (const { atM } of ROAD.corners) {
      expect([...dead.road.distM].some((m) => Math.abs(m - atM) < 5)).toBe(false);
    }
  });

  it('survives a route of a few metres, a parked car and an empty track', () => {
    const drive = driveRoad(ROAD);
    const cut = (rows: number): Drive => {
      const part = Object.entries(drive.track).map(([key, value]) => [
        key,
        typeof value === 'number' ? rows : value.slice(0, rows),
      ]);
      return { placeM: [], track: Object.fromEntries(part) };
    };
    const short = simulate(cut(3));
    expect(short.road.knownM).toBeCloseTo(4, 3);
    expect(short.levels.physical.speedMs.every((v) => v > 0 && v <= 15)).toBe(true);
    for (const rows of [0, 1]) expect(simulate(cut(rows)).road.knownM).toBe(0);
    const parked = cut(40);
    parked.track.speedMs.fill(0);
    const still = simulate(parked);
    expect(still.road.distM).toHaveLength(0);
    expect([...still.levels.mode.rowSec]).toEqual([...parked.track.t]);
  });

  it('uses the slope only when it is given', () => {
    const drive = driveRoad(ROAD);
    const uphill = new Float32Array(drive.track.length).fill(10);
    const flat = simulate(drive);
    const steep = simulate(drive, { gradePct: uphill });
    expect(flat.road.usesSlope).toBe(false);
    expect(steep.levels.physical.knownSec).toBeGreaterThan(flat.levels.physical.knownSec);
  });

  it('counts the road where the recorded speed was above the limit', () => {
    const drive = driveRoad(ROAD, { speedMs: 11 });
    const onIce = computeDynamicKammLimits({ ...SPECS, surfaceGrip: 0.25 }, 'road');
    expect(simulate(drive).levels.physical.exceededM).toBe(0);
    expect(simulate(drive, { kammLimits: onIce }).levels.physical.exceededM).toBeGreaterThan(50);
  });
});

describe('the car', () => {
  it('takes the drag coefficient of the catalog, and names every estimate', () => {
    const { car, estimates } = resolveLimitCar(SPECS);
    expect(car.massKg).toBe(1500);
    expect(car.dragAreaM2).toBeCloseTo(0.3 * 2.22, 6);
    expect(car.wheelPowerW).toBeCloseTo(150 * 745.7 * 0.875, 3);
    expect(estimates.map(({ value }) => value)).toEqual([
      'frontalArea', 'drivelineEfficiency', 'rollingResistance', 'geometry',
    ]);
    const impossible = resolveLimitCar({ ...SPECS, dragCd: 166.6, bodyStyle: 'Truck', segment: 'Fullsize Pickup' });
    expect(impossible.car.dragAreaM2).toBeCloseTo(0.4 * 3.33, 6);
    expect(impossible.estimates[0]!.value).toBe('dragCoefficient');
  });
});

describe('the simulated car as a ghost', () => {
  const drive = driveRoad(ROAD, { stop: { atM: 200, sec: 10 } });
  const { levels, recordedKnownSec, road: found } = simulate(drive);
  const ghost = simulatedTrack(drive.track, levels.physical, SPECS);

  it('gains exactly the time that the simulation saves', () => {
    const { totalTimeSec, totalMovingTimeSec, profile } = compareWithSimulation(drive.track, ghost, found);
    expect(totalTimeSec).toBeCloseTo(recordedKnownSec - levels.physical.knownSec, 2);
    expect(totalMovingTimeSec).toBeCloseTo(totalTimeSec, 6);
    expect(profile.starts).toHaveLength(2);
    const same = compareWithSimulation(drive.track, drive.track, found);
    expect(same.totalTimeSec).toBeCloseTo(0, 6);
    expect(Math.max(...same.profile.timeSec.map(Math.abs))).toBeLessThan(1e-6);
  });

  it('starts side by side again after every stop, and waits at the end of a stretch', () => {
    const comparison = compareWithSimulation(drive.track, ghost, found);
    const [first, second] = found.stretches;
    const stopSec = drive.track.t[first!.toRow]!;
    expect(comparison.at(stopSec).ghostSec).toBeCloseTo(ghost.t[first!.toRow]!, 6);
    expect(comparison.at(stopSec + 5)).toMatchObject({ stretch: 0, ghostSec: ghost.t[first!.toRow] });
    const again = comparison.at(drive.track.t[second!.fromRow]! + 0.001);
    expect(again.stretch).toBe(1);
    expect(again.timeSec).toBeCloseTo(0, 2);
  });

  it('gives the recorded speed as a share of the limit, except where the limit says nothing', () => {
    const result = simulate(drive);
    const use = limitUsePct(drive.track, result, 'mode');
    const row = drive.placeM.findIndex((m) => m > 100);
    expect(use[row]).toBeCloseTo((100 * drive.track.speedMs[row]!) / result.levels.mode.rowLimitMs[row]!, 3);
    expect(use[0]).toBeNaN();
    expect(use[drive.track.speedMs.findIndex((v) => v === 0)]).toBeNaN();
  });

  it('plays without a jump or an invalid number', () => {
    const interpolator = createInterpolator(ghost);
    let before = interpolator.sampleAt(ghost.t[0]!);
    for (let t = ghost.t[0]! + 0.1; t < ghost.t[ghost.length - 1]!; t += 0.1) {
      const frame = interpolator.sampleAt(t);
      expect(Object.values(frame).every((v) => typeof v !== 'number' || Number.isFinite(v))).toBe(true);
      expect(Math.hypot(frame.x - before.x, frame.y - before.y)).toBeLessThan(6);
      before = { ...frame };
    }
  });
});

describe.each(['172131', '175207'])('recorded trip %s', (id) => {
  const file = resolve(process.cwd(), `tmp/csv/session_TRIP_20261117_${id}_telemetry.csv`);
  it.skipIf(!existsSync(file))('stays below the physical limit when dry, and keeps its grade', () => {
    const trip = processCsvToTrack(readFileSync(file, 'utf-8'), { tripMode: 'road' }, undefined);
    const before = structuredClone([trip.summary, trip.pillars, trip.incidents]);
    const result = simulateLimitSpeed({
      track: trip.track,
      gradePct: null,
      unknownRows: trip.dataQuality.stretches,
      vehicleSpecs: trip.vehicleSpecs,
      kammLimits: trip.kammLimits,
    });
    expect(result.road.knownM / result.road.totalM).toBeGreaterThan(0.95);
    expect(result.levels.physical.exceededM).toBe(0);
    expect(result.levels.physical.knownSec).toBeLessThan(result.recordedKnownSec);
    expect([trip.summary, trip.pillars, trip.incidents]).toEqual(before);
    expect(trip.summary).toMatchObject({ finalScore: 100, incidentCount: 0 });
  });
});
