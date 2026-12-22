/**
 * The scoring version shown next to a grade (`src/ui/gradeLabel.ts`).
 *
 * Run:
 *   npx vitest run test/ui/gradeLabel.test.ts
 */
import { describe, expect, it } from 'vitest';
import type { ScoreUncertaintyState } from '../../src/state/appStore.ts';
import {
  describeMargin,
  gradeOverlayLine,
  gradeText,
  gradeVersionTag,
  missingGradeReason,
} from '../../src/ui/gradeLabel.ts';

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

describe('the margin of error', () => {
  const ready = (
    low: number,
    high: number,
    mainSource: 'tilt' | null = 'tilt',
  ): ScoreUncertaintyState => ({
    status: 'ready',
    result: {
      score: high,
      interval: { low, high },
      pillars: [],
      gradeProbabilities: [
        { grade: 'A+', probability: 0.998 },
        { grade: 'A', probability: 0.002 },
        { grade: 'B', probability: 0 },
      ],
      mainSource,
      repetitions: 400,
    },
  });
  const top = { ...graded, finalScore: 100, grade: 'A+' } as const;

  it('stands next to the grade as an interval, never as plus or minus', () => {
    expect(gradeText(top, ready(96, 100))).toBe('100 (96 a 100) · A+');
    expect(gradeText(top)).toBe('100/100 (A+)');
    expect(gradeText(top, { status: 'calculating' })).toBe('100/100 (A+)');
    expect(gradeText(withheld, ready(96, 100))).toBe('Sem nota');
  });

  it('explains itself on demand, also that the grade stays provisional', () => {
    const text = describeMargin(ready(96, 100)).join(' ');
    expect(text).toContain('nota entre 96 e 100');
    expect(text).toContain('A+ >99%, A <1%, B 0%');
    expect(text).toContain('inclinação da placa e da estrada');
    expect(text).toContain('continua provisória');
    expect(text).not.toContain('±');
    expect(describeMargin({ status: 'none' })).toEqual([]);
    expect(describeMargin({ status: 'failed' })[0]).toContain('Não foi possível');
  });

  it('says why there are no probabilities', () => {
    const margin = ready(53, 100);
    if (margin.status === 'ready') margin.result.gradeProbabilities = [];
    const text = describeMargin(margin).join(' ');
    expect(text).toContain('não são fiáveis');
    expect(text).not.toContain('A+');
  });

  it('says that nothing changes a grade without a width', () => {
    expect(describeMargin(ready(37, 37, null))[0]).toContain('não mudam esta nota');
  });
});
