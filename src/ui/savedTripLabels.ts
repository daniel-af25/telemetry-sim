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
/** A car name that versions before the interface was in English stored in the preview. */
const STORED_CAR_NAMES: Record<string, string> = { 'Carro do CSV': 'Car of the CSV' };

export const PRIVACY_NOTE =
  'Trips stay only on this computer and include the route and the driver name. Clearing the ' +
  'browser data deletes them, and so does closing a private window.';

const PROBLEMS: Record<NonNullable<SavedTripEntry['problem']>, string> = {
  damaged: 'Damaged: it cannot be opened. Delete it or save it again from the CSV.',
  newer: 'Saved by a newer version of the app. Reload the page to open it.',
};

function decimal(value: number, digits: number): string {
  return value.toFixed(digits);
}

/** `timeZone` is that of the computer, unless a test sets it. */
export function describeDate(ms: number | null, timeZone?: string): string {
  if (ms === null || Number.isNaN(new Date(ms).getTime())) return 'Unknown date';
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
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
        `Score when saved: ${grade.score}/100 (${grade.letter})`,
        gradeVersionTag({
          isSufficientData: true,
          finalScore: grade.score,
          grade: grade.letter as Parameters<typeof gradeVersionTag>[0]['grade'],
          scoringVersion: grade.scoringVersion,
        }),
      ]
    : ['No score when saved'];
  if (tripMode === 'competition') parts.push('Competition');
  if (Math.abs(surfaceGrip - USUAL_GRIP) > 1e-4) parts.push(`grip ${decimal(surfaceGrip, 2)}`);
  if (calibrationMode === 'recalibrate_raw') parts.push('raw recalibration');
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
    (STORED_CAR_NAMES[preview.carName] ?? preview.carName) +
      (payloadKg === null ? '' : ` · payload ${Math.round(payloadKg)} kg`),
    describeSavedGrade(preview),
  ];
}

/** Never throws, so that one bad entry cannot hide the others. */
export function describeEntry(entry: SavedTripEntry): { name: string; lines: string[] } {
  if (!entry.info) return { name: 'Unreadable trip', lines: [PROBLEMS[entry.problem]] };
  const { name } = entry.info;
  try {
    return { name, lines: describeSavedTrip(entry.info) };
  } catch {
    return { name, lines: [PROBLEMS.damaged] };
  }
}
