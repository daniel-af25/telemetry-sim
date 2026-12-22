/**
 * What a report of a trip may contain. Everything that is hidden is left out here, so whatever is
 * drawn from `ReportData` cannot reveal it: there are no coordinates, no metres from the start of
 * the trip and no times from before the shown part.
 *
 * By default a zone is hidden around the place where the trip starts and where it ends, for every
 * time the trip passes there:
 * - The zone is a circle around a point near the place, not around the place itself. The place is
 *   between `minM` and `maxM` from every point of the circle. Who can work out the circle, as from a
 *   round trip, knows the place to within half the difference of the two.
 * - The shift is random for each trip, but the same whenever that trip is exported, and a wider zone
 *   is shifted from the narrower one. So several reports of a trip say no more than the narrowest.
 *   It is derived from all measured positions, also the hidden ones, so nobody can work it out from
 *   a report. Estimated positions are left out, because they change with the calibration.
 * - The outer edge is rounded outwards to a fixed grid. Trips along the same street then end on the
 *   same few lines, instead of spreading over a range whose limits give the place away.
 *
 * Tests:
 *   npx vitest run test/reportData.test.ts
 */
import {
  findGradeBlockers,
  type DataQualityReport,
  type GradeBlocker,
  type QualityLevel,
  type QualityReason,
} from './dataQuality.ts';
import { enuToWgs84, wgs84ToEnu, type EnuCoord, type Wgs84Coord } from './kinematics.ts';
import type { TelemetryPipelineSummary } from './pipeline.ts';
import { MIN_SUFFICIENT_MOVING_SEC, type DrivingSkillPillar, type Incident } from './scoring.ts';
import type { ErrorSource, ScoreInterval, ScoreUncertainty } from './scoreUncertainty.ts';
import { TRACK_FLAG, type TelemetryTrackSoA } from './soa.ts';
import type { IncidentCategory, KammLimits, TripMode } from './types.ts';
import type { ResolvedVehicleSpecs } from './vehicleSpecs.ts';

const GRAVITY_MS2 = 9.80665;

/** How far from the start and the end of the trip the shown part begins, in metres. */
export interface HiddenRange {
  minM: number;
  maxM: number;
}

export const DEFAULT_HIDDEN_RANGE: HiddenRange = { minM: 200, maxM: 500 };
/** The settings, from the narrowest to the widest. */
export const HIDDEN_RANGES: readonly HiddenRange[] = [
  DEFAULT_HIDDEN_RANGE,
  { minM: 500, maxM: 1000 },
  { minM: 1000, maxM: 2000 },
];
/** Height of a grid cell in degrees of latitude, about 111 m. Cells are about as wide as high. */
export const GRID_STEP_DEG = 0.001;
/** Shorter pieces between two hidden ones say more about the hidden part than about the trip. */
const MIN_PIECE_M = 200;
/** Pillars of a protected report. Exact ones can give away the length of the whole trip. */
const PILLAR_STEP = 5;
/** A trip that ends this close to its start is a round trip. */
const ROUND_TRIP_M = 100;

/** Size of the drawing of the route. Its unit has no fixed length in metres. */
export const ROUTE_BOX = { width: 700, height: 255 } as const;
const ROUTE_PADDING = 16;
const ROUTE_STEP = 2;
const CHART_BUCKETS = 350;
const GG_STEP = 0.02;
/** More than this do not fit on the page: the most severe ones are kept. */
export const MAX_REPORT_INCIDENTS = 24;

/** Upper bounds of the classes of grip use. The last class is everything above the limit. */
export const GRIP_CLASS_BOUNDS = [0.5, 0.75, 1] as const;

export interface ReportOptions {
  /** `null` shows the whole trip. */
  hidden: HiddenRange | null;
  showDriver: boolean;
}

export const DEFAULT_REPORT_OPTIONS: Readonly<ReportOptions> = {
  hidden: DEFAULT_HIDDEN_RANGE,
  showDriver: false,
};

export interface ReportSource {
  track: TelemetryTrackSoA;
  incidents: readonly Incident[];
  pillars: readonly DrivingSkillPillar[];
  summary: TelemetryPipelineSummary;
  dataQuality: DataQualityReport;
  kammLimits: KammLimits;
  vehicleSpecs: ResolvedVehicleSpecs;
  driverName: string | null;
  tripMode: TripMode;
  recordedAtMs: number | null;
  /** The margin of the grade, once it is calculated. */
  uncertainty?: ScoreUncertainty | null;
  /** Says that nobody drove this trip. */
  madeUpNote?: string | null;
}

export type RoutePoint = readonly [x: number, y: number];

export interface RouteLine {
  /** Index of the class of grip use, or `null` where the position was estimated. */
  gripClass: number | null;
  points: RoutePoint[];
}

export interface ReportIncident {
  /** Seconds of the shown part before it. */
  timeSec: number;
  category: IncidentCategory;
  points: number;
  lonG: number;
  latG: number;
  verticalG: number;
  yawRateDps: number;
  /** Its place in the drawing. */
  at: RoutePoint | null;
}

/** The part of the trip that may be shown. */
export interface ShownPart {
  distanceKm: number;
  durationSec: number;
  movingSec: number;
  peakSpeedKmh: number;
  peakLatG: number;
  peakAccelG: number;
  peakBrakeG: number;
  /** `null` in a trip without a single position. */
  route: { lines: RouteLine[]; starts: RoutePoint[]; ends: RoutePoint[] } | null;
  chart: {
    /** Exact length of the time axis. */
    totalSec: number;
    /** Same number of values for each; `null` without data. */
    speedKmh: Array<number | null>;
    /** Highest use of each step, as a share of the limit. */
    grip: Array<number | null>;
    /** Where a hidden piece was taken out. */
    cutsSec: number[];
  };
  /** Accelerations in g, each cell of a fine grid once: `[to the right, forward]`. */
  gg: RoutePoint[];
  /** In order of time. */
  incidents: ReportIncident[];
  /** Less severe ones of the shown part that are left out. */
  omittedIncidents: number;
}

export interface ReportData {
  hidden: HiddenRange | null;
  madeUpNote: string | null;
  driverName: string | null;
  /** The day, and without protection also the time. */
  recordedAt: string | null;
  tripMode: TripMode;
  grade: { score: number; letter: string; scoringVersion: string } | null;
  /** `null` without a grade, and until it is calculated. */
  margin: {
    interval: ScoreInterval;
    mainSource: ErrorSource | null;
    /** Exact numbers about the whole trip, so a protected report goes without them. */
    details: Pick<ScoreUncertainty, 'gradeProbabilities' | 'pillars'> | null;
  } | null;
  /** Why there is no grade. `movedEnough`: only the measured speed is missing. */
  gradeBlockers: GradeBlocker[];
  movedEnough: boolean;
  /** Empty without a grade. */
  pillars: Array<{ name: string; score: number }>;
  shown: ShownPart | null;
  /** Why nothing can be shown. */
  nothingShown: 'too_short' | 'no_positions' | null;
  limits: KammLimits;
  vehicleSpecs: ResolvedVehicleSpecs;
  quality: {
    level: QualityLevel;
    reasons: QualityReason[];
    /** Its numbers are about the whole trip, so a protected report goes without them. */
    report: DataQualityReport | null;
  };
}

/** Numbers from 0 to 1, always the same ones for the same trip. */
function createTripRandom(track: TelemetryTrackSoA): () => number {
  let hash = 0x811c9dc5;
  for (const values of [track.t, track.lat, track.lon]) {
    const measured = values.filter((_, row) => hasFix(track, row));
    for (const word of new Uint32Array(measured.buffer)) {
      hash = Math.imul(hash ^ word, 0x01000193);
      hash ^= hash >>> 15;
    }
  }
  return () => {
    hash = (hash + 0x6d2b79f5) | 0;
    let mixed = Math.imul(hash ^ (hash >>> 15), 1 | hash);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}

export interface HiddenZone {
  centre: Wgs84Coord;
  /** Whether the grid cell of this position has a part inside the circle. */
  contains(lat: number, lon: number): boolean;
}

/**
 * How far the zone is moved away from its place. Each wider zone is moved from the narrower one, in a
 * direction of its own: a shift that only grew would point back to the place.
 */
function createShifts(random: () => number): (range: HiddenRange) => EnuCoord {
  let usedM = 0;
  const steps = HIDDEN_RANGES.map(({ minM, maxM }) => {
    const mostM = (maxM - minM) / 2;
    const stepM = (mostM - usedM) * Math.sqrt(random());
    const angle = 2 * Math.PI * random();
    usedM = mostM;
    return { minM, x: stepM * Math.cos(angle), y: stepM * Math.sin(angle) };
  });
  return (range) => {
    const used = steps.filter(({ minM }) => minM <= range.minM);
    return {
      x: used.reduce((sum, { x }) => sum + x, 0),
      y: used.reduce((sum, { y }) => sum + y, 0),
    };
  };
}

function createZone(
  place: Wgs84Coord,
  { minM, maxM }: HiddenRange,
  shift: EnuCoord,
): HiddenZone {
  const radiusM = (minM + maxM) / 2;
  const centre = enuToWgs84(shift.x, shift.y, place);
  // From whole degrees, so that all trips of an area share one grid
  const lonStep = GRID_STEP_DEG / Math.max(0.01, Math.cos((Math.round(place.lat) * Math.PI) / 180));

  const nearestInCell = (value: number, step: number, target: number): number => {
    const low = Math.floor(value / step) * step;
    return Math.max(low, Math.min(low + step, target));
  };
  const contains = (lat: number, lon: number): boolean => {
    const nearest = wgs84ToEnu(
      nearestInCell(lat, GRID_STEP_DEG, centre.lat),
      nearestInCell(lon, lonStep, centre.lon),
      centre,
    );
    return Math.hypot(nearest.x, nearest.y) <= radiusM;
  };
  return { centre, contains };
}

interface Piece {
  start: number;
  /** Included. */
  end: number;
}

function hasFix(track: TelemetryTrackSoA, row: number): boolean {
  return ((track.flags[row] ?? 0) & TRACK_FLAG.GPS_VALID) !== 0;
}

function findFixes(track: TelemetryTrackSoA): { firstFix: number; lastFix: number } | null {
  let firstFix = 0;
  while (firstFix < track.length && !hasFix(track, firstFix)) firstFix++;
  if (firstFix === track.length) return null;
  let lastFix = track.length - 1;
  while (!hasFix(track, lastFix)) lastFix--;
  return { firstFix, lastFix };
}

/** Those around the measured start and end come first. */
export function findHiddenZones(track: TelemetryTrackSoA, range: HiddenRange): HiddenZone[] {
  const fixes = findFixes(track);
  if (!fixes) return [];
  const { firstFix, lastFix } = fixes;
  const random = createTripRandom(track);
  const [startShift, otherShift] = [createShifts(random)(range), createShifts(random)(range)];
  // Two different shifts around one place would close in on it
  const isRoundTrip =
    Math.hypot(track.x[firstFix]! - track.x[lastFix]!, track.y[firstFix]! - track.y[lastFix]!) <
    ROUND_TRIP_M;
  const endShift = isRoundTrip ? startShift : otherShift;

  // Without a GPS signal at an end, both the nearest measured place and the estimated one count
  const places: Array<[row: number, shift: EnuCoord]> = [
    [firstFix, startShift],
    [lastFix, endShift],
  ];
  if (firstFix > 0) places.push([0, startShift]);
  if (lastFix < track.length - 1) places.push([track.length - 1, endShift]);
  return places.map(([row, shift]) =>
    createZone({ lat: track.lat[row]!, lon: track.lon[row]! }, range, shift),
  );
}

/** The pieces of the trip that stay outside the hidden zones. */
export function findShownPieces(track: TelemetryTrackSoA, range: HiddenRange): Piece[] {
  const fixes = findFixes(track);
  if (!fixes) return [];
  const { firstFix, lastFix } = fixes;
  const zones = findHiddenZones(track, range);
  const pieces: Piece[] = [];
  let current: Piece | null = null;
  for (let row = firstFix; row <= lastFix; row++) {
    if (zones.some((zone) => zone.contains(track.lat[row]!, track.lon[row]!))) {
      current = null;
    } else if (current) {
      current.end = row;
    } else {
      current = { start: row, end: row };
      pieces.push(current);
    }
  }
  return pieces.filter(({ start, end }) => track.distM[end]! - track.distM[start]! >= MIN_PIECE_M);
}

/** Turns the shown route so that it is widest across, and fits it into the box. */
function createProjection(track: TelemetryTrackSoA, rows: readonly number[]) {
  const mean = (values: Float64Array): number =>
    rows.reduce((sum, row) => sum + values[row]!, 0) / rows.length;
  const meanX = mean(track.x);
  const meanY = mean(track.y);
  let xx = 0;
  let yy = 0;
  let xy = 0;
  for (const row of rows) {
    const dx = track.x[row]! - meanX;
    const dy = track.y[row]! - meanY;
    xx += dx * dx;
    yy += dy * dy;
    xy += dx * dy;
  }
  const angle = Math.atan2(2 * xy, xx - yy) / 2;
  const turned = (row: number): RoutePoint => {
    const dx = track.x[row]! - meanX;
    const dy = track.y[row]! - meanY;
    // The drawing has y downwards
    return [
      dx * Math.cos(angle) + dy * Math.sin(angle),
      dx * Math.sin(angle) - dy * Math.cos(angle),
    ];
  };

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const row of rows) {
    const [x, y] = turned(row);
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  const { width, height } = ROUTE_BOX;
  const scale = Math.min(
    (width - 2 * ROUTE_PADDING) / Math.max(1, maxX - minX),
    (height - 2 * ROUTE_PADDING) / Math.max(1, maxY - minY),
  );
  return (row: number): RoutePoint => {
    const [x, y] = turned(row);
    return [
      width / 2 + (x - (minX + maxX) / 2) * scale,
      height / 2 + (y - (minY + maxY) / 2) * scale,
    ];
  };
}

export function gripClassOf(grip: number): number {
  const index = GRIP_CLASS_BOUNDS.findIndex((bound) => grip <= bound);
  return index < 0 ? GRIP_CLASS_BOUNDS.length : index;
}

/** Lines of steps that are long enough to see, each with the highest grip use on the way. */
function drawLines(
  track: TelemetryTrackSoA,
  pieces: readonly Piece[],
  project: (row: number) => RoutePoint,
): RouteLine[] {
  const lines: RouteLine[] = [];
  for (const { start, end } of pieces) {
    let from = project(start);
    let line = null as RouteLine | null;
    let grip = track.kammIndex[start]!;
    let isEstimated = !hasFix(track, start);
    for (let row = start + 1; row <= end; row++) {
      const to = project(row);
      if ((track.flags[row]! & TRACK_FLAG.IS_GAP) !== 0) {
        from = to;
        line = null;
        grip = track.kammIndex[row]!;
        isEstimated = !hasFix(track, row);
        continue;
      }
      grip = Math.max(grip, track.kammIndex[row]!);
      isEstimated ||= !hasFix(track, row);
      if (Math.hypot(to[0] - from[0], to[1] - from[1]) < ROUTE_STEP && row < end) continue;

      const gripClass = isEstimated ? null : gripClassOf(grip);
      if (line?.gripClass !== gripClass) {
        line = { gripClass, points: [from] };
        lines.push(line);
      }
      line.points.push(to);
      from = to;
      grip = track.kammIndex[row]!;
      isEstimated = !hasFix(track, row);
    }
  }
  return lines;
}

function nearestRow(track: TelemetryTrackSoA, sec: number): number {
  let low = 0;
  let high = track.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (track.t[middle]! < sec) low = middle + 1;
    else high = middle;
  }
  return low > 0 && sec - track.t[low - 1]! < track.t[low]! - sec ? low - 1 : low;
}

function describeShown(source: ReportSource, pieces: readonly Piece[], isWhole: boolean): ShownPart {
  const { track, summary } = source;
  const rows: number[] = [];
  /** Seconds of the shown part before each of its rows. A piece starts where the last one ended. */
  const shownSec = new Map<number, number>();
  const cutsSec: number[] = [];
  let totalSec = 0;
  let distanceM = 0;
  let movingSec = 0;
  let peakSpeedKmh = 0;
  let peakLatG = 0;
  let peakAccelG = 0;
  let peakBrakeG = 0;
  const gg = new Map<string, RoutePoint>();

  for (const { start, end } of pieces) {
    if (start !== pieces[0]?.start) cutsSec.push(totalSec);
    distanceM += track.distM[end]! - track.distM[start]!;
    for (let row = start; row <= end; row++) {
      const stepSec = row > start ? track.t[row]! - track.t[row - 1]! : 0;
      totalSec += stepSec;
      rows.push(row);
      shownSec.set(row, totalSec);

      // The rules of the summary
      const speedKmh = track.speedMs[row]! * 3.6;
      const isGap = (track.flags[row]! & TRACK_FLAG.IS_GAP) !== 0;
      peakSpeedKmh = Math.max(peakSpeedKmh, speedKmh);
      if (speedKmh > 2 && !isGap) movingSec += stepSec;
      if (speedKmh <= 5) continue;
      const lonG = track.ax[row]! / GRAVITY_MS2;
      const rightG = -track.ay[row]! / GRAVITY_MS2;
      peakLatG = Math.max(peakLatG, Math.abs(rightG));
      peakAccelG = Math.max(peakAccelG, lonG);
      peakBrakeG = Math.max(peakBrakeG, -lonG);
      const cell: RoutePoint = [Math.round(rightG / GG_STEP), Math.round(lonG / GG_STEP)];
      gg.set(cell.join(), [cell[0] * GG_STEP, cell[1] * GG_STEP]);
    }
  }

  const buckets = Math.max(1, Math.min(CHART_BUCKETS, Math.floor(totalSec / 0.4)));
  const speedSums = new Array<number>(buckets).fill(0);
  const speedCounts = new Array<number>(buckets).fill(0);
  const grip = new Array<number | null>(buckets).fill(null);
  for (const row of rows) {
    const share = totalSec > 0 ? shownSec.get(row)! / totalSec : 0;
    const bucket = Math.min(buckets - 1, Math.floor(share * buckets));
    grip[bucket] = Math.max(grip[bucket] ?? 0, track.kammIndex[row]!);
    if ((track.flags[row]! & TRACK_FLAG.SPEED_ESTIMATED) !== 0) continue;
    speedSums[bucket]! += track.speedMs[row]! * 3.6;
    speedCounts[bucket]!++;
  }

  const hasRoute = rows.some((row) => hasFix(track, row));
  const project = hasRoute ? createProjection(track, rows) : null;
  // They come with the most severe first
  const shownIncidents = source.incidents
    .map((incident) => ({ incident, row: nearestRow(track, incident.elapsedSec) }))
    .filter(({ row }) => shownSec.has(row));

  const roundTo = (value: number, step: number): number => Math.max(step, Math.round(value / step) * step);
  return {
    distanceKm: isWhole ? summary.totalDistanceKm : roundTo(distanceM / 1000, 0.1),
    durationSec: isWhole ? summary.totalElapsedSec : roundTo(totalSec, 60),
    movingSec: isWhole ? summary.movingDurationSec : roundTo(movingSec, 60),
    peakSpeedKmh: isWhole ? summary.peakSpeedKmh : peakSpeedKmh,
    peakLatG: isWhole ? summary.peakLatG : peakLatG,
    peakAccelG: isWhole ? summary.peakAccelG : peakAccelG,
    peakBrakeG: isWhole ? summary.peakBrakeG : peakBrakeG,
    route: project && {
      lines: drawLines(track, pieces, project),
      starts: pieces.map(({ start }) => project(start)),
      ends: pieces.map(({ end }) => project(end)),
    },
    chart: {
      totalSec,
      speedKmh: speedSums.map((sum, i) => (speedCounts[i]! > 0 ? sum / speedCounts[i]! : null)),
      grip,
      cutsSec,
    },
    gg: [...gg.values()].sort((a, b) => a[0] - b[0] || a[1] - b[1]),
    incidents: shownIncidents
      .slice(0, MAX_REPORT_INCIDENTS)
      .sort((a, b) => a.row - b.row)
      .map(({ incident, row }) => ({
        timeSec: shownSec.get(row)!,
        category: incident.category,
        points: incident.points,
        lonG: track.ax[row]! / GRAVITY_MS2,
        latG: track.ay[row]! / GRAVITY_MS2,
        verticalG: Math.abs(track.az[row]! / GRAVITY_MS2 - 1),
        yawRateDps: Math.abs((track.omegaZ[row]! * 180) / Math.PI),
        at: project ? project(row) : null,
      })),
    omittedIncidents: Math.max(0, shownIncidents.length - MAX_REPORT_INCIDENTS),
  };
}

/** `timeZone` is that of the computer, unless a test sets it. */
function describeRecordedAt(ms: number | null, withTime: boolean, timeZone?: string): string | null {
  if (ms === null || Number.isNaN(new Date(ms).getTime())) return null;
  return new Intl.DateTimeFormat('pt-PT', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}),
    ...(timeZone ? { timeZone } : {}),
  }).format(ms);
}

export function buildReportData(
  source: ReportSource,
  { hidden, showDriver }: ReportOptions,
  timeZone?: string,
): ReportData {
  const { track, summary, dataQuality, kammLimits } = source;
  const pieces = hidden
    ? findShownPieces(track, hidden)
    : track.length > 0
      ? [{ start: 0, end: track.length - 1 }]
      : [];
  const nothingShown =
    pieces.length > 0 ? null : dataQuality.gps.firstFixSec === null ? 'no_positions' : 'too_short';
  const { accelLimit, brakeLimit, latLimit, gripLimitG } = kammLimits;

  return {
    hidden,
    madeUpNote: source.madeUpNote ?? null,
    driverName: showDriver ? source.driverName : null,
    recordedAt: describeRecordedAt(source.recordedAtMs, hidden === null, timeZone),
    tripMode: source.tripMode,
    grade: summary.isSufficientData
      ? { score: summary.finalScore, letter: summary.grade, scoringVersion: summary.scoringVersion }
      : null,
    margin:
      summary.isSufficientData && source.uncertainty
        ? {
            interval: source.uncertainty.interval,
            mainSource: source.uncertainty.mainSource,
            details: hidden
              ? null
              : {
                  gradeProbabilities: source.uncertainty.gradeProbabilities,
                  pillars: source.uncertainty.pillars,
                },
          }
        : null,
    gradeBlockers: findGradeBlockers(summary),
    movedEnough: summary.movingDurationSec >= MIN_SUFFICIENT_MOVING_SEC,
    pillars: summary.isSufficientData
      ? source.pillars.map(({ name, score }) => ({
          name,
          score: hidden ? Math.round(score / PILLAR_STEP) * PILLAR_STEP : score,
        }))
      : [],
    shown: pieces.length > 0 ? describeShown(source, pieces, hidden === null) : null,
    nothingShown,
    limits: { accelLimit, brakeLimit, latLimit, gripLimitG },
    vehicleSpecs: source.vehicleSpecs,
    quality: {
      level: dataQuality.level,
      reasons: dataQuality.reasons,
      report: hidden ? null : dataQuality,
    },
  };
}
