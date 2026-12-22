/**
 * The lean of the body as it is drawn, by the car on the map and by both labs.
 *
 * The slider multiplies the estimated angles, and large results are limited so that the tires stay
 * inside the body. Up to half of the limit the angles are exact. Beyond that they approach it, so
 * that a car that leans more is still drawn leaning more.
 *
 * Tests:
 *   npx vitest run test/ui/bodyLean.test.ts
 */
import type { SampleFrame } from '../core/interpolator.ts';

const RAD_TO_DEG = 180 / Math.PI;

/**
 * Largest roll without pitch, and pitch without roll. They move the body of a sedan about 0.12 m at
 * a wheel, and every published model has at least 0.13 m of body above its tires.
 */
export const MAX_ROLL_RAD = 0.14;
export const MAX_PITCH_RAD = 0.07;
/** Share of the limit up to which the angles are exact. */
const EXACT_SHARE = 0.5;

export interface ShownLean {
  rollRad: number;
  pitchRad: number;
  /** The exaggerated angles were too large to draw. */
  limited: boolean;
}

export function shownLean(
  frame: Pick<SampleFrame, 'rollRad' | 'pitchRad'>,
  exaggerate: number,
): ShownLean {
  const rollRad = frame.rollRad * exaggerate;
  const pitchRad = frame.pitchRad * exaggerate;
  // Both together lower the same corner
  const wanted = Math.abs(rollRad) / MAX_ROLL_RAD + Math.abs(pitchRad) / MAX_PITCH_RAD;
  if (!(wanted > EXACT_SHARE)) return { rollRad, pitchRad, limited: false };

  const rest = 1 - EXACT_SHARE;
  const scale = (EXACT_SHARE + rest * Math.tanh((wanted - EXACT_SHARE) / rest)) / wanted;
  return { rollRad: rollRad * scale, pitchRad: pitchRad * scale, limited: true };
}

/** The estimated angles, without exaggeration. */
export function formatLean({ rollRad, pitchRad }: Pick<SampleFrame, 'rollRad' | 'pitchRad'>): string {
  const degrees = (rad: number): string =>
    `${rad >= 0 ? '+' : ''}${(rad * RAD_TO_DEG).toFixed(2)}°`;
  return `roll ${degrees(rollRad)} · pitch ${degrees(pitchRad)}`;
}
