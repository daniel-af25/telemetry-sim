/**
 * The comparison with the ghost in words. They always say who is ahead, because a plus or minus
 * sign can be read either way. Differences are main minus ghost, as in `core/ghostSync.ts`.
 *
 * Tests:
 *   npx vitest run test/ui/ghostPanel.test.ts
 */
import type { CalibrationMethod } from '../core/calibration.ts';
import { GPS_TIME_ERROR_SEC, type GhostComparison } from '../core/ghostSync.ts';
import type { TelemetryPipelineSummary } from '../core/pipeline.ts';
import { gradeVersionTag } from './gradeLabel.ts';

export const NO_SHARED_ROAD = 'No shared section';
/** The same for the simulated car, which drives the same road. */
export const NO_KNOWN_LIMIT = 'Limit unknown here';
/** A shorter time without a measured speed hides no stop worth a warning. */
const MIN_UNVERIFIED_SEC = 2;

/** `2.3 s`, or `1 min 05 s` from a minute on. */
export function formatSeconds(sec: number): string {
  const abs = Math.abs(sec);
  if (abs < 59.95) return `${abs.toFixed(1)} s`;
  const whole = Math.round(abs);
  return `${Math.floor(whole / 60)} min ${String(whole % 60).padStart(2, '0')} s`;
}

/** `name` is the simulated car when it takes the place of the second trip. */
export type GhostName = 'Ghost' | 'Simulation';

export function describeTimeDifference(timeSec: number, name: GhostName = 'Ghost'): string {
  if (Math.abs(timeSec) < 0.05) return 'Side by side';
  return `${name} ${formatSeconds(timeSec)} ${timeSec > 0 ? 'ahead' : 'behind'}`;
}

/** The speeds at the same place, not at the same time. */
export function describeSpeedDifference(speedMs: number, name: GhostName = 'Ghost'): string {
  const kmh = Math.round(Math.abs(speedMs) * 3.6);
  if (kmh === 0) return 'Same speed at this point';
  return `${name} ${kmh} km/h ${speedMs < 0 ? 'faster' : 'slower'} at this point`;
}

/** The result over the whole shared road. */
export function describeTotal(timeSec: number): string {
  if (Math.abs(timeSec) < 0.05) return 'the same time';
  return (
    `ghost ${formatSeconds(timeSec)} ${timeSec > 0 ? 'faster' : 'slower'}` +
    (Math.abs(timeSec) < GPS_TIME_ERROR_SEC ? ' (within the GPS error)' : '')
  );
}

export const GPS_ERROR_NOTE = `Below about ${GPS_TIME_ERROR_SEC} s, the difference is within the GPS error.`;

/** What makes the comparison less certain than it looks. */
export function describeGhostWarnings(
  unverified: GhostComparison['unverifiedSec'] | null,
  mainMethod: CalibrationMethod | null,
  ghostMethod: CalibrationMethod | null,
): string[] {
  const warnings: string[] = [];
  const blind = unverified
    ? ([
        ['in the main trip', unverified.main],
        ['in the ghost trip', unverified.ghost],
      ] as const).filter(([, sec]) => sec >= MIN_UNVERIFIED_SEC)
    : [];
  if (blind.length > 0) {
    const where = blind.map(([name, sec]) => `${formatSeconds(sec)} ${name}`).join(' and ');
    warnings.push(
      `No measured speed for ${where}: a stop in that time counts as driving in the ` +
        'difference without stops.',
    );
  }
  if (mainMethod !== null && ghostMethod !== null && mainMethod !== ghostMethod) {
    warnings.push(
      'The two trips use different calibration methods ' +
        `(main: ${METHOD_LABELS[mainMethod]}; ghost: ${METHOD_LABELS[ghostMethod]}): ` +
        'the scores may not be comparable.',
    );
  }
  return warnings;
}

const METHOD_LABELS: Record<CalibrationMethod, string> = {
  csv_compensated: 'LABSIS compensation',
  stationary_tare: 'raw recalibration, with the car standing still',
  moving_median_tare: 'raw recalibration, while driving',
  passthrough_iso: 'values from the file',
};

export function describeSharedRoad(sharedDistM: number, stretches: number): string {
  const km = (sharedDistM / 1000).toFixed(1);
  return `${km} km shared${stretches > 1 ? `, in ${stretches} sections` : ''}`;
}

export function describeGrade(summary: TelemetryPipelineSummary): string {
  if (summary.isSufficientData) {
    return `${summary.finalScore}/100 (${summary.grade}) · ${gradeVersionTag(summary)}`;
  }
  return summary.dataQuality.gradeWithheldReasons.length > 0
    ? 'No score (sensors)'
    : 'No score (not enough data)';
}
