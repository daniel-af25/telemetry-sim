/**
 * Text shown next to a grade: its scoring version, and that it is provisional until the
 * thresholds are validated with labelled drives. Its margin of error, once that is calculated.
 * Without a grade, the reason why there is none.
 *
 * Tests:
 *   npx vitest run test/ui/gradeLabel.test.ts
 */
import { findGradeBlockers, type GradeBlocker } from '../core/dataQuality.ts';
import type { TelemetryPipelineSummary } from '../core/pipeline.ts';
import type { ErrorSource, ScoreInterval, ScoreUncertainty } from '../core/scoreUncertainty.ts';
import { MIN_SUFFICIENT_MOVING_SEC, MIN_SUFFICIENT_SAMPLES } from '../core/scoring.ts';
import type { ScoreUncertaintyState } from '../state/appStore.ts';

type GradeSummary = Pick<
  TelemetryPipelineSummary,
  'isSufficientData' | 'finalScore' | 'grade' | 'scoringVersion'
>;

type UngradedSummary = Pick<
  TelemetryPipelineSummary,
  'isSufficientData' | 'sampleCount' | 'movingDurationSec' | 'measuredMovingSec'
> & { dataQuality: Pick<TelemetryPipelineSummary['dataQuality'], 'gradeWithheldReasons'> };

const WITHHELD_LABELS: Record<Exclude<GradeBlocker, 'little_movement'>, string> = {
  imu_missing: 'missing IMU readings',
  imu_dead: 'accelerometer at 0 g',
  imu_frozen: 'IMU stuck',
  imu_invalid: 'invalid IMU readings',
  gps_time_frozen: 'GPS time stopped or missing',
  few_samples: `fewer than ${MIN_SUFFICIENT_SAMPLES} samples (5 min)`,
};

/** Every condition that keeps this trip from having a grade. Empty when there is one. */
export function missingGradeReason(summary: UngradedSummary): string {
  return findGradeBlockers(summary)
    .map((blocker) => describeBlocker(blocker, summary.movingDurationSec))
    .join(', ');
}

export function describeBlocker(blocker: GradeBlocker, movingSec: number): string {
  if (blocker !== 'little_movement') return WITHHELD_LABELS[blocker];
  const movedEnough = movingSec >= MIN_SUFFICIENT_MOVING_SEC;
  return (
    `less than ${MIN_SUFFICIENT_MOVING_SEC} s of movement` +
    (movedEnough ? ' with measured speed' : '')
  );
}

export const MARGIN_SCOPE =
  'The margin covers the measurement, not whether the score itself is valid: it is still provisional.';

const SOURCE_LABELS: Record<ErrorSource, string> = {
  noise: 'sensor noise',
  offset: 'sensor offset',
  scale: 'sensor scale',
  tilt: 'tilt of the board and the road',
  speed: 'GPS speed',
  car: 'car values that were not measured',
};

/** Never "± 4": near 100 the interval has only one side. */
export function formatInterval({ low, high }: ScoreInterval): string {
  return `${low} to ${high}`;
}

/** The grade, with its interval when there is one. */
export function gradeText(summary: GradeSummary, margin?: ScoreUncertaintyState): string {
  if (!summary.isSufficientData) return 'No score';
  return margin?.status === 'ready'
    ? `${summary.finalScore} (${formatInterval(margin.result.interval)}) · ${summary.grade}`
    : `${summary.finalScore}/100 (${summary.grade})`;
}

/** The details of the margin, a sentence each. Empty without a grade. */
export function describeMargin(margin: ScoreUncertaintyState): string[] {
  if (margin.status === 'ready') return describeResult(margin.result);
  if (margin.status === 'calculating') return ['Calculating the margin of error…'];
  return margin.status === 'failed' ? ['The margin of error could not be calculated.'] : [];
}

/** The same of a report, where a protected one has no probabilities. */
export function describeResult({
  interval,
  gradeProbabilities,
  mainSource,
}: Pick<ScoreUncertainty, 'interval' | 'mainSource'> &
  Partial<Pick<ScoreUncertainty, 'gradeProbabilities'>>): string[] {
  return [
    interval.low === interval.high
      ? 'Margin of error (90%): the expected measurement errors do not change this score.'
      : `Margin of error (90%): score between ${interval.low} and ${interval.high}.`,
    ...(gradeProbabilities
      ? [
          gradeProbabilities.length > 0
            ? `Probability of each grade: ${describeProbabilities(gradeProbabilities)}.`
            : 'With so many events near the limits, the probabilities of each grade are not reliable.',
        ]
      : []),
    ...(mainSource ? [`Largest source of error: ${SOURCE_LABELS[mainSource]}.`] : []),
    MARGIN_SCOPE,
  ];
}

/** Every grade, the likely and the unlikely ones, in whole percent. */
function describeProbabilities(
  probabilities: ReadonlyArray<{ grade: string; probability: number }>,
): string {
  return probabilities
    .map(({ grade, probability }) => {
      const percent = Math.round(probability * 100);
      const text =
        percent === 0 && probability > 0 ? '<1' : percent === 100 && probability < 1 ? '>99' : percent;
      return `${grade} ${text}%`;
    })
    .join(', ');
}

export function gradeVersionTag(summary: GradeSummary): string {
  return summary.isSufficientData ? `${summary.scoringVersion} · provisional` : '';
}

/** The grade line of the video overlay. */
export function gradeOverlayLine(summary: GradeSummary): string {
  return summary.isSufficientData
    ? `SCORE ${summary.finalScore}/100 (${summary.grade}) · ${gradeVersionTag(summary)}`
    : '';
}
