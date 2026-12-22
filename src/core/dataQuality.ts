/**
 * How far a graded trip can be trusted: one report with what was rejected, repaired, estimated or
 * missing, and one conclusion for comparing it with other trips.
 *
 * It only reads the results of the pipeline and changes none of them. The limits below are choices,
 * not validated with labelled drives.
 *
 * Tests:
 *   npx vitest run test/dataQuality.test.ts
 */
import type { CalibrationMethod } from './calibration.ts';
import { MAX_REPORT_PAUSE_SEC, type ImuRowCounts, type RejectedRowCounts } from './parser.ts';
import type {
  GradeWithheldReason,
  TelemetryPipelineResult,
  TelemetryPipelineSummary,
} from './pipeline.ts';
import { MIN_SUFFICIENT_MOVING_SEC, MIN_SUFFICIENT_SAMPLES } from './scoring.ts';
import type { SlopeStatus } from './slopeValidation.ts';
import { TRACK_FLAG, type TelemetryTrackSoA } from './soa.ts';
import { DEFAULT_DT_SEC } from './timestamps.ts';
import type { VehicleSources } from './vehicleSpecs.ts';

/** Share of the trip that may be estimated, repaired or missing before the conclusion drops. */
export const MAX_DOUBTFUL_SHARE = 0.05;
/** One stretch without GPS, without recording or with both in a row may last this long. */
export const MAX_DOUBTFUL_STRETCH_SEC = 30;
export const MAX_REJECTED_SHARE = 0.01;
/** Fewer rows than this (5 s) without a trustworthy IMU reading are tolerated. */
export const MIN_DOUBTFUL_IMU_ROWS = 25;

/** `good`: compare it. `reservations`: compare it with care. `insufficient`: there is no grade. */
export type QualityLevel = 'good' | 'reservations' | 'insufficient';

/** What keeps a trip from having a grade. */
export type GradeBlocker = GradeWithheldReason | 'few_samples' | 'little_movement';

export type QualityReason =
  | GradeBlocker
  | 'some_imu_faults'
  | 'calibration_warning'
  | 'default_vehicle_values'
  | 'no_gps'
  | 'low_gps_coverage'
  | 'long_gps_outage'
  | 'recording_gaps'
  | 'estimated_speed'
  | 'rejected_rows'
  | 'repaired_times';

/** The values that change the friction limits. The geometry is estimated for every car. */
export type VehicleValue = 'curbMass' | 'power' | 'payload' | 'tireSize';

/** Neighbouring rows with the same problem. */
export interface RowStretch {
  /** Rows of the track, both included. */
  startRow: number;
  endRow: number;
  /** From the last row without the problem to the last row with it. */
  startSec: number;
  endSec: number;
}

/** All the stretches with one problem. */
export interface StretchTotal {
  count: number;
  totalSec: number;
  longest: RowStretch | null;
}

export interface DataQualityReport {
  level: QualityLevel;
  /** The most important first. Empty when the level is `good`. */
  reasons: QualityReason[];
  rows: {
    /** Data rows of the CSV: the used and the rejected ones. */
    read: number;
    used: number;
    rejected: RejectedRowCounts;
    rejectedTotal: number;
    repairedTimes: number;
  };
  gps: {
    /** Share (0 to 1) of the used rows with a measured position. */
    coverage: number;
    /** Impossible jumps, whose position was dropped. */
    droppedRows: number;
    /** Rows without a measured position. */
    outages: StretchTotal;
    /** `null` in a trip without a single position. */
    firstFixSec: number | null;
  };
  speed: { estimatedRows: number; estimated: StretchTotal };
  gaps: StretchTotal;
  /** Outages and recording gaps that follow each other count as one. */
  unmeasured: StretchTotal;
  imu: { rows: ImuRowCounts; faults: StretchTotal };
  /** What a grade needs, and what there is. */
  needs: {
    samples: number;
    minSamples: number;
    measuredMovingSec: number;
    movingSec: number;
    minMovingSec: number;
  };
  calibration: { method: CalibrationMethod; warning: string | null };
  /** `null` until the slope was checked, which only happens to the trip on screen. */
  slope: SlopeStatus | null;
  vehicle: { sources: VehicleSources | null; defaults: VehicleValue[] };
  /** Every stretch with estimated or missing data, whatever the problem, in order. */
  stretches: RowStretch[];
}

type GradeSummary = Pick<
  TelemetryPipelineSummary,
  'isSufficientData' | 'sampleCount' | 'measuredMovingSec'
> & { dataQuality: Pick<TelemetryPipelineSummary['dataQuality'], 'gradeWithheldReasons'> };

/** Every condition that keeps this trip from having a grade. Empty when there is one. */
export function findGradeBlockers(summary: GradeSummary): GradeBlocker[] {
  if (summary.isSufficientData) return [];
  const blockers: GradeBlocker[] = [...summary.dataQuality.gradeWithheldReasons];
  if (summary.sampleCount < MIN_SUFFICIENT_SAMPLES) blockers.push('few_samples');
  if (summary.measuredMovingSec < MIN_SUFFICIENT_MOVING_SEC) blockers.push('little_movement');
  return blockers;
}

export function stretchSec({ startSec, endSec }: RowStretch): number {
  return endSec - startSec;
}

export function longestStretch(stretches: readonly RowStretch[]): RowStretch | null {
  let longest: RowStretch | null = null;
  for (const stretch of stretches) {
    if (!longest || stretchSec(stretch) > stretchSec(longest)) longest = stretch;
  }
  return longest;
}

function total(stretches: readonly RowStretch[]): StretchTotal {
  return {
    count: stretches.length,
    totalSec: stretches.reduce((sum, stretch) => sum + stretchSec(stretch), 0),
    longest: longestStretch(stretches),
  };
}

export function assessDataQuality(
  trip: Pick<
    TelemetryPipelineResult,
    'summary' | 'calibrationStats' | 'vehicleSpecs' | 'rowFaults'
  >,
  track: Pick<TelemetryTrackSoA, 'length' | 't' | 'flags'>,
): DataQualityReport {
  const { summary, calibrationStats, vehicleSpecs, rowFaults } = trip;
  const { rejectedRows, imuRows, repairedTimestampCount, csvFixRows } = summary.dataQuality;
  const used = track.length;
  const timeAt = (row: number): number => track.t[row] ?? 0;
  const hasFlag = (row: number, flag: number): boolean => ((track.flags[row] ?? 0) & flag) !== 0;

  const isGap = (row: number): boolean => hasFlag(row, TRACK_FLAG.IS_GAP);
  const hasPosition = (row: number): boolean => hasFlag(row, TRACK_FLAG.GPS_VALID);
  // While the GPS time stands still, the position is an old one
  const isBlind = (row: number): boolean =>
    !hasPosition(row) || rowFaults.gpsTimeFrozen[row] === true;
  const isSpeedEstimated = (row: number): boolean => hasFlag(row, TRACK_FLAG.SPEED_ESTIMATED);
  const isImuFault = (row: number): boolean => rowFaults.imu[row] === true;

  /**
   * A gap row is the first one after a recording gap, so the gap lies before it. Such a gap belongs
   * to a stretch of gaps (`withGaps`). Otherwise it splits the stretch, unless it is a report pause.
   */
  function findStretches(matches: (row: number) => boolean, withGaps = false): RowStretch[] {
    const stretches: RowStretch[] = [];
    let current: RowStretch | null = null;
    for (let row = 0; row < used; row++) {
      if (!matches(row)) {
        current = null;
        continue;
      }
      const sec = timeAt(row);
      const beforeSec = row > 0 ? timeAt(row - 1) : sec;
      const splits = !withGaps && isGap(row) && sec - beforeSec > MAX_REPORT_PAUSE_SEC;
      if (!current || splits) {
        const startSec = splits ? sec - DEFAULT_DT_SEC : beforeSec;
        current = { startRow: row, endRow: row, startSec, endSec: sec };
        stretches.push(current);
      }
      current.endRow = row;
      current.endSec = sec;
    }
    return stretches;
  }

  let measuredRows = 0;
  let positionRows = 0;
  let firstFixSec: number | null = null;
  for (let row = 0; row < used; row++) {
    if (hasPosition(row)) positionRows++;
    if (isBlind(row)) continue;
    measuredRows++;
    firstFixSec ??= timeAt(row);
  }

  // Each gap is one stretch, also when two follow each other
  const gaps: RowStretch[] = [];
  for (let row = 1; row < used; row++) {
    if (!isGap(row)) continue;
    gaps.push({ startRow: row, endRow: row, startSec: timeAt(row - 1), endSec: timeAt(row) });
  }

  const rejectedTotal = rejectedRows.incompleteRow + rejectedRows.invalidValue + rejectedRows.spike;
  const { sources } = vehicleSpecs;
  const defaults = (['curbMass', 'power', 'payload', 'tireSize'] as const).filter(
    (value) => sources?.[value] === 'default',
  );

  const facts: Omit<DataQualityReport, 'level' | 'reasons'> = {
    rows: {
      read: used + rejectedTotal,
      used,
      rejected: rejectedRows,
      rejectedTotal,
      repairedTimes: repairedTimestampCount,
    },
    gps: {
      coverage: used > 0 ? measuredRows / used : 0,
      droppedRows: csvFixRows - positionRows,
      outages: total(findStretches(isBlind)),
      firstFixSec,
    },
    speed: {
      estimatedRows: summary.dataQuality.estimatedSpeedRows,
      estimated: total(findStretches(isSpeedEstimated)),
    },
    gaps: total(gaps),
    unmeasured: total(findStretches((row) => isGap(row) || isBlind(row), true)),
    imu: { rows: imuRows, faults: total(findStretches(isImuFault)) },
    needs: {
      samples: summary.sampleCount,
      minSamples: MIN_SUFFICIENT_SAMPLES,
      measuredMovingSec: summary.measuredMovingSec,
      movingSec: summary.movingDurationSec,
      minMovingSec: MIN_SUFFICIENT_MOVING_SEC,
    },
    calibration: { method: calibrationStats.method, warning: calibrationStats.warning ?? null },
    slope: null,
    vehicle: { sources: sources ?? null, defaults },
    stretches: findStretches(
      (row) => isGap(row) || isBlind(row) || isSpeedEstimated(row) || isImuFault(row),
      true,
    ),
  };

  const blockers = findGradeBlockers(summary);
  const reservations = findReservations(facts, summary.totalElapsedSec, blockers);
  return {
    level: !summary.isSufficientData
      ? 'insufficient'
      : reservations.length > 0
        ? 'reservations'
        : 'good',
    reasons: [...blockers, ...reservations],
    ...facts,
  };
}

/** First what changes the grade itself, then what is missing from the trip. */
function findReservations(
  {
    rows,
    gps,
    speed,
    gaps,
    unmeasured,
    imu,
    calibration,
    vehicle,
  }: Omit<DataQualityReport, 'level' | 'reasons'>,
  tripSec: number,
  blockers: readonly GradeBlocker[],
): QualityReason[] {
  const reasons: QualityReason[] = [];
  const { missing, dead, frozen, invalid } = imu.rows;
  const isLong = ({ longest }: StretchTotal): boolean =>
    longest !== null && stretchSec(longest) > MAX_DOUBTFUL_STRETCH_SEC;

  // It explains why there is no grade
  if (gps.firstFixSec === null) reasons.push('no_gps');
  const imuBlocks = blockers.some((blocker) => blocker.startsWith('imu_'));
  if (!imuBlocks && missing + dead + frozen + invalid >= MIN_DOUBTFUL_IMU_ROWS) {
    reasons.push('some_imu_faults');
  }
  if (calibration.warning !== null) reasons.push('calibration_warning');
  if (vehicle.defaults.length > 0) reasons.push('default_vehicle_values');

  const lowCoverage = 1 - gps.coverage > MAX_DOUBTFUL_SHARE;
  if (gps.firstFixSec !== null) {
    if (lowCoverage) reasons.push('low_gps_coverage');
    // A gap within an outage hides how long it was. A gap that is long by itself has its own reason.
    if (isLong(gps.outages) || (isLong(unmeasured) && !isLong(gaps))) {
      reasons.push('long_gps_outage');
    }
  }
  if (gaps.totalSec > tripSec * MAX_DOUBTFUL_SHARE || isLong(gaps)) reasons.push('recording_gaps');
  // Without a position there is no speed either: that is one problem, not two
  if (!lowCoverage && speed.estimatedRows > rows.used * MAX_DOUBTFUL_SHARE) {
    reasons.push('estimated_speed');
  }
  if (rows.rejectedTotal > rows.read * MAX_REJECTED_SHARE) reasons.push('rejected_rows');
  if (rows.repairedTimes > rows.used * MAX_DOUBTFUL_SHARE) reasons.push('repaired_times');
  return reasons;
}
