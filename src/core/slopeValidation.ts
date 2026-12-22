/**
 * Checks the recorded road slope against terrain heights and takes its error out of the value shown.
 *
 * The slope comes from the tilt of the board, so a tilted board or a tare on a hill shifts it by a
 * fixed amount, and a board that moves during the trip shifts it by a different amount afterwards.
 * Terrain heights are right on average but noisy (30 m cells, bridges, buildings). So the terrain
 * only decides the shift, as a median over a long stretch, and the variations stay as recorded.
 *
 * Nothing here changes physics, incidents or the recorded values.
 *
 * Tests:
 *   npx vitest run test/slopeValidation.test.ts
 */
import { ALPHA_GRADE } from './calibration.ts';
import { TRACK_FLAG, type TelemetryTrackSoA } from './soa.ts';

const GRAVITY = 9.80665;
const DEG_TO_RAD = Math.PI / 180;

/** Distance between two points of the route where the terrain is read. */
const ROUTE_STEP_M = 20;
/** The terrain slope at a point is fitted to the heights this far to each side. */
const TERRAIN_HALF_WINDOW_M = 60;
/** Fewest heights for a terrain slope: they span at least 60 m. */
const MIN_FIT_HEIGHTS = 4;
/** Steeper than any road: the terrain is of a bridge, a cutting or a building. */
const MAX_TERRAIN_SLOPE_PCT = 25;

/** The tracker in `calibration.ts` only learns above this speed, below this yaw rate and |du/dt|. */
const TRACKER_MIN_SPEED_MS = 10 / 3.6;
const TRACKER_MAX_YAW_RATE = 8 * DEG_TO_RAD;
const TRACKER_MAX_ACCEL = 0.35 * GRAVITY;
/** Share of the tracker's memory that must come from the trip, and from places with a known height. */
const MIN_SETTLED = 0.6;
const MIN_KNOWN_TERRAIN = 0.8;

/** The shift is only trusted when this much of the trip was compared. */
const MIN_COMPARED_M = 800;
const MIN_COMPARED_SHARE = 0.5;
/** A shift that changes along the trip is a median over this distance to each side. */
const MOVING_HALF_WINDOW_M = 750;
const MIN_MOVING_TRIP_M = 2000;
/** It must predict stretches it has not seen this much better than one fixed shift. */
const MOVING_MIN_GAIN = 0.1;
/** With an error below this, one fixed shift is good enough. */
const GOOD_FIXED_ERROR_PCT = 1;
const HELD_OUT_BLOCK_M = 400;
const HELD_OUT_MARGIN_M = 100;
const MAX_HELD_OUT_BLOCKS = 60;

/** After the correction, no stretch this long may be this far from the terrain in its median. */
const LOCAL_STRETCH_M = 400;
const MAX_LOCAL_ERROR_PCT = 5;
/** An error the other way this long, this near and this large shows a bridge or a cutting. */
const OPPOSITE_STRETCH_M = 200;
const OPPOSITE_WITHIN_M = 800;
const MIN_OPPOSITE_SHARE = 0.6;
/** A recorded slope stays as it is when its shift is under 1 point or lost in the scatter. */
const MIN_SHIFT_PCT = 1;
const MAX_UNCERTAIN_SHIFT_PCT = 3;
/** Differences closer together than this are not independent of each other. */
const INDEPENDENT_M = 300;
/** Heights that never differ by this much are filler, not terrain. */
const MIN_HEIGHT_RANGE_M = 0.01;

/** Bridges leave a few very large differences: the worst tenth does not decide the verdict. */
const VERDICT_SHARE = 0.9;
/** The remaining error above which the terrain does not explain the slope. */
const MAX_ERROR_PCT = 4;
/** Errors this small are fine even on a flat road, where there is no shape to follow. */
const SMALL_ERROR_PCT = 1.5;
/** Otherwise the slope may not be much worse than calling the whole road equally steep. */
const MAX_ERROR_VS_LEVEL = 1.2;
/** Below this share of it, the variations of the slope follow the terrain too. */
const SHAPE_CONFIRMED_VS_LEVEL = 0.85;

/** A trip shorter than this may show zero because the tracker had no time to learn. */
const MIN_LEARNING_M = 100;

/** No road averages more than `maxMeanPct` over `lengthM`. */
const PLAUSIBLE_MEANS = [
  { lengthM: 2000, maxMeanPct: 12 },
  { lengthM: 500, maxMeanPct: 20 },
  { lengthM: 100, maxMeanPct: 30 },
] as const;

/** Points along the driven path, evenly spaced and never across a recording gap. */
export interface RoutePoints {
  distM: Float64Array;
  /** `NaN` where the position was estimated, so that no height is looked up there. */
  lat: Float64Array;
  lon: Float64Array;
  /** Counts up at every recording gap. */
  segment: Int32Array;
}

export interface SlopeError {
  rmsePct: number;
  maePct: number;
}

export interface SlopeComparison {
  /** `moving`: the shift changes along the trip, as when the board moved. */
  shiftKind: 'constant' | 'moving';
  /** Median, lowest and highest shift that was taken out, in percentage points. */
  shiftPct: number;
  minShiftPct: number;
  maxShiftPct: number;
  /** Recorded slope against the terrain. */
  before: SlopeError;
  /** The same after the correction, each stretch being judged by a shift worked out without it. */
  after: SlopeError;
  /** How much the terrain slope itself varies: what `after` would be for a constant slope. */
  terrainSpreadPct: number;
  /** False when the variations of the slope match the terrain no better than a constant would. */
  shapeConfirmed: boolean;
  comparedM: number;
}

export type SlopeStatus =
  /** Terrain heights are on their way. */
  | 'checking'
  /** The shift against the terrain was taken out. */
  | 'corrected'
  /** The recorded slope agrees with the terrain, so nothing was taken out. */
  | 'confirmed'
  /** Plausible, but there was no terrain to check it with. */
  | 'unverified'
  /** Impossible and not checked, or not explained by the terrain. */
  | 'unreliable'
  /** There is no slope: the column is absent or zero throughout. */
  | 'missing';

export interface SlopeCheck {
  status: SlopeStatus;
  /** False when the value must not be shown as a fact, also while it is being checked. */
  trusted: boolean;
  /** No road is this steep for this long. */
  implausible: boolean;
  /** The slope to show, one value per sample. The recorded one unless `status` is `corrected` or `missing`. */
  gradePct: Float32Array;
  /** Height difference that the recorded and the shown slope add up to. */
  recordedClimbM: number;
  shownClimbM: number;
  comparison: SlopeComparison | null;
}

/** One comparison per 20 m of driving. */
interface Difference {
  distM: number;
  diffPct: number;
  terrainPct: number;
}

/** Where to read the terrain. */
export function sampleRoute(track: TelemetryTrackSoA): RoutePoints {
  const distM: number[] = [];
  const lat: number[] = [];
  const lon: number[] = [];
  const segment: number[] = [];

  let segmentIndex = 0;
  let nextM = track.distM[0] ?? 0;
  for (let i = 0; i < track.length; i++) {
    const d = track.distM[i] ?? 0;
    const startsSegment = i === 0 || hasFlag(track, i, TRACK_FLAG.IS_GAP);
    if (startsSegment) {
      if (i > 0) segmentIndex++;
      nextM = d;
    }
    const from = startsSegment ? i : i - 1;
    const fromM = track.distM[from] ?? 0;
    const known =
      hasFlag(track, i, TRACK_FLAG.GPS_VALID) && hasFlag(track, from, TRACK_FLAG.GPS_VALID);

    while (nextM <= d) {
      const share = d > fromM ? (nextM - fromM) / (d - fromM) : 0;
      distM.push(nextM);
      lat.push(known ? mix(track.lat[from], track.lat[i], share) : Number.NaN);
      lon.push(known ? mix(track.lon[from], track.lon[i], share) : Number.NaN);
      segment.push(segmentIndex);
      nextM += ROUTE_STEP_M;
    }
  }
  return {
    distM: Float64Array.from(distM),
    lat: Float64Array.from(lat),
    lon: Float64Array.from(lon),
    segment: Int32Array.from(segment),
  };
}

/** Slope of the terrain in percent at every route point, `NaN` where it is not known. */
export function terrainSlope(route: RoutePoints, heightsM: ArrayLike<number>): Float64Array {
  const n = route.distM.length;
  const slope = new Float64Array(n).fill(Number.NaN);
  const reach = Math.round(TERRAIN_HALF_WINDOW_M / ROUTE_STEP_M);

  for (let i = 0; i < n; i++) {
    // Least squares line through the heights around the point
    let count = 0;
    let sumD = 0;
    let sumH = 0;
    let sumDD = 0;
    let sumDH = 0;
    for (let k = Math.max(0, i - reach); k <= Math.min(n - 1, i + reach); k++) {
      const h = heightsM[k] ?? Number.NaN;
      if (route.segment[k] !== route.segment[i] || !Number.isFinite(h)) continue;
      const d = (route.distM[k] ?? 0) - (route.distM[i] ?? 0);
      count++;
      sumD += d;
      sumH += h;
      sumDD += d * d;
      sumDH += d * h;
    }
    if (count < MIN_FIT_HEIGHTS) continue;
    const pct = (100 * (count * sumDH - sumD * sumH)) / (count * sumDD - sumD * sumD);
    if (Math.abs(pct) <= MAX_TERRAIN_SLOPE_PCT) slope[i] = pct;
  }
  return slope;
}

/** True when no road could be this steep for this long. Needs no terrain. */
export function isImplausibleSlope(
  track: TelemetryTrackSoA,
  gradePct: Float32Array = track.roadGradePct,
): boolean {
  const n = track.length;
  const climbM = cumulativeClimb(track, gradePct);
  return PLAUSIBLE_MEANS.some(({ lengthM, maxMeanPct }) => {
    let start = 0;
    for (let end = 0; end < n; end++) {
      const endM = track.distM[end] ?? 0;
      // The shortest stretch that ends here and is long enough
      while (endM - (track.distM[start + 1] ?? Infinity) >= lengthM) start++;
      const drivenM = endM - (track.distM[start] ?? 0);
      if (drivenM < lengthM) continue;
      const meanPct = (100 * ((climbM[end] ?? 0) - (climbM[start] ?? 0))) / drivenM;
      if (Math.abs(meanPct) > maxMeanPct) return true;
    }
    return false;
  });
}

/**
 * What to show as the road slope. `heightsM` has one terrain height per route point, `NaN` where
 * unknown, or is `null` without terrain.
 */
export function checkSlope(
  track: TelemetryTrackSoA,
  route: RoutePoints,
  heightsM: ArrayLike<number> | null,
): SlopeCheck {
  const recorded = track.roadGradePct;
  const recordedClimbM = totalClimb(track, recorded);
  const base = {
    gradePct: recorded,
    recordedClimbM,
    shownClimbM: recordedClimbM,
    comparison: null,
  };

  // The tracker never returns exactly zero once it has learned anything
  const drivenM = (track.distM[track.length - 1] ?? 0) - (track.distM[0] ?? 0);
  if (drivenM > MIN_LEARNING_M && recorded.every((v) => v === 0)) {
    const unknown = new Float32Array(track.length).fill(Number.NaN);
    return { ...base, status: 'missing', trusted: false, implausible: false, gradePct: unknown };
  }

  const implausible = isImplausibleSlope(track);
  const compared = heightsM ? compareWithTerrain(track, route, heightsM) : null;
  if (!compared) {
    const status = implausible ? 'unreliable' : 'unverified';
    return { ...base, status, trusted: !implausible, implausible };
  }

  const { comparison, gradePct, expectedPct } = compared;
  // Where the terrain is unknown, the shift is a guess: the result must still be a possible road
  const explained =
    compared.explained &&
    (!isImplausibleSlope(track, gradePct) || isImplausibleSlope(track, expectedPct));
  if (!explained) {
    return { ...base, status: 'unreliable', trusted: false, implausible, comparison };
  }
  if (!implausible && agreesWithTerrain(comparison)) {
    return { ...base, status: 'confirmed', trusted: true, implausible, comparison };
  }
  return {
    status: 'corrected',
    trusted: true,
    implausible,
    gradePct,
    recordedClimbM,
    shownClimbM: totalClimb(track, gradePct),
    comparison,
  };
}

/** Whether the shift is too small to tell from the scatter of the terrain. */
function agreesWithTerrain({ shiftKind, shiftPct, after, comparedM }: SlopeComparison): boolean {
  const uncertaintyPct = (2 * after.rmsePct) / Math.sqrt(comparedM / INDEPENDENT_M);
  const limitPct = Math.min(MAX_UNCERTAIN_SHIFT_PCT, Math.max(MIN_SHIFT_PCT, uncertaintyPct));
  return shiftKind === 'constant' && Math.abs(shiftPct) < limitPct;
}

function compareWithTerrain(
  track: TelemetryTrackSoA,
  route: RoutePoints,
  heightsM: ArrayLike<number>,
): {
  comparison: SlopeComparison;
  explained: boolean;
  gradePct: Float32Array;
  expectedPct: Float32Array;
} | null {
  if (isFiller(heightsM)) return null;
  const { expectedPct, settled } = trackerResponse(track, route, terrainSlope(route, heightsM));
  const differences = binDifferences(track, expectedPct, settled);
  const comparedM = differences.length * ROUTE_STEP_M;
  const drivenM = (track.distM[track.length - 1] ?? 0) - (track.distM[0] ?? 0);
  if (comparedM < MIN_COMPARED_M || comparedM < MIN_COMPARED_SHARE * drivenM) return null;

  const fixedShift = median(differences.map((d) => d.diffPct));
  let shiftKind: SlopeComparison['shiftKind'] = 'constant';
  let shifts = new Array<number>(differences.length).fill(fixedShift);
  let errors = heldOutErrors(differences, Infinity);
  let localError = worstLocalError(differences, shifts);
  if (
    comparedM >= MIN_MOVING_TRIP_M &&
    (typicalError(errors) > GOOD_FIXED_ERROR_PCT || localError > MAX_LOCAL_ERROR_PCT)
  ) {
    const movingShifts = differences.map((d) => shiftAt(differences, d.distM, MOVING_HALF_WINDOW_M));
    const movingErrors = heldOutErrors(differences, MOVING_HALF_WINDOW_M);
    const movingLocalError = worstLocalError(differences, movingShifts);
    // A short stretch hardly changes the error of a long trip, but it must not stay wrong
    if (
      typicalError(movingErrors) < (1 - MOVING_MIN_GAIN) * typicalError(errors) ||
      (localError > MAX_LOCAL_ERROR_PCT && movingLocalError < localError)
    ) {
      shiftKind = 'moving';
      shifts = movingShifts;
      errors = movingErrors;
      localError = movingLocalError;
    }
  }

  const gradePct = new Float32Array(track.length);
  let k = 0;
  for (let i = 0; i < track.length; i++) {
    const d = track.distM[i] ?? 0;
    while (k < differences.length - 2 && (differences[k + 1]?.distM ?? 0) < d) k++;
    const a = differences[k]?.distM ?? 0;
    const b = differences[k + 1]?.distM ?? a;
    const share = b > a ? Math.min(1, Math.max(0, (d - a) / (b - a))) : 0;
    const shift = mix(shifts[k], shifts[k + 1] ?? shifts[k], share);
    // The recorded slope starts at zero and takes on the shift only as the tracker learns it
    gradePct[i] = (track.roadGradePct[i] ?? 0) - (settled[i] ?? 0) * shift;
  }

  const level = median(differences.map((d) => d.terrainPct));
  const fromLevel = differences.map((d) => d.terrainPct - level);
  const error = typicalError(errors);
  const after = errorOf(errors);
  const terrainSpreadPct = errorOf(fromLevel).rmsePct;
  return {
    gradePct,
    expectedPct: Float32Array.from(expectedPct),
    explained:
      localError <= MAX_LOCAL_ERROR_PCT &&
      error <= MAX_ERROR_PCT &&
      (error <= SMALL_ERROR_PCT || error <= MAX_ERROR_VS_LEVEL * typicalError(fromLevel)),
    comparison: {
      shiftKind,
      shiftPct: median(shifts),
      minShiftPct: Math.min(...shifts),
      maxShiftPct: Math.max(...shifts),
      before: errorOf(differences.map((d) => d.diffPct)),
      after,
      terrainSpreadPct,
      shapeConfirmed: after.rmsePct <= SHAPE_CONFIRMED_VS_LEVEL * terrainSpreadPct,
      comparedM,
    },
  };
}

/**
 * What the tracker of `calibration.ts` would show on this terrain without any shift. It learns 2.5%
 * per sample, so it follows a hill some 8 s late. Comparing it with the terrain at the same place
 * would count that delay as an error. `settled` is how much it has learned since the start, 0 to 1.
 */
function trackerResponse(
  track: TelemetryTrackSoA,
  route: RoutePoints,
  slopePct: Float64Array,
): { expectedPct: Float64Array; settled: Float64Array } {
  const n = track.length;
  const expectedPct = new Float64Array(n).fill(Number.NaN);
  const settled = new Float64Array(n);
  let learned = 0;
  let known = 0;
  let sum = 0;
  let segment = 0;
  let k = 0;

  for (let i = 0; i < n; i++) {
    const isGap = i > 0 && hasFlag(track, i, TRACK_FLAG.IS_GAP);
    if (isGap) segment++;
    const d = track.distM[i] ?? 0;
    while (
      k < route.distM.length - 1 &&
      ((route.segment[k] ?? 0) < segment ||
        (route.segment[k + 1] === segment && (route.distM[k + 1] ?? 0) <= d))
    ) {
      k++;
    }

    const dt = (track.t[i] ?? 0) - (track.t[i - 1] ?? 0);
    const speed = track.speedMs[i] ?? 0;
    const accel = (speed - (track.speedMs[i - 1] ?? 0)) / dt;
    if (
      i > 0 &&
      !isGap &&
      dt > 0 &&
      speed > TRACKER_MIN_SPEED_MS &&
      Math.abs(accel) < TRACKER_MAX_ACCEL &&
      Math.abs(track.omegaZ[i] ?? 0) < TRACKER_MAX_YAW_RATE &&
      !hasFlag(track, i, TRACK_FLAG.SPEED_ESTIMATED) &&
      !hasFlag(track, i - 1, TRACK_FLAG.SPEED_ESTIMATED)
    ) {
      const terrain = slopePct[k] ?? Number.NaN;
      const isKnown = Number.isFinite(terrain);
      learned += ALPHA_GRADE * (1 - learned);
      known += ALPHA_GRADE * ((isKnown ? 1 : 0) - known);
      sum += ALPHA_GRADE * ((isKnown ? terrain : 0) - sum);
    }
    settled[i] = learned;
    if (learned >= MIN_SETTLED && known >= MIN_KNOWN_TERRAIN * learned) {
      expectedPct[i] = sum / known;
    }
  }
  return { expectedPct, settled };
}

/** Averages the differences over 20 m, so that slow and standing traffic counts no more than the rest. */
function binDifferences(
  track: TelemetryTrackSoA,
  expectedPct: Float64Array,
  settled: Float64Array,
): Difference[] {
  const differences: Difference[] = [];
  let bin = -1;
  let count = 0;
  let sumDiff = 0;
  let sumTerrain = 0;
  const flush = (): void => {
    if (count > 0) {
      differences.push({
        distM: (bin + 0.5) * ROUTE_STEP_M,
        diffPct: sumDiff / count,
        terrainPct: sumTerrain / count,
      });
    }
    count = 0;
    sumDiff = 0;
    sumTerrain = 0;
  };

  for (let i = 1; i < track.length; i++) {
    const d = track.distM[i] ?? 0;
    const expected = expectedPct[i] ?? Number.NaN;
    const grade = track.roadGradePct[i] ?? Number.NaN;
    if (!Number.isFinite(expected) || !Number.isFinite(grade)) continue;
    const nextBin = Math.floor(d / ROUTE_STEP_M);
    if (nextBin !== bin) {
      flush();
      bin = nextBin;
    }
    count++;
    sumDiff += grade / (settled[i] ?? 1) - expected;
    sumTerrain += expected;
  }
  flush();
  return differences;
}

/** Median difference around a place, leaving out `[skipFrom, skipTo)`. */
function shiftAt(
  differences: readonly Difference[],
  distM: number,
  halfWindowM: number,
  skipFrom = Infinity,
  skipTo = -Infinity,
): number {
  let low = 0;
  let high = differences.length;
  if (halfWindowM !== Infinity) {
    low = lowerBound(differences, distM - halfWindowM);
    high = lowerBound(differences, distM + halfWindowM);
  }
  const near: number[] = [];
  for (let k = low; k < high; k++) {
    const d = differences[k];
    if (d && (d.distM < skipFrom || d.distM >= skipTo)) near.push(d.diffPct);
  }
  return median(near);
}

/** The largest median error that is left over any stretch of `LOCAL_STRETCH_M`. */
function worstLocalError(differences: readonly Difference[], shifts: readonly number[]): number {
  const left = differences.map((d, k) => d.diffPct - (shifts[k] ?? 0));
  const size = LOCAL_STRETCH_M / ROUTE_STEP_M;
  let worst = 0;
  for (let k = 0; k + size <= left.length; k++) {
    const off = median(left.slice(k, k + size));
    if (Math.abs(off) > MAX_LOCAL_ERROR_PCT && isUndoneNearby(left, k, k + size, off)) continue;
    worst = Math.max(worst, Math.abs(off));
  }
  return worst;
}

/**
 * Under a bridge or over a cutting the terrain goes down and up again, so an error is followed or
 * preceded by one the other way. A board that moved leaves an error to one side only.
 */
function isUndoneNearby(left: readonly number[], from: number, to: number, off: number): boolean {
  const size = OPPOSITE_STRETCH_M / ROUTE_STEP_M;
  const reach = OPPOSITE_WITHIN_M / ROUTE_STEP_M;
  for (let k = Math.max(0, from - reach); k + size <= Math.min(left.length, to + reach); k++) {
    const other = median(left.slice(k, k + size));
    if (other * off < 0 && Math.abs(other) >= MIN_OPPOSITE_SHARE * Math.abs(off)) return true;
  }
  return false;
}

/** Some tiles hold one height throughout, such as zero, where there is no survey. */
function isFiller(heightsM: ArrayLike<number>): boolean {
  let low = Infinity;
  let high = -Infinity;
  for (let i = 0; i < heightsM.length; i++) {
    const h = heightsM[i] ?? Number.NaN;
    if (h < low) low = h;
    if (h > high) high = h;
  }
  return high - low < MIN_HEIGHT_RANGE_M;
}

/** Judges every stretch by the shift of the rest, so that a flexible shift cannot flatter itself. */
function heldOutErrors(differences: readonly Difference[], halfWindowM: number): number[] {
  const errors: number[] = [];
  const startM = differences[0]?.distM ?? 0;
  const endM = differences[differences.length - 1]?.distM ?? 0;
  const blocks = Math.max(1, Math.ceil((endM - startM + 1) / HELD_OUT_BLOCK_M));
  const stride = Math.ceil(blocks / MAX_HELD_OUT_BLOCKS);

  for (let b = 0; b < blocks; b += stride) {
    const from = startM + b * HELD_OUT_BLOCK_M;
    const to = from + HELD_OUT_BLOCK_M;
    const skipFrom = from - HELD_OUT_MARGIN_M;
    const skipTo = to + HELD_OUT_MARGIN_M;
    const fixed =
      halfWindowM === Infinity ? shiftAt(differences, from, Infinity, skipFrom, skipTo) : 0;
    for (let k = lowerBound(differences, from); k < lowerBound(differences, to); k++) {
      const d = differences[k];
      if (!d) continue;
      const shift =
        halfWindowM === Infinity
          ? fixed
          : shiftAt(differences, d.distM, halfWindowM, skipFrom, skipTo);
      if (Number.isFinite(shift)) errors.push(d.diffPct - shift);
    }
  }
  return errors;
}

function lowerBound(differences: readonly Difference[], distM: number): number {
  let low = 0;
  let high = differences.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if ((differences[mid]?.distM ?? 0) < distM) low = mid + 1;
    else high = mid;
  }
  return low;
}

function errorOf(errors: readonly number[]): SlopeError {
  let sum = 0;
  let squares = 0;
  for (const e of errors) {
    sum += Math.abs(e);
    squares += e * e;
  }
  const n = Math.max(1, errors.length);
  return { rmsePct: Math.sqrt(squares / n), maePct: sum / n };
}

/** RMSE without the worst tenth. */
function typicalError(errors: readonly number[]): number {
  const sorted = Float64Array.from(errors, Math.abs).sort();
  return errorOf([...sorted.subarray(0, Math.ceil(VERDICT_SHARE * sorted.length))]).rmsePct;
}

function cumulativeClimb(track: TelemetryTrackSoA, gradePct: Float32Array): Float64Array {
  const climbM = new Float64Array(track.length);
  for (let i = 1; i < track.length; i++) {
    const stepM = (track.distM[i] ?? 0) - (track.distM[i - 1] ?? 0);
    const grade = gradePct[i] ?? 0;
    climbM[i] = (climbM[i - 1] ?? 0) + (Number.isFinite(grade) ? (stepM * grade) / 100 : 0);
  }
  return climbM;
}

function totalClimb(track: TelemetryTrackSoA, gradePct: Float32Array): number {
  return cumulativeClimb(track, gradePct)[track.length - 1] ?? 0;
}

function hasFlag(track: TelemetryTrackSoA, i: number, flag: number): boolean {
  return ((track.flags[i] ?? 0) & flag) !== 0;
}

function mix(a: number | undefined, b: number | undefined, share: number): number {
  const from = a ?? Number.NaN;
  return share === 0 ? from : from + ((b ?? Number.NaN) - from) * share;
}

function median(values: readonly number[]): number {
  if (values.length === 0) return Number.NaN;
  const sorted = Float64Array.from(values).sort();
  const mid = sorted.length >> 1;
  const upper = sorted[mid] ?? 0;
  return sorted.length % 2 === 1 ? upper : ((sorted[mid - 1] ?? 0) + upper) / 2;
}
