/**
 * Issue #18: what the user reads about the ghost (`src/ui/ghostLabels.ts`) and where a click on the
 * chart leads (`src/ui/ghostPanel.ts`).
 *
 * Run:
 *   npx vitest run test/ui/ghostPanel.test.ts
 */
import { describe, expect, it } from 'vitest';
import { alignTrips, createGhostComparison } from '../../src/core/ghostSync.ts';
import type { TelemetryPipelineSummary } from '../../src/core/pipeline.ts';
import {
  describeGhostWarnings,
  describeGrade,
  describeSharedRoad,
  describeSpeedDifference,
  describeTimeDifference,
  describeTotal,
  formatSeconds,
} from '../../src/ui/ghostLabels.ts';
import {
  profileIndexAt,
  profileKeyIndex,
  profileRangeSec,
  profileShareAt,
} from '../../src/ui/ghostPanel.ts';
import { driveTrip, makeRoad } from '../fixtures/ghostTrips.ts';

describe('the comparison in words', () => {
  it('says who is ahead: a positive difference means that the main car took longer', () => {
    expect(describeTimeDifference(2.31)).toBe('Ghost 2.3 s ahead');
    expect(describeTimeDifference(-2.31)).toBe('Ghost 2.3 s behind');
    expect(describeTimeDifference(-0.04)).toBe('Side by side');
    expect(describeTotal(12)).toBe('ghost 12.0 s faster');
    expect(describeTotal(-65.2)).toBe('ghost 1 min 05 s slower');
    expect(describeTotal(0)).toBe('the same time');
  });

  it('says when a total is within the error of the GPS', () => {
    expect(describeTotal(0.8)).toBe('ghost 0.8 s faster (within the GPS error)');
    expect(describeTotal(1.2)).toBe('ghost 1.2 s faster');
  });

  it('warns about time without a measured speed, in the trip that has it', () => {
    const road = makeRoad([[0, 0], [3000, 0]]);
    const blind = driveTrip(road, { tunnels: [{ fromM: 1000, toM: 1500 }] });
    const clear = driveTrip(road);
    const { unverifiedSec } = createGhostComparison(
      clear.track,
      blind.track,
      alignTrips(clear.track, blind.track),
    );
    expect(unverifiedSec.main).toBe(0);
    expect(unverifiedSec.ghost).toBeCloseTo(blind.timeAt(1500) - blind.timeAt(1000), 0);
    expect(describeGhostWarnings(unverifiedSec, null, null)).toEqual([
      expect.stringMatching(/^No measured speed for \d+\.\d s in the ghost trip: a stop/),
    ]);
    expect(describeGhostWarnings({ main: 1.4, ghost: 0 }, null, null)).toEqual([]);
  });

  it('warns when the calibration methods differ', () => {
    expect(describeGhostWarnings(null, 'csv_compensated', 'csv_compensated')).toEqual([]);
    expect(describeGhostWarnings(null, 'csv_compensated', 'stationary_tare')[0]).toContain(
      'different calibration',
    );
  });

  it('agrees with a ghost that really is faster', () => {
    const road = makeRoad([[0, 0], [2000, 0]]);
    const main = driveTrip(road);
    const ghost = driveTrip(road, { pace: 1.1 });
    const comparison = createGhostComparison(
      main.track,
      ghost.track,
      alignTrips(main.track, ghost.track),
    );
    const difference = comparison.at(100);
    expect(describeTimeDifference(difference.timeSec)).toMatch(/^Ghost 9\.\d s ahead$/);
    expect(describeSpeedDifference(difference.speedMs)).toMatch(/km\/h faster/);
    expect(describeTotal(comparison.totalTimeSec)).toMatch(/faster$/);
  });

  it('compares the speeds', () => {
    expect(describeSpeedDifference(-2)).toBe('Ghost 7 km/h faster at this point');
    expect(describeSpeedDifference(2)).toBe('Ghost 7 km/h slower at this point');
    expect(describeSpeedDifference(0.1)).toBe('Same speed at this point');
  });

  it('writes times and distances', () => {
    expect(formatSeconds(59.94)).toBe('59.9 s');
    expect(formatSeconds(59.96)).toBe('1 min 00 s');
    expect(formatSeconds(-125)).toBe('2 min 05 s');
    expect(describeSharedRoad(4570, 1)).toBe('4.6 km shared');
    expect(describeSharedRoad(4570, 2)).toBe('4.6 km shared, in 2 sections');
  });

  it('marks provisional and missing grades', () => {
    const summary = (isSufficientData: boolean, gradeWithheldReasons: string[] = []) =>
      ({
        isSufficientData,
        finalScore: 92,
        grade: 'A',
        scoringVersion: 'v2.3',
        dataQuality: { gradeWithheldReasons },
      }) as unknown as TelemetryPipelineSummary;
    expect(describeGrade(summary(true))).toBe('92/100 (A) · v2.3 · provisional');
    expect(describeGrade(summary(false))).toBe('No score (not enough data)');
    expect(describeGrade(summary(false, ['imu_dead']))).toBe('No score (sensors)');
  });
});

describe('chart positions', () => {
  const profile = {
    distM: Float64Array.of(0, 10, 20, 20, 30, 40),
    mainSec: Float64Array.of(5, 6, 7, 50, 51, 53),
    timeSec: Float64Array.of(0, 1, 2, 0, -3, -4),
    movingTimeSec: Float64Array.of(0, 1, 2, 0, -6, 0),
    starts: [0, 3],
  };

  it('finds the closest point to a click', () => {
    expect(profile.mainSec[profileIndexAt(profile, 0)]).toBe(5);
    expect(profile.mainSec[profileIndexAt(profile, 0.26)]).toBe(6);
    expect(profile.mainSec[profileIndexAt(profile, 0.74)]).toBe(51);
    expect(profile.mainSec[profileIndexAt(profile, 1)]).toBe(53);
    expect(profile.mainSec[profileIndexAt(profile, 7)]).toBe(53);
  });

  it('moves with the keyboard through both stretches, and stays inside', () => {
    const press = (key: string, sec: number) => profileKeyIndex(profile, key, sec);
    const visited = [5];
    for (let i = 0; i < 6; i++) visited.push(profile.mainSec[press('ArrowRight', visited.at(-1)!)!]!);
    expect(visited).toEqual([5, 6, 7, 50, 51, 53, 53]);
    // Back over the place where the stretches meet
    expect(press('ArrowLeft', 50)).toBe(2);
    // Outside the shared road, from the closest point
    expect(press('ArrowRight', 10)).toBe(3);
    expect(press('Home', 30)).toBe(0);
    expect(press('End', 30)).toBe(5);
    expect(press('a', 30)).toBeNull();
  });

  it('is empty without shared road', () => {
    const none = new Float64Array(0);
    const empty = { distM: none, mainSec: none, timeSec: none, movingTimeSec: none, starts: [] };
    expect(profileIndexAt(empty, 0.5)).toBe(-1);
    expect(profileKeyIndex(empty, 'End', 5)).toBeNull();
    expect(profileShareAt(empty, 5)).toBe(0);
  });

  it('puts the current time where a click would lead to it', () => {
    expect(profileShareAt(profile, 5)).toBe(0);
    expect(profileShareAt(profile, 6.5)).toBeCloseTo(0.375);
    expect(profileShareAt(profile, 50.5)).toBeCloseTo(0.625);
    expect(profileShareAt(profile, 60)).toBe(1);
  });

  it('fits both lines, and leaves room on the side without values', () => {
    expect(profileRangeSec(profile)).toEqual({ up: 2, down: 6 });
    const ahead = { ...profile, timeSec: profile.movingTimeSec.map(Math.abs) };
    expect(profileRangeSec({ ...ahead, movingTimeSec: ahead.timeSec })).toEqual({ up: 6, down: 2 });
  });
});
