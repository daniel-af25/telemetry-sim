/**
 * Compares two or more graded trips: which ones may be compared, their totals, and the results on
 * each corner and straight of the road they share.
 *
 * The road is that of one trip, the reference, matched with every other trip by the alignment of the
 * ghost car. Its shape is the average of all of them, and it alone decides where corners are, so all
 * trips get the same parts.
 *
 * A time difference counts only when it is larger than what the GPS error can cause on that part.
 * The errors below were measured with synthetic trips and 4 m of GPS error per axis, not on the road.
 *
 * Tests:
 *   npx vitest run test/sessionComparison.test.ts
 */
import type { CalibrationMode } from './calibration.ts';
import type { DataQualityReport, QualityReason } from './dataQuality.ts';
import {
  alignTrips,
  arrivalSec,
  departureSec,
  interpolate,
  lastAtOrBelow,
  MIN_SHARED_M,
  type GhostAlignment,
  type RouteProgress,
} from './ghostSync.ts';
import type { DynamicKammLimitsResult } from './kamm.ts';
import { wgs84ToEnu, type Wgs84Coord } from './kinematics.ts';
import type { TelemetryPipelineSummary } from './pipeline.ts';
import { TRACK_FLAG, type TelemetryTrackSoA } from './soa.ts';
import type { Incident, TripMode } from './types.ts';
import type { ResolvedVehicleSpecs } from './vehicleSpecs.ts';

export const MIN_COMPARED_TRIPS = 2;
export const MAX_COMPARED_TRIPS = 6;

const GRAVITY_MS2 = 9.80665;
/** Slower rows say nothing about grip, as for the peaks of the summary. */
const MIN_PEAK_SPEED_MS = 5 / 3.6;
/**
 * A trip that would cut the common road to less than this share of the longest road that two trips
 * share only takes part in the totals.
 */
const MIN_COMMON_SHARE = 0.5;
/** Share of the time on a part that may lack a measured speed before its time is not judged. */
const MAX_UNVERIFIED_SHARE = 0.05;

const SHAPE_STEP_M = 5;
/** The positions are averaged over this many steps to each side, and the heading spans as many. */
const SHAPE_HALF_STEPS = 3;
/** A corner is tighter than this, */
const MAX_CORNER_RADIUS_M = 250;
/** turns by more than this (30 degrees), */
const MIN_CORNER_TURN_RAD = Math.PI / 6;
/** and is at least this long. */
const MIN_CORNER_M = 30;
/** Two corners in the same direction with less than this between them are one. */
const MAX_CORNER_BREAK_M = 30;
/** A shorter straight belongs to the corners next to it. */
const MIN_STRAIGHT_M = 50;

/** How far apart along the road the matched places of two trips are (one sigma). */
const PLACE_ERROR_M = 5;
/** The same for the length between two matched places: less for a short part, whose ends move together. */
const LONG_LENGTH_ERROR_M = 7;
const LENGTH_ERROR_SCALE_M = 300;
/**
 * Differences up to this many sigmas are not clear, for 2 to 6 trips. With more trips there are more
 * pairs, so a large difference by chance is more likely. These keep such chance wins about as rare
 * for six trips as for two, also with a GPS error of 6 m.
 */
const CLEAR_SIGMAS = [3, 3.6, 3.9, 4.15, 4.3];

/** A car that brakes for a stop, or pulls away, changes its speed by at least this in 3 s. */
const MIN_STOP_RAMP_MS = 0.75;
const STOP_RAMP_SEC = 3;
/** Braking or pulling away for less than this (2 rows) on a part does not matter there. */
const MIN_STOP_OVERLAP_SEC = 0.4;
/** A trip this close to an end of the common road is standing at that end. */
const SAME_PLACE_M = 20;
/** With less than this share of the common road free of stops, nobody wins on the whole of it. */
const MIN_COUNTED_SHARE = 0.5;

/** What every trip must have been graded with. */
export interface ComparisonSettings {
  tripMode: TripMode;
  surfaceGrip: number;
  calibrationMode: CalibrationMode;
  scoringVersion: string;
}

/** Everything that the comparison reads of a trip. */
export interface ComparableTrip {
  id: string;
  settings: Omit<ComparisonSettings, 'scoringVersion'>;
  track: Pick<
    TelemetryTrackSoA,
    'length' | 't' | 'lat' | 'lon' | 'speedMs' | 'flags' | 'ax' | 'ay' | 'kammIndex'
  >;
  summary: Pick<TelemetryPipelineSummary, 'finalScore' | 'scoringVersion'>;
  incidents: readonly Pick<Incident, 'elapsedSec'>[];
  vehicleSpecs: ResolvedVehicleSpecs;
  kammLimits: DynamicKammLimitsResult;
  dataQuality: Pick<DataQualityReport, 'level' | 'reasons' | 'calibration'>;
}

export type ExclusionReason =
  | 'insufficient'
  | 'scoring_version'
  | 'trip_mode'
  | 'surface_grip'
  | 'calibration_mode';

export interface TripVerdict {
  id: string;
  /** Empty when the trip may be compared. */
  exclusions: ExclusionReason[];
  /** What to keep in mind about its data. */
  reservations: QualityReason[];
  /** 1 for the best grade, shared by equal grades. `null` when excluded, or with nothing to rank. */
  rank: number | null;
}

export interface TripTime {
  id: string;
  /** Without the time standing still. */
  movingSec: number;
  stoppedSec: number;
  /** One sigma of what the GPS error does to `movingSec` in a comparison. */
  errorSec: number;
  /** Too much of it has no measured speed, so `movingSec` is not judged. */
  isEstimated: boolean;
  /**
   * The trip stopped on the part, or next to it and braked or pulled away on it. Those seconds are
   * not standing still, so `movingSec` is not judged either.
   */
  stop: 'here' | 'beside' | null;
  /** Seconds behind the fastest judged trip. */
  behindSec: number;
  /**
   * `fastest` only when every other judged trip is clearly slower. `similar`: no clear difference
   * to the fastest. `unjudged`: estimated, a stop, or nothing to compare
   * with.
   */
  verdict: 'fastest' | 'similar' | 'slower' | 'unjudged';
}

export interface PartResult extends TripTime {
  /** When the trip entered and left the part. */
  fromSec: number;
  toSec: number;
  /** While moving. `null` when it never moved. */
  averageSpeedMs: number | null;
  lowestSpeedMs: number;
  /** Highest use of the limits of its own car: 1 is the limit. */
  peakGrip: number;
  peakBrakeG: number;
  peakLatG: number;
  incidentCount: number;
}

export interface RoadPart {
  kind: 'left' | 'right' | 'straight';
  /** Counts corners and straights apart, in driving order. */
  number: number;
  lengthM: number;
  /** Total change of direction. */
  turnRad: number;
  /** The shape for a drawing, in metres east and north. */
  x: number[];
  y: number[];
  /** In the order of `CommonRoad.tripIds`. */
  results: PartResult[];
  /** At least one trip was clearly slower than the fastest. */
  isClear: boolean;
}

export interface CommonRoad {
  /** In the order of the trips. */
  tripIds: string[];
  lengthM: number;
  /** Separate stretches of road. A new one starts after a detour. */
  stretches: number;
  parts: RoadPart[];
  /** The parts where no trip stopped, added up, in the order of `tripIds`. */
  totals: TripTime[];
  /** What is not in the totals, because at least one trip stopped there. */
  leftOut: { parts: number; lengthM: number; isTooMuch: boolean };
}

export interface TripComparison {
  /** In the order of the trips. */
  trips: TripVerdict[];
  /** `null` when no two comparable trips share a road. */
  road: CommonRoad | null;
  /** Comparable trips that only take part in the totals. */
  offRoad: { id: string; reason: 'no_shared_road' | 'too_little' }[];
  /** The accelerations of the comparable trips come from different calibration methods. */
  mixedCalibration: boolean;
  /** Default values of the car do not matter, because all trips use the same ones. */
  defaultsIgnored: boolean;
}

// ---------------------------------------------------------------------------
// Which trips may be compared
// ---------------------------------------------------------------------------

function findExclusions(trip: ComparableTrip, wanted: ComparisonSettings): ExclusionReason[] {
  const reasons: ExclusionReason[] = [];
  if (trip.dataQuality.level === 'insufficient') reasons.push('insufficient');
  if (trip.summary.scoringVersion !== wanted.scoringVersion) reasons.push('scoring_version');
  if (trip.settings.tripMode !== wanted.tripMode) reasons.push('trip_mode');
  if (Math.abs(trip.settings.surfaceGrip - wanted.surfaceGrip) > 1e-4) reasons.push('surface_grip');
  if (trip.settings.calibrationMode !== wanted.calibrationMode) reasons.push('calibration_mode');
  return reasons;
}

/** Everything about a car that decides what a trip is graded with. */
function carKey({ vehicleSpecs: car, kammLimits: limits }: ComparableTrip): string {
  return JSON.stringify([
    car.name,
    car.curbMassKg,
    car.payloadKg,
    car.powerHp,
    car.tireSize,
    car.drivetrain,
    car.surfaceGrip,
    car.wheelbaseL,
    car.trackF,
    car.trackR,
    car.cgHeight,
    car.frontWeightRatio,
    limits.accelLimit,
    limits.brakeLimit,
    limits.latLimit,
    limits.gripLimitG,
  ]);
}

// ---------------------------------------------------------------------------
// The road that the trips share
// ---------------------------------------------------------------------------

/** A range of the reference trip that every trip of the group drove, in driven distance. */
interface CommonStretch {
  fromM: number;
  toM: number;
  /** The same places in each trip of the group: `null` for the reference itself. */
  maps: ({ refDistM: Float64Array; distM: Float64Array } | null)[];
}

interface Group {
  reference: number;
  /** Indices of the trips, the reference first. */
  members: number[];
  progress: RouteProgress[];
  stretches: CommonStretch[];
}

const lengthOf = (stretches: readonly CommonStretch[]): number =>
  stretches.reduce((sum, { fromM, toM }) => sum + toM - fromM, 0);

function stretchesWith({ stretches }: GhostAlignment): CommonStretch[] {
  return stretches.map(({ mainDistM, ghostDistM }) => ({
    fromM: mainDistM[0] ?? 0,
    toM: mainDistM[mainDistM.length - 1] ?? 0,
    maps: [{ refDistM: mainDistM, distM: ghostDistM }],
  }));
}

function intersect(a: readonly CommonStretch[], b: readonly CommonStretch[]): CommonStretch[] {
  return a
    .flatMap((one) =>
      b.map((other) => ({
        fromM: Math.max(one.fromM, other.fromM),
        toM: Math.min(one.toM, other.toM),
        maps: [...one.maps, ...other.maps],
      })),
    )
    .filter(({ fromM, toM }) => toM - fromM >= MIN_SHARED_M);
}

interface SharedRoad {
  index: number;
  alignment: GhostAlignment;
  stretches: CommonStretch[];
}

/** What every other trip shares with the reference, the longest road first. */
function findSharedRoads(trips: readonly ComparableTrip[], reference: number): SharedRoad[] {
  const main = trips[reference];
  if (!main) return [];
  return trips
    .flatMap((trip, index) => {
      if (index === reference) return [];
      const alignment = alignTrips(main.track, trip.track);
      const stretches = stretchesWith(alignment);
      return stretches.length > 0 ? [{ index, alignment, stretches }] : [];
    })
    .sort((a, b) => lengthOf(b.stretches) - lengthOf(a.stretches));
}

/** Adds trips to the reference as long as they leave at least `minLengthM` of common road. */
function groupAround(
  reference: number,
  shared: readonly SharedRoad[],
  minLengthM: number,
): Group | null {
  const [first] = shared;
  if (!first) return null;
  const group: Group = {
    reference,
    members: [reference],
    progress: [first.alignment.main],
    stretches: [{ fromM: -Infinity, toM: Infinity, maps: [null] }],
  };
  for (const { index, alignment, stretches } of shared) {
    const common = intersect(group.stretches, stretches);
    if (lengthOf(common) < minLengthM) continue;
    group.members.push(index);
    group.progress.push(alignment.ghost);
    group.stretches = common;
  }
  return group.members.length >= MIN_COMPARED_TRIPS ? group : null;
}

/** The largest group, and among equal ones the one with most road. */
function findGroup(trips: readonly ComparableTrip[]): Group | null {
  const shared = trips.map((_, reference) => findSharedRoads(trips, reference));
  const longestM = Math.max(0, ...shared.map(([first]) => lengthOf(first?.stretches ?? [])));
  let best: Group | null = null;
  shared.forEach((roads, reference) => {
    const group = groupAround(reference, roads, MIN_COMMON_SHARE * longestM);
    if (!group) return;
    const more = group.members.length - (best?.members.length ?? 0);
    // Another reference measures the same road a little differently: that is no reason to change
    const longer = lengthOf(group.stretches) > 1.05 * lengthOf(best?.stretches ?? []);
    if (more > 0 || (more === 0 && longer)) best = group;
  });
  return best;
}

/** Where a trip of the group was at a place of the reference. */
function placeOf(stretch: CommonStretch, member: number, refM: number): number {
  const map = stretch.maps[member];
  return map ? interpolate(map.refDistM, map.distM, refM) : refM;
}

// ---------------------------------------------------------------------------
// Corners and straights
// ---------------------------------------------------------------------------

/** Points every 5 m along a road. */
export interface RoadShape {
  x: number[];
  y: number[];
}

/** Points of the shape, both included: the last one is the first of the next section. */
export interface RoadSection {
  kind: RoadPart['kind'];
  from: number;
  to: number;
  turnRad: number;
}

/** Averages the points nearby, with as many before as after, so that the ends stay in place. */
function smooth(values: readonly number[]): number[] {
  return values.map((_, i) => {
    const half = Math.min(SHAPE_HALF_STEPS, i, values.length - 1 - i);
    const near = values.slice(i - half, i + half + 1);
    return near.reduce((sum, value) => sum + value, 0) / near.length;
  });
}

/** Splits a road into corners and straights, from its shape alone. */
export function splitRoad(shape: RoadShape): RoadSection[] {
  const last = shape.x.length - 1;
  if (last < 1) return [];
  const x = smooth(shape.x);
  const y = smooth(shape.y);
  const at = (values: readonly number[], i: number): number =>
    values[Math.max(0, Math.min(last, i))] ?? 0;

  /** Change of direction per step. Positive to the left. */
  const turns: number[] = [];
  const chord = (i: number): [number, number] => [
    at(x, i + SHAPE_HALF_STEPS) - at(x, i - SHAPE_HALF_STEPS),
    at(y, i + SHAPE_HALF_STEPS) - at(y, i - SHAPE_HALF_STEPS),
  ];
  for (let i = 0; i <= last; i++) {
    const from = Math.max(0, i - SHAPE_HALF_STEPS);
    const to = Math.min(last, i + SHAPE_HALF_STEPS);
    const [ax, ay] = chord(from);
    const [bx, by] = chord(to);
    turns.push(Math.atan2(ax * by - ay * bx, ax * bx + ay * by) / Math.max(1, to - from));
  }

  interface Corner {
    from: number;
    to: number;
    turnRad: number;
  }
  const minTurn = SHAPE_STEP_M / MAX_CORNER_RADIUS_M;
  const bends: Corner[] = [];
  turns.forEach((turn, i) => {
    if (Math.abs(turn) < minTurn) return;
    const before = bends[bends.length - 1];
    const isSame =
      before &&
      Math.sign(before.turnRad) === Math.sign(turn) &&
      (i - before.to) * SHAPE_STEP_M <= MAX_CORNER_BREAK_M;
    if (isSame) {
      before.to = i;
      before.turnRad += turn;
    } else {
      bends.push({ from: i, to: i, turnRad: turn });
    }
  });
  // A corner fades in and out, and all of its turn counts
  for (const bend of bends) {
    const { from, to } = bend;
    for (let step = 1; step <= SHAPE_HALF_STEPS; step++) {
      for (const turn of [turns[from - step] ?? 0, turns[to + step] ?? 0]) {
        if (Math.sign(turn) === Math.sign(bend.turnRad)) bend.turnRad += turn;
      }
    }
  }
  const corners = bends.filter(
    ({ from, to, turnRad }) =>
      Math.abs(turnRad) >= MIN_CORNER_TURN_RAD && (to - from) * SHAPE_STEP_M >= MIN_CORNER_M,
  );

  // Straights that are too short go to the corners next to them
  const minStraight = MIN_STRAIGHT_M / SHAPE_STEP_M;
  corners.forEach((corner, k) => {
    const next = corners[k + 1];
    if (k === 0 && corner.from < minStraight) corner.from = 0;
    if (!next) {
      if (last - corner.to < minStraight) corner.to = last;
    } else if (next.from - corner.to < minStraight) {
      corner.to = Math.round((corner.to + next.from) / 2);
      next.from = corner.to;
    }
  });

  const sections: RoadSection[] = [];
  let reached = 0;
  const addStraight = (to: number): void => {
    if (to > reached) sections.push({ kind: 'straight', from: reached, to, turnRad: 0 });
  };
  for (const { from, to, turnRad } of corners) {
    addStraight(from);
    sections.push({ kind: turnRad > 0 ? 'left' : 'right', from, to, turnRad });
    reached = to;
  }
  addStraight(last);
  return sections;
}

// ---------------------------------------------------------------------------
// Results on a part
// ---------------------------------------------------------------------------

/** One sigma of the difference in length that the GPS error causes between two trips. */
function lengthErrorM(lengthM: number): number {
  return LONG_LENGTH_ERROR_M * (1 - Math.exp(-lengthM / LENGTH_ERROR_SCALE_M));
}

/** What the GPS error does to the moving time between two places of a trip (one sigma). */
function timeErrorSec({ distM, movingSec }: RouteProgress, fromM: number, toM: number): number {
  const movingAt = (at: number): number => interpolate(distM, movingSec, at);
  const between = (shiftM: number): number => movingAt(toM + shiftM) - movingAt(fromM + shiftM);
  const firstM = distM[0] ?? 0;
  const lastM = distM[distM.length - 1] ?? 0;
  /** Seconds per metre around a place. */
  const paceAt = (at: number): number => {
    const a = Math.max(firstM, at - PLACE_ERROR_M);
    const b = Math.min(lastM, at + PLACE_ERROR_M);
    return b > a ? (movingAt(b) - movingAt(a)) / (b - a) : 0;
  };
  // The whole part moves along the road, and its length changes
  const moved = Math.max(
    Math.abs(between(PLACE_ERROR_M) - between(0)),
    Math.abs(between(-PLACE_ERROR_M) - between(0)),
  );
  const stretched = (lengthErrorM(toM - fromM) * (paceAt(fromM) + paceAt(toM))) / 2;
  return Math.hypot(moved, stretched);
}

/** Fills in who was clearly faster. */
function judge<T extends TripTime>(times: T[]): T[] {
  const judged = times.filter(({ isEstimated, stop }) => !isEstimated && stop === null);
  if (judged.length < 2) return times;
  const sigmas = CLEAR_SIGMAS[Math.min(judged.length, MAX_COMPARED_TRIPS) - 2] ?? 0;
  const fastest = judged.reduce((best, time) => (time.movingSec < best.movingSec ? time : best));
  for (const time of judged) {
    time.behindSec = time.movingSec - fastest.movingSec;
    const limitSec = sigmas * Math.max(time.errorSec, fastest.errorSec);
    time.verdict = time.behindSec > limitSec ? 'slower' : 'similar';
  }
  if (judged.every((time) => time === fastest || time.verdict === 'slower')) {
    fastest.verdict = 'fastest';
  }
  return times;
}

/** A standstill, with the braking before it and the pulling away after it. */
interface Pause {
  atM: number;
  brakesFromSec: number;
  standsFromSec: number;
  standsToSec: number;
  drivesFromSec: number;
}

function findPauses({ length, t, speedMs }: ComparableTrip['track'], distM: Float64Array): Pause[] {
  /** The last row, going one way from a standstill, where the speed still rises. */
  const rampEnd = (row: number, way: 1 | -1): number => {
    let at = row;
    let ahead = row;
    for (; at >= 0 && at < length; at += way) {
      const next = (): number => ahead + way;
      while (
        next() >= 0 &&
        next() < length &&
        Math.abs((t[next()] ?? 0) - (t[at] ?? 0)) <= STOP_RAMP_SEC + 0.01
      ) {
        ahead = next();
      }
      if ((speedMs[ahead] ?? 0) - (speedMs[at] ?? 0) < MIN_STOP_RAMP_MS) return at;
    }
    return at - way;
  };

  const pauses: Pause[] = [];
  for (let row = 1; row < length; row++) {
    if (distM[row] !== distM[row - 1]) continue;
    const first = row - 1;
    while (row + 1 < length && distM[row + 1] === distM[row]) row++;
    pauses.push({
      atM: distM[row] ?? 0,
      brakesFromSec: t[rampEnd(first, -1)] ?? 0,
      standsFromSec: t[first] ?? 0,
      standsToSec: t[row] ?? 0,
      drivesFromSec: t[rampEnd(row, 1)] ?? 0,
    });
  }
  return pauses;
}

/** Whether a stop is behind some of the time on a part. */
function findStop(pauses: readonly Pause[], { fromSec, toSec }: Passage): TripTime['stop'] {
  const overlap = (from: number, to: number): number =>
    Math.min(to, toSec) - Math.max(from, fromSec);
  if (pauses.some((pause) => overlap(pause.standsFromSec, pause.standsToSec) > 0.01)) return 'here';
  const isBeside = pauses.some(
    (pause) => overlap(pause.brakesFromSec, pause.drivesFromSec) > MIN_STOP_OVERLAP_SEC,
  );
  return isBeside ? 'beside' : null;
}

/**
 * The stops that count, per trip. Where all trips drive off from the start of the road, or all of
 * them halt at its end, it is the same for everyone.
 */
function withoutSharedEnds(pauses: readonly Pause[][], whole: readonly Passage[]): Pause[][] {
  const standsAt = (pause: Pause, placeM: number | undefined): boolean =>
    placeM !== undefined && Math.abs(pause.atM - placeM) <= SAME_PLACE_M;
  const ends = (['fromM', 'toM'] as const).filter((end) =>
    pauses.every((own, i) => own.some((pause) => standsAt(pause, whole[i]?.[end]))),
  );
  return pauses.map((own, i) =>
    own.filter((pause) => !ends.some((end) => standsAt(pause, whole[i]?.[end]))),
  );
}

interface Passage {
  fromM: number;
  toM: number;
  fromSec: number;
  toSec: number;
}

function measureTime(
  id: string,
  { flags, t }: ComparableTrip['track'],
  progress: RouteProgress,
  { fromM, toM, fromSec, toSec }: Passage,
): TripTime {
  const { movingSec, unverifiedSec } = progress;
  const during = (values: Float64Array): number =>
    Math.max(0, interpolate(t, values, toSec) - interpolate(t, values, fromSec));
  const moving = during(movingSec);
  const isMeasured = (sec: number): boolean =>
    ((flags[lastAtOrBelow(t, sec)] ?? 0) & TRACK_FLAG.GPS_VALID) !== 0;
  return {
    id,
    movingSec: moving,
    stoppedSec: Math.max(0, toSec - fromSec - moving),
    errorSec: timeErrorSec(progress, fromM, toM),
    isEstimated:
      during(unverifiedSec) > MAX_UNVERIFIED_SHARE * moving ||
      !isMeasured(fromSec) ||
      !isMeasured(toSec),
    stop: null,
    behindSec: 0,
    verdict: 'unjudged',
  };
}

function measurePart(trip: ComparableTrip, progress: RouteProgress, passage: Passage): PartResult {
  const { track, incidents } = trip;
  const { fromM, toM, fromSec, toSec } = passage;
  const time = measureTime(trip.id, track, progress, passage);

  let lowestSpeedMs = Infinity;
  let peakGrip = 0;
  let peakBrakeG = 0;
  let peakLatG = 0;
  // A part shorter than the time between two rows still gets the row before it
  const firstRow = lastAtOrBelow(track.t, fromSec);
  for (let row = firstRow; row < track.length; row++) {
    if (row > firstRow && (track.t[row] ?? 0) > toSec) break;
    const speed = track.speedMs[row] ?? 0;
    lowestSpeedMs = Math.min(lowestSpeedMs, speed);
    if (speed <= MIN_PEAK_SPEED_MS) continue;
    peakGrip = Math.max(peakGrip, track.kammIndex[row] ?? 0);
    peakBrakeG = Math.max(peakBrakeG, -(track.ax[row] ?? 0) / GRAVITY_MS2);
    peakLatG = Math.max(peakLatG, Math.abs(track.ay[row] ?? 0) / GRAVITY_MS2);
  }

  return {
    ...time,
    fromSec,
    toSec,
    averageSpeedMs: time.movingSec > 0 ? (toM - fromM) / time.movingSec : null,
    lowestSpeedMs: Number.isFinite(lowestSpeedMs) ? lowestSpeedMs : 0,
    peakGrip,
    peakBrakeG,
    peakLatG,
    incidentCount: incidents.filter(
      ({ elapsedSec }) => elapsedSec >= fromSec && elapsedSec < toSec,
    ).length,
  };
}

/** Adds up the times of separate pieces of road, whose errors have nothing to do with each other. */
function addTimes(times: readonly TripTime[], id: string): TripTime {
  const sum = (value: (time: TripTime) => number): number =>
    times.reduce((total, time) => total + value(time), 0);
  return {
    id,
    movingSec: sum((time) => time.movingSec),
    stoppedSec: sum((time) => time.stoppedSec),
    errorSec: Math.sqrt(sum((time) => time.errorSec ** 2)),
    isEstimated: times.some((time) => time.isEstimated),
    stop: null,
    behindSec: 0,
    verdict: 'unjudged',
  };
}

function compareOnRoad(trips: readonly ComparableTrip[], group: Group): CommonRoad {
  const members = group.members.flatMap((index) => trips[index] ?? []);
  const origin = findOrigin(members);
  const positions = members.map(({ track }) => {
    const x = new Float64Array(track.length);
    const y = new Float64Array(track.length);
    for (let row = 0; row < track.length; row++) {
      const enu = wgs84ToEnu(track.lat[row] ?? 0, track.lon[row] ?? 0, origin);
      x[row] = enu.x;
      y[row] = enu.y;
    }
    return { x, y };
  });
  const mean = (values: readonly number[]): number =>
    values.reduce((sum, value) => sum + value, 0) / values.length;

  const parts: RoadPart[] = [];
  const counts = { corner: 0, straight: 0 };
  const allPauses = members.map(({ track }, member) =>
    findPauses(track, group.progress[member]?.distM ?? new Float64Array(0)),
  );
  /** The times on each piece of road without a stop. */
  const countedTimes: TripTime[][] = members.map(() => []);
  const leftOut = { parts: 0, lengthM: 0, isTooMuch: false };

  for (const stretch of group.stretches) {
    const lengthM = stretch.toM - stretch.fromM;
    const steps = Math.max(1, Math.round(lengthM / SHAPE_STEP_M));
    const refAt = (i: number): number => stretch.fromM + (i / steps) * lengthM;
    /** The place in each trip, which never goes back. */
    const places = members.map((_, member) =>
      Array.from({ length: steps + 1 }, (_step, i) => placeOf(stretch, member, refAt(i))),
    );
    const averaged = (axis: 'x' | 'y'): number[] =>
      Array.from({ length: steps + 1 }, (_step, i) =>
        mean(
          members.map((_, member) =>
            interpolate(
              group.progress[member]?.distM ?? new Float64Array(1),
              positions[member]?.[axis] ?? [],
              places[member]?.[i] ?? 0,
            ),
          ),
        ),
      );
    const shape: RoadShape = { x: averaged('x'), y: averaged('y') };

    /** From the first departure to the last arrival, so that waiting at an end does not count. */
    const passageOf = (member: number, from: number, to: number): Passage => {
      const { track } = members[member] ?? {};
      const distM = group.progress[member]?.distM;
      const fromM = places[member]?.[from] ?? 0;
      const toM = places[member]?.[to] ?? 0;
      if (!track || !distM) return { fromM, toM, fromSec: 0, toSec: 0 };
      const leave = from === 0 ? departureSec : arrivalSec;
      const fromSec = leave(track.t, distM, fromM);
      return { fromM, toM, fromSec, toSec: Math.max(fromSec, arrivalSec(track.t, distM, toM)) };
    };

    const pauses = withoutSharedEnds(
      allPauses,
      members.map((_, member) => passageOf(member, 0, steps)),
    );
    // Neighbouring parts are measured in one go, because what one loses to the GPS the next one gains
    let countedFrom = 0;
    const countUntil = (to: number): void => {
      if (to <= countedFrom) return;
      members.forEach((trip, member) => {
        const progress = group.progress[member];
        if (!progress) return;
        const passage = passageOf(member, countedFrom, to);
        countedTimes[member]?.push(measureTime(trip.id, trip.track, progress, passage));
      });
    };

    for (const { kind, from, to, turnRad } of splitRoad(shape)) {
      const number = kind === 'straight' ? ++counts.straight : ++counts.corner;
      const results = judge(
        members.flatMap((trip, member) => {
          const progress = group.progress[member];
          if (!progress) return [];
          const passage = passageOf(member, from, to);
          const stop = findStop(pauses[member] ?? [], passage);
          return [{ ...measurePart(trip, progress, passage), stop }];
        }),
      );
      const lengthM = refAt(to) - refAt(from);
      if (results.some(({ stop }) => stop !== null)) {
        countUntil(from);
        countedFrom = to;
        leftOut.parts++;
        leftOut.lengthM += lengthM;
      }
      parts.push({
        kind,
        number,
        lengthM,
        turnRad,
        x: shape.x.slice(from, to + 1),
        y: shape.y.slice(from, to + 1),
        results,
        isClear: results.some(({ verdict }) => verdict === 'slower'),
      });
    }
    countUntil(steps);
  }

  const roadM = lengthOf(group.stretches);
  leftOut.isTooMuch = roadM - leftOut.lengthM < MIN_COUNTED_SHARE * roadM;
  const totals = members.map(({ id }, member) => addTimes(countedTimes[member] ?? [], id));
  return {
    tripIds: members.map(({ id }) => id),
    lengthM: roadM,
    stretches: group.stretches.length,
    parts,
    totals: leftOut.isTooMuch ? totals : judge(totals),
    leftOut,
  };
}

/** Puts the results of the road in the order of the trips. */
function inOrder(road: CommonRoad, ids: readonly string[]): CommonRoad {
  const sorted = <T extends { id: string }>(values: readonly T[]): T[] =>
    ids.flatMap((id) => values.filter((value) => value.id === id));
  return {
    ...road,
    tripIds: ids.filter((id) => road.tripIds.includes(id)),
    parts: road.parts.map((part) => ({ ...part, results: sorted(part.results) })),
    totals: sorted(road.totals),
  };
}

/** The first measured position, for the local coordinates of all trips. */
function findOrigin([first]: readonly ComparableTrip[]): Wgs84Coord {
  if (!first) return { lat: 0, lon: 0 };
  const { flags, lat, lon } = first.track;
  const row = Math.max(0, flags.findIndex((flag) => (flag & TRACK_FLAG.GPS_VALID) !== 0));
  return { lat: lat[row] ?? 0, lon: lon[row] ?? 0 };
}

/** Compares trips that were graded one by one. A trip that does not fit is listed with the reason. */
export function compareTrips(
  trips: readonly ComparableTrip[],
  settings: ComparisonSettings,
): TripComparison {
  const exclusions = trips.map((trip) => findExclusions(trip, settings));
  const comparable = trips.filter((_, i) => exclusions[i]?.length === 0);
  const defaultsIgnored = comparable.length >= 2 && new Set(comparable.map(carKey)).size === 1;

  const verdicts = trips.map((trip, i): TripVerdict => {
    const isCompared = exclusions[i]?.length === 0;
    const better = comparable.filter(
      ({ summary }) => summary.finalScore > trip.summary.finalScore,
    ).length;
    return {
      id: trip.id,
      exclusions: exclusions[i] ?? [],
      reservations: isCompared
        ? trip.dataQuality.reasons.filter(
            (reason) => !(defaultsIgnored && reason === 'default_vehicle_values'),
          )
        : [],
      rank: isCompared && comparable.length >= 2 ? better + 1 : null,
    };
  });

  // Always worked out in the same order: another trip on screen, which comes first, changes nothing
  const byId = [...comparable].sort((a, b) => (a.id < b.id ? -1 : 1));
  const group = findGroup(byId);
  const onRoad = new Set(group?.members.map((index) => byId[index]?.id));
  const offRoad =
    comparable.length < 2
      ? []
      : comparable.flatMap((trip) => {
          if (onRoad.has(trip.id)) return [];
          const main = group ? byId[group.reference] : undefined;
          const shares = main && alignTrips(main.track, trip.track).stretches.length > 0;
          return [{ id: trip.id, reason: shares ? 'too_little' as const : 'no_shared_road' as const }];
        });

  return {
    trips: verdicts,
    road:
      group &&
      inOrder(
        compareOnRoad(byId, group),
        comparable.map(({ id }) => id),
      ),
    offRoad,
    mixedCalibration:
      new Set(comparable.map(({ dataQuality }) => dataQuality.calibration.method)).size > 1,
    defaultsIgnored:
      defaultsIgnored &&
      comparable.some(({ dataQuality }) => dataQuality.reasons.includes('default_vehicle_values')),
  };
}
