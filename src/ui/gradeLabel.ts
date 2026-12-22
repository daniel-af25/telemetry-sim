/**
 * Text shown next to a grade: its scoring version, and that it is provisional until the
 * thresholds are validated with labelled drives. Empty when there is no grade.
 *
 * Tests:
 *   npx vitest run test/ui/gradeLabel.test.ts
 */
import type { TelemetryPipelineSummary } from '../core/pipeline.ts';

type GradeSummary = Pick<
  TelemetryPipelineSummary,
  'isSufficientData' | 'finalScore' | 'grade' | 'scoringVersion'
>;

export function gradeVersionTag(summary: GradeSummary): string {
  return summary.isSufficientData ? `${summary.scoringVersion} · provisória` : '';
}

/** The grade line of the video overlay. */
export function gradeOverlayLine(summary: GradeSummary): string {
  return summary.isSufficientData
    ? `NOTA ${summary.finalScore}/100 (${summary.grade}) · ${gradeVersionTag(summary)}`
    : '';
}
