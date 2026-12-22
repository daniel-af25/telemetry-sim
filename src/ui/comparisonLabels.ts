/**
 * The comparison of several trips in words. Trips are called by a letter, because their names can be
 * long, and a difference that the GPS error can explain is never a win.
 *
 * Tests:
 *   npx vitest run test/ui/comparisonLabels.test.ts
 */
import type { DataQualityReport } from '../core/dataQuality.ts';
import type {
  CommonRoad,
  ComparisonSettings,
  ExclusionReason,
  PartResult,
  RoadPart,
  TripComparison,
  TripTime,
  TripVerdict,
} from '../core/sessionComparison.ts';
import { describeReason, LEVEL_LABELS } from './dataQualityPanel.ts';
import { formatSeconds } from './ghostLabels.ts';

export const NO_CLEAR_DIFFERENCE = 'Sem diferença clara';

/** The intervals are not calculated here, so whether they overlap is left to the reader. */
export const GRADE_MARGIN_NOTE =
  'Cada nota tem uma margem de erro, que aparece no resumo da sessão ao abrir a viagem. Se as ' +
  'margens de duas viagens se sobrepõem, a diferença entre as notas pode não ser real.';

/** The pillars in their fixed order. */
export const PILLAR_LABELS = ['Curvas', 'Travagem', 'Tração', 'Chassis', 'Motor'] as const;

/** `A` for the first trip. */
export function tripLetter(index: number): string {
  return String.fromCharCode(65 + index);
}

function decimal(value: number, digits: number): string {
  return value.toFixed(digits).replace('.', ',');
}

/** `A`, `A e B`, or `A, B e C`. */
export function joinNames(names: readonly string[]): string {
  const last = names[names.length - 1] ?? '';
  return names.length < 2 ? last : `${names.slice(0, -1).join(', ')} e ${last}`;
}

export function partName({ kind, number }: Pick<RoadPart, 'kind' | 'number'>): string {
  if (kind === 'straight') return `Reta ${number}`;
  return `Curva ${number} (${kind === 'left' ? 'esquerda' : 'direita'})`;
}

export function describeSettings(settings: ComparisonSettings): string {
  return [
    settings.tripMode === 'competition' ? 'Competição' : 'Estrada',
    `piso ${decimal(settings.surfaceGrip, 2)}`,
    settings.calibrationMode === 'recalibrate_raw' ? 'recalibração bruta' : 'calibração automática',
    `notas ${settings.scoringVersion}, provisórias`,
  ].join(' · ');
}

const EXCLUSIONS: Record<ExclusionReason, string> = {
  insufficient: LEVEL_LABELS.insufficient,
  scoring_version: 'Outra versão da nota',
  trip_mode: 'Outro modo de condução',
  surface_grip: 'Outra aderência do piso',
  calibration_mode: 'Outra calibração',
};

/** Why a trip is not compared. For missing data, also what is missing. */
export function describeExclusion(
  { exclusions }: Pick<TripVerdict, 'exclusions'>,
  report: DataQualityReport,
): string {
  const [detail] = report.reasons;
  return exclusions
    .map((reason) =>
      reason === 'insufficient' && detail
        ? `${EXCLUSIONS[reason]}. ${describeReason(detail, report)}`
        : `${EXCLUSIONS[reason]}.`,
    )
    .join(' ');
}

/** The conclusion about the data of a compared trip, and every reservation behind it. */
export function describeReservations(
  { reservations }: Pick<TripVerdict, 'reservations'>,
  report: DataQualityReport,
): { label: string; reasons: string[] } {
  return {
    label: reservations.length === 0 ? LEVEL_LABELS.good : LEVEL_LABELS.reservations,
    reasons: reservations.map((reason) => describeReason(reason, report)),
  };
}

/** Who was clearly faster, if anyone. `letterOf` gives the letter of a trip. */
export function describeTimes(times: readonly TripTime[], letterOf: (id: string) => string): string {
  const judged = times.filter(({ verdict }) => verdict !== 'unjudged');
  const reasons = describeUnjudged(times, letterOf);
  if (judged.length === 0) return `Sem comparação: ${reasons}`;
  const note = reasons === '' ? '' : ` (${reasons})`;
  const behind = judged.map(({ behindSec }) => behindSec).sort((a, b) => a - b);
  const slower = judged.filter(({ verdict }) => verdict === 'slower');
  if (slower.length === 0) return NO_CLEAR_DIFFERENCE + note;

  const faster = judged.filter(({ verdict }) => verdict !== 'slower');
  const names = joinNames(faster.map(({ id }) => letterOf(id)));
  return faster.length === 1
    ? `${names} mais rápida, por ${formatSeconds(behind[1] ?? 0)}${note}`
    : `${NO_CLEAR_DIFFERENCE} entre ${names}${note}`;
}

/** Why trips are not judged. Braking for a stop and pulling away cost time that is no standstill. */
function describeUnjudged(times: readonly TripTime[], letterOf: (id: string) => string): string {
  const parts: string[] = [];
  const add = (matches: (time: TripTime) => boolean, one: string, many: string): void => {
    const letters = times.filter(matches).map(({ id }) => letterOf(id));
    if (letters.length > 0) {
      parts.push(`${joinNames(letters)} ${letters.length === 1 ? one : many}`);
    }
  };
  add(({ stop }) => stop === 'here', 'parou aqui', 'pararam aqui');
  add(({ stop }) => stop === 'beside', 'parou ao lado', 'pararam ao lado');
  add(
    ({ stop, isEstimated }) => stop === null && isEstimated,
    'tem velocidade estimada',
    'têm velocidade estimada',
  );
  return parts.join('; ');
}

/** The result on the whole common road, which leaves out the parts where a trip stopped. */
export function describeRoadTotal(
  { totals, leftOut }: Pick<CommonRoad, 'totals' | 'leftOut'>,
  letterOf: (id: string) => string,
): string {
  return leftOut.isTooMuch
    ? 'Sem comparação: as paragens deixam pouco percurso'
    : describeTimes(totals, letterOf);
}

export function describeCounted({ leftOut }: Pick<CommonRoad, 'leftOut'>): string {
  if (leftOut.parts === 0) return 'Todo o percurso comum';
  return `Percurso comum sem ${leftOut.parts} ${leftOut.parts === 1 ? 'parte' : 'partes'} com paragens`;
}

export interface PartMetric {
  key: string;
  label: string;
  format(result: PartResult): string;
}

const speed = (speedMs: number | null): string =>
  speedMs === null ? '–' : `${Math.round(speedMs * 3.6)} km/h`;

export const PART_METRICS: readonly PartMetric[] = [
  {
    key: 'time',
    label: 'Tempo',
    format: ({ movingSec, isEstimated }) =>
      formatSeconds(movingSec) + (isEstimated ? ' (est.)' : ''),
  },
  { key: 'average', label: 'Vel. média', format: ({ averageSpeedMs }) => speed(averageSpeedMs) },
  { key: 'lowest', label: 'Vel. mínima', format: ({ lowestSpeedMs }) => speed(lowestSpeedMs) },
  {
    key: 'grip',
    label: 'Aderência máx.',
    format: ({ peakGrip }) => `${Math.round(peakGrip * 100)}%`,
  },
  { key: 'brake', label: 'Travagem máx.', format: ({ peakBrakeG }) => `${decimal(peakBrakeG, 2)} g` },
  { key: 'lateral', label: 'Lateral máx.', format: ({ peakLatG }) => `${decimal(peakLatG, 2)} g` },
  { key: 'incidents', label: 'Incidentes', format: ({ incidentCount }) => String(incidentCount) },
  {
    key: 'stopped',
    label: 'Parada',
    format: ({ stoppedSec }) => (stoppedSec < 0.05 ? '–' : formatSeconds(stoppedSec)),
  },
];

export function describeCommonRoad({ lengthM, stretches, parts }: CommonRoad): string {
  const corners = parts.filter(({ kind }) => kind !== 'straight').length;
  return (
    `${decimal(lengthM / 1000, 1)} km em comum` +
    (stretches > 1 ? `, em ${stretches} troços separados` : '') +
    `: ${corners} ${corners === 1 ? 'curva' : 'curvas'} e ${parts.length - corners} ` +
    `${parts.length - corners === 1 ? 'reta' : 'retas'}.`
  );
}

/** What the reader must know before looking at the numbers. */
export function describeWarnings(
  { trips, road, offRoad, mixedCalibration }: TripComparison,
  letterOf: (id: string) => string,
): string[] {
  const compared = trips.filter(({ exclusions }) => exclusions.length === 0).length;
  if (compared < 2) {
    return ['São precisas pelo menos duas viagens comparáveis. Não há classificação.'];
  }
  const warnings: string[] = [];
  if (!road) {
    warnings.push(
      'As viagens têm percursos diferentes: só os totais são comparados, e uma estrada mais ' +
        'difícil pode baixar a nota.',
    );
  } else {
    for (const [reason, one, many] of [
      ['no_shared_road', 'não partilha estrada', 'não partilham estrada'],
      ['too_little', 'partilha pouca estrada', 'partilham pouca estrada'],
    ] as const) {
      const names = offRoad.filter((trip) => trip.reason === reason).map(({ id }) => letterOf(id));
      if (names.length === 0) continue;
      warnings.push(
        `${joinNames(names)} ${names.length === 1 ? one : many} com as outras viagens: ` +
          'os percursos são diferentes, e só os totais são comparados.',
      );
    }
  }
  if (mixedCalibration) {
    warnings.push(
      'As viagens usam métodos de calibração diferentes: as acelerações, e com elas as notas, ' +
        'podem não ser comparáveis.',
    );
  }
  return warnings;
}
