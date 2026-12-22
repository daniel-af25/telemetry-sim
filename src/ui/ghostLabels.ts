/**
 * The comparison with the ghost in words. They always say who is ahead, because a plus or minus
 * sign can be read either way. Differences are main minus ghost, as in `core/ghostSync.ts`.
 *
 * Tests:
 *   npx vitest run test/ui/ghostPanel.test.ts
 */
import type { TelemetryPipelineSummary } from '../core/pipeline.ts';
import { gradeVersionTag } from './gradeLabel.ts';

export const NO_SHARED_ROAD = 'Sem troço comum';

/** `2,3 s`, or `1 min 05 s` from a minute on. */
export function formatSeconds(sec: number): string {
  const abs = Math.abs(sec);
  if (abs < 59.95) return `${abs.toFixed(1).replace('.', ',')} s`;
  const whole = Math.round(abs);
  return `${Math.floor(whole / 60)} min ${String(whole % 60).padStart(2, '0')} s`;
}

export function describeTimeDifference(timeSec: number): string {
  if (Math.abs(timeSec) < 0.05) return 'Lado a lado';
  return `Fantasma ${formatSeconds(timeSec)} ${timeSec > 0 ? 'à frente' : 'atrás'}`;
}

/** The speeds at the same place, not at the same time. */
export function describeSpeedDifference(speedMs: number): string {
  const kmh = Math.round(Math.abs(speedMs) * 3.6);
  if (kmh === 0) return 'Mesma velocidade neste ponto';
  return `Fantasma ${kmh} km/h mais ${speedMs < 0 ? 'rápido' : 'lento'} neste ponto`;
}

/** The result over the whole shared road. */
export function describeTotal(timeSec: number): string {
  if (Math.abs(timeSec) < 0.05) return 'o mesmo tempo';
  return `fantasma ${formatSeconds(timeSec)} mais ${timeSec > 0 ? 'rápido' : 'lento'}`;
}

export function describeSharedRoad(sharedDistM: number, stretches: number): string {
  const km = (sharedDistM / 1000).toFixed(1).replace('.', ',');
  return `${km} km em comum${stretches > 1 ? `, em ${stretches} troços` : ''}`;
}

export function describeGrade(summary: TelemetryPipelineSummary): string {
  if (summary.isSufficientData) {
    return `${summary.finalScore}/100 (${summary.grade}) · ${gradeVersionTag(summary)}`;
  }
  return summary.dataQuality.gradeWithheldReasons.length > 0
    ? 'Sem nota (sensores)'
    : 'Sem nota (dados insuficientes)';
}
