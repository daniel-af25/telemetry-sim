/**
 * The highest speed that a car could hold at each point of a recorded route, with any grip, load,
 * mode or car. It keeps the line that was driven and ignores traffic, speed limits, visibility and
 * the width of the road: it is a safety margin, never a speed to drive at. It changes no grade.
 *
 * Two levels, never mixed: `physical` is all the grip of the surface (`gripLimitG`), and `mode` the
 * lower limits of the chosen mode (`latLimit`, `brakeLimit`, `accelLimit`) that the grade uses.
 *
 * What is not known is never a straight road. Gaps, tunnels, rows with estimated or faulty data and
 * standstills split the route into known stretches. The simulated car enters and leaves each one at
 * the recorded speed, or slower where the limits demand it, and passes the unknown parts between
 * them as recorded. So it also stops wherever the driver stopped.
 *
 * Interface: `simulateLimitSpeed` for a trip, `solveLimitSpeed` for one stretch of any road,
 * `brakeAccel` and `driveAccel` for what the car can do at one point.
 *
 * Tests:
 *   npx vitest run test/limitSpeed.test.ts
 */
import type { RowStretch } from './dataQuality.ts';
import {
  arrivalSec,
  createGhostComparison,
  interpolate,
  lastAtOrBelow,
  type GhostComparison,
  type RouteProgress,
} from './ghostSync.ts';
import type { KammLimits } from './types.ts';
import { wgs84ToEnu } from './kinematics.ts';
import { splitRoad, type RoadPart } from './sessionComparison.ts';
import { TRACK_FLAG, type TelemetryTrackSoA } from './soa.ts';
import type { ResolvedVehicleSpecs } from './vehicleSpecs.ts';

const GRAVITY_MS2 = 9.80665;
const HP_TO_WATTS = 745.7;
/** At 20 °C and sea level. */
const AIR_DENSITY = 1.2;

/** Longest step between two points of the result. */
const STEP_M = 2.5;
/** A short stretch still gets this many steps. */
const MIN_STEPS = 4;
/** Slower rows are a standstill, as for the trip distance. */
const STOPPED_MS = 2 / 3.6;
/** The simulated car never gets slower. Where it would have to, it could not hold the road at all. */
const MIN_SPEED_MS = 0.5;
/** Only keeps the numbers finite: no car gets there. */
const MAX_SPEED_MS = 150;

// ---------------------------------------------------------------------------
// The car
// ---------------------------------------------------------------------------

export type LimitLevel = 'physical' | 'mode';

export interface LimitCar {
  massKg: number;
  /** What reaches the driven wheels. */
  wheelPowerW: number;
  /** Drag coefficient times frontal area. */
  dragAreaM2: number;
  rollingResistance: number;
  drivetrain: 'FWD' | 'RWD' | 'AWD';
  /** Share of the weight on the front axle, standing still. */
  frontWeightRatio: number;
  cgHeightM: number;
  wheelbaseM: number;
}

/** In g. `mode` is `null` when only the physical limit counts. */
export interface LimitGrip {
  surfaceG: number;
  mode: { accelG: number; brakeG: number; latG: number } | null;
}

/** A value that no data of the car gives, and where it comes from. */
export interface LimitEstimate {
  value: 'dragCoefficient' | 'frontalArea' | 'drivelineEfficiency' | 'rollingResistance' | 'drivetrain' | 'geometry';
  /** `null` for a value that is not one number. */
  amount: number | null;
  source: string;
}

/**
 * Drag coefficient: median of the cars of `data/vehicles.csv` with that body. Frontal area: 0.85 of
 * width times height of a common car with that body. The share was 0.81 in Hucho's data of the 1980s
 * and is about 0.85 for newer cars (as quoted at ecomodder.com, thread "CdA list"); dimensions from
 * Wikipedia. Check: the pickup gives 1.33 m², and a Ram 1500 has 1.21 m² (Wikipedia, "Automobile
 * drag coefficient").
 */
const BODIES = [
  { match: /truck|pickup/, cd: 0.4, areaM2: 3.33, model: 'Ford F-150 (2015)' },
  { match: /van|mpv/, cd: 0.31, areaM2: 2.58, model: 'VW Touran (2015)' },
  { match: /suv|crossover/, cd: 0.35, areaM2: 2.62, model: 'VW Tiguan (2016)' },
  { match: /convertible|cabrio|roadster/, cd: 0.32, areaM2: 1.82, model: 'Mazda MX-5 (2015)' },
  { match: /wagon|estate/, cd: 0.31, areaM2: 2.3, model: 'VW Passat Variant (2014)' },
  { match: /hatchback/, cd: 0.31, areaM2: 2.22, model: 'VW Golf (2012)' },
  { match: /coup/, cd: 0.31, areaM2: 2.12, model: 'Audi TT (2006)' },
] as const;
const OTHER_BODY = { cd: 0.29, areaM2: 2.27, model: 'VW Passat (2014)' };
/** The catalog has values up to 166. Production cars are within these. */
const PLAUSIBLE_CD = { min: 0.15, max: 0.7 };

/** Middle of the usual losses: 10 to 15%, 15 to 20% and 20 to 25% (Motor1, "What is drivetrain loss?"). */
const DRIVELINE_EFFICIENCY = { FWD: 0.875, RWD: 0.825, AWD: 0.775 } as const;
/** Middle of 0.010 to 0.015 for car tyres on concrete (Gillespie, "Fundamentals of Vehicle Dynamics", p. 117). */
const ROLLING_RESISTANCE = 0.0125;

/** The car of a trip, with everything that had to be estimated. */
export function resolveLimitCar(specs: ResolvedVehicleSpecs): {
  car: LimitCar;
  estimates: LimitEstimate[];
} {
  const text = `${specs.bodyStyle ?? ''} ${specs.segment ?? ''}`.toLowerCase();
  const body = BODIES.find(({ match }) => match.test(text)) ?? OTHER_BODY;
  const listedCd =
    specs.dragCd !== undefined && specs.dragCd >= PLAUSIBLE_CD.min && specs.dragCd <= PLAUSIBLE_CD.max
      ? specs.dragCd
      : null;
  const drive = (specs.drivetrain ?? '').toUpperCase();
  const drivetrain = /AWD|4WD|4X4/.test(drive) ? 'AWD' : drive.includes('RWD') ? 'RWD' : 'FWD';
  const efficiency = DRIVELINE_EFFICIENCY[drivetrain];

  const estimates: LimitEstimate[] = [];
  if (listedCd === null) {
    estimates.push({ value: 'dragCoefficient', amount: body.cd, source: 'mediana do catálogo para esta carroçaria' });
  }
  estimates.push(
    { value: 'frontalArea', amount: body.areaM2, source: `85% de largura × altura de um ${body.model}` },
    { value: 'drivelineEfficiency', amount: efficiency, source: `valor típico para ${drivetrain} (Motor1)` },
    { value: 'rollingResistance', amount: ROLLING_RESISTANCE, source: 'pneus de automóvel em betão (Gillespie)' },
  );
  if (!drive) estimates.push({ value: 'drivetrain', amount: null, source: 'FWD, por não estar indicada' });
  if (specs.geometrySource === 'estimated') {
    estimates.push({ value: 'geometry', amount: null, source: 'típica da carroçaria' });
  }
  return {
    car: {
      massKg: specs.curbMassKg + specs.payloadKg,
      wheelPowerW: specs.powerHp * HP_TO_WATTS * efficiency,
      dragAreaM2: (listedCd ?? body.cd) * body.areaM2,
      rollingResistance: ROLLING_RESISTANCE,
      drivetrain,
      frontWeightRatio: specs.frontWeightRatio,
      cgHeightM: specs.cgHeight,
      wheelbaseM: specs.wheelbaseL,
    },
    estimates,
  };
}

/** The limits of `computeDynamicKammLimits`, for one level. */
export function limitGrip(limits: KammLimits, level: LimitLevel): LimitGrip {
  return {
    surfaceG: limits.gripLimitG,
    mode:
      level === 'mode'
        ? { accelG: limits.accelLimit, brakeG: limits.brakeLimit, latG: limits.latLimit }
        : null,
  };
}

// ---------------------------------------------------------------------------
// What the car can do at one point
// ---------------------------------------------------------------------------

/** Curvature in 1/m, either sign. Grade as a share: 0.05 climbs 5%. */
export interface RoadPoint {
  curvature: number;
  grade: number;
}

/** Share of the grip left along the road when cornering takes its part: the friction ellipse. */
function leftAlong(latMs2: number, limitMs2: number): number {
  const used = latMs2 / limitMs2;
  return used >= 1 ? 0 : Math.sqrt(1 - used * used);
}

const cosOf = (grade: number): number => 1 / Math.hypot(1, grade);

/** Fastest speed in a corner, in m/s. Infinite on a straight. */
export function cornerSpeed({ curvature, grade }: RoadPoint, grip: LimitGrip): number {
  const latG = Math.min(grip.surfaceG * cosOf(grade), grip.mode?.latG ?? Infinity);
  return Math.sqrt((latG * GRAVITY_MS2) / Math.abs(curvature));
}

/**
 * Hardest braking at a speed, in m/s² of speed lost. Every tyre is used up to the ellipse, as with
 * ABS and an ideal split. Drag and an uphill add to it. Negative where the car cannot slow down.
 */
export function brakeAccel(car: LimitCar, point: RoadPoint, grip: LimitGrip, speedMs: number): number {
  const cos = cosOf(point.grade);
  const latMs2 = speedMs * speedMs * Math.abs(point.curvature);
  const surfaceMs2 = grip.surfaceG * GRAVITY_MS2 * cos;
  let tyres = surfaceMs2 * leftAlong(latMs2, surfaceMs2);
  let most = Infinity;
  if (grip.mode) {
    // The grade judges what the car does, so the total stays within the mode too
    most = grip.mode.brakeG * GRAVITY_MS2 * leftAlong(latMs2, grip.mode.latG * GRAVITY_MS2);
    tyres = Math.min(tyres, most);
  }
  const helpers = dragAccel(car, speedMs) + GRAVITY_MS2 * point.grade * cos;
  return Math.min(tyres + helpers, most);
}

/** Hardest acceleration at a speed, in m/s². Negative where the car cannot hold that speed. */
export function driveAccel(car: LimitCar, point: RoadPoint, grip: LimitGrip, speedMs: number): number {
  const cos = cosOf(point.grade);
  const latMs2 = speedMs * speedMs * Math.abs(point.curvature);
  const surfaceMs2 = grip.surfaceG * GRAVITY_MS2 * cos;
  let tyres = Math.min(
    surfaceMs2 * tractionShare(car, grip.surfaceG) * leftAlong(latMs2, surfaceMs2),
    car.wheelPowerW / (car.massKg * Math.max(speedMs, MIN_SPEED_MS)),
  );
  let most = Infinity;
  if (grip.mode) {
    most = grip.mode.accelG * GRAVITY_MS2 * leftAlong(latMs2, grip.mode.latG * GRAVITY_MS2);
    tyres = Math.min(tyres, most);
  }
  const resistance =
    dragAccel(car, speedMs) + GRAVITY_MS2 * cos * (car.rollingResistance + point.grade);
  return Math.min(tyres - resistance, most);
}

function dragAccel(car: LimitCar, speedMs: number): number {
  return (0.5 * AIR_DENSITY * car.dragAreaM2 * speedMs * speedMs) / car.massKg;
}

/** Share of the weight on the driven wheels while they pull at the limit of the grip. */
function tractionShare(car: LimitCar, surfaceG: number): number {
  if (car.drivetrain === 'AWD') return 1;
  const shift = (surfaceG * car.cgHeightM) / car.wheelbaseM;
  return car.drivetrain === 'FWD'
    ? car.frontWeightRatio / (1 + shift)
    : Math.min(1, (1 - car.frontWeightRatio) / Math.max(1e-6, 1 - shift));
}

// ---------------------------------------------------------------------------
// The speed along one stretch
// ---------------------------------------------------------------------------

/** Points along a road without unknown parts. The distances increase. */
export interface RoadStretch {
  distM: ArrayLike<number>;
  curvature: ArrayLike<number>;
  grade: ArrayLike<number>;
}

export interface SolvedStretch {
  speedMs: Float64Array;
  /** 1 where the car could not climb, or would roll away whatever it does, as on an icy slope. */
  impassable: Uint8Array;
}

/**
 * The highest speed at every point: the corners, then backwards for braking, then forwards for
 * acceleration. The car enters and leaves at most at the given speeds.
 *
 * Each step uses the faster of its two speeds and the tighter of its two curvatures. So the ellipse
 * holds at both ends, and more grip or power can never give a lower speed anywhere. In a corner on a
 * slope the tyres also have to hold the car against the slope, which `slopeReserve` keeps free.
 */
export function solveLimitSpeed(
  road: RoadStretch,
  car: LimitCar,
  grip: LimitGrip,
  ends: { entryMs: number; exitMs: number },
): SolvedStretch {
  const n = road.distM.length;
  const speedMs = new Float64Array(n);
  const impassable = new Uint8Array(n);
  const pointAt = (i: number): RoadPoint => ({
    curvature: road.curvature[i] ?? 0,
    grade: road.grade[i] ?? 0,
  });
  if (n === 0) return { speedMs, impassable };

  /** The highest speed up to `most` from which `accelAt` leads to or comes from `otherMs`. */
  const solve = (
    i: number,
    otherMs: number,
    most: number,
    stepM: number,
    accelAt: (speed: number) => number,
  ): number => {
    const isReachable = (v: number): boolean =>
      v * v - 2 * stepM * accelAt(Math.max(v, otherMs)) <= otherMs * otherMs;
    if (isReachable(most)) return most;
    if (!isReachable(MIN_SPEED_MS)) {
      impassable[i] = 1;
      return MIN_SPEED_MS;
    }
    let lo = MIN_SPEED_MS;
    let hi = most;
    while (hi - lo > 1e-6) {
      const mid = (lo + hi) / 2;
      if (isReachable(mid)) lo = mid;
      else hi = mid;
    }
    return lo;
  };
  const between = (i: number): { step: number; point: RoadPoint } => ({
    step: (road.distM[i + 1] ?? 0) - (road.distM[i] ?? 0),
    point: {
      curvature: Math.max(Math.abs(road.curvature[i] ?? 0), Math.abs(road.curvature[i + 1] ?? 0)),
      grade: ((road.grade[i] ?? 0) + (road.grade[i + 1] ?? 0)) / 2,
    },
  });
  const limitEnd = (i: number, ms: number): void => {
    speedMs[i] = Math.max(MIN_SPEED_MS, Math.min(speedMs[i] ?? 0, ms));
  };

  for (let i = 0; i < n; i++) speedMs[i] = Math.min(MAX_SPEED_MS, cornerSpeed(pointAt(i), grip));
  for (let i = 0; i < n - 1; i++) {
    const { step, point } = between(i);
    const most = Math.min(MAX_SPEED_MS, cornerSpeed(point, grip)) * slopeReserve(car, point, grip, step);
    speedMs[i] = Math.min(speedMs[i] ?? 0, most);
    speedMs[i + 1] = Math.min(speedMs[i + 1] ?? 0, most);
    // Even at walking pace the brakes cannot hold it here, so no speed is within the limits
    if (brakeAccel(car, point, grip, MIN_SPEED_MS) < 0) impassable[i] = impassable[i + 1] = 1;
  }

  limitEnd(n - 1, ends.exitMs);
  for (let i = n - 2; i >= 0; i--) {
    const { step, point } = between(i);
    const most = Math.max(MIN_SPEED_MS, speedMs[i] ?? 0);
    speedMs[i] = solve(i, speedMs[i + 1] ?? 0, most, step, (v) => brakeAccel(car, point, grip, v));
  }
  limitEnd(0, ends.entryMs);
  for (let i = 1; i < n; i++) {
    const { step, point } = between(i - 1);
    const most = speedMs[i] ?? 0;
    speedMs[i] = solve(i, speedMs[i - 1] ?? 0, most, step, (v) => driveAccel(car, point, grip, v));
  }
  return { speedMs, impassable };
}

/** No car has a braking limit this many times its cornering limit (0.85 g against 0.38 g). */
const MAX_AXIS_RATIO = 2.25;

/**
 * Share of the corner speed at which the tyres can still hold the car on a slope. At the corner speed
 * itself nothing is left, so it would roll faster downhill or slower uphill. Where the grip cannot
 * hold it at any speed, only as much is kept free as one step needs to stay within the ellipse. The
 * mode also limits how fast the car may gain speed, so there it has to be held downhill: otherwise
 * the share is 0.
 */
function slopeReserve(car: LimitCar, point: RoadPoint, grip: LimitGrip, stepM: number): number {
  const cos = cosOf(point.grade);
  const surfaceMs2 = grip.surfaceG * GRAVITY_MS2 * cos;
  const alongSlope = GRAVITY_MS2 * point.grade * cos;
  const uphill =
    alongSlope +
    GRAVITY_MS2 * cos * car.rollingResistance +
    dragAccel(car, Math.min(MAX_SPEED_MS, cornerSpeed(point, grip)));
  const curvature = Math.abs(point.curvature);
  const held = (neededMs2: number, limitMs2: number): number =>
    neededMs2 >= limitMs2 ? 0 : Math.sqrt(1 - (Math.max(0, neededMs2) / limitMs2) ** 2);
  const share = (driveMs2: number, brakeMs2: number, axisRatio: number, mustHold: boolean): number => {
    // Below this share, a faster start of a step never means a slower end
    const steady = 1 / Math.sqrt(1 + (2 * stepM * curvature * axisRatio) ** 2);
    const down = held(-alongSlope, brakeMs2);
    return Math.sqrt(
      Math.min(Math.max(steady, held(uphill, driveMs2)), mustHold ? down : Math.max(steady, down)),
    );
  };
  const physical = share(surfaceMs2 * tractionShare(car, grip.surfaceG), surfaceMs2, 1, false);
  if (!grip.mode) return physical;
  const { accelG, brakeG, latG } = grip.mode;
  // Seen from the lower corner speed of the mode, the surface has this much more to give
  const spare = Math.sqrt(Math.max(1, (grip.surfaceG * cos) / latG));
  return Math.min(
    physical * spare,
    share(accelG * GRAVITY_MS2, brakeG * GRAVITY_MS2, MAX_AXIS_RATIO, true),
  );
}

// ---------------------------------------------------------------------------
// The recorded road
// ---------------------------------------------------------------------------

export type LimitTrack = Pick<
  TelemetryTrackSoA,
  'length' | 't' | 'lat' | 'lon' | 'speedMs' | 'omegaZ' | 'flags'
>;

const SHAPE_STEP_M = 5;
/**
 * Curvature is the turn of the gyro over 20 m (less in tight turns, more in gentle bends), without the offset that the GPS heading shows over
 * 200 m to each side. With 20 m everywhere, measured on a synthetic road with 15 to 150 m corners at 5 Hz (5 m of drifting
 * GPS error, gyro noise of 0.9 °/s and offset of 0.3 °/s), the RMS error of the corner speed was
 * 2.3%, against 2.9% without the offset removed, 6.4% for yaw rate over speed, 16% for the GPS path
 * over 20 m and 25% over 40 m. At 0.2 times the speed it was 4.6, 8.0, 20, 25 and 28%.
 */
const TURN_HALF_STEPS = 2;
/** 20 m would flatten a junction turn. Where the road turns this much in them, only 10 m count. */
const TIGHT_HALF_STEPS = 1;
const TIGHT_TURN_RAD = [20, 30].map((deg) => (deg * Math.PI) / 180) as [number, number];
/** In a gentle bend the noise is as large as the turn. With less than this in every 20 m, 60 m count. */
const GENTLE_HALF_STEPS = 6;
const GENTLE_TURN_RAD = [3, 5].map((deg) => (deg * Math.PI) / 180) as [number, number];
const HEADING_HALF_STEPS = 4;
const OFFSET_HALF_STEPS = 40;
/** Fewer steps are too short to tell an offset from the error of the GPS. */
const MIN_OFFSET_STEPS = 40;
/** A larger offset is a faulty gyro, and stays visible as a disagreement. */
const MAX_OFFSET_RAD_S = (1 * Math.PI) / 180;
/** Gyro and GPS must agree on the turn over 100 m, or the shape of the road is unknown there. */
const AGREE_HALF_STEPS = 10;
const MAX_DISAGREEMENT_RAD = (25 * Math.PI) / 180;

/** Rows between which position, speed and yaw rate were all measured. */
interface Segment {
  fromRow: number;
  toRow: number;
  /** Every 5 m from the first row. */
  curvature: Float64Array;
  doubtful: Uint8Array;
}

interface RecordedRoad {
  distM: Float64Array;
  movingSec: Float64Array;
  segments: Segment[];
  /** Runs of rows on the move within a segment. */
  stretches: RowRange[];
}

/** Rows of the trip, both included. */
export interface RowRange {
  fromRow: number;
  toRow: number;
}

/** 0 up to the first value, 1 from the second one on. */
const fade = (value: number, [from, to]: readonly [number, number]): number =>
  Math.max(0, Math.min(1, (value - from) / (to - from)));

const clampIndex = (i: number, last: number): number => Math.max(0, Math.min(last, i));

function readRoad(track: LimitTrack, unknown: readonly Pick<RowStretch, 'startRow' | 'endRow'>[]): RecordedRoad {
  const n = track.length;
  const isLost = new Uint8Array(n);
  for (const { startRow, endRow } of unknown) isLost.fill(1, startRow, endRow + 1);
  const bad = TRACK_FLAG.IS_TUNNEL_DR | TRACK_FLAG.SPEED_ESTIMATED;
  for (let i = 0; i < n; i++) {
    const flags = track.flags[i] ?? 0;
    const values = [track.speedMs[i], track.omegaZ[i], track.lat[i], track.lon[i]];
    if (
      (flags & TRACK_FLAG.GPS_VALID) === 0 ||
      (flags & bad) !== 0 ||
      !values.every(Number.isFinite)
    ) {
      isLost[i] = 1;
    }
  }

  // The distance comes from the speed, because the noise of the positions would add length
  const distM = new Float64Array(n);
  const movingSec = new Float64Array(n);
  const turnRad = new Float64Array(n);
  /** Whether the row was reached on the move from the one before, with everything measured. */
  const isKnown = new Uint8Array(n);
  const segments: Segment[] = [];
  let from = 0;
  const closeSegment = (toRow: number): void => {
    if (toRow > from) segments.push({ fromRow: from, toRow, ...findCurvature(track, distM, movingSec, turnRad, from, toRow) });
  };
  for (let i = 1; i < n; i++) {
    const dt = (track.t[i] ?? 0) - (track.t[i - 1] ?? 0);
    const mean = ((track.speedMs[i - 1] ?? 0) + (track.speedMs[i] ?? 0)) / 2;
    const isGap = ((track.flags[i] ?? 0) & TRACK_FLAG.IS_GAP) !== 0;
    const moves = !isGap && dt > 0 && mean >= STOPPED_MS;
    distM[i] = (distM[i - 1] ?? 0) + (moves ? mean * dt : 0);
    movingSec[i] = (movingSec[i - 1] ?? 0) + (moves ? dt : 0);
    const isCut = isGap || dt <= 0 || isLost[i] === 1 || isLost[i - 1] === 1;
    // A car cannot turn without moving: at a standstill the gyro only shows its offset
    const rate = ((track.omegaZ[i - 1] ?? 0) + (track.omegaZ[i] ?? 0)) / 2;
    turnRad[i] = (turnRad[i - 1] ?? 0) + (moves && !isCut ? rate * dt : 0);
    if (isCut) {
      closeSegment(i - 1);
      from = i;
    } else if (moves) isKnown[i] = 1;
  }
  closeSegment(n - 1);

  for (const { fromRow, toRow, doubtful } of segments) {
    const startM = distM[fromRow] ?? 0;
    for (let i = fromRow + 1; i <= toRow; i++) {
      const step = Math.round(((distM[i] ?? 0) - startM) / SHAPE_STEP_M);
      if (doubtful[clampIndex(step, doubtful.length - 1)]) isKnown[i] = 0;
    }
  }
  const stretches: RecordedRoad['stretches'] = [];
  for (let i = 1; i < n; i++) {
    if (!isKnown[i]) continue;
    const last = stretches[stretches.length - 1];
    if (last?.toRow === i - 1) last.toRow = i;
    else stretches.push({ fromRow: i - 1, toRow: i });
  }
  return { distM, movingSec, segments, stretches };
}

function findCurvature(
  track: LimitTrack,
  distM: Float64Array,
  movingSec: Float64Array,
  turnRad: Float64Array,
  fromRow: number,
  toRow: number,
): Pick<Segment, 'curvature' | 'doubtful'> {
  const rows = [fromRow, toRow + 1] as const;
  const dist = distM.subarray(...rows);
  const startM = dist[0] ?? 0;
  const last = Math.max(1, Math.ceil(((dist[dist.length - 1] ?? 0) - startM) / SHAPE_STEP_M));
  const sample = (values: ArrayLike<number>): Float64Array =>
    Float64Array.from({ length: last + 1 }, (_, i) => interpolate(dist, values, startM + i * SHAPE_STEP_M));
  const at = (values: Float64Array, i: number): number => values[clampIndex(i, last)] ?? 0;
  /** Mean of the points nearby, with as many before as after. */
  const smooth = (values: Float64Array): Float64Array =>
    values.map((_, i) => {
      const half = Math.min(HEADING_HALF_STEPS, i, last - i);
      let sum = 0;
      for (let k = i - half; k <= i + half; k++) sum += values[k] ?? 0;
      return sum / (2 * half + 1);
    });

  const origin = { lat: track.lat[fromRow] ?? 0, lon: track.lon[fromRow] ?? 0 };
  const x = new Float64Array(dist.length);
  const y = new Float64Array(dist.length);
  for (let i = 0; i < dist.length; i++) {
    const enu = wgs84ToEnu(track.lat[fromRow + i] ?? 0, track.lon[fromRow + i] ?? 0, origin);
    x[i] = enu.x;
    y[i] = enu.y;
  }
  const east = smooth(sample(x));
  const north = smooth(sample(y));
  const gyro = sample(turnRad.subarray(...rows));
  const sec = sample(movingSec.subarray(...rows));

  /** How far the GPS heading is ahead of the gyro. */
  const ahead = new Float64Array(last + 1);
  for (let i = 0; i <= last; i++) {
    const dx = at(east, i + HEADING_HALF_STEPS) - at(east, i - HEADING_HALF_STEPS);
    const dy = at(north, i + HEADING_HALF_STEPS) - at(north, i - HEADING_HALF_STEPS);
    const raw = Math.atan2(dy, dx) - (gyro[i] ?? 0);
    const before = i > 0 ? (ahead[i - 1] ?? 0) : raw;
    ahead[i] = before + Math.atan2(Math.sin(raw - before), Math.cos(raw - before));
  }
  const steady = smooth(ahead);

  const lengthM = (dist[dist.length - 1] ?? 0) - startM;
  /** Turn and curvature over the steps to each side of every point, with the offset removed. */
  const turnOver = (halfSteps: number): { rad: Float64Array; perM: Float64Array } => {
    const rad = new Float64Array(last + 1);
    const perM = new Float64Array(last + 1);
    for (let i = 0; i <= last; i++) {
      // Near an end the window gets shorter on both sides, or it would lean towards the middle
      const half = Math.max(1, Math.min(halfSteps, i, last - i));
      const a = clampIndex(i - half, last);
      const b = clampIndex(i + half, last);
      rad[i] = at(gyro, b) - at(gyro, a) + (offsets[i] ?? 0) * (at(sec, b) - at(sec, a));
      // The last step may reach past the end of the segment
      const drivenM = Math.min(b * SHAPE_STEP_M, lengthM) - a * SHAPE_STEP_M;
      perM[i] = drivenM > 0 ? (rad[i] ?? 0) / drivenM : 0;
    }
    return { rad, perM };
  };

  const curvature = new Float64Array(last + 1);
  const offsets = new Float64Array(last + 1);
  const doubtful = new Uint8Array(last + 1);
  for (let i = 0; i <= last; i++) {
    const change = (half: number): { rad: number; sec: number; steps: number } => {
      const a = clampIndex(i - half, last);
      const b = clampIndex(i + half, last);
      return { rad: at(steady, b) - at(steady, a), sec: at(sec, b) - at(sec, a), steps: b - a };
    };
    const far = change(OFFSET_HALF_STEPS);
    const offset =
      far.steps >= MIN_OFFSET_STEPS && far.sec > 0
        ? Math.max(-MAX_OFFSET_RAD_S, Math.min(MAX_OFFSET_RAD_S, far.rad / far.sec))
        : 0;
    offsets[i] = offset;
    const near = change(AGREE_HALF_STEPS);
    if (Math.abs(near.rad - offset * near.sec) > MAX_DISAGREEMENT_RAD) doubtful[i] = 1;
  }

  // The three windows fade into each other, so that the speed has no step where they change
  const tight = turnOver(TIGHT_HALF_STEPS);
  const normal = turnOver(TURN_HALF_STEPS);
  const gentle = turnOver(GENTLE_HALF_STEPS);
  for (let i = 0; i <= last; i++) {
    let sharpest = 0;
    for (let k = Math.max(0, i - GENTLE_HALF_STEPS); k <= Math.min(last, i + GENTLE_HALF_STEPS); k++) {
      sharpest = Math.max(sharpest, Math.abs(normal.rad[k] ?? 0));
    }
    const toTight = fade(Math.abs(normal.rad[i] ?? 0), TIGHT_TURN_RAD);
    const toNormal = fade(sharpest, GENTLE_TURN_RAD);
    const wide = (gentle.perM[i] ?? 0) * (1 - toNormal) + (normal.perM[i] ?? 0) * toNormal;
    curvature[i] = wide * (1 - toTight) + (tight.perM[i] ?? 0) * toTight;
  }
  return { curvature, doubtful };
}

// ---------------------------------------------------------------------------
// A recorded trip
// ---------------------------------------------------------------------------

/** Per point of the known road. The points of one stretch follow each other every 2.5 m at most. */
export interface LimitRoad {
  distM: Float64Array;
  curvature: Float64Array;
  /** Share, 0 where the slope is unknown or not to be trusted. */
  grade: Float64Array;
  recordedMs: Float64Array;
  /** Index of the first point of each stretch. */
  starts: number[];
  /** The rows of the trip at both ends of each stretch. */
  stretches: RowRange[];
  /** Per row of the trip: how far it had driven, from the recorded speed. */
  rowDistM: Float64Array;
  /** Driven distance of the whole trip, and the part of it with a known limit. */
  totalM: number;
  knownM: number;
  usesSlope: boolean;
}

export interface LimitProfile {
  /** Per point of the road. */
  speedMs: Float64Array;
  /** Per row of the trip. `NaN` where the limit is unknown. */
  rowLimitMs: Float32Array;
  /** Per row: the time and the speed of the simulated car. */
  rowSec: Float64Array;
  rowSpeedMs: Float32Array;
  /** Time on the known road. */
  knownSec: number;
  /** Known road where the car could not climb, or would roll away whatever it does. */
  impassableM: number;
  /** Known road where the recorded speed was above this limit. */
  exceededM: number;
}

export interface LimitCorner {
  kind: Exclude<RoadPart['kind'], 'straight'>;
  /** In driving order, from 1. */
  number: number;
  lengthM: number;
  turnRad: number;
  /** Trip time at which the recorded car entered it. */
  startSec: number;
  /** The car stopped in it, or part of it is unknown: the simulation repeats that part. */
  isPartial: boolean;
  /**
   * The simulated car is slower here than the road allows, because it leaves a stop or an unknown
   * stretch nearby, or has to slow down for one.
   */
  isHeldBack: Record<LimitLevel, boolean>;
  /** Without the time standing still. */
  recorded: CornerPass;
  simulated: Record<LimitLevel, CornerPass>;
}

export interface CornerPass {
  sec: number;
  lowestMs: number;
}

export interface LimitSpeedResult {
  road: LimitRoad;
  levels: Record<LimitLevel, LimitProfile>;
  /** Recorded time on the known road. */
  recordedKnownSec: number;
  corners: LimitCorner[];
  estimates: LimitEstimate[];
}

export interface LimitSpeedInput {
  track: LimitTrack;
  /** Per row, in percent. `null` when the slope is not to be trusted. */
  gradePct: ArrayLike<number> | null;
  /** Rows with missing or estimated data, from the data-quality report. */
  unknownRows: readonly Pick<RowStretch, 'startRow' | 'endRow'>[];
  vehicleSpecs: ResolvedVehicleSpecs;
  kammLimits: KammLimits;
}

/** A corner this much slower than it would be with free ends is not set by the road. */
const HELD_BACK_SHARE = 0.03;
/** Noise of the recorded speed: a smaller excess proves nothing. */
const SPEED_NOISE_MS = 0.3;
/** This close to the end of a known stretch, the limit says more about that end than about the road. */
const END_MARGIN_M = 5;
/** Distance between two places where the simulated car is compared with the recorded one. */
const PLACE_STEP_M = 10;

export function simulateLimitSpeed(input: LimitSpeedInput): LimitSpeedResult {
  const { track, gradePct, unknownRows, vehicleSpecs, kammLimits } = input;
  const recorded = readRoad(track, unknownRows);
  const { car, estimates } = resolveLimitCar(vehicleSpecs);
  const { distM, movingSec, stretches, segments } = recorded;

  // Points of the road
  const points = { distM: [] as number[], curvature: [] as number[], grade: [] as number[], recordedMs: [] as number[] };
  const starts: number[] = [];
  let knownM = 0;
  let recordedKnownSec = 0;
  let segment = 0;
  for (const { fromRow, toRow } of stretches) {
    while ((segments[segment]?.toRow ?? Infinity) < toRow) segment++;
    const { curvature = new Float64Array(1), fromRow: segmentRow = 0 } = segments[segment] ?? {};
    const rows = [fromRow, toRow + 1] as const;
    const dist = distM.subarray(...rows);
    const startM = dist[0] ?? 0;
    const lengthM = (dist[dist.length - 1] ?? 0) - startM;
    const steps = Math.max(MIN_STEPS, Math.ceil(lengthM / STEP_M));
    starts.push(points.distM.length);
    knownM += lengthM;
    recordedKnownSec += (movingSec[toRow] ?? 0) - (movingSec[fromRow] ?? 0);
    for (let k = 0; k <= steps; k++) {
      const at = k === steps ? startM + lengthM : startM + (k / steps) * lengthM;
      points.distM.push(at);
      const place = (at - (distM[segmentRow] ?? 0)) / SHAPE_STEP_M;
      const before = clampIndex(Math.floor(place), curvature.length - 1);
      const after = clampIndex(before + 1, curvature.length - 1);
      const share = Math.min(1, place - before);
      points.curvature.push((curvature[before] ?? 0) * (1 - share) + (curvature[after] ?? 0) * share);
      points.recordedMs.push(interpolate(dist, track.speedMs.subarray(...rows), at));
      const pct = gradePct?.[clampIndex(fromRow + lastAtOrBelow(dist, at), track.length - 1)] ?? 0;
      points.grade.push(Number.isFinite(pct) ? pct / 100 : 0);
    }
  }
  const road: LimitRoad = {
    distM: Float64Array.from(points.distM),
    curvature: Float64Array.from(points.curvature),
    grade: Float64Array.from(points.grade),
    recordedMs: Float64Array.from(points.recordedMs),
    starts,
    stretches,
    rowDistM: distM,
    totalM: distM[distM.length - 1] ?? 0,
    knownM,
    usesSlope: gradePct !== null,
  };

  const physical = simulateLevel(track, recorded, road, car, limitGrip(kammLimits, 'physical'));
  const mode = simulateLevel(track, recorded, road, car, limitGrip(kammLimits, 'mode'));
  const levels = { physical: physical.profile, mode: mode.profile };
  const freeMs = { physical: physical.freeMs, mode: mode.freeMs };
  return {
    road,
    levels,
    recordedKnownSec,
    corners: segments.length > 0 ? findCorners(track, recorded, road, levels, freeMs) : [],
    estimates,
  };
}

function simulateLevel(
  track: LimitTrack,
  { distM, stretches }: RecordedRoad,
  road: LimitRoad,
  car: LimitCar,
  grip: LimitGrip,
): { profile: LimitProfile; freeMs: Float64Array } {
  const n = track.length;
  const speedMs = new Float64Array(road.distM.length);
  /** The same with nothing to start from or slow down for at the ends of the stretches. */
  const freeMs = new Float64Array(road.distM.length);
  const rowLimitMs = new Float32Array(n).fill(Number.NaN);
  const rowSpeedMs = Float32Array.from(track.speedMs);
  const rowSec = new Float64Array(n);
  let knownSec = 0;
  let impassableM = 0;
  let exceededM = 0;
  let sec = track.t[0] ?? 0;
  let row = 0;
  /** Unknown rows pass as recorded. */
  const passUntil = (to: number): void => {
    for (; row <= to; row++) {
      if (row > 0) sec += Math.max(0, (track.t[row] ?? 0) - (track.t[row - 1] ?? 0));
      rowSec[row] = sec;
    }
  };

  stretches.forEach(({ fromRow, toRow }, index) => {
    const from = road.starts[index] ?? 0;
    const to = road.starts[index + 1] ?? road.distM.length;
    const dist = road.distM.subarray(from, to);
    const stretch = {
      distM: dist,
      curvature: road.curvature.subarray(from, to),
      grade: road.grade.subarray(from, to),
    };
    const solved = solveLimitSpeed(stretch, car, grip, {
      entryMs: track.speedMs[fromRow] ?? 0,
      exitMs: track.speedMs[toRow] ?? 0,
    });
    speedMs.set(solved.speedMs, from);
    const free = solveLimitSpeed(stretch, car, grip, { entryMs: Infinity, exitMs: Infinity });
    freeMs.set(free.speedMs, from);

    const speedSq = solved.speedMs.map((v) => v * v);
    const speedAt = (at: number): number => Math.sqrt(interpolate(dist, speedSq, at));
    const secAt = new Float64Array(dist.length);
    for (let k = 1; k < dist.length; k++) {
      const step = (dist[k] ?? 0) - (dist[k - 1] ?? 0);
      const ends = (solved.speedMs[k - 1] ?? 0) + (solved.speedMs[k] ?? 0);
      secAt[k] = (secAt[k - 1] ?? 0) + (2 * step) / ends;
      if (solved.impassable[k] || solved.impassable[k - 1]) impassableM += step;
      const middle = (values: Float64Array): number =>
        ((values[from + k - 1] ?? 0) + (values[from + k] ?? 0)) / 2;
      if (middle(road.recordedMs) > middle(speedMs) + SPEED_NOISE_MS) exceededM += step;
    }

    passUntil(fromRow);
    const startSec = sec;
    for (row = fromRow; row <= toRow; row++) {
      const at = distM[row] ?? 0;
      const v = speedAt(at);
      const k = lastAtOrBelow(dist, at);
      sec = startSec + (secAt[k] ?? 0) + (2 * (at - (dist[k] ?? 0))) / ((solved.speedMs[k] ?? 0) + v);
      rowSec[row] = sec;
      rowSpeedMs[row] = v;
      rowLimitMs[row] = v;
    }
    knownSec += secAt[dist.length - 1] ?? 0;
  });
  passUntil(n - 1);
  return {
    profile: { speedMs, rowLimitMs, rowSec, rowSpeedMs, knownSec, impassableM, exceededM },
    freeMs,
  };
}

function findCorners(
  track: LimitTrack,
  { distM, movingSec, segments, stretches }: RecordedRoad,
  road: LimitRoad,
  levels: Record<LimitLevel, LimitProfile>,
  freeMs: Record<LimitLevel, Float64Array>,
): LimitCorner[] {
  const corners: LimitCorner[] = [];
  /** Moving time per row of the simulated car, which stands still when the recorded one does. */
  const simulatedSec = (['physical', 'mode'] as const).map((level) => {
    const moving = new Float64Array(track.length);
    const { rowSec } = levels[level];
    for (let i = 1; i < track.length; i++) {
      const moves = (distM[i] ?? 0) > (distM[i - 1] ?? 0);
      moving[i] = (moving[i - 1] ?? 0) + (moves ? (rowSec[i] ?? 0) - (rowSec[i - 1] ?? 0) : 0);
    }
    return { level, moving };
  });

  for (const { fromRow, toRow, curvature } of segments) {
    const startM = distM[fromRow] ?? 0;
    const endM = distM[toRow] ?? 0;
    // The shape follows from the curvature, without the noise of the positions
    const shape = { x: [0], y: [0] };
    let heading = 0;
    for (let i = 1; i < curvature.length; i++) {
      heading += (((curvature[i - 1] ?? 0) + (curvature[i] ?? 0)) / 2) * SHAPE_STEP_M;
      shape.x.push((shape.x[i - 1] ?? 0) + Math.cos(heading) * SHAPE_STEP_M);
      shape.y.push((shape.y[i - 1] ?? 0) + Math.sin(heading) * SHAPE_STEP_M);
    }
    for (const { kind, from, to, turnRad } of splitRoad(shape)) {
      if (kind === 'straight') continue;
      const a = Math.min(endM, startM + from * SHAPE_STEP_M);
      const b = Math.min(endM, startM + to * SHAPE_STEP_M);
      if (b <= a) continue;
      const during = (values: Float64Array): number =>
        interpolate(distM, values, b) - interpolate(distM, values, a);
      const lowest = (values: ArrayLike<number>): number => {
        let least = Math.min(interpolate(distM, values, a), interpolate(distM, values, b));
        for (let i = lastAtOrBelow(distM, a) + 1; i < track.length && (distM[i] ?? 0) <= b; i++) {
          least = Math.min(least, values[i] ?? Infinity);
        }
        return least;
      };
      const firstSec = arrivalSec(track.t, distM, a);
      const pass = (level: LimitLevel): CornerPass => ({
        sec: during(simulatedSec.find((s) => s.level === level)?.moving ?? movingSec),
        lowestMs: lowest(levels[level].rowSpeedMs),
      });
      const isHeldBack = (level: LimitLevel): boolean => {
        let least = Infinity;
        let leastFree = Infinity;
        road.distM.forEach((at, i) => {
          if (at < a || at > b) return;
          least = Math.min(least, levels[level].speedMs[i] ?? Infinity);
          leastFree = Math.min(leastFree, freeMs[level][i] ?? Infinity);
        });
        return least < (1 - HELD_BACK_SHARE) * leastFree;
      };
      corners.push({
        kind,
        number: corners.length + 1,
        lengthM: b - a,
        turnRad,
        startSec: firstSec,
        isPartial: !stretches.some(
          (s) => (distM[s.fromRow] ?? 0) <= a + 1e-6 && (distM[s.toRow] ?? 0) >= b - 1e-6,
        ),
        isHeldBack: { physical: isHeldBack('physical'), mode: isHeldBack('mode') },
        recorded: { sec: during(movingSec), lowestMs: lowest(track.speedMs) },
        simulated: { physical: pass('physical'), mode: pass('mode') },
      });
    }
  }
  return corners;
}

// ---------------------------------------------------------------------------
// The simulated car as a ghost
// ---------------------------------------------------------------------------

/** The recorded trip driven with the simulated speeds: the same rows and places at other times. */
export function simulatedTrack(
  track: TelemetryTrackSoA,
  profile: Pick<LimitProfile, 'rowSec' | 'rowSpeedMs'>,
  lean: Pick<ResolvedVehicleSpecs, 'rollRadPerG' | 'pitchRadPerG'>,
): TelemetryTrackSoA {
  const { rowSec, rowSpeedMs } = profile;
  const n = track.length;
  const ax = new Float32Array(n);
  const ay = new Float32Array(n);
  const omegaZ = new Float32Array(n);
  const rollRad = new Float32Array(n);
  const pitchRad = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const v = rowSpeedMs[i] ?? 0;
    // The same turn in another time
    const pace = v / Math.max(STOPPED_MS, track.speedMs[i] ?? 0);
    omegaZ[i] = (track.omegaZ[i] ?? 0) * pace;
    ay[i] = v * (omegaZ[i] ?? 0);
    const dt = (rowSec[i] ?? 0) - (rowSec[i - 1] ?? 0);
    ax[i] = i > 0 && dt > 0 ? (v - (rowSpeedMs[i - 1] ?? 0)) / dt : 0;
    rollRad[i] = ((ay[i] ?? 0) / GRAVITY_MS2) * (lean.rollRadPerG ?? 0);
    pitchRad[i] = (-(ax[i] ?? 0) / GRAVITY_MS2) * (lean.pitchRadPerG ?? 0);
  }
  return { ...track, t: rowSec, speedMs: rowSpeedMs, ax, ay, omegaZ, rollRad, pitchRad };
}

/** The recorded speed as a share of the limit, in percent per row. `NaN` where it says nothing. */
export function limitUsePct(
  track: Pick<TelemetryTrackSoA, 'length' | 'speedMs'>,
  { road, levels }: LimitSpeedResult,
  level: LimitLevel,
): Float32Array {
  const use = new Float32Array(track.length).fill(Number.NaN);
  const { rowLimitMs } = levels[level];
  for (const { fromRow, toRow } of road.stretches) {
    const startM = road.rowDistM[fromRow] ?? 0;
    const endM = road.rowDistM[toRow] ?? 0;
    for (let i = fromRow; i <= toRow; i++) {
      const at = road.rowDistM[i] ?? 0;
      // At its ends the limit is the recorded speed itself
      if (at - startM < END_MARGIN_M || endM - at < END_MARGIN_M) continue;
      use[i] = (100 * (track.speedMs[i] ?? 0)) / (rowLimitMs[i] ?? Number.NaN);
    }
  }
  return use;
}

/**
 * The simulated car against the recorded one, for the ghost. Both have the same rows, so nothing has
 * to be matched. Every known stretch starts side by side, and the simulated car waits at its end:
 * otherwise it would be gone after the first few corners.
 */
export function compareWithSimulation(
  track: TelemetryTrackSoA,
  simulated: TelemetryTrackSoA,
  { rowDistM, stretches }: Pick<LimitRoad, 'rowDistM' | 'stretches'>,
): GhostComparison {
  const progress = (t: Float64Array): RouteProgress => {
    const movingSec = new Float64Array(track.length);
    for (let i = 1; i < track.length; i++) {
      const moves = (rowDistM[i] ?? 0) > (rowDistM[i - 1] ?? 0);
      movingSec[i] = (movingSec[i - 1] ?? 0) + (moves ? (t[i] ?? 0) - (t[i - 1] ?? 0) : 0);
    }
    return { distM: rowDistM, movingSec, unverifiedSec: new Float64Array(track.length) };
  };
  const shared = stretches.map(({ fromRow, toRow }, k) => {
    const places: number[] = [];
    for (let i = fromRow; i <= toRow; i++) {
      const at = rowDistM[i] ?? 0;
      if (i === fromRow || i === toRow || at - (places[places.length - 1] ?? 0) >= PLACE_STEP_M) {
        places.push(at);
      }
    }
    const distM = Float64Array.from(places);
    // Parked at the start or end of the trip counts as well
    const next = k + 1 < stretches.length ? (stretches[k + 1]?.fromRow ?? toRow) : track.length - 1;
    const first = k === 0 && rowDistM[fromRow] === 0 ? 0 : fromRow;
    // Both stand at the same place until the driver goes on. Any other unknown part hides the ghost.
    const waits = rowDistM[next] === rowDistM[toRow];
    return {
      mainDistM: distM,
      ghostDistM: distM,
      stops: [],
      mainStartSec: track.t[fromRow] ?? 0,
      ghostStartSec: simulated.t[fromRow] ?? 0,
      mainEndSec: track.t[toRow] ?? 0,
      shownFromSec: track.t[first] ?? 0,
      shownToSec: track.t[waits ? next : toRow] ?? 0,
    };
  });
  const comparison = createGhostComparison(track, simulated, {
    main: progress(track.t),
    ghost: progress(simulated.t),
    stretches: shared,
  });
  return {
    ...comparison,
    at(mainSec, out) {
      const difference = comparison.at(mainSec, out);
      const endRow = stretches[difference.stretch]?.toRow;
      if (endRow !== undefined) {
        difference.ghostSec = Math.min(difference.ghostSec, simulated.t[endRow] ?? 0);
      }
      return difference;
    },
  };
}
