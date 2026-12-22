/**
 * How the road slope and its check against the terrain are written in the header, the HUD, the
 * colour legend, the chart selector, the side panel and the video.
 *
 * Tests:
 *   npx vitest run test/ui/slopeLabel.test.ts
 */
import type { SlopeCheck } from '../core/slopeValidation.ts';

type Checked = Pick<SlopeCheck, 'status' | 'trusted' | 'comparison'>;

/** The slope without its unit. A question mark follows a value that is no fact. */
export function formatSlope(pct: number, check: Checked | null): string {
  if (!Number.isFinite(pct)) return '—';
  return `${signed(pct)}${check && !check.trusted ? '?' : ''}`;
}

/** A few words for next to the value; empty without a trip. */
export function slopeTag(check: Checked | null): string {
  switch (check?.status) {
    case 'corrected':
      // A shift that changes along the trip takes most of the long variations from the terrain
      return (
        `${check.comparison?.shiftKind === 'moving' ? 'TERRAIN' : 'CORR.'} ` +
        signed(-(check.comparison?.shiftPct ?? 0))
      );
    case 'confirmed':
      return 'VERIFIED';
    case 'checking':
      return 'CHECKING';
    case 'unverified':
      return 'NOT VERIFIED';
    case 'unreliable':
      return 'UNRELIABLE';
    case 'missing':
      return 'NO DATA';
    case undefined:
      return '';
  }
}

export function slopeTitle(check: Checked | null): string {
  const tag = slopeTag(check);
  return tag ? `SLOPE (${tag})` : 'SLOPE';
}

/** The whole explanation; empty without a trip. */
export function describeSlope(check: SlopeCheck | null): string {
  if (!check) return '';
  const { comparison } = check;
  const climb = `${Math.abs(check.recordedClimbM).toFixed(0)} m`;

  switch (check.status) {
    case 'checking':
      return check.trusted
        ? 'Slope: comparing with the map terrain…'
        : `Unreliable slope (height change of ${climb}, impossible over this distance): comparing with the map terrain…`;
    case 'corrected': {
      if (!comparison) return '';
      const { shiftKind, shiftPct, minShiftPct, maxShiftPct, before, after } = comparison;
      const amount =
        shiftKind === 'constant'
          ? `${signed(-shiftPct)} points`
          : `${signed(-shiftPct)} points in the median, between ${signed(-minShiftPct)} and ` +
            `${signed(-maxShiftPct)} along the trip`;
      return (
        `Slope corrected with the map terrain: ${amount}. ` +
        `Mean error (RMSE) from ${before.rmsePct.toFixed(1)} to ${after.rmsePct.toFixed(1)} points.` +
        (shiftKind === 'moving' ? ' It follows mainly the map terrain, not the sensor.' : '') +
        (comparison.shapeConfirmed
          ? ''
          : ' The terrain confirms the level, but not the variations along the route.')
      );
    }
    case 'confirmed':
      return comparison
        ? 'Slope verified: it agrees with the map terrain. Median difference of ' +
            `${signed(comparison.shiftPct)} points, RMSE of ${comparison.before.rmsePct.toFixed(1)}.`
        : '';
    case 'unverified':
      return 'Slope not verified: not enough map terrain to compare it with.';
    case 'unreliable':
      return comparison
        ? 'Unreliable slope: the map terrain does not explain it, even after the correction ' +
            `(RMSE of ${comparison.after.rmsePct.toFixed(1)} points). The recorded value is shown.`
        : `Unreliable slope: height change of ${climb}, impossible over this distance, and not ` +
            'enough map terrain to correct it.';
    case 'missing':
      return 'No slope: the trip has no values.';
  }
}

function signed(value: number): string {
  const text = value.toFixed(1);
  return text === '-0.0' ? '+0.0' : value >= 0 ? `+${text}` : text;
}
