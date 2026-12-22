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

export const NO_SHARED_ROAD = 'Sem troço comum';
/** The same for the simulated car, which drives the same road. */
export const NO_KNOWN_LIMIT = 'Limite desconhecido aqui';
/** A shorter time without a measured speed hides no stop worth a warning. */
const MIN_UNVERIFIED_SEC = 2;

/** `2,3 s`, or `1 min 05 s` from a minute on. */
export function formatSeconds(sec: number): string {
  const abs = Math.abs(sec);
  if (abs < 59.95) return `${abs.toFixed(1).replace('.', ',')} s`;
  const whole = Math.round(abs);
  return `${Math.floor(whole / 60)} min ${String(whole % 60).padStart(2, '0')} s`;
}

/** `name` is the simulated car when it takes the place of the second trip. */
export type GhostName = 'Fantasma' | 'Simulação';

export function describeTimeDifference(timeSec: number, name: GhostName = 'Fantasma'): string {
  if (Math.abs(timeSec) < 0.05) return 'Lado a lado';
  return `${name} ${formatSeconds(timeSec)} ${timeSec > 0 ? 'à frente' : 'atrás'}`;
}

/** The speeds at the same place, not at the same time. */
export function describeSpeedDifference(speedMs: number, name: GhostName = 'Fantasma'): string {
  const kmh = Math.round(Math.abs(speedMs) * 3.6);
  if (kmh === 0) return 'Mesma velocidade neste ponto';
  if (name === 'Simulação') {
    return `${name} ${kmh} km/h mais ${speedMs < 0 ? 'rápida' : 'lenta'} neste ponto`;
  }
  return `${name} ${kmh} km/h mais ${speedMs < 0 ? 'rápido' : 'lento'} neste ponto`;
}

/** The result over the whole shared road. */
export function describeTotal(timeSec: number): string {
  if (Math.abs(timeSec) < 0.05) return 'o mesmo tempo';
  return (
    `fantasma ${formatSeconds(timeSec)} mais ${timeSec > 0 ? 'rápido' : 'lento'}` +
    (Math.abs(timeSec) < GPS_TIME_ERROR_SEC ? ' (dentro do erro do GPS)' : '')
  );
}

export const GPS_ERROR_NOTE = `Abaixo de cerca de ${GPS_TIME_ERROR_SEC} s, a diferença está dentro do erro do GPS.`;

/** What makes the comparison less certain than it looks. */
export function describeGhostWarnings(
  unverified: GhostComparison['unverifiedSec'] | null,
  mainMethod: CalibrationMethod | null,
  ghostMethod: CalibrationMethod | null,
): string[] {
  const warnings: string[] = [];
  const blind = unverified
    ? ([
        ['na principal', unverified.main],
        ['na fantasma', unverified.ghost],
      ] as const).filter(([, sec]) => sec >= MIN_UNVERIFIED_SEC)
    : [];
  if (blind.length > 0) {
    const where = blind.map(([name, sec]) => `${formatSeconds(sec)} ${name}`).join(' e ');
    warnings.push(
      `Sem velocidade medida durante ${where}: uma paragem nesse tempo conta como condução na ` +
        'diferença sem paragens.',
    );
  }
  if (mainMethod !== null && ghostMethod !== null && mainMethod !== ghostMethod) {
    warnings.push(
      'As duas viagens usam métodos de calibração diferentes ' +
        `(principal: ${METHOD_LABELS[mainMethod]}; fantasma: ${METHOD_LABELS[ghostMethod]}): ` +
        'as notas podem não ser comparáveis.',
    );
  }
  return warnings;
}

const METHOD_LABELS: Record<CalibrationMethod, string> = {
  csv_compensated: 'compensação do LABSIS',
  stationary_tare: 'recalibração bruta, com o carro parado',
  moving_median_tare: 'recalibração bruta, em andamento',
  passthrough_iso: 'valores do ficheiro',
};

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
