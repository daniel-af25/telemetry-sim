/**
 * The scoring version shown next to a grade (`src/ui/gradeLabel.ts`).
 *
 * Run:
 *   npx vitest run test/ui/gradeLabel.test.ts
 */
import { describe, expect, it } from 'vitest';
import { gradeOverlayLine, gradeVersionTag } from '../../src/ui/gradeLabel.ts';

const graded = {
  isSufficientData: true,
  finalScore: 87,
  grade: 'A',
  scoringVersion: 'v2.3',
} as const;
const withheld = { ...graded, isSufficientData: false, finalScore: 0, grade: 'N/A' } as const;

describe('grade labels', () => {
  it('marks a grade with its scoring version, as provisional', () => {
    expect(gradeVersionTag(graded)).toBe('v2.3 · provisória');
    expect(gradeOverlayLine(graded)).toBe('NOTA 87/100 (A) · v2.3 · provisória');
  });

  it('shows no version without a grade', () => {
    expect(gradeVersionTag(withheld)).toBe('');
    expect(gradeOverlayLine(withheld)).toBe('');
  });
});
