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

export const NO_CLEAR_DIFFERENCE = 'No clear difference';

/** The intervals are not calculated here, so whether they overlap is left to the reader. */
export const GRADE_MARGIN_NOTE =
  'Each score has a margin of error, shown in the trip summary when the trip is opened. If the ' +
  'margins of two trips overlap, the difference between the scores may not be real.';

/** The pillars in their fixed order. */
export const PILLAR_LABELS = ['Cornering', 'Braking', 'Traction', 'Chassis', 'Powertrain'] as const;

/** `A` for the first trip. */
export function tripLetter(index: number): string {
  return String.fromCharCode(65 + index);
}

function decimal(value: number, digits: number): string {
  return value.toFixed(digits);
}

/** `A`, `A and B`, or `A, B and C`. */
export function joinNames(names: readonly string[]): string {
  const last = names[names.length - 1] ?? '';
  return names.length < 2 ? last : `${names.slice(0, -1).join(', ')} and ${last}`;
}

export function partName({ kind, number }: Pick<RoadPart, 'kind' | 'number'>): string {
  if (kind === 'straight') return `Straight ${number}`;
  return `Corner ${number} (${kind === 'left' ? 'left' : 'right'})`;
}

export function describeSettings(settings: ComparisonSettings): string {
  return [
    settings.tripMode === 'competition' ? 'Competition' : 'Road',
    `grip ${decimal(settings.surfaceGrip, 2)}`,
    settings.calibrationMode === 'recalibrate_raw' ? 'raw recalibration' : 'automatic calibration',
    `scores ${settings.scoringVersion}, provisional`,
  ].join(' · ');
}

const EXCLUSIONS: Record<ExclusionReason, string> = {
  insufficient: LEVEL_LABELS.insufficient,
  scoring_version: 'Another scoring version',
  trip_mode: 'Another driving mode',
  surface_grip: 'Another road grip',
  calibration_mode: 'Another calibration',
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
  if (judged.length === 0) return `Not compared: ${reasons}`;
  const note = reasons === '' ? '' : ` (${reasons})`;
  const behind = judged.map(({ behindSec }) => behindSec).sort((a, b) => a - b);
  const slower = judged.filter(({ verdict }) => verdict === 'slower');
  if (slower.length === 0) return NO_CLEAR_DIFFERENCE + note;

  const faster = judged.filter(({ verdict }) => verdict !== 'slower');
  const names = joinNames(faster.map(({ id }) => letterOf(id)));
  return faster.length === 1
    ? `${names} faster, by ${formatSeconds(behind[1] ?? 0)}${note}`
    : `${NO_CLEAR_DIFFERENCE} between ${names}${note}`;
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
  add(({ stop }) => stop === 'here', 'stopped here', 'stopped here');
  add(({ stop }) => stop === 'beside', 'stopped just beside this part', 'stopped just beside this part');
  add(
    ({ stop, isEstimated }) => stop === null && isEstimated,
    'has estimated speed',
    'have estimated speed',
  );
  return parts.join('; ');
}

/** The result on the whole common road, which leaves out the parts where a trip stopped. */
export function describeRoadTotal(
  { totals, leftOut }: Pick<CommonRoad, 'totals' | 'leftOut'>,
  letterOf: (id: string) => string,
): string {
  return leftOut.isTooMuch
    ? 'Not compared: the stops leave too little road'
    : describeTimes(totals, letterOf);
}

export function describeCounted({ leftOut }: Pick<CommonRoad, 'leftOut'>): string {
  if (leftOut.parts === 0) return 'Whole shared road';
  return `Shared road without ${leftOut.parts} ${leftOut.parts === 1 ? 'part' : 'parts'} with stops`;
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
    label: 'Time',
    format: ({ movingSec, isEstimated }) =>
      formatSeconds(movingSec) + (isEstimated ? ' (est.)' : ''),
  },
  { key: 'average', label: 'Avg. speed', format: ({ averageSpeedMs }) => speed(averageSpeedMs) },
  { key: 'lowest', label: 'Min. speed', format: ({ lowestSpeedMs }) => speed(lowestSpeedMs) },
  {
    key: 'grip',
    label: 'Max grip use',
    format: ({ peakGrip }) => `${Math.round(peakGrip * 100)}%`,
  },
  { key: 'brake', label: 'Max braking', format: ({ peakBrakeG }) => `${decimal(peakBrakeG, 2)} g` },
  { key: 'lateral', label: 'Max lateral', format: ({ peakLatG }) => `${decimal(peakLatG, 2)} g` },
  { key: 'incidents', label: 'Incidents', format: ({ incidentCount }) => String(incidentCount) },
  {
    key: 'stopped',
    label: 'Stopped',
    format: ({ stoppedSec }) => (stoppedSec < 0.05 ? '–' : formatSeconds(stoppedSec)),
  },
];

export function describeCommonRoad({ lengthM, stretches, parts }: CommonRoad): string {
  const corners = parts.filter(({ kind }) => kind !== 'straight').length;
  return (
    `${decimal(lengthM / 1000, 1)} km shared` +
    (stretches > 1 ? `, in ${stretches} separate sections` : '') +
    `: ${corners} ${corners === 1 ? 'corner' : 'corners'} and ${parts.length - corners} ` +
    `${parts.length - corners === 1 ? 'straight' : 'straights'}.`
  );
}

/** What the reader must know before looking at the numbers. */
export function describeWarnings(
  { trips, road, offRoad, mixedCalibration }: TripComparison,
  letterOf: (id: string) => string,
): string[] {
  const compared = trips.filter(({ exclusions }) => exclusions.length === 0).length;
  if (compared < 2) {
    return ['At least two comparable trips are needed. There is no ranking.'];
  }
  const warnings: string[] = [];
  if (!road) {
    warnings.push(
      'The trips have different routes: only the totals are compared, and a harder road can ' +
        'lower the score.',
    );
  } else {
    for (const [reason, one, many] of [
      ['no_shared_road', 'shares no road', 'share no road'],
      ['too_little', 'shares little road', 'share little road'],
    ] as const) {
      const names = offRoad.filter((trip) => trip.reason === reason).map(({ id }) => letterOf(id));
      if (names.length === 0) continue;
      warnings.push(
        `${joinNames(names)} ${names.length === 1 ? one : many} with the other trips: ` +
          'the routes are different, and only the totals are compared.',
      );
    }
  }
  if (mixedCalibration) {
    warnings.push(
      'The trips use different calibration methods: the accelerations, and with them the scores, ' +
        'may not be comparable.',
    );
  }
  return warnings;
}
