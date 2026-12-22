/**
 * Text shown next to a grade: its scoring version, and that it is provisional until the
 * thresholds are validated with labelled drives. Without a grade, the reason why there is none.
 *
 * Tests:
 *   npx vitest run test/ui/gradeLabel.test.ts
 */
import type { GradeWithheldReason, TelemetryPipelineSummary } from '../core/pipeline.ts';
import { MIN_SUFFICIENT_MOVING_SEC, MIN_SUFFICIENT_SAMPLES } from '../core/scoring.ts';

type GradeSummary = Pick<
  TelemetryPipelineSummary,
  'isSufficientData' | 'finalScore' | 'grade' | 'scoringVersion'
>;

type UngradedSummary = Pick<
  TelemetryPipelineSummary,
  'isSufficientData' | 'sampleCount' | 'movingDurationSec'
> & { dataQuality: Pick<TelemetryPipelineSummary['dataQuality'], 'gradeWithheldReasons'> };

const WITHHELD_LABELS: Record<GradeWithheldReason, string> = {
  imu_missing: 'leituras do IMU em falta',
  imu_dead: 'acelerómetro a 0 g',
  imu_frozen: 'IMU bloqueado',
  imu_invalid: 'leituras do IMU inválidas',
  gps_time_frozen: 'hora do GPS parada ou em falta',
};

/** Every condition that keeps this trip from having a grade. Empty when there is one. */
export function missingGradeReason(summary: UngradedSummary): string {
  if (summary.isSufficientData) return '';
  const reasons = summary.dataQuality.gradeWithheldReasons.map((reason) => WITHHELD_LABELS[reason]);
  if (summary.sampleCount < MIN_SUFFICIENT_SAMPLES) {
    reasons.push(`menos de ${MIN_SUFFICIENT_SAMPLES} amostras (5 min)`);
  }
  if (summary.movingDurationSec < MIN_SUFFICIENT_MOVING_SEC) {
    reasons.push(`menos de ${MIN_SUFFICIENT_MOVING_SEC} s em movimento`);
  }
  // The moving time also counts estimated speeds, but a grade needs measured ones
  if (reasons.length === 0) {
    reasons.push(`menos de ${MIN_SUFFICIENT_MOVING_SEC} s em movimento com velocidade medida`);
  }
  return reasons.join(', ');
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
