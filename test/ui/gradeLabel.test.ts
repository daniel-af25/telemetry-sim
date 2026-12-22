/**
 * The scoring version shown next to a grade (`src/ui/gradeLabel.ts`).
 *
 * Run:
 *   npx vitest run test/ui/gradeLabel.test.ts
 */
import { describe, expect, it } from 'vitest';
import { gradeOverlayLine, gradeVersionTag, missingGradeReason } from '../../src/ui/gradeLabel.ts';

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

describe('missingGradeReason', () => {
  const ungraded = (
    sampleCount: number,
    movingDurationSec: number,
    measuredMovingSec = movingDurationSec,
    gradeWithheldReasons: Parameters<
      typeof missingGradeReason
    >[0]['dataQuality']['gradeWithheldReasons'] = [],
  ) =>
    missingGradeReason({
      isSufficientData: false,
      sampleCount,
      movingDurationSec,
      measuredMovingSec,
      dataQuality: { gradeWithheldReasons },
    });

  it('names moving time, not the length, for a long trip that hardly moved', () => {
    expect(ungraded(1500, 119)).toBe('menos de 120 s em movimento');
  });

  it('names the samples for a short trip', () => {
    expect(ungraded(1499, 200)).toBe('menos de 1500 amostras (5 min)');
  });

  it('names both when both are missing', () => {
    expect(ungraded(100, 20)).toBe('menos de 1500 amostras (5 min), menos de 120 s em movimento');
  });

  it('says so when only the measured part of the moving time is too short', () => {
    const reason = 'menos de 120 s em movimento com velocidade medida';
    expect(ungraded(2000, 200, 100)).toBe(reason);
    expect(ungraded(1000, 200, 100)).toBe(`menos de 1500 amostras (5 min), ${reason}`);
  });

  it('names the sensor that withholds the grade', () => {
    expect(ungraded(2000, 300, 300, ['imu_dead', 'gps_time_frozen'])).toBe(
      'acelerómetro a 0 g, hora do GPS parada ou em falta',
    );
  });

  it('is empty when there is a grade', () => {
    expect(
      missingGradeReason({
        isSufficientData: true,
        sampleCount: 2000,
        movingDurationSec: 300,
        measuredMovingSec: 300,
        dataQuality: { gradeWithheldReasons: [] },
      }),
    ).toBe('');
  });
});
