/**
 * A saved trip in words, for the list. The grade is the one the trip had when it was saved, with
 * its scoring version and any setting that differs from the usual one.
 *
 * Tests:
 *   npx vitest run test/ui/savedTrips.test.ts
 */
import type { SavedTripEntry, SavedTripInfo, TripPreview } from '../state/sessionStorage.ts';
import { gradeVersionTag } from './gradeLabel.ts';

const USUAL_GRIP = 0.95;

export const PRIVACY_NOTE =
  'As viagens ficam só neste computador e incluem o percurso e o nome do condutor. Limpar os ' +
  'dados do browser apaga-as, tal como fechar uma janela privada.';

const PROBLEMS: Record<NonNullable<SavedTripEntry['problem']>, string> = {
  damaged: 'Danificada: não pode ser aberta. Apaga-a ou volta a guardá-la a partir do CSV.',
  newer: 'Guardada por uma versão mais recente da aplicação. Recarrega a página para a abrir.',
};

function decimal(value: number, digits: number): string {
  return value.toFixed(digits).replace('.', ',');
}

/** `timeZone` is that of the computer, unless a test sets it. */
export function describeDate(ms: number | null, timeZone?: string): string {
  if (ms === null || Number.isNaN(new Date(ms).getTime())) return 'Data desconhecida';
  return new Intl.DateTimeFormat('pt-PT', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    ...(timeZone ? { timeZone } : {}),
  }).format(ms);
}

export function describeDuration(sec: number): string {
  if (sec < 59.5) return `${Math.round(sec)} s`;
  const minutes = Math.round(sec / 60);
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')} min`;
}

export function describeSavedGrade(preview: TripPreview): string {
  const { grade, tripMode, surfaceGrip, calibrationMode } = preview;
  const parts = grade
    ? [
        `Nota ao guardar: ${grade.score}/100 (${grade.letter})`,
        gradeVersionTag({
          isSufficientData: true,
          finalScore: grade.score,
          grade: grade.letter as Parameters<typeof gradeVersionTag>[0]['grade'],
          scoringVersion: grade.scoringVersion,
        }),
      ]
    : ['Sem nota ao guardar'];
  if (tripMode === 'competition') parts.push('Competição');
  if (Math.abs(surfaceGrip - USUAL_GRIP) > 1e-4) parts.push(`piso ${decimal(surfaceGrip, 2)}`);
  if (calibrationMode === 'recalibrate_raw') parts.push('recalibração bruta');
  return parts.join(' · ');
}

export function describeSavedTrip(info: SavedTripInfo, timeZone?: string): string[] {
  const { preview, payloadKg } = info;
  return [
    [
      describeDate(preview.recordedAtMs, timeZone),
      describeDuration(preview.durationSec),
      `${decimal(preview.distanceKm, 1)} km`,
    ].join(' · '),
    preview.carName + (payloadKg === null ? '' : ` · carga ${Math.round(payloadKg)} kg`),
    describeSavedGrade(preview),
  ];
}

/** Never throws, so that one bad entry cannot hide the others. */
export function describeEntry(entry: SavedTripEntry): { name: string; lines: string[] } {
  if (!entry.info) return { name: 'Viagem ilegível', lines: [PROBLEMS[entry.problem]] };
  const { name } = entry.info;
  try {
    return { name, lines: describeSavedTrip(entry.info) };
  } catch {
    return { name, lines: [PROBLEMS.damaged] };
  }
}
