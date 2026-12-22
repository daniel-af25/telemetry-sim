/**
 * Made-up trips whose truth is known: a road, a driver on it, and the true motion of the car at
 * 200 Hz in ISO 8855 / SI. `virtualPcb.ts` records that motion as the real board would.
 *
 * - `buildRoad` / `roadFromPositions`: the road, from elements of known size or from positions.
 * - `driveRoad`: the speed of a driver who uses a share of the grip, smoothly, late and unevenly.
 * - `moveAlongRoad`: the motion of the car for any speeds, so it can be compared with closed forms.
 *
 * Not modelled: other traffic, gear changes, sideslip, wheel hop, wind and the width of the road.
 *
 * Tests:
 *   npx vitest run test/virtualTrips.test.ts
 */
import { driveAccel, solveLimitSpeed, type LimitCar, type LimitGrip } from './limitSpeed.ts';
import type { EnuCoord, Wgs84Coord } from './kinematics.ts';
import type { VehicleSpecs } from './types.ts';

const GRAVITY_MS2 = 9.80665;
/** One IMU sample of the board. */
export const MOTION_STEP_SEC = 0.005;

/** Repeatable random numbers. Each `stream` of a seed is independent of the others. */
export function createRandom(seed: number, stream = ''): { uniform(): number; normal(): number } {
  let state = seed >>> 0;
  for (const ch of stream) state = (Math.imul(state ^ ch.charCodeAt(0), 0x01000193) + 0x9e3779b9) >>> 0;
  const uniform = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let z = state;
    z = Math.imul(z ^ (z >>> 15), z | 1);
    z ^= z + Math.imul(z ^ (z >>> 7), z | 61);
    return ((z ^ (z >>> 14)) >>> 0) / 4294967296;
  };
  let spare: number | null = null;
  const normal = (): number => {
    if (spare !== null) {
      const value = spare;
      spare = null;
      return value;
    }
    const radius = Math.sqrt(-2 * Math.log(1 - uniform()));
    const angle = 2 * Math.PI * uniform();
    spare = radius * Math.sin(angle);
    return radius * Math.cos(angle);
  };
  return { uniform, normal };
}

// ---------------------------------------------------------------------------
// The road
// ---------------------------------------------------------------------------

const ROAD_STEP_M = 0.5;
/** The slope changes over this length, as on a real road. */
const GRADE_EASE_M = 40;
/** Open Atlantic, about 900 km west of mainland Portugal. */
export const DEFAULT_ORIGIN: Wgs84Coord = { lat: 40, lon: -20 };

/** `grade` is a share: 0.05 climbs 5%. It stays until another element changes it. */
export type RoadElement =
  | { kind: 'straight'; lengthM: number; grade?: number }
  /** A positive angle turns left. Curvature grows and falls evenly at both ends. */
  | { kind: 'corner'; radiusM: number; angleDeg: number; grade?: number }
  /** A red light: the car stops here for this long. */
  | { kind: 'light'; redSec: number }
  /** `heightM / 2 * (1 - cos(2 pi s / lengthM))`. */
  | { kind: 'bump'; heightM: number; lengthM: number };

export interface RoadBump {
  atM: number;
  heightM: number;
  lengthM: number;
}

export interface VirtualRoad {
  origin: Wgs84Coord;
  /** Every `stepM` along the surface of the road. */
  stepM: number;
  lengthM: number;
  /** In plan view, 1/m, positive to the left. */
  curvature: Float64Array;
  grade: Float64Array;
  /** ENU metres from the origin; heading counter-clockwise from east. */
  x: Float64Array;
  y: Float64Array;
  z: Float64Array;
  headingRad: Float64Array;
  lights: { atM: number; redSec: number }[];
  bumps: RoadBump[];
  speedLimitMs: number;
}

export interface RoadOptions {
  origin?: Wgs84Coord;
  speedLimitKmh?: number;
  /** Counter-clockwise from east. */
  startHeadingRad?: number;
}

export function buildRoad(elements: readonly RoadElement[], options: RoadOptions = {}): VirtualRoad {
  const curvature: number[] = [];
  const grades: number[] = [];
  const lights: VirtualRoad['lights'] = [];
  const bumps: RoadBump[] = [];
  let grade = 0;
  const add = (lengthM: number, at: (share: number) => number): void => {
    const steps = Math.round(lengthM / ROAD_STEP_M);
    for (let i = 0; i < steps; i++) {
      curvature.push(at((i + 0.5) / steps));
      grades.push(grade);
    }
  };

  for (const e of elements) {
    if (e.kind === 'straight' || e.kind === 'corner') grade = e.grade ?? grade;
    if (e.kind === 'straight') add(e.lengthM, () => 0);
    else if (e.kind === 'light') lights.push({ atM: curvature.length * ROAD_STEP_M, redSec: e.redSec });
    else if (e.kind === 'bump') {
      bumps.push({ atM: curvature.length * ROAD_STEP_M, heightM: e.heightM, lengthM: e.lengthM });
      add(e.lengthM, () => 0);
    } else {
      const k = Math.sign(e.angleDeg) / e.radiusM;
      const turnM = (Math.abs(e.angleDeg) * Math.PI * e.radiusM) / 180;
      const easeM = Math.min(turnM, Math.max(8, e.radiusM * 0.4));
      add(easeM, (share) => k * share);
      add(turnM - easeM, () => k);
      add(easeM, (share) => k * (1 - share));
    }
  }
  return shapeRoad(curvature, smooth(grades, GRADE_EASE_M / ROAD_STEP_M / 2), lights, bumps, options);
}

/** A place on a road, in ENU metres from the origin. */
export interface RoadPosition extends EnuCoord {
  heightM?: number;
}

export interface PositionRoadOptions extends RoadOptions {
  /** Half the length over which the corners between the points are rounded off. */
  smoothM?: number;
  lights?: VirtualRoad['lights'];
  bumps?: RoadBump[];
}

/** A road through a list of positions, such as the outline of a race track. */
export function roadFromPositions(
  positions: readonly RoadPosition[],
  options: PositionRoadOptions = {},
): VirtualRoad {
  const along = [0];
  for (let i = 1; i < positions.length; i++) {
    const a = positions[i - 1]!;
    const b = positions[i]!;
    along.push(along[i - 1]! + Math.hypot(b.x - a.x, b.y - a.y));
  }
  const totalM = along[along.length - 1] ?? 0;
  if (!(totalM > ROAD_STEP_M * 4)) throw new Error('A road needs at least two different positions.');

  const steps = Math.round(totalM / ROAD_STEP_M);
  const half = (options.smoothM ?? Math.max(5, totalM / (positions.length - 1))) / ROAD_STEP_M;
  const sample = (value: (p: RoadPosition) => number): Float64Array => {
    const out: number[] = [];
    let k = 0;
    for (let i = 0; i <= steps; i++) {
      const m = (i / steps) * totalM;
      while (k < positions.length - 2 && along[k + 1]! < m) k++;
      const span = along[k + 1]! - along[k]!;
      const share = span > 0 ? (m - along[k]!) / span : 0;
      out.push(value(positions[k]!) * (1 - share) + value(positions[k + 1]!) * share);
    }
    return smooth(smooth(out, half), half);
  };
  const x = sample((p) => p.x);
  const y = sample((p) => p.y);
  const z = sample((p) => p.heightM ?? 0);

  // One curvature per `ROAD_STEP_M` along the smoothed line, which is a little shorter
  const curvature: number[] = [];
  const grades: number[] = [];
  let heading = Math.atan2(y[1]! - y[0]!, x[1]! - x[0]!);
  let owedM = 0;
  let owedTurn = 0;
  let owedClimb = 0;
  for (let i = 1; i <= steps; i++) {
    const dx = x[i]! - x[i - 1]!;
    const dy = y[i]! - y[i - 1]!;
    const next = Math.atan2(dy, dx);
    owedTurn += Math.atan2(Math.sin(next - heading), Math.cos(next - heading));
    owedClimb += z[i]! - z[i - 1]!;
    owedM += Math.hypot(dx, dy);
    heading = next;
    while (owedM >= ROAD_STEP_M) {
      const share = ROAD_STEP_M / owedM;
      curvature.push((owedTurn * share) / ROAD_STEP_M);
      grades.push((owedClimb * share) / ROAD_STEP_M);
      owedTurn *= 1 - share;
      owedClimb *= 1 - share;
      owedM -= ROAD_STEP_M;
    }
  }
  const road = shapeRoad(curvature, Float64Array.from(grades), options.lights ?? [], options.bumps ?? [], {
    ...options,
    startHeadingRad: Math.atan2(y[1]! - y[0]!, x[1]! - x[0]!),
  });
  for (let i = 0; i < road.x.length; i++) {
    road.x[i]! += x[0]!;
    road.y[i]! += y[0]!;
    road.z[i]! += z[0]!;
  }
  return road;
}

function shapeRoad(
  curvature: readonly number[],
  grade: Float64Array,
  lights: VirtualRoad['lights'],
  bumps: RoadBump[],
  options: RoadOptions,
): VirtualRoad {
  const n = curvature.length;
  const x = new Float64Array(n + 1);
  const y = new Float64Array(n + 1);
  const z = new Float64Array(n + 1);
  const headingRad = new Float64Array(n + 1);
  headingRad[0] = options.startHeadingRad ?? 0;
  for (let i = 0; i < n; i++) {
    const g = grade[i]!;
    const planM = ROAD_STEP_M / Math.hypot(1, g);
    const turn = curvature[i]! * planM;
    const middle = headingRad[i]! + turn / 2;
    headingRad[i + 1] = headingRad[i]! + turn;
    x[i + 1] = x[i]! + Math.cos(middle) * planM;
    y[i + 1] = y[i]! + Math.sin(middle) * planM;
    z[i + 1] = z[i]! + g * planM;
  }
  return {
    origin: options.origin ?? DEFAULT_ORIGIN,
    stepM: ROAD_STEP_M,
    lengthM: n * ROAD_STEP_M,
    curvature: Float64Array.from(curvature),
    grade,
    x,
    y,
    z,
    headingRad,
    lights,
    bumps,
    speedLimitMs: (options.speedLimitKmh ?? 50) / 3.6,
  };
}

/** Mean of up to `half` values to each side, as many before as after. */
function smooth(values: ArrayLike<number>, half: number): Float64Array {
  const n = values.length;
  const sums = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) sums[i + 1] = sums[i]! + values[i]!;
  return Float64Array.from({ length: n }, (_, i) => {
    const reach = Math.min(Math.round(half), i, n - 1 - i);
    return (sums[i + reach + 1]! - sums[i - reach]!) / (2 * reach + 1);
  });
}

// ---------------------------------------------------------------------------
// The driver
// ---------------------------------------------------------------------------

/**
 * How a driver uses the car. The three shares are of all the grip of the surface, so the limits of
 * the grade play no part in them.
 */
export interface DriverProfile {
  name: string;
  accelShare: number;
  brakeShare: number;
  cornerShare: number;
  /**
   * How fast the acceleration along the road builds up on average, in m/s³. It sets how long the
   * speed is smoothed; short peaks are several times higher, most of all at the end of a stop.
   */
  jerkMs3: number;
  reactionSec: number;
  /** Cruising speed as a share of the speed limit. */
  cruiseShare: number;
  /** Speed over a road bump, in m/s. */
  bumpMs: number;
  /** One sigma of the variation of the three shares, from one place to the next. */
  variation: number;
}

/**
 * Set on 22 December 2026 from published driving behaviour, before any grade was calculated, and
 * not to be adjusted to the results. The shares are those accelerations over 0.95 g.
 *
 * - calm: the "cautious" setting of the simulation in Bae et al. 2020 (arXiv 2001.03908, fig. 6):
 *   0.9 m/s² on every axis, 0.6 m/s³.
 * - brisk: their setting for a "typical aggressive driver" (fig. 7): +2.2, -2.5 and 3.5 m/s²,
 *   1.5 m/s³. It is close to the envelope of 24 ordinary drivers in Bosetti et al. 2014 (Eur. Transp. Res. Rev. 6:157): about
 *   2 m/s² along the road and 4 m/s² across it.
 * - aggressive: the largest values measured in human driving: +3.07 and -5.08 m/s² (Moon, quoted by
 *   Bae et al.) and 7 m/s² across the road (Reymond, quoted by Bosetti et al. as 7 to 8 m/s²). The
 *   jerk is what Bae et al. give as the usual maximum outside an emergency, 2 m/s³.
 * - bumpMs: 12 mph, the slowest mean at a site with 75 mm humps; 19 mph, the 85th percentile over
 *   them; 25 mph, the 85th percentile between them, so no slowing down (UK DfT, TAL 2/96).
 * - reactionSec: 0.7 s for an expected signal (Green 2000).
 * - cruiseShare and variation have no source for one driver. Between 35 and 75% of the speeds
 *   observed on 50 km/h roads are above the limit (ETSC, PIN Flash 36).
 */
export const DRIVER_PROFILES = {
  calm: {
    name: 'calm',
    accelShare: 0.1,
    brakeShare: 0.1,
    cornerShare: 0.1,
    jerkMs3: 0.6,
    reactionSec: 0.7,
    cruiseShare: 0.95,
    bumpMs: 5.4,
    variation: 0.1,
  },
  brisk: {
    name: 'brisk',
    accelShare: 0.24,
    brakeShare: 0.27,
    cornerShare: 0.38,
    jerkMs3: 1.5,
    reactionSec: 0.7,
    cruiseShare: 1.1,
    bumpMs: 8.5,
    variation: 0.1,
  },
  aggressive: {
    name: 'aggressive',
    accelShare: 0.33,
    brakeShare: 0.55,
    cornerShare: 0.75,
    jerkMs3: 2,
    reactionSec: 0.7,
    cruiseShare: 1.3,
    bumpMs: 11.2,
    variation: 0.1,
  },
} as const satisfies Record<string, DriverProfile>;

const PLAN_STEP_M = 2.5;
/** The driver judges places closer than this alike. */
const JUDGEMENT_M = 100;
/** One sigma of the cruising speed. */
const CRUISE_VARIATION = 0.03;
const PARKED_SEC = 10;
/** The car waits this far before the line, at least. */
const STOP_MARGIN_M = 1;
/** Leaves braking and cornering as the only limits of the plan. The driver adds the acceleration. */
const FREE_G = 1000;
const FREE_POWER_W = 1e9;

/**
 * The speed every `MOTION_STEP_SEC`, from parked to parked.
 *
 * `solveLimitSpeed` gives the highest speed with the shares of this driver. The driver aims for the
 * lowest speed of that plan within the distance ahead that the reaction and the smoothing take, so
 * being late and smooth never makes the car faster than the plan.
 */
export function driveRoad(
  road: VirtualRoad,
  car: LimitCar,
  surfaceG: number,
  profile: DriverProfile,
  seed: number,
): Float64Array {
  const random = createRandom(seed, 'driver');
  const vary = (): number => Math.min(1.3, Math.max(0.7, 1 + profile.variation * random.normal()));
  const wander = (): Float64Array => {
    const keep = Math.exp(-PLAN_STEP_M / JUDGEMENT_M);
    let value = random.normal();
    return Float64Array.from({ length: Math.ceil(road.lengthM / PLAN_STEP_M) + 2 }, () => {
      const now = value;
      value = keep * value + Math.sqrt(1 - keep * keep) * random.normal();
      return now;
    });
  };
  const cornerJudgement = wander();
  const cruiseWander = wander();
  const at = (values: Float64Array, m: number): number =>
    values[Math.min(values.length - 1, Math.floor(m / PLAN_STEP_M))]!;
  const roadIndex = (m: number): number =>
    Math.min(road.curvature.length - 1, Math.max(0, Math.floor(m / road.stepM)));

  const smoothSec = (Math.max(profile.accelShare, profile.brakeShare) * surfaceG * GRAVITY_MS2) / profile.jerkMs3;
  const smoothSteps = Math.max(1, Math.round(smoothSec / MOTION_STEP_SEC));
  const delaySteps = Math.round(profile.reactionSec / MOTION_STEP_SEC);
  const aheadSec = (smoothSteps + delaySteps) * MOTION_STEP_SEC;

  const speeds: number[] = [];
  const wait = (sec: number): void => {
    for (let i = Math.round(sec / MOTION_STEP_SEC); i > 0; i--) speeds.push(0);
  };
  let placeM = 0;
  wait(PARKED_SEC);

  const stops = [...road.lights, { atM: road.lengthM, redSec: PARKED_SEC }];
  for (const stop of stops) {
    const lengthM = stop.atM - placeM;
    if (lengthM < 2 * PLAN_STEP_M) continue;
    const steps = Math.ceil(lengthM / PLAN_STEP_M);
    const stepM = lengthM / steps;
    const shares = {
      accel: profile.accelShare * vary() * surfaceG,
      brake: Math.min(1, profile.brakeShare * vary()) * surfaceG,
    };
    const latG = profile.cornerShare * surfaceG;
    const planGrip: LimitGrip = { surfaceG, mode: { accelG: FREE_G, brakeG: shares.brake, latG } };
    const driveGrip: LimitGrip = { surfaceG, mode: { accelG: shares.accel, brakeG: shares.brake, latG } };

    const distM = Float64Array.from({ length: steps + 1 }, (_, i) => placeM + i * stepM);
    const curvature = distM.map((m) => {
      let tightest = 0;
      for (let k = roadIndex(m - stepM / 2); k <= roadIndex(m + stepM / 2); k++) {
        tightest = Math.max(tightest, Math.abs(road.curvature[k]!));
      }
      const judged = Math.max(0.6, 1 + profile.variation * at(cornerJudgement, m));
      const bump = road.bumps.some((b) => m > b.atM - stepM && m < b.atM + b.lengthM + stepM);
      // A bump is a place with a highest speed, just as a corner is
      return Math.max(tightest / judged, bump ? (latG * GRAVITY_MS2) / profile.bumpMs ** 2 : 0);
    });
    const plan = solveLimitSpeed(
      // Level, because the shares are of what the car does: holding it on a slope comes on top
      { distM, curvature, grade: new Float64Array(steps + 1) },
      { ...car, wheelPowerW: FREE_POWER_W },
      planGrip,
      { entryMs: Infinity, exitMs: 0 },
    ).speedMs;
    plan[steps] = 0;
    /** Between two points of the plan the acceleration is constant. */
    const planned = (step: number): number => {
      const i = Math.min(steps - 1, Math.floor(step));
      const a = plan[i]! ** 2;
      return Math.sqrt(Math.max(0, a + (plan[i + 1]! ** 2 - a) * (step - i)));
    };

    // The last aims, for the delay and the moving mean
    const aims = new Float64Array(smoothSteps + delaySteps);
    let aimSum = 0;
    let aim = 0;
    let speed = 0;
    let last = 0;
    let stopping = false;
    const startM = placeM;
    for (let k = 0; ; k++) {
      const gain = (speed - last) / MOTION_STEP_SEC;
      // Where the car will be once this aim has had its full effect
      const movingSec = gain < 0 ? Math.min(aheadSec, -speed / gain) : aheadSec;
      const aheadM = speed * movingSec + (gain * movingSec * movingSec) / 2 + STOP_MARGIN_M;
      const from = (placeM - startM) / stepM;
      const to = Math.min(steps, from + aheadM / stepM);
      let highest = Math.min(
        road.speedLimitMs * profile.cruiseShare * (1 + CRUISE_VARIATION * at(cruiseWander, placeM)),
        planned(from),
        planned(to),
      );
      for (let i = Math.ceil(from); i <= to; i++) highest = Math.min(highest, plan[i]!);
      // Once the stop is in sight there is no speeding up again
      if (to === steps) stopping = true;
      if (stopping) highest = Math.min(highest, aim);
      const here = { curvature: road.curvature[roadIndex(placeM)]!, grade: road.grade[roadIndex(placeM)]! };
      const pull = Math.max(0, driveAccel(car, here, driveGrip, speed));
      aim = Math.min(highest, aim + pull * MOTION_STEP_SEC);

      // The mean covers the aims from `delaySteps` ago back to `delaySteps + smoothSteps` ago
      const slot = k % aims.length;
      const leaving = aims[slot]!;
      const entering = delaySteps > 0 ? aims[(k + smoothSteps) % aims.length]! : aim;
      aims[slot] = aim;
      aimSum += entering - leaving;
      last = speed;
      speed = Math.max(0, aimSum / smoothSteps);
      if (aim === 0 && speed < 1e-9) break;
      speeds.push(speed);
      placeM += ((last + speed) / 2) * MOTION_STEP_SEC;
    }
    wait(stop.redSec);
  }
  return Float64Array.from(speeds);
}

// ---------------------------------------------------------------------------
// The true motion
// ---------------------------------------------------------------------------

/**
 * Bounce of the body on its springs: the middle of the usual 1 to 1.5 Hz and a damping ratio of 0.3,
 * within the usual 0.2 to 0.4 (Gillespie, "Fundamentals of Vehicle Dynamics").
 */
const RIDE_HZ = 1.25;
const RIDE_DAMPING = 0.3;

export type CarBody = Pick<VehicleSpecs, 'wheelbaseL' | 'frontWeightRatio' | 'rollRadPerG' | 'pitchRadPerG'>;

/** One value per `MOTION_STEP_SEC`. ISO 8855: x forward, y left, z up. */
export interface TrueMotion {
  length: number;
  /** Along the surface of the road. */
  distM: Float64Array;
  x: Float64Array;
  y: Float64Array;
  z: Float64Array;
  /** Along the surface; `groundSpeedMs` is its horizontal part, which a GPS gives. */
  speedMs: Float64Array;
  groundSpeedMs: Float64Array;
  /** Along the road, to its left, and up: the change of the velocity, without gravity. */
  ax: Float64Array;
  ay: Float64Array;
  az: Float64Array;
  yawRad: Float64Array;
  /** Rate of the yaw. */
  omegaZ: Float64Array;
  grade: Float64Array;
  /** Lean of the body relative to the road: right side down, and nose down. */
  rollRad: Float64Array;
  pitchRad: Float64Array;
  /** What an ideal sensor fixed to the body measures: acceleration with gravity, and rotation. */
  body: Record<'fx' | 'fy' | 'fz' | 'wx' | 'wy' | 'wz', Float64Array>;
}

/** The motion of a car that drives along `road` with these speeds, one per `MOTION_STEP_SEC`. */
export function moveAlongRoad(road: VirtualRoad, speeds: ArrayLike<number>, car: CarBody): TrueMotion {
  const n = speeds.length;
  const make = (): Float64Array => new Float64Array(n);
  const m: TrueMotion = {
    length: n,
    distM: make(), x: make(), y: make(), z: make(), speedMs: make(), groundSpeedMs: make(),
    ax: make(), ay: make(), az: make(), yawRad: make(), omegaZ: make(), grade: make(),
    rollRad: make(), pitchRad: make(),
    body: { fx: make(), fy: make(), fz: make(), wx: make(), wy: make(), wz: make() },
  };
  const last = road.curvature.length - 1;
  const dt = MOTION_STEP_SEC;
  /** Values at the middle of each road step, so that slopes and curves change without jumps. */
  const along = (values: Float64Array, s: number): number => {
    const p = Math.min(last, Math.max(0, s / road.stepM - 0.5));
    const i = Math.floor(p);
    const a = values[i]!;
    return a + ((values[Math.min(last, i + 1)] ?? a) - a) * (p - i);
  };
  const atNode = (values: Float64Array, s: number): number => {
    const p = Math.min(last + 1, Math.max(0, s / road.stepM));
    const i = Math.min(last, Math.floor(p));
    return values[i]! + (values[i + 1]! - values[i]!) * (p - i);
  };
  const bumpHeight = (s: number): number => {
    for (const b of road.bumps) {
      const share = (s - b.atM) / b.lengthM;
      if (share > 0 && share < 1) return (b.heightM / 2) * (1 - Math.cos(2 * Math.PI * share));
    }
    return 0;
  };

  const w = 2 * Math.PI * RIDE_HZ;
  /** A mass on a spring and a damper whose foot moves. Returns its acceleration. */
  const spring = (): ((foot: number) => { value: number; rate: number; accel: number }) => {
    let value = 0;
    let rate = 0;
    let before = 0;
    return (foot) => {
      const accel = w * w * (foot - value) + 2 * RIDE_DAMPING * w * ((foot - before) / dt - rate);
      before = foot;
      rate += accel * dt;
      value += rate * dt;
      return { value, rate, accel };
    };
  };
  const front = spring();
  const rear = spring();
  const roll = spring();
  const pitch = spring();
  const toFrontM = car.wheelbaseL * (1 - car.frontWeightRatio);
  const toRearM = car.wheelbaseL * car.frontWeightRatio;

  let s = 0;
  for (let i = 0; i < n; i++) {
    const v = speeds[i]!;
    if (i > 0) s += ((speeds[i - 1]! + v) / 2) * dt;
    const from = Math.max(0, i - 1);
    const to = Math.min(n - 1, i + 1);
    const ax = to > from ? (speeds[to]! - speeds[from]!) / ((to - from) * dt) : 0;
    const grade = along(road.grade, s);
    const cos = 1 / Math.hypot(1, grade);
    const ground = v * cos;
    const curvature = along(road.curvature, s);
    const ay = ground * ground * curvature;
    const yawRate = ground * curvature;

    // Along the road, 1/m: how fast the slope angle changes
    const slopeChange =
      (Math.atan(along(road.grade, s + road.stepM)) - Math.atan(along(road.grade, s - road.stepM))) /
      (2 * road.stepM);
    const f = front(bumpHeight(s + toFrontM));
    const r = rear(bumpHeight(s - toRearM));
    const bounce = (f.accel * toRearM + r.accel * toFrontM) / car.wheelbaseL;
    const lean = roll((ay / GRAVITY_MS2) * (car.rollRadPerG ?? 0));
    const dive = pitch((-ax / GRAVITY_MS2) * (car.pitchRadPerG ?? 0));
    const pitchRad = dive.value + (r.value - f.value) / car.wheelbaseL;
    const pitchRate = dive.rate + (r.rate - f.rate) / car.wheelbaseL;

    // Acceleration in level axes that turn with the heading
    const sin = grade * cos;
    const normal = v * v * slopeChange + bounce;
    const level = { x: ax * cos - normal * sin, y: ay, z: ax * sin + normal * cos + GRAVITY_MS2 };
    const noseDown = pitchRad - Math.atan(grade);
    const noseRate = pitchRate - v * slopeChange;
    const [cp, sp, cr, sr] = [Math.cos(noseDown), Math.sin(noseDown), Math.cos(lean.value), Math.sin(lean.value)];
    const upright = level.x * sp + level.z * cp;

    m.distM[i] = s;
    m.x[i] = atNode(road.x, s);
    m.y[i] = atNode(road.y, s);
    m.z[i] = atNode(road.z, s);
    m.speedMs[i] = v;
    m.groundSpeedMs[i] = ground;
    m.ax[i] = ax;
    m.ay[i] = ay;
    m.az[i] = level.z - GRAVITY_MS2;
    m.yawRad[i] = atNode(road.headingRad, s);
    m.omegaZ[i] = yawRate;
    m.grade[i] = grade;
    m.rollRad[i] = lean.value;
    m.pitchRad[i] = pitchRad;
    m.body.fx[i] = level.x * cp - level.z * sp;
    m.body.fy[i] = level.y * cr + upright * sr;
    m.body.fz[i] = upright * cr - level.y * sr;
    m.body.wx[i] = lean.rate - yawRate * sp;
    m.body.wy[i] = noseRate * cr + yawRate * cp * sr;
    m.body.wz[i] = yawRate * cp * cr - noseRate * sr;
  }
  return m;
}
