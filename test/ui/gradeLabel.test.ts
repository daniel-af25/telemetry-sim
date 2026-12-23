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
    expect(gradeVersionTag(graded)).toBe('v2.3 · provisional');
    expect(gradeOverlayLine(graded)).toBe('SCORE 87/100 (A) · v2.3 · provisional');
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
    expect(ungraded(1500, 119)).toBe('less than 120 s of movement');
  });

  it('names the samples for a short trip', () => {
    expect(ungraded(1499, 200)).toBe('fewer than 1500 samples (5 min)');
  });

  it('names both when both are missing', () => {
    expect(ungraded(100, 20)).toBe('fewer than 1500 samples (5 min), less than 120 s of movement');
  });

  it('says so when only the measured part of the moving time is too short', () => {
    const reason = 'less than 120 s of movement with measured speed';
    expect(ungraded(2000, 200, 100)).toBe(reason);
    expect(ungraded(1000, 200, 100)).toBe(`fewer than 1500 samples (5 min), ${reason}`);
  });

  it('names the sensor that withholds the grade', () => {
    expect(ungraded(2000, 300, 300, ['imu_dead', 'gps_time_frozen'])).toBe(
      'accelerometer at 0 g, GPS time stopped or missing',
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
    expect(gradeText(top, ready(96, 100))).toBe('100 (96 to 100) · A+');
    expect(gradeText(top)).toBe('100/100 (A+)');
    expect(gradeText(top, { status: 'calculating' })).toBe('100/100 (A+)');
    expect(gradeText(withheld, ready(96, 100))).toBe('No score');
  });

  it('explains itself on demand, also that the grade stays provisional', () => {
    const text = describeMargin(ready(96, 100)).join(' ');
    expect(text).toContain('score between 96 and 100');
    expect(text).toContain('A+ >99%, A <1%, B 0%');
    expect(text).toContain('tilt of the board and the road');
    expect(text).toContain('still provisional');
    expect(text).not.toContain('±');
    expect(describeMargin({ status: 'none' })).toEqual([]);
    expect(describeMargin({ status: 'failed' })[0]).toContain('could not be');
  });

  it('says why there are no probabilities', () => {
    const margin = ready(53, 100);
    if (margin.status === 'ready') margin.result.gradeProbabilities = [];
    const text = describeMargin(margin).join(' ');
    expect(text).toContain('are not reliable');
    expect(text).not.toContain('A+');
  });

  it('says that nothing changes a grade without a width', () => {
    expect(describeMargin(ready(37, 37, null))[0]).toContain('do not change this score');
  });
});
