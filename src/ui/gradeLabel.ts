/**
 * Text shown next to a grade: its scoring version, and that it is provisional until the
 * thresholds are validated with labelled drives. Without a grade, the reason why there is none.
 *
 * Tests:
 *   npx vitest run test/ui/gradeLabel.test.ts
 */
import { findGradeBlockers, type GradeBlocker } from '../core/dataQuality.ts';
import type { TelemetryPipelineSummary } from '../core/pipeline.ts';
import { MIN_SUFFICIENT_MOVING_SEC, MIN_SUFFICIENT_SAMPLES } from '../core/scoring.ts';

type GradeSummary = Pick<
  TelemetryPipelineSummary,
  'isSufficientData' | 'finalScore' | 'grade' | 'scoringVersion'
>;

type UngradedSummary = Pick<
  TelemetryPipelineSummary,
  'isSufficientData' | 'sampleCount' | 'movingDurationSec' | 'measuredMovingSec'
> & { dataQuality: Pick<TelemetryPipelineSummary['dataQuality'], 'gradeWithheldReasons'> };

const WITHHELD_LABELS: Record<Exclude<GradeBlocker, 'little_movement'>, string> = {
  imu_missing: 'leituras do IMU em falta',
  imu_dead: 'acelerómetro a 0 g',
  imu_frozen: 'IMU bloqueado',
  imu_invalid: 'leituras do IMU inválidas',
  gps_time_frozen: 'hora do GPS parada ou em falta',
  few_samples: `menos de ${MIN_SUFFICIENT_SAMPLES} amostras (5 min)`,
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
    `menos de ${MIN_SUFFICIENT_MOVING_SEC} s em movimento` +
    (movedEnough ? ' com velocidade medida' : '')
  );
}

export function gradeVersionTag(summary: GradeSummary): string {
  return summary.isSufficientData ? `${summary.scoringVersion} · provisória` : '';
}

/** The grade line of the video overlay. */
export function gradeOverlayLine(summary: GradeSummary): string {
  return summary.isSufficientData
    ? `NOTA ${summary.finalScore}/100 (${summary.grade}) · ${gradeVersionTag(summary)}`
    : '';
}
