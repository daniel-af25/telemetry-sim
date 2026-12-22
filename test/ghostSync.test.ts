/**
 * Issue #18: the road two trips share and the difference on it (`src/core/ghostSync.ts`), compared
 * with trips whose truth is known.
 *
 * Run:
 *   npx vitest run test/ghostSync.test.ts
 */
import { describe, expect, it } from 'vitest';
import {
  alignTrips,
  createGhostComparison,
  type GhostAlignment,
  type GhostComparison,
} from '../src/core/ghostSync.ts';
import {
  driveTrip,
  makeRoad,
  reverseRoad,
  type Point,
  type Road,
  type Trip,
} from './fixtures/ghostTrips.ts';

/** 4.6 km with bends in both directions. */
const ROAD = makeRoad([[0, 0], [900, 0], [1300, 500], [1300, 1400], [2300, 1700], [3300, 1200]]);
/** A GPS whose position error drifts by 4 m per axis. */
const REAL_GPS = { driftM: 4, jitterM: 0.5, speedNoiseMs: 0.15 };

interface Result {
  alignment: GhostAlignment;
  comparison: GhostComparison;
}

function compare(main: Trip, ghost: Trip): Result {
  const alignment = alignTrips(main.track, ghost.track);
  return { alignment, comparison: createGhostComparison(main.track, ghost.track, alignment) };
}

/** The shared stretches as places on the road of the main trip. */
function places({ alignment }: Result, main: Trip): [from: number, to: number][] {
  return alignment.stretches.map((s) => [main.placeAt(s.mainStartSec), main.placeAt(s.mainEndSec)]);
}

function expectPlaces(actual: [number, number][], expected: [number, number][], toleranceM = 40) {
  expect(actual).toHaveLength(expected.length);
  expected.forEach(([from, to], i) => {
    expect(Math.abs(actual[i]![0] - from), `start of stretch ${i}`).toBeLessThan(toleranceM);
    expect(Math.abs(actual[i]![1] - to), `end of stretch ${i}`).toBeLessThan(toleranceM);
  });
}

/** The place of `road` that is closest to a point, among `fromM` to `toM`. */
function closestPlace(road: Road, [x, y]: Point, fromM = 0, toM = road.lengthM): number {
  const distance = (u: number): number => Math.hypot(road.at(u)[0] - x, road.at(u)[1] - y);
  let best = fromM;
  for (let u = fromM; u <= toM; u += 5) if (distance(u) < distance(best)) best = u;
  for (let step = 2.5; step > 0.001; step /= 2) {
    for (const u of [best - step, best + step]) if (distance(u) < distance(best)) best = u;
  }
  return best;
}

/**
 * Errors of the time difference against the truth, every 0.5 s. `toGhost` turns a place on the
 * road of the main trip into the same place on the road of the ghost.
 */
function measure(
  { alignment, comparison }: Result,
  main: Trip,
  ghost: Trip,
  toGhost: (u: number) => number = (u) => u,
  skip: (u: number) => boolean = () => false,
): { rms: number; max: number } {
  const errors: number[] = [];
  for (const s of alignment.stretches) {
    const start = toGhost(main.placeAt(s.mainStartSec));
    for (let sec = s.mainStartSec; sec <= s.mainEndSec; sec += 0.5) {
      const place = main.placeAt(sec);
      if (skip(place)) continue;
      const expected =
        sec - s.mainStartSec - (ghost.timeAt(toGhost(place)) - ghost.timeAt(start));
      errors.push(Math.abs(comparison.at(sec).timeSec - expected));
    }
  }
  expect(errors.length).toBeGreaterThan(20);
  return {
    rms: Math.sqrt(errors.reduce((sum, e) => sum + e * e, 0) / errors.length),
    max: Math.max(...errors),
  };
}

describe('time difference against the truth', () => {
  it('is zero along the whole route for a trip compared with itself', () => {
    const trip = driveTrip(ROAD, { ...REAL_GPS, parkedSec: 12, stops: [{ atM: 1700, sec: 25 }] });
    const result = compare(trip, trip);

    expectPlaces(places(result, trip), [[0, ROAD.lengthM]], 25);
    for (let sec = 0; sec <= trip.track.t.at(-1)!; sec += 0.37) {
      const difference = result.comparison.at(sec);
      expect(difference.stretch).toBe(0);
      expect(Math.abs(difference.timeSec)).toBeLessThan(1e-6);
      expect(Math.abs(difference.movingTimeSec)).toBeLessThan(1e-6);
      expect(Math.abs(difference.speedMs)).toBeLessThan(1e-6);
      expect(difference.ghostSec).toBeCloseTo(sec, 6);
    }
  });

  it('grows linearly for a trip that is 10% faster, within 0.1 s', () => {
    const main = driveTrip(ROAD, { startSec: 40 });
    const ghost = driveTrip(ROAD, { pace: 1.1 });
    const result = compare(main, ghost);

    expectPlaces(places(result, main), [[0, ROAD.lengthM]], 25);
    const [stretch] = result.alignment.stretches;
    for (let sec = stretch!.mainStartSec; sec <= stretch!.mainEndSec; sec += 0.5) {
      const difference = result.comparison.at(sec);
      // Positive: the ghost is ahead
      const linear = (sec - stretch!.mainStartSec) * (1 - 1 / 1.1);
      expect(Math.abs(difference.timeSec - linear)).toBeLessThan(0.1);
      const speed = main.track.speedMs[Math.round((sec - 40) / 0.2)]!;
      expect(Math.abs(difference.speedMs + 0.1 * speed)).toBeLessThan(0.1);
    }
  });

  it('is measured at the same place, with other speeds, a slower trip and other starts and ends', () => {
    const main = driveTrip(ROAD, { fromM: 500, speedAt: (u) => 16 - 6 * Math.cos(u / 90) });
    const ghost = driveTrip(ROAD, { toM: 3900, pace: 0.8 });
    const result = compare(main, ghost);

    expectPlaces(places(result, main), [[500, 3900]], 25);
    expect(measure(result, main, ghost).max).toBeLessThan(0.1);
    expect(result.comparison.totalTimeSec).toBeLessThan(-10);
  });

  it('keeps a stop in the time difference, and takes it out of the one without stops', () => {
    const main = driveTrip(ROAD);
    const ghost = driveTrip(ROAD, { stops: [{ atM: 2000, sec: 30 }] });
    const result = compare(main, ghost);

    expect(measure(result, main, ghost).max).toBeLessThan(0.1);
    expect(result.comparison.totalTimeSec).toBeCloseTo(-30, 0);
    expect(Math.abs(result.comparison.totalMovingTimeSec)).toBeLessThan(0.3);
  });

  it('lets the difference grow while the main car stands, but not the one without stops', () => {
    const main = driveTrip(ROAD, { stops: [{ atM: 2000, sec: 30 }] });
    const ghost = driveTrip(ROAD);
    const { comparison } = compare(main, ghost);
    const arrival = main.timeAt(2000);
    const early = { ...comparison.at(arrival + 5) };
    const late = { ...comparison.at(arrival + 25) };

    expect(early.timeSec).toBeCloseTo(5, 0);
    expect(late.timeSec - early.timeSec).toBeCloseTo(20, 3);
    expect(late.movingTimeSec - early.movingTimeSec).toBeCloseTo(0, 6);
    expect(late.speedMs).toBeLessThan(-5);
  });

  it('compares the waits when both cars stop at the same light, one of them further back', () => {
    const main = driveTrip(ROAD, { stops: [{ atM: 2000, sec: 30 }] });
    for (const atM of [1988, 2012]) {
      const ghost = driveTrip(ROAD, { stops: [{ atM, sec: 20 }] });
      const { comparison } = compare(main, ghost);
      const arrival = main.timeAt(2000);

      // The ghost got there about a second earlier or later, and waits as well
      for (const waited of [-3, 0, 1, 10, 19]) {
        expect(Math.abs(comparison.at(arrival + waited).timeSec)).toBeLessThan(1.5);
      }
      expect(Math.abs(comparison.at(arrival + 29.5).timeSec - 9.5)).toBeLessThan(1.5);
      expect(comparison.totalTimeSec).toBeCloseTo(10, 0);
      expect(comparison.totalMovingTimeSec).toBeCloseTo(0, 0);
    }
  });

  it.each([-6, 0, 6])(
    'does not count a wait where the shared road starts or ends, %i m from where the ghost stood',
    (shift) => {
      // The main trip is recorded from one light to another. The ghost waits at both, and drives on.
      const main = driveTrip(ROAD, {
        fromM: 1000,
        parkedSec: 15,
        stops: [{ atM: 2990, sec: 5 }],
        toM: 2991,
      });
      const ghost = driveTrip(ROAD, {
        stops: [{ atM: 1000 + shift, sec: 40 }, { atM: 2990 + shift, sec: 50 }],
      });
      const { comparison } = compare(main, ghost);

      for (const place of [1100, 2000, 2900]) {
        expect(Math.abs(comparison.at(main.timeAt(place)).timeSec), `at ${place}`).toBeLessThan(1);
      }
      expect(Math.abs(comparison.at(main.track.t.at(-1)!).timeSec)).toBeLessThan(1);
      expect(Math.abs(comparison.totalTimeSec)).toBeLessThan(1);
    },
  );

  it('changes sign when the two trips are swapped', () => {
    const a = driveTrip(ROAD, { ...REAL_GPS, stops: [{ atM: 800, sec: 12 }] });
    const b = driveTrip(ROAD, { ...REAL_GPS, pace: 1.1, seed: 2 });
    const ab = compare(a, b);
    const ba = compare(b, a);

    expect(ab.comparison.totalTimeSec).toBeGreaterThan(30);
    expect(Math.abs(ab.comparison.totalTimeSec + ba.comparison.totalTimeSec)).toBeLessThan(0.5);
    for (const place of [700, 1000, 2000, 3000, 4000]) {
      const there = { ...ab.comparison.at(a.timeAt(place)) };
      const back = ba.comparison.at(b.timeAt(place));
      expect(Math.abs(there.timeSec + back.timeSec)).toBeLessThan(0.5);
      expect(Math.abs(there.speedMs + back.speedMs)).toBeLessThan(1);
    }
  });

  it('stays close to the truth with a real GPS error, which it cannot remove', () => {
    // 4 m per axis in both trips are 5.7 m along the road: 0.4 s at 14 m/s
    const rms: number[] = [];
    for (let seed = 1; seed <= 20; seed++) {
      const main = driveTrip(ROAD, { ...REAL_GPS, seed });
      const ghost = driveTrip(ROAD, { ...REAL_GPS, pace: 1.1, seed: seed + 100 });
      const result = compare(main, ghost);
      expectPlaces(places(result, main), [[0, ROAD.lengthM]]);
      rms.push(measure(result, main, ghost).rms);
    }
    rms.sort((a, b) => a - b);
    expect(rms[10]).toBeLessThan(0.5);
    expect(rms[19]).toBeLessThan(1.3);
  });

  it('matches the other lane of the same road', () => {
    const main = driveTrip(ROAD);
    const ghost = driveTrip(ROAD, { pace: 1.1, offset: [3, 4] });
    const result = compare(main, ghost);

    expectPlaces(places(result, main), [[0, ROAD.lengthM]]);
    // The offset also points along some parts of the road, by up to 5 m
    expect(measure(result, main, ghost).max).toBeLessThan(0.8);
  });
});

describe('shared stretches', () => {
  const straight = makeRoad([[0, 0], [4000, 0]]);

  it('has none in the other direction', () => {
    expect(places(compare(driveTrip(ROAD), driveTrip(reverseRoad(ROAD))), driveTrip(ROAD))).toEqual([]);
  });

  it('has none for a crossing, at a right angle or a flat one, or for roads apart', () => {
    const main = driveTrip(straight);
    for (const road of [
      makeRoad([[2000, -1500], [2000, 1500]]),
      makeRoad([[600, -600], [3400, 600]]),
      makeRoad([[0, 60], [4000, 60]]),
      makeRoad([[90000, 90000], [94000, 90000]]),
    ]) {
      const { alignment, comparison } = compare(main, driveTrip(road));
      expect(alignment.stretches).toEqual([]);
      expect(comparison.at(50).stretch).toBe(-1);
      expect(comparison.sharedDistM).toBe(0);
      expect(comparison.profile.distM).toHaveLength(0);
    }
  });

  it('stops at a detour and starts again from zero after it', () => {
    const detour = makeRoad([[0, 0], [1500, 0], [1500, 500], [2500, 500], [2500, 0], [4000, 0]]);
    const main = driveTrip(straight);
    const ghost = driveTrip(detour, { pace: 1.1 });
    const result = compare(main, ghost);

    expectPlaces(places(result, main), [[0, 1500], [2500, 4000]], 60);
    const [first, second] = result.alignment.stretches;
    const between = (first!.mainEndSec + second!.mainStartSec) / 2;
    expect(result.comparison.at(between).stretch).toBe(-1);
    expect(Math.abs(result.comparison.at(second!.mainStartSec).timeSec)).toBeLessThan(1e-6);
    const toGhost = (u: number) => closestPlace(detour, straight.at(u));
    // Where the roads part, the same place is a matter of definition
    const parting = (u: number) => Math.abs(u - 1500) < 80 || Math.abs(u - 2500) < 80;
    expect(measure(result, main, ghost, toGhost, parting).max).toBeLessThan(1);
    // The same with the detour in the main trip
    expect(compare(ghost, main).alignment.stretches).toHaveLength(2);
  });

  it('follows a route that crosses itself', () => {
    const eight = makeRoad([[0, 0], [1500, 0], [1500, 800], [700, 800], [700, -800], [2500, -800]]);
    const main = driveTrip(eight, REAL_GPS);
    const ghost = driveTrip(eight, { ...REAL_GPS, pace: 1.1, seed: 9 });
    const result = compare(main, ghost);

    expectPlaces(places(result, main), [[0, eight.lengthM]]);
    expect(measure(result, main, ghost).max).toBeLessThan(2);
  });

  it('keeps the way there and the way back on the same road apart', () => {
    const outAndBack = makeRoad([[0, 0], [2000, 0], [2000, 60], [1990, 4], [0, 4]], 8);
    const back = makeRoad([[1900, 4], [0, 4]]);
    const main = driveTrip(outAndBack);

    const both = compare(main, driveTrip(outAndBack, { pace: 1.1 }));
    expectPlaces(places(both, main), [[0, outAndBack.lengthM]]);
    const [stretch, ...others] = places(compare(main, driveTrip(back)), main);
    expect(others).toEqual([]);
    expect(stretch![0]).toBeGreaterThan(2000);
  });

  describe('laps', () => {
    const corners: Point[] = [[0, 0], [800, 0], [800, 400], [0, 400]];
    const laps = (count: number): Road =>
      makeRoad([...Array.from({ length: count }, () => corners).flat(), [0, 0]]);
    const LAP_M = laps(1).lengthM;

    it('compares lap by lap when both trips repeat the circuit', () => {
      const road = laps(3);
      const main = driveTrip(road, REAL_GPS);
      const ghost = driveTrip(road, { ...REAL_GPS, pace: 1.1, seed: 3 });
      const result = compare(main, ghost);

      expectPlaces(places(result, main), [[0, road.lengthM]]);
      // A slip of a lap would be 160 s
      expect(measure(result, main, ghost).max).toBeLessThan(3);
    });

    it('compares one lap when only one trip repeats it', () => {
      const once = driveTrip(laps(1));
      const thrice = driveTrip(laps(3), { pace: 1.1 });

      const [ofGhost, ...none] = places(compare(once, thrice), once);
      expect(none).toEqual([]);
      expect(ofGhost![1] - ofGhost![0]).toBeGreaterThan(LAP_M - 80);

      const [ofMain, ...others] = places(compare(thrice, once), thrice);
      expect(others).toEqual([]);
      expect(ofMain![1] - ofMain![0]).toBeGreaterThan(LAP_M - 80);
      expect(ofMain![1] - ofMain![0]).toBeLessThan(LAP_M + 80);
    });
  });

  it.each([
    ['the main trip', true, false],
    ['the ghost', false, true],
    ['both trips', true, true],
  ])('goes through a tunnel in %s', (_name, inMain, inGhost) => {
    const tunnels = [{ fromM: 1200, toM: 2400 }];
    const main = driveTrip(ROAD, { ...REAL_GPS, ...(inMain ? { tunnels } : {}) });
    const ghost = driveTrip(ROAD, { ...REAL_GPS, pace: 1.1, seed: 4, ...(inGhost ? { tunnels } : {}) });
    const result = compare(main, ghost);

    expectPlaces(places(result, main), [[0, ROAD.lengthM]]);
    expect(measure(result, main, ghost).max).toBeLessThan(2.5);
  });

  it('bridges a tunnel whose reconstructed path leaves the corridor', () => {
    // The gyro misses the bend, so the path is far off in the middle
    const bend = makeRoad([[0, 0], [1000, 0], [1600, 260], [2200, 0], [3500, 0]]);
    const chord = makeRoad([[0, 0], [3500, 0]]);
    const main = driveTrip(bend);
    const ghost = driveTrip(chord, { pace: 1.1, tunnels: [{ fromM: 950, toM: 2250 }] });
    const result = compare(main, ghost);

    expect(result.alignment.stretches).toHaveLength(1);
    // Without a tunnel it is another road
    expect(compare(main, driveTrip(chord)).alignment.stretches).toHaveLength(2);
  });

  it.each([
    ['the main trip', true],
    ['the ghost', false],
  ])('goes on after a short recording gap in %s', (_name, inMain) => {
    const gaps = [{ fromM: 1500, toM: 2000 }];
    const main = driveTrip(ROAD, inMain ? { gaps } : {});
    const ghost = driveTrip(ROAD, { pace: 1.1, ...(inMain ? {} : { gaps }) });
    const result = compare(main, ghost);

    expectPlaces(places(result, main), [[0, ROAD.lengthM]], 25);
    // Inside the gap nobody knows where the car was
    const inGap = (u: number) => u > 1480 && u < 2020;
    expect(measure(result, main, ghost, undefined, inGap).max).toBeLessThan(0.1);
  });

  it('starts again after a recording gap of more than a minute', () => {
    const main = driveTrip(ROAD, { gaps: [{ fromM: 1000, toM: 2500 }] });
    const ghost = driveTrip(ROAD, { pace: 1.1 });
    const result = compare(main, ghost);

    expectPlaces(places(result, main), [[0, 1000], [2500, ROAD.lengthM]], 20);
    expect(measure(result, main, ghost).max).toBeLessThan(0.1);
  });

  it('has none for a trip without a single GPS position', () => {
    const blind = driveTrip(ROAD, { tunnels: [{ fromM: -1, toM: 1e6 }] });
    expect(compare(driveTrip(ROAD), blind).alignment.stretches).toEqual([]);
    expect(compare(blind, driveTrip(ROAD)).alignment.stretches).toEqual([]);
    expect(compare(blind, blind).alignment.stretches).toEqual([]);
  });
});

describe('comparison over time', () => {
  it('waits while the main car is parked at the start, and stays as it ended', () => {
    const main = driveTrip(ROAD, { parkedSec: 60 });
    const ghost = driveTrip(ROAD, { parkedSec: 20, pace: 1.1, toM: 4000 });
    const { alignment, comparison } = compare(main, ghost);

    const parked = { ...comparison.at(30) };
    expect(parked.stretch).toBe(0);
    expect(parked.timeSec).toBe(0);
    expect(parked.ghostSec).toBeLessThanOrEqual(20);
    expect(comparison.at(alignment.stretches[0]!.mainStartSec).ghostSec).toBeCloseTo(20, 0);
    // The ghost trip ends first: the main car is then on a road that only it drove
    expect(comparison.at(main.timeAt(3950)).stretch).toBe(0);
    expect(comparison.at(main.timeAt(4100)).stretch).toBe(-1);
  });

  it('gives the same answer in any order of seeking', () => {
    const main = driveTrip(ROAD, { ...REAL_GPS, stops: [{ atM: 900, sec: 8 }] });
    const { comparison } = compare(main, driveTrip(ROAD, { ...REAL_GPS, pace: 0.9, seed: 8 }));
    const times = [10, 200, 60, 71, 70.9, 300, 0];
    const forward = new Map([...times].sort((a, b) => a - b).map((t) => [t, { ...comparison.at(t) }]));
    const shared = comparison.at(0);
    for (const t of times) expect(comparison.at(t, shared)).toEqual(forward.get(t));
  });

  it('moves the ghost at a steady rate, without jumps', () => {
    const main = driveTrip(ROAD, REAL_GPS);
    const { comparison } = compare(main, driveTrip(ROAD, { ...REAL_GPS, pace: 1.1, seed: 7 }));
    for (let sec = 1; sec < 300; sec += 1 / 60) {
      const step = comparison.at(sec + 1 / 60).ghostSec - comparison.at(sec).ghostSec;
      expect(step).toBeCloseTo(1 / 60, 9);
    }
  });

  it('describes the whole shared road for a chart', () => {
    const main = driveTrip(ROAD, { gaps: [{ fromM: 1000, toM: 2500 }] });
    const { comparison } = compare(main, driveTrip(ROAD, { pace: 1.1 }));
    const { distM, mainSec, timeSec, starts } = comparison.profile;

    expect(starts).toHaveLength(2);
    expect(distM[0]).toBe(0);
    expect(distM.at(-1)).toBeCloseTo(comparison.sharedDistM, 6);
    for (let i = 1; i < distM.length; i++) {
      expect(distM[i]!).toBeGreaterThanOrEqual(distM[i - 1]!);
      expect(mainSec[i]!).toBeGreaterThan(mainSec[i - 1]!);
    }
    mainSec.forEach((sec, i) => expect(comparison.at(sec).timeSec).toBeCloseTo(timeSec[i]!, 6));
    const ends = [timeSec[starts[1]! - 1]!, timeSec.at(-1)!];
    expect(comparison.totalTimeSec).toBeCloseTo(ends[0]! + ends[1]!, 9);
  });
});

it('aligns two trips of 90,000 rows in reasonable time, also with many laps', () => {
  const circuit: Point[] = [[0, 0], [2400, 0], [2400, 1400], [0, 1400]];
  const road = makeRoad([...Array.from({ length: 34 }, () => circuit).flat(), [0, 0]]);
  const options = { speedAt: () => 14, toM: 14 * 0.2 * 90_000 };
  const main = driveTrip(road, options);
  const ghost = driveTrip(road, { ...options, pace: 0.99, seed: 2 });
  expect(main.track.length).toBeGreaterThan(89_000);

  const before = performance.now();
  const { stretches } = alignTrips(main.track, ghost.track);
  const elapsed = performance.now() - before;
  expect(stretches).toHaveLength(1);
  expect(elapsed).toBeLessThan(5000);
}, 60_000);
