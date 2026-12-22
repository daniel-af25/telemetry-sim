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

export const MARGIN_SCOPE =
  'A margem cobre a medição, não se a própria nota é válida: continua provisória.';

const SOURCE_LABELS: Record<ErrorSource, string> = {
  noise: 'ruído dos sensores',
  offset: 'desvio dos sensores',
  scale: 'escala dos sensores',
  tilt: 'inclinação da placa e da estrada',
  speed: 'velocidade GPS',
  car: 'valores do carro que não foram medidos',
};

/** Never "± 4": near 100 the interval has only one side. */
export function formatInterval({ low, high }: ScoreInterval): string {
  return `${low} a ${high}`;
}

/** The grade, with its interval when there is one. */
export function gradeText(summary: GradeSummary, margin?: ScoreUncertaintyState): string {
  if (!summary.isSufficientData) return 'Sem nota';
  return margin?.status === 'ready'
    ? `${summary.finalScore} (${formatInterval(margin.result.interval)}) · ${summary.grade}`
    : `${summary.finalScore}/100 (${summary.grade})`;
}

/** The details of the margin, a sentence each. Empty without a grade. */
export function describeMargin(margin: ScoreUncertaintyState): string[] {
  if (margin.status === 'ready') return describeResult(margin.result);
  if (margin.status === 'calculating') return ['A calcular a margem de erro…'];
  return margin.status === 'failed' ? ['Não foi possível calcular a margem de erro.'] : [];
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
      ? 'Margem de erro (90%): os erros de medição previstos não mudam esta nota.'
      : `Margem de erro (90%): nota entre ${interval.low} e ${interval.high}.`,
    ...(gradeProbabilities
      ? [
          gradeProbabilities.length > 0
            ? `Probabilidade de cada classe: ${describeProbabilities(gradeProbabilities)}.`
            : 'Com tantos eventos perto dos limites, as probabilidades de cada classe não são fiáveis.',
        ]
      : []),
    ...(mainSource ? [`Maior fonte de erro: ${SOURCE_LABELS[mainSource]}.`] : []),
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
  return summary.isSufficientData ? `${summary.scoringVersion} · provisória` : '';
}

/** The grade line of the video overlay. */
export function gradeOverlayLine(summary: GradeSummary): string {
  return summary.isSufficientData
    ? `NOTA ${summary.finalScore}/100 (${summary.grade}) · ${gradeVersionTag(summary)}`
    : '';
}
