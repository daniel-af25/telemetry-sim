/**
 * Issue #76: which trips may be compared, and the results on each part of the road they share
 * (`src/core/sessionComparison.ts`), against trips whose truth is known.
 *
 * Run:
 *   npx vitest run test/sessionComparison.test.ts
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  compareTrips,
  splitRoad,
  type ComparableTrip,
  type RoadPart,
} from '../src/core/sessionComparison.ts';
import { processCsvToTrack } from '../src/workers/telemetry.worker.ts';
import { compareRoad, fasterBetween, graded, SETTINGS, withStops } from './fixtures/comparedTrips.ts';
import { cruise, driveTrip, makeRoad, reverseRoad, type Road } from './fixtures/ghostTrips.ts';

/** Corners of 51 and 39 degrees to the left, and of 73 and 44 to the right, in 4.6 km. */
const ROAD = makeRoad([[0, 0], [900, 0], [1300, 500], [1300, 1400], [2300, 1700], [3300, 1200]]);
/** Street corners, some of them close together. */
const TOWN = makeRoad(
  [[0, 0], [300, 0], [300, 200], [500, 200], [500, 600], [900, 600], [900, 500], [1300, 500], [1300, 1200]],
  12,
);
const inTown = (u: number): number => 0.6 * cruise(u);
/** A GPS whose position error drifts by 4 m per axis. */
const REAL_GPS = { driftM: 4, jitterM: 0.5, speedNoiseMs: 0.15 };

const kinds = (parts: readonly RoadPart[]): string => parts.map(({ kind }) => kind[0]).join('');
const clearParts = (parts: readonly RoadPart[]): string[] =>
  parts.filter(({ isClear }) => isClear).map(({ kind, number }) => `${kind} ${number}`);

/** Where each part starts on the road, from the first part on. */
function startsOf(parts: readonly RoadPart[]): number[] {
  let at = 0;
  return parts.map(({ lengthM }) => {
    at += lengthM;
    return at - lengthM;
  });
}

describe('corners and straights', () => {
  const split = (road: Road) => {
    const steps = Math.round(road.lengthM / 5);
    const points = Array.from({ length: steps + 1 }, (_, i) => road.at((i / steps) * road.lengthM));
    return splitRoad({ x: points.map(([x]) => x), y: points.map(([, y]) => y) });
  };

  it('finds each corner with its side and angle, and nothing else', () => {
    const sections = split(ROAD);
    expect(sections.map(({ kind }) => kind)).toEqual([
      'straight', 'left', 'straight', 'left', 'straight', 'right', 'straight', 'right', 'straight',
    ]);
    const angles = sections.filter(({ kind }) => kind !== 'straight').map(({ turnRad }) => turnRad);
    [51, 39, -73, -44].forEach((degrees, i) => {
      expect(Math.abs((angles[i]! * 180) / Math.PI - degrees)).toBeLessThan(6);
    });
    // They follow each other without a hole
    sections.slice(1).forEach(({ from }, i) => expect(from).toBe(sections[i]!.to));
  });

  it('finds none on a straight road, in a slight bend or in a very wide one', () => {
    expect(split(makeRoad([[0, 0], [3000, 0]])).map(({ kind }) => kind)).toEqual(['straight']);
    expect(split(makeRoad([[0, 0], [1000, 0], [2000, 300]]))).toHaveLength(1);
    const wide = Array.from({ length: 200 }, (_, i): number => (i * 5) / 600);
    expect(
      splitRoad({ x: wide.map((a) => 600 * Math.sin(a)), y: wide.map((a) => 600 - 600 * Math.cos(a)) }),
    ).toHaveLength(1);
  });

  it('gives a very short straight to the corners next to it', () => {
    const chicane = makeRoad([[0, 0], [500, 0], [500, 90], [1000, 90]], 12);
    expect(split(chicane).map(({ kind }) => kind)).toEqual(['straight', 'left', 'right', 'straight']);
  });

  it.each([
    ['open road', ROAD, cruise],
    ['town', TOWN, inTown],
    ['a straight road', makeRoad([[0, 0], [4000, 0]]), cruise],
  ])('stay the same with GPS noise on %s', (_name, road, speedAt) => {
    const clean = compareRoad(driveTrip(road, { speedAt }), driveTrip(road, { speedAt }));
    const starts = startsOf(clean.parts);
    for (let seed = 1; seed <= 20; seed++) {
      const noisy = compareRoad(
        driveTrip(road, { ...REAL_GPS, speedAt, seed }),
        driveTrip(road, { ...REAL_GPS, speedAt, seed: seed + 100 }),
      );
      expect(kinds(noisy.parts), `seed ${seed}`).toBe(kinds(clean.parts));
      startsOf(noisy.parts).forEach((start, i) =>
        expect(Math.abs(start - starts[i]!), `part ${i}, seed ${seed}`).toBeLessThan(45),
      );
    }
  });

  it('do not depend on how fast the trips were driven', () => {
    const slow = compareRoad(driveTrip(ROAD, { pace: 0.6 }), driveTrip(ROAD, { pace: 0.7 }));
    const fast = compareRoad(driveTrip(ROAD, { pace: 1.5 }), driveTrip(ROAD, { pace: 1.7 }));
    expect(kinds(slow.parts)).toBe(kinds(fast.parts));
    startsOf(slow.parts).forEach((start, i) =>
      expect(Math.abs(start - startsOf(fast.parts)[i]!)).toBeLessThan(10),
    );
  });

  it('are numbered in driving order, corners and straights apart', () => {
    const { parts } = compareRoad(driveTrip(ROAD), driveTrip(ROAD));
    expect(parts.map(({ kind, number }) => `${kind} ${number}`)).toEqual([
      'straight 1', 'left 1', 'straight 2', 'left 2', 'straight 3',
      'right 3', 'straight 4', 'right 4', 'straight 5',
    ]);
  });
});

describe('results on each part', () => {
  it('shows no difference for a trip compared with itself', () => {
    const trip = driveTrip(ROAD, { ...REAL_GPS, parkedSec: 12, stops: [{ atM: 1700, sec: 25 }] });
    const { parts, totals } = compareRoad(trip, trip, trip);
    expect(parts).toHaveLength(9);
    for (const results of [...parts.map((part) => part.results), totals]) {
      const [first, ...others] = results;
      for (const other of others) {
        expect(Math.abs(other.movingSec - first!.movingSec)).toBeLessThan(1e-6);
        expect(Math.abs(other.stoppedSec - first!.stoppedSec)).toBeLessThan(1e-6);
      }
      const expected = results[0]!.stop === null ? 'similar' : 'unjudged';
      expect(results.map(({ verdict }) => verdict)).toEqual([expected, expected, expected]);
    }
    expect(clearParts(parts)).toEqual([]);
    for (const { results } of parts) {
      expect(results[1]!.fromSec).toBeCloseTo(results[0]!.fromSec, 6);
      expect(results[1]!.lowestSpeedMs).toBeCloseTo(results[0]!.lowestSpeedMs, 6);
    }
  });

  it.each([
    ['without GPS errors', {}, {}],
    ['with a real GPS', { ...REAL_GPS, seed: 3 }, { ...REAL_GPS, seed: 4 }],
  ])('marks only the corner that was driven faster, %s', (_name, noiseA, noiseB) => {
    // The third corner is at about 2.35 km
    const plain = compareRoad(driveTrip(ROAD), driveTrip(ROAD));
    const from = startsOf(plain.parts)[5]!;
    const to = from + plain.parts[5]!.lengthM;
    const speedAt = fasterBetween(from, to, 1.5);
    const a = driveTrip(ROAD, noiseA);
    const b = driveTrip(ROAD, { ...noiseB, speedAt });
    const { parts } = compareRoad(a, b);

    expect(clearParts(parts)).toEqual(['right 3']);
    const [slow, fast] = parts[5]!.results;
    expect(fast!.verdict).toBe('fastest');
    expect(slow!.verdict).toBe('slower');
    const truth = a.timeAt(to) - a.timeAt(from) - (b.timeAt(to) - b.timeAt(from));
    expect(Math.abs(slow!.behindSec - truth)).toBeLessThan(0.6);
    expect(fast!.averageSpeedMs!).toBeGreaterThan(1.2 * slow!.averageSpeedMs!);
  });

  it('measures each part like the truth, and the parts without a stop add up to the total', () => {
    const a = driveTrip(ROAD, { stops: [{ atM: 1700, sec: 25 }] });
    const b = driveTrip(ROAD, { pace: 1.1 });
    const { parts, totals } = compareRoad(a, b);
    parts.forEach(({ results, lengthM }, i) => {
      const from = a.placeAt(results[0]!.fromSec);
      expect(Math.abs(from - startsOf(parts)[i]!)).toBeLessThan(25);
      const difference = results[0]!.movingSec - results[1]!.movingSec;
      const to = a.placeAt(results[0]!.toSec);
      const stop = from < 1700 && to > 1700 ? 25 : 0;
      const truth = a.timeAt(to) - a.timeAt(from) - stop - (b.timeAt(to) - b.timeAt(from));
      expect(Math.abs(difference - truth), `part ${i}`).toBeLessThan(0.25); // A row is 0.2 s
      expect(Math.abs(results[0]!.stoppedSec - stop)).toBeLessThan(0.3);
      expect(results[1]!.averageSpeedMs! / results[0]!.averageSpeedMs!).toBeCloseTo(1.1, 1);
      expect(lengthM).toBeGreaterThan(30);
    });
    totals.forEach((total, trip) => {
      const counted = parts.filter(({ results }) => results.every(({ stop }) => stop === null));
      expect(counted.length).toBeLessThan(parts.length);
      const sum = counted.reduce((seconds, { results }) => seconds + results[trip]!.movingSec, 0);
      expect(total.movingSec).toBeCloseTo(sum, 6);
    });
  });

  it('takes a stop out of the time, and shows it apart', () => {
    const { parts, totals } = compareRoad(
      driveTrip(ROAD),
      driveTrip(ROAD, { stops: [{ atM: 1700, sec: 30 }] }),
    );
    expect(clearParts(parts)).toEqual([]);
    expect(parts.map(({ results }) => Math.round(results[1]!.stoppedSec / 30))).toEqual([
      0, 0, 0, 0, 1, 0, 0, 0, 0,
    ]);
    expect(parts[4]!.results[1]!.lowestSpeedMs).toBe(0);
    expect(totals.map(({ verdict }) => verdict)).toEqual(['similar', 'similar']);
  });

  it('reads the speed, the grip and the g forces of the part they happened in', () => {
    const trip = driveTrip(ROAD);
    const row = trip.track.t.findIndex((t) => t >= trip.timeAt(1700));
    const track = {
      ...trip.track,
      kammIndex: trip.track.kammIndex.slice(),
      ax: trip.track.ax.slice(),
      ay: trip.track.ay.slice(),
    };
    track.kammIndex[row] = 1.2;
    track.ax[row] = -0.5 * 9.80665;
    track.ax[row + 1] = 0.9 * 9.80665; // Accelerating is not braking
    track.ay[row] = -0.3 * 9.80665; // To the right
    const incident = { elapsedSec: track.t[row]! };
    const { road } = compareTrips(
      [graded('a', { ...trip, track }, { incidents: [incident] }), graded('b', trip)],
      SETTINGS,
    );
    road!.parts.forEach(({ results }, i) => {
      const [a, b] = results;
      expect(a!.incidentCount).toBe(i === 4 ? 1 : 0);
      expect(a!.peakGrip).toBeCloseTo(i === 4 ? 1.2 : 0, 5);
      expect(a!.peakBrakeG).toBeCloseTo(i === 4 ? 0.5 : 0, 5);
      expect(a!.peakLatG).toBeCloseTo(i === 4 ? 0.3 : 0, 5);
      expect(b!.incidentCount + b!.peakGrip + b!.peakBrakeG + b!.peakLatG).toBe(0);
    });
    const lowest = Math.min(...[...track.speedMs].filter((_, i) => track.t[i]! < trip.timeAt(850)));
    expect(road!.parts[0]!.results[0]!.lowestSpeedMs).toBeCloseTo(lowest, 1);
  });
});

describe('a trip that stopped at a red light', () => {
  const verdicts = (results: readonly { verdict: string }[] | undefined) =>
    results!.map(({ verdict }) => verdict);

  it('neither wins nor loses the part, while the others are still compared', () => {
    const steady = { speedAt: () => 14 };
    const stopped = driveTrip(ROAD, withStops([{ atM: 1900, sec: 30 }], steady.speedAt));
    const { parts, totals, leftOut } = compareRoad(driveTrip(ROAD, steady), stopped);
    // Braking and pulling away cost seconds that are not standing still
    expect(parts[4]!.results[1]!.movingSec - parts[4]!.results[0]!.movingSec).toBeGreaterThan(3);
    expect(verdicts(parts[4]!.results)).toEqual(['unjudged', 'unjudged']);
    expect(parts[4]!.results.map(({ stop }) => stop)).toEqual([null, 'here']);
    expect(clearParts(parts)).toEqual([]);
    expect(leftOut).toMatchObject({ parts: 1, isTooMuch: false });
    expect(verdicts(totals)).toEqual(['similar', 'similar']);
    expect(Math.abs(totals[0]!.movingSec - totals[1]!.movingSec)).toBeLessThan(0.3);

    const three = compareRoad(
      driveTrip(ROAD, steady),
      stopped,
      driveTrip(ROAD, { ...steady, pace: 1.2 }),
    );
    expect(verdicts(three.parts[4]!.results)).toEqual(['slower', 'unjudged', 'fastest']);
  });

  it('is not judged in the next part either, when it brakes or pulls away there', () => {
    const plain = compareRoad(driveTrip(ROAD), driveTrip(ROAD));
    const corner = startsOf(plain.parts)[5]!;
    // Just before the corner, and just after it
    for (const atM of [corner - 15, corner + plain.parts[5]!.lengthM + 15]) {
      const { parts } = compareRoad(
        driveTrip(ROAD),
        driveTrip(ROAD, withStops([{ atM, sec: 20 }])),
      );
      expect(parts[5]!.results[1], `stop at ${atM}`).toMatchObject({ stop: 'beside', stoppedSec: 0 });
      expect(clearParts(parts)).toEqual([]);
    }
  });

  it('is not judged when it stopped only for a moment', () => {
    const { parts } = compareRoad(driveTrip(ROAD), driveTrip(ROAD, withStops([{ atM: 1700, sec: 0.6 }])));
    expect(parts[4]!.results[1]!.stop).toBe('here');
    expect(clearParts(parts)).toEqual([]);
  });

  it('leaves no winner on the whole road when stops leave too little of it', () => {
    const stops = [400, 1500, 2700, 4000].map((atM) => ({ atM, sec: 10 }));
    const { totals, leftOut } = compareRoad(
      driveTrip(ROAD, { pace: 1.2 }),
      driveTrip(ROAD, withStops(stops)),
    );
    expect(leftOut).toMatchObject({ isTooMuch: true });
    expect(verdicts(totals)).toEqual(['unjudged', 'unjudged']);
  });

  it('is still compared where all trips drive off together, but not where only one does', () => {
    const start = withStops([{ atM: 0, sec: 0 }]);
    const parked = (pace: number) => driveTrip(ROAD, { ...start, pace, parkedSec: 10 });
    expect(verdicts(compareRoad(parked(1), parked(1.3)).parts[0]!.results)).toEqual([
      'slower', 'fastest',
    ]);
    // The other trip comes from further back and passes at full speed
    const from = withStops([{ atM: 200, sec: 0 }]);
    const { parts } = compareRoad(driveTrip(ROAD), driveTrip(ROAD, { ...from, fromM: 200, parkedSec: 10 }));
    expect(clearParts(parts)).toEqual([]);
    expect(parts[0]!.results[1]!.stop).toBe('beside');
  });
});

describe('what the GPS error can explain', () => {
  const speedOn = (road: Road) => (road === TOWN ? inTown : cruise);

  it.each([
    ['open road', ROAD, 2, 4, 0.01],
    ['town', TOWN, 2, 4, 0.01],
    ['town', TOWN, 6, 4, 0.01],
    // A larger error than assumed: more trips must not mean more chance wins
    ['town', TOWN, 2, 6, 0.08],
    ['town', TOWN, 6, 6, 0.08],
  ])('is rarely a clear difference on %s with %i trips and %i m', (_name, road, count, driftM, rate) => {
    let judged = 0;
    let clear = 0;
    let squares = 0;
    for (let seed = 1; seed <= 30; seed++) {
      const { parts } = compareRoad(
        ...Array.from({ length: count as number }, (_, k) =>
          driveTrip(road as Road, {
            ...REAL_GPS,
            driftM: driftM as number,
            speedAt: speedOn(road as Road),
            seed: 10 * seed + k,
          }),
        ),
      );
      for (const { results, isClear } of parts) {
        const [a, b] = results;
        judged++;
        if (isClear) clear++;
        squares += ((a!.movingSec - b!.movingSec) / Math.max(a!.errorSec, b!.errorSec)) ** 2;
      }
    }
    expect(clear / judged).toBeLessThan(rate as number);
    if (driftM !== 4) return;
    // The error that is assumed is the one that happens, neither much less nor much more
    const ratio = Math.sqrt(squares / judged);
    expect(ratio).toBeGreaterThan(0.6);
    expect(ratio).toBeLessThan(1.2);
  });

  it('is smaller for a short part, and larger for a slow one', () => {
    const { parts } = compareRoad(driveTrip(ROAD), driveTrip(ROAD));
    const slow = compareRoad(driveTrip(ROAD, { pace: 0.5 }), driveTrip(ROAD, { pace: 0.5 }));
    const errorOf = (part: RoadPart | undefined) => part!.results[0]!.errorSec;
    expect(errorOf(parts[1])).toBeLessThan(0.6 * errorOf(parts[2]));
    expect(errorOf(slow.parts[1])).toBeGreaterThan(1.8 * errorOf(parts[1]));
  });

  it('hides a corner driven only a little faster', () => {
    const { parts } = compareRoad(
      driveTrip(ROAD),
      driveTrip(ROAD, { speedAt: fasterBetween(840, 950, 1.03) }),
    );
    const [slow, fast] = parts[1]!.results;
    expect(slow!.movingSec).toBeGreaterThan(fast!.movingSec);
    expect(parts[1]!.isClear).toBe(false);
  });

  it('does not judge the time where the speed was estimated', () => {
    const { parts, totals } = compareRoad(
      driveTrip(ROAD, { tunnels: [{ fromM: 1500, toM: 1900 }] }),
      driveTrip(ROAD, { pace: 1.3 }),
      driveTrip(ROAD),
    );
    expect(parts[4]!.results.map(({ verdict }) => verdict)).toEqual([
      'unjudged', 'fastest', 'slower',
    ]);
    expect(parts[0]!.results.map(({ verdict }) => verdict)).toEqual(['slower', 'fastest', 'slower']);
    expect(totals[0]).toMatchObject({ isEstimated: true, verdict: 'unjudged' });
  });
});

describe('roads that differ', () => {
  const straight = makeRoad([[0, 0], [4000, 0]]);

  it('leaves a detour out of the common road', () => {
    const detour = makeRoad([[0, 0], [1500, 0], [1500, 500], [2500, 500], [2500, 0], [4000, 0]]);
    const { parts, stretches, lengthM } = compareRoad(
      driveTrip(straight, { speedAt: () => 14 }),
      driveTrip(detour, { speedAt: () => 14 }),
    );
    expect(stretches).toBe(2);
    expect(Math.abs(lengthM - 3000)).toBeLessThan(150);
    expect(parts.filter(({ kind }) => kind === 'straight')).toHaveLength(2);
    expect(clearParts(parts)).toEqual([]);
  });

  it('compares only the totals in the other direction', () => {
    const { trips, road, offRoad } = compareTrips(
      [graded('a', driveTrip(ROAD)), graded('b', driveTrip(reverseRoad(ROAD)))],
      SETTINGS,
    );
    expect(road).toBeNull();
    expect(offRoad).toEqual([
      { id: 'a', reason: 'no_shared_road' },
      { id: 'b', reason: 'no_shared_road' },
    ]);
    expect(trips.map(({ rank }) => rank)).toEqual([1, 1]);
  });

  it('compares the parts of the trips that share a road, whichever comes first', () => {
    const { road, offRoad } = compareTrips(
      [
        graded('other', driveTrip(makeRoad([[9000, 0], [12000, 0]]))),
        graded('a', driveTrip(ROAD)),
        graded('b', driveTrip(ROAD, { pace: 1.2 })),
        graded('short', driveTrip(ROAD, { toM: 700 })),
      ],
      SETTINGS,
    );
    expect(road!.tripIds).toEqual(['a', 'b']);
    expect(road!.lengthM).toBeGreaterThan(4400);
    expect(offRoad).toEqual([
      { id: 'other', reason: 'no_shared_road' },
      { id: 'short', reason: 'too_little' },
    ]);
  });

  it('gives the same results in any order of the trips', () => {
    for (let seed = 1; seed <= 6; seed++) {
      const trips = ['x', 'm', 'c', 'r'].map((id, k) =>
        graded(id, driveTrip(ROAD, { ...REAL_GPS, pace: 1 + 0.05 * k, seed: 10 * seed + k })),
      );
      const outcome = (order: number[]) => {
        const { road } = compareTrips(order.map((i) => trips[i]!), SETTINGS);
        expect(road!.tripIds).toEqual(order.map((i) => trips[i]!.id));
        const byId = <T extends { id: string }>(times: T[]) =>
          Object.fromEntries(times.map((time) => [time.id, time]));
        return {
          parts: road!.parts.map((part) => ({ ...part, results: byId(part.results) })),
          totals: byId(road!.totals),
        };
      };
      const first = outcome([0, 1, 2, 3]);
      for (const order of [[3, 0, 1, 2], [2, 3, 1, 0], [1, 0, 3, 2]]) {
        expect(outcome(order)).toEqual(first);
      }
    }
  });

  it('uses the road that all trips have in common', () => {
    const trips = [
      driveTrip(ROAD, { fromM: 200, pace: 0.9 }),
      driveTrip(ROAD, { toM: 4000 }),
      driveTrip(ROAD, { pace: 1.2 }),
    ];
    const { tripIds, lengthM, parts } = compareRoad(...trips);
    expect(tripIds).toEqual(['a', 'b', 'c']);
    expect(Math.abs(lengthM - 3800)).toBeLessThan(40);
    const { results } = parts[0]!;
    results.forEach(({ fromSec }, i) =>
      expect(Math.abs(trips[i]!.placeAt(fromSec) - 200)).toBeLessThan(20),
    );
    expect(results[2]).toMatchObject({ id: 'c', verdict: 'fastest' });
  });
});

describe('which trips are compared', () => {
  const trip = driveTrip(ROAD);
  const score = (finalScore: number, scoringVersion = 'v2.3') => ({
    summary: { finalScore, scoringVersion },
  });

  it('ranks by grade, and equal grades share their place', () => {
    const { trips } = compareTrips(
      [70, 95, 95, 60].map((value, i) => graded(`t${i}`, trip, score(value))),
      SETTINGS,
    );
    expect(trips.map(({ rank }) => rank)).toEqual([3, 1, 1, 4]);
  });

  it.each<[string, Partial<ComparableTrip>, Parameters<typeof graded>[3], string]>([
    ['has no grade', {}, { level: 'insufficient', reasons: ['few_samples'] }, 'insufficient'],
    ['has another scoring version', score(100, 'v2.2'), {}, 'scoring_version'],
    ['has another mode', { settings: { ...SETTINGS, tripMode: 'competition' } }, {}, 'trip_mode'],
    ['has another grip', { settings: { ...SETTINGS, surfaceGrip: 0.55 } }, {}, 'surface_grip'],
    [
      'has another calibration',
      { settings: { ...SETTINGS, calibrationMode: 'recalibrate_raw' } },
      {},
      'calibration_mode',
    ],
  ])('never ranks a trip that %s, nor compares its parts', (_name, overrides, quality, reason) => {
    const { trips, road, offRoad } = compareTrips(
      [
        graded('bad', trip, { ...score(100), ...overrides }, quality),
        graded('a', trip, score(80)),
        graded('b', trip, score(90)),
      ],
      SETTINGS,
    );
    expect(trips[0]).toEqual({ id: 'bad', exclusions: [reason], reservations: [], rank: null });
    expect(trips.slice(1).map(({ rank }) => rank)).toEqual([2, 1]);
    expect(road!.tripIds).toEqual(['a', 'b']);
    expect(offRoad).toEqual([]);
  });

  it('ranks nothing when only one trip is left', () => {
    const { trips, road, offRoad } = compareTrips(
      [graded('a', trip), graded('bad', trip, {}, { level: 'insufficient' })],
      SETTINGS,
    );
    expect(trips.map(({ rank }) => rank)).toEqual([null, null]);
    expect(road).toBeNull();
    expect(offRoad).toEqual([]);
  });

  describe('with default values of the car', () => {
    const defaults = {
      level: 'reservations' as const,
      reasons: ['calibration_warning' as const, 'default_vehicle_values' as const],
    };
    const compare = (other: Partial<ComparableTrip>) =>
      compareTrips([graded('a', trip, {}, defaults), graded('b', trip, other, defaults)], SETTINGS);
    const { vehicleSpecs, kammLimits } = graded('a', trip);

    it('has no reservation about them when all trips use the same car, values and limits', () => {
      const { trips, defaultsIgnored } = compare({});
      expect(defaultsIgnored).toBe(true);
      expect(trips.map(({ reservations }) => reservations)).toEqual([
        ['calibration_warning'],
        ['calibration_warning'],
      ]);
    });

    it.each<[string, Partial<ComparableTrip>]>([
      ['another car', { vehicleSpecs: { ...vehicleSpecs, name: 'Other' } }],
      ['another payload', { vehicleSpecs: { ...vehicleSpecs, payloadKg: 321 } }],
      ['other limits', { kammLimits: { ...kammLimits, latLimit: 0.3 } }],
    ])('keeps the reservation with %s', (_name, other) => {
      const { trips, defaultsIgnored } = compare(other);
      expect(defaultsIgnored).toBe(false);
      for (const { reservations } of trips) expect(reservations).toContain('default_vehicle_values');
    });
  });

  it('says when the calibration methods differ, but only among the compared trips', () => {
    const raw = { calibration: { method: 'stationary_tare' as const, warning: null } };
    const a = graded('a', trip);
    expect(compareTrips([a, graded('b', trip, {}, raw)], SETTINGS).mixedCalibration).toBe(true);
    const excluded = graded('b', trip, {}, { ...raw, level: 'insufficient' });
    expect(compareTrips([a, excluded], SETTINGS).mixedCalibration).toBe(false);
  });
});

describe('the recorded trips', () => {
  const files = ['172131', '175207'].map((id) =>
    resolve(`tmp/csv/session_TRIP_20261117_${id}_telemetry.csv`),
  );
  it.skipIf(!files.every(existsSync))('share no road, and equal themselves', () => {
    const [first, second] = files.map((file, i): ComparableTrip => {
      const payload = processCsvToTrack(readFileSync(file, 'utf-8'), undefined, undefined);
      return { ...payload, id: String(i), settings: SETTINGS };
    });
    const both = compareTrips([first!, second!], SETTINGS);
    expect(both.trips.map(({ rank }) => rank)).toEqual([1, 1]);
    expect(both.road).toBeNull();
    for (const trip of [first!, second!]) {
      const { road } = compareTrips([trip, { ...trip, id: 'copy' }], SETTINGS);
      expect(road!.parts.length).toBeGreaterThan(5);
      expect(clearParts(road!.parts)).toEqual([]);
      for (const { results } of road!.parts) expect(results[1]!.behindSec).toBeLessThan(1e-6);
    }
  });
});
