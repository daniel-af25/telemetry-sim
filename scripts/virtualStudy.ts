/**
 * What the app can and cannot tell from trips whose truth is known. Drives made-up roads, records
 * them with the virtual board, runs the normal pipeline and writes `docs/VIRTUAL_STUDY.md`.
 *
 * Usage:
 *   node scripts/virtualStudy.ts                     # the study, in about a minute
 *   node scripts/virtualStudy.ts csv <file.csv> [road] [profile] [seed]   # one trip, to load in the app
 */
import { writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { resolve } from 'node:path';
import { isMainThread, parentPort, Worker } from 'node:worker_threads';
import { computeDynamicKammLimits, computeKammIndex } from '../src/core/kamm.ts';
import { reconstructKinematics } from '../src/core/kinematics.ts';
import { runTelemetryPipeline, type TelemetryPipelineResult } from '../src/core/pipeline.ts';
import type { CalibrationMode } from '../src/core/calibration.ts';
import {
  buildRoad,
  DRIVER_PROFILES,
  MOTION_STEP_SEC,
  moveAlongRoad,
  type DriverProfile,
  type RoadElement,
  type VirtualRoad,
} from '../src/core/virtualDriver.ts';
import {
  compareWithTruth,
  exportLabsisCsv,
  makeVirtualTrip,
  recordTrip,
  TYPICAL_EFFECTS,
  VIRTUAL_CAR,
  type BoardEffects,
  type LabsisOptions,
  type TripErrors,
  type VirtualTrip,
} from '../src/core/virtualPcb.ts';

const G = 9.80665;
const PROFILES = Object.values(DRIVER_PROFILES);
const SEEDS = 50;
/** Every road has its own seeds, so no two graded trips share a driver or a board. */
const seedOn = (roadName: string, i: number): number => 1000 * Object.keys(ROADS).indexOf(roadName) + i + 1;
const VIRTUAL_LIMITS = computeDynamicKammLimits(VIRTUAL_CAR, 'road');

// ---------------------------------------------------------------------------
// Roads
// ---------------------------------------------------------------------------

const straight = (lengthM: number, grade?: number): RoadElement =>
  grade === undefined ? { kind: 'straight', lengthM } : { kind: 'straight', lengthM, grade };
const corner = (radiusM: number, angleDeg: number): RoadElement => ({ kind: 'corner', radiusM, angleDeg });
const light = (redSec: number): RoadElement => ({ kind: 'light', redSec });
const bump = (heightM: number): RoadElement => ({ kind: 'bump', heightM, lengthM: 3.7 });
const repeat = (times: number, block: (i: number) => RoadElement[]): RoadElement[] =>
  Array.from({ length: times }, (_, i) => block(i)).flat();

const ROADS: Record<string, { text: string; road: VirtualRoad }> = {
  town: {
    text: '50 km/h, right-angle corners of 10 to 14 m, 7 lights, 7 bumps of 75 mm',
    road: buildRoad(
      repeat(7, (i) => [
        straight(180),
        corner(10 + (i % 3) * 2, i % 2 ? -90 : 90),
        straight(140),
        bump(0.075),
        straight(140),
        light(20),
        straight(120),
        corner(12, i % 2 ? 90 : -90),
      ]),
      { speedLimitKmh: 50 },
    ),
  },
  suburb: {
    text: '50 km/h, roundabouts of 18 m, corners of 25 to 45 m, 4 lights',
    road: buildRoad(
      repeat(8, (i) => [
        straight(260, i % 2 ? 0.02 : -0.02),
        corner(20, -45),
        corner(18, 120),
        corner(20, -45),
        straight(300),
        corner(25 + (i % 3) * 10, i % 2 ? 60 : -60),
        ...(i % 2 ? [light(25)] : []),
      ]),
      { speedLimitKmh: 50 },
    ),
  },
  winding: {
    text: '90 km/h, 48 corners of 30 to 110 m',
    road: buildRoad(
      repeat(48, (i) => [straight(60 + (i % 4) * 40), corner(30 + ((i * 7) % 5) * 20, (i % 2 ? -1 : 1) * (45 + (i % 3) * 20))]),
      { speedLimitKmh: 90 },
    ),
  },
  hills: {
    text: '70 km/h, climbs and descents of 4 to 8%, 24 corners of 40 to 80 m, 2 lights',
    road: buildRoad(
      repeat(24, (i) => [
        straight(240, [0.06, -0.04, 0.08, -0.08, 0, -0.02][i % 6]),
        corner(40 + (i % 3) * 20, i % 2 ? 50 : -50),
        ...(i % 12 === 6 ? [light(20)] : []),
      ]),
      { speedLimitKmh: 70 },
    ),
  },
};

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------

let tripCount = 0;
function grade(csv: string, calibrationMode: CalibrationMode = 'auto'): TelemetryPipelineResult {
  tripCount++;
  return runTelemetryPipeline(csv, { calibrationMode });
}

const mean = (v: readonly number[]): number => v.reduce((a, b) => a + b, 0) / v.length;
const spread = (v: readonly number[]): number => {
  const m = mean(v);
  return Math.sqrt(mean(v.map((x) => (x - m) ** 2)));
};
const peak = (v: Float64Array | readonly number[]): number => {
  let most = 0;
  for (const x of v) most = Math.max(most, Math.abs(x));
  return most;
};
const lo = (v: readonly number[]): number => Math.min(...v);
const hi = (v: readonly number[]): number => Math.max(...v);

const table = (head: readonly string[], rows: readonly (readonly (string | number)[])[]): string => {
  // Columns of numbers go to the right
  const align = head.map((_, i) => (i > 0 && rows.every((r) => /^[-+\d]/.test(String(r[i]))) ? '---:' : '---'));
  return [head, align, ...rows].map((r) => `| ${r.join(' | ')} |`).join('\n');
};
/** "77 to 84", or one number when both are the same. */
const range = (a: number, b: number): string => (a.toFixed(0) === b.toFixed(0) ? a.toFixed(0) : `${a.toFixed(0)} to ${b.toFixed(0)}`);

/** The score that the rules give, or no grade. */
function scoreOf(r: TelemetryPipelineResult): number {
  if (!r.summary.isSufficientData) throw new Error('A trip of the study is too short for a grade.');
  return r.summary.finalScore;
}

// ---------------------------------------------------------------------------
// 1. Does the score separate the drivers?
// ---------------------------------------------------------------------------

interface Graded {
  score: number;
  incidents: number;
  kinds: string[];
  /** Incidents during which the true motion stayed within every limit. */
  falseAlarms: number;
  letter: string;
  minutes: number;
  /** Largest true acceleration, in g. */
  lat: number;
  brake: number;
  accel: number;
}

function gradeTrip(trip: VirtualTrip): Graded {
  const r = grade(trip.csv);
  return {
    score: scoreOf(r),
    incidents: r.incidents.length,
    kinds: r.incidents.map((i) => i.category),
    falseAlarms: r.incidents.filter((i) => trueUse(trip, r, i.elapsedSec) <= 1).length,
    letter: r.summary.grade,
    minutes: r.summary.totalElapsedSec / 60,
    lat: peak(trip.motion.ay) / G,
    brake: -trip.motion.ax.reduce((a, b) => Math.min(a, b), 0) / G,
    accel: trip.motion.ax.reduce((a, b) => Math.max(a, b), 0) / G,
  };
}

/** Largest true Kamm index within 0.4 s of a moment, from the mean over each report. */
function trueUse(trip: VirtualTrip, r: TelemetryPipelineResult, atSec: number): number {
  const row = r.samplesIso.findIndex((s) => s.elapsedSec >= atSec - 1e-6);
  let most = 0;
  for (let i = Math.max(0, row - 2); i <= Math.min(trip.reports.length - 1, row + 2); i++) {
    const end = trip.reports[i]!.motionIndex;
    const over = (v: Float64Array): number => mean([...v.subarray(end - 39, end + 1)]) / G;
    most = Math.max(most, computeKammIndex(over(trip.motion.ax), over(trip.motion.ay), r.kammLimits));
  }
  return most;
}

/** Share of the pairs in which the first is above, equal to and below the second. */
function pairs(a: readonly number[], b: readonly number[]): [number, number, number] {
  const count = [0, 0, 0] as [number, number, number];
  for (const x of a) for (const y of b) count[x > y ? 0 : x === y ? 1 : 2]++;
  return count.map((c) => (100 * c) / (a.length * b.length)) as [number, number, number];
}

function gradeRoad(roadName: string): Record<string, Graded[]> {
  const { road } = ROADS[roadName]!;
  return Object.fromEntries(
    PROFILES.map((profile) => [
      profile.name,
      Array.from({ length: SEEDS }, (_, i) =>
        gradeTrip(makeVirtualTrip({ roadName, road, profile, seed: seedOn(roadName, i), effects: TYPICAL_EFFECTS }))),
    ]),
  );
}

const SHARES = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9];
const SWEEP_SEEDS = 5;

/** The same driver with one share for every axis, from very gentle to nearly all of the grip. */
function sweepRoad(roadName: string): string[] {
  const { road } = ROADS[roadName]!;
  return SHARES.map((share) => {
    const profile: DriverProfile = {
      ...DRIVER_PROFILES.brisk, name: `share ${share}`, accelShare: share, brakeShare: share, cornerShare: share,
      // The same smoothing time for all, so that only the share changes
      jerkMs3: (share * 0.95 * G) / 1.7,
    };
    const s = Array.from({ length: SWEEP_SEEDS }, (_, i) =>
      gradeTrip(makeVirtualTrip({ roadName, road, profile, seed: seedOn(roadName, i), effects: TYPICAL_EFFECTS })).score);
    return `${mean(s).toFixed(0)} (${lo(s)} to ${hi(s)})`;
  });
}

const CAUSE_SEEDS = 10;
/** The incidents and scores of the brisk driver, with a car and a board that are ever less perfect. */
const CAUSES: { name: string; effects: BoardEffects; isRigid: boolean }[] = [
  { name: 'perfect board, body that does not lean', effects: { imuNoise: 0.1 }, isRigid: true },
  { name: 'perfect board', effects: { imuNoise: 0.1 }, isRigid: false },
  { name: 'only the noise of the IMU', effects: { imuNoise: 1 }, isRigid: true },
  { name: 'only the 3% scale of the IMU', effects: { imuNoise: 0.1, imuScale: TYPICAL_EFFECTS.imuScale }, isRigid: true },
  { name: 'typical board', effects: TYPICAL_EFFECTS, isRigid: false },
];

function findCauses(roadName: string): { incidents: number; score: number }[][] {
  const { road } = ROADS[roadName]!;
  return CAUSES.map(({ effects, isRigid }) =>
    Array.from({ length: CAUSE_SEEDS }, (_, i) => {
      const vehicle = isRigid ? { ...VIRTUAL_CAR, rollRadPerG: 0, pitchRadPerG: 0 } : VIRTUAL_CAR;
      return gradeTrip(makeVirtualTrip({ roadName, road, profile: DRIVER_PROFILES.brisk, seed: seedOn(roadName, i), effects, vehicle }));
    }));
}

function writeProfiles(
  all: Record<string, Record<string, Graded[]>>,
  sweeps: Record<string, string[]>,
  causes: ReturnType<typeof findCauses>[],
): string {
  const scoreRows = Object.entries(all).flatMap(([roadName, byProfile]) =>
    Object.entries(byProfile).map(([name, t]) => {
      const s = t.map((x) => x.score);
      const n = t.map((x) => x.incidents);
      const letters = [...new Set(t.map((x) => x.letter))].sort().join(', ');
      return [
        roadName, name, mean(s).toFixed(1), spread(s).toFixed(1), `${lo(s)} to ${hi(s)}`, letters,
        `${mean(n).toFixed(1)} (${lo(n)} to ${hi(n)})`, mean(t.map((x) => x.minutes)).toFixed(1),
      ];
    }),
  );
  const names = PROFILES.map((p) => p.name);
  const useRows = names.map((name) => {
    const t = Object.values(all).flatMap((r) => r[name]!);
    const kinds = new Map<string, number>();
    for (const k of t.flatMap((x) => x.kinds)) kinds.set(k, (kinds.get(k) ?? 0) + 1);
    const list = [...kinds].sort((a, b) => b[1] - a[1]).map(([k, c]) => `${k} ${c}`).join(', ');
    const between = (key: 'lat' | 'brake' | 'accel'): string => {
      const v = t.map((x) => x[key]);
      return `${lo(v).toFixed(2)} to ${hi(v).toFixed(2)}`;
    };
    const total = t.reduce((sum, x) => sum + x.incidents, 0);
    const wrong = t.reduce((sum, x) => sum + x.falseAlarms, 0);
    return [
      name, between('lat'), between('brake'), between('accel'), list || 'none',
      total ? `${wrong} of ${total} (${((100 * wrong) / total).toFixed(1)}%)` : '-',
    ];
  });
  const pairRows = Object.keys(all).flatMap((roadName) =>
    ([['calm', 'brisk'], ['brisk', 'aggressive']] as const).map(([a, b]) => {
      const s = (n: string): number[] => all[roadName]![n]!.map((x) => x.score);
      return [roadName, `${a} above ${b}`, ...pairs(s(a), s(b)).map((p) => `${p.toFixed(0)}%`)];
    }),
  );

  const sweep = SHARES.map((share, i) => [
    `${(share * 100).toFixed(0)}%`, (share * 0.95).toFixed(2), ...Object.keys(ROADS).map((name) => sweeps[name]![i]!),
  ]);

  const everyone = (name: string): Graded[] => Object.values(all).flatMap((r) => r[name]!);
  const scores = (name: string): number[] => everyone(name).map((x) => x.score);
  const means = (name: string): string => {
    const m = Object.values(all).map((r) => mean(r[name]!.map((x) => x.score)));
    return range(lo(m), hi(m));
  };
  const ties = pairRows.filter((r) => String(r[1]).startsWith('calm')).map((r) => parseFloat(String(r[3])));
  const wrongOrder = Math.max(...pairRows.map((r) => parseFloat(String(r[4]))));
  const brisk = everyone('brisk');
  const falseAlarms = brisk.reduce((n, x) => n + x.falseAlarms, 0);
  const alarms = brisk.reduce((n, x) => n + x.incidents, 0);
  const worst = everyone('aggressive').reduce((a, b) => (b.incidents > a.incidents ? b : a));
  const cause = (k: number): string => mean(causes.flatMap((road) => road[k]!).map((x) => x.incidents)).toFixed(1);

  return `## 1. Does the score separate the drivers?

**The aggressive driver, yes. Calm and brisk, almost only through errors of measurement.**

- **Aggressive:** mean score of ${means('aggressive')} by road, against ${means('brisk')} for brisk and ${means('calm')} for calm. The wrong order came up in ${wrongOrder}% of the comparisons on the worst road, and at most ${Math.max(...pairRows.filter((r) => String(r[1]).startsWith('brisk')).map((r) => parseFloat(String(r[3]))))}% of the brisk and aggressive pairs were equal.
- **Calm and brisk have equal scores in ${range(lo(ties), hi(ties))}% of the pairs**, depending on the road. Whoever stays below about 0.3 g on every axis always gets 100, so the score cannot tell a very gentle driver from an ordinary one.
- **What does separate them is mostly error.** ${falseAlarms} of the ${alarms} incidents of the brisk driver are false alarms: the true motion stayed within the limits. The body leans in a corner, so the sensor also measures a part of gravity and reads about 9% too much. With noise and scale errors on top, a corner taken close to the limit is reported as over it. This driver corners at 0.36 g on average, with a limit of ${VIRTUAL_LIMITS.latLimit} g; one further from the limit would have fewer. A perfect board on a body that does not lean gives ${cause(0)} incidents per trip, a typical one ${cause(4)}.
- **The grade is lenient with the aggressive driver.** One trip had ${worst.incidents} incidents and still scored ${worst.score} (${worst.letter}). A pillar never falls below 20 and counts for a fifth, so bad cornering alone costs at most 16 points, however often it happens. The scores of this driver went from ${range(lo(scores('aggressive')), hi(scores('aggressive')))}. "D" was never given, not even with 90% of all the grip.
- **The road matters as much as the driver:** the same share of the grip gives scores more than 20 points apart on different roads. Compare grades only on the same road.

${Object.keys(ROADS).length * PROFILES.length * SEEDS} trips: ${SEEDS} seeds for each of ${PROFILES.length} drivers on ${Object.keys(ROADS).length} roads, with every error of a typical board. The seed changes the driver and the board, and every road has its own seeds. The three drivers on a road share theirs, so they have the same boards. "Spread" is one standard deviation.

${table(['Road', 'Driver', 'Mean', 'Spread', 'Range', 'Grades', 'Incidents', 'Minutes'], scoreRows)}

Every score compared with every other on the same road:

${table(['Road', 'Pair', 'Right order', 'Equal', 'Wrong order'], pairRows)}

What the drivers really did, as the largest true value of each trip in g, and all incidents that the app reported in the ${SEEDS * Object.keys(ROADS).length} trips of each:

${table(['Driver', 'Cornering', 'Braking', 'Accelerating', 'Incidents by kind', 'False alarms'], useRows)}

A false alarm is an incident during which the true motion stayed within every limit (cornering ${VIRTUAL_LIMITS.latLimit} g, braking ${VIRTUAL_LIMITS.brakeLimit} g, accelerating ${VIRTUAL_LIMITS.accelLimit} g for this car).

Where those of the brisk driver come from, in ${CAUSES.length * CAUSE_SEEDS * causes.length} more trips (${CAUSE_SEEDS} seeds per road and row):

${table(['Car and board', 'Incidents per trip', 'Mean score'], CAUSES.map(({ name }, k) => {
    const t = causes.flatMap((road) => road[k]!);
    return [name, mean(t.map((x) => x.incidents)).toFixed(1), mean(t.map((x) => x.score)).toFixed(1)];
  }))}

To be independent of how the three profiles are defined, the next table gives one driver the same share of the grip for cornering, braking and accelerating (engine and corners allowing). ${SHARES.length * SWEEP_SEEDS * Object.keys(ROADS).length} trips, ${SWEEP_SEEDS} seeds per cell: mean score and range.

${table(['Share of the grip', 'g', ...Object.keys(ROADS)], sweep)}
`;
}

// ---------------------------------------------------------------------------
// 2. Bumps
// ---------------------------------------------------------------------------

const PHASES = 10;
const RIGID_PHASES = 20;

/** One bump at a constant speed, with the 200 ms windows starting at another moment each time. */
function crossBump(heightM: number, lengthM: number, kmh: number): { shock: number; kept: number[]; seen: number } {
  const speed = kmh / 3.6;
  const road = buildRoad([straight(40), { kind: 'bump', heightM, lengthM }, straight(60)]);
  const kept: number[] = [];
  let seen = 0;
  let shock = 0;
  for (let phase = 0; phase < PHASES; phase++) {
    const steps = Math.floor(95 / speed / MOTION_STEP_SEC) - phase * 4;
    const speeds = new Float64Array(steps).fill(speed);
    const start = buildRoadAt(road, phase * 4 * MOTION_STEP_SEC * speed);
    const motion = moveAlongRoad(start, speeds, VIRTUAL_CAR);
    const reports = recordTrip(motion, road.origin, {}, 1);
    const r = grade(exportLabsisCsv(reports, { name: 'bump', seed: 1, vehicle: VIRTUAL_CAR }));
    shock = Math.max(shock, peak(motion.az) / G);
    kept.push(peak(r.samplesIso.map((s) => s.az / G - 1)));
    if (r.incidents.some((i) => i.category === 'bump')) seen++;
  }
  return { shock, kept, seen };
}

interface Rigid {
  kept: number;
  seen: number;
  dead: number;
}

/**
 * Crossings by a body that follows the road exactly, front and rear axle one after the other, with
 * the windows starting at 20 other moments: how many the app reports, and in how many a row is
 * discarded because the car falls away and the sensor reads less than 0.3 g, like a dead one.
 */
function crossRigid(heightM: number, lengthM: number, kmh: number, board: 'middle' | 'axle'): Rigid {
  const speed = kmh / 3.6;
  const road = buildRoad([straight(120)]);
  const w = (2 * Math.PI) / lengthM;
  const toFrontM = VIRTUAL_CAR.wheelbaseL * (1 - VIRTUAL_CAR.frontWeightRatio);
  const toRearM = VIRTUAL_CAR.wheelbaseL - toFrontM;
  const on = (s: number, value: number): number => (s > 0 && s < lengthM ? value : 0);
  let kept = 0;
  let seen = 0;
  let dead = 0;
  for (let phase = 0; phase < RIGID_PHASES; phase++) {
    const motion = moveAlongRoad(road, new Float64Array(Math.floor(110 / speed / MOTION_STEP_SEC)).fill(speed), VIRTUAL_CAR);
    for (let i = 0; i < motion.length; i++) {
      const s = motion.distM[i]! - 50 + phase * 2 * MOTION_STEP_SEC * speed;
      const [front, rear] = [s + toFrontM, s - toRearM];
      const shock = (at: number): number => on(at, (heightM / 2) * w * w * speed * speed * Math.cos(w * at));
      const climb = (at: number): number => on(at, (heightM / 2) * w * speed * Math.sin(w * at));
      const middle = (shock(front) * toRearM + shock(rear) * toFrontM) / VIRTUAL_CAR.wheelbaseL;
      motion.body.fz[i] = G + (board === 'axle' ? shock(front) : middle);
      motion.body.wy[i] = (climb(rear) - climb(front)) / VIRTUAL_CAR.wheelbaseL;
    }
    const reports = recordTrip(motion, road.origin, {}, 1);
    const r = grade(exportLabsisCsv(reports, { name: 'bump', seed: 1, vehicle: VIRTUAL_CAR }));
    kept = Math.max(kept, peak(reports.map((x) => x.accelG[2] - 1)));
    if (r.incidents.some((i) => i.category === 'bump')) seen++;
    if (r.summary.dataQuality.imuRows.dead > 0) dead++;
  }
  return { kept, seen, dead };
}

/** The same road, but the trip starts `shiftM` later. */
function buildRoadAt(road: VirtualRoad, shiftM: number): VirtualRoad {
  return { ...road, bumps: road.bumps.map((b) => ({ ...b, atM: b.atM - shiftM })) };
}

const BUMPS = [
  { name: '50 mm × 1.0 m', h: 0.05, l: 1 },
  { name: '75 mm × 3.7 m', h: 0.075, l: 3.7 },
  { name: '100 mm × 3.7 m', h: 0.1, l: 3.7 },
  { name: '100 mm × 6.0 m', h: 0.1, l: 6 },
];
const BUMP_SPEEDS = [20, 30, 40, 50, 60];
const LIMIT_SPEEDS = [36, 40, 50, 60];
const HIGHEST_MM = 1000;

function crossBumps(): { rows: string[][]; luck: string; rigid: { runs: number; seen: number; dead: number } } {
  const rows = BUMPS.map((b) => [
    b.name,
    ...BUMP_SPEEDS.map((kmh) => {
      const { shock, kept, seen } = crossBump(b.h, b.l, kmh);
      return `${shock.toFixed(2)} → ${mean(kept).toFixed(2)} (${((100 * mean(kept)) / shock).toFixed(0)}%)${seen ? ` ${seen}/${PHASES}` : ''}`;
    }),
  ]);
  const { shock, kept } = crossBump(0.075, 3.7, 40);
  const rigid = BUMPS.flatMap((b) =>
    BUMP_SPEEDS.flatMap((kmh) => (['axle', 'middle'] as const).map((board) => crossRigid(b.h, b.l, kmh, board))));
  const total = (key: 'seen' | 'dead'): number => rigid.reduce((sum, r) => sum + r[key], 0);
  return { rows, rigid: { runs: rigid.length * RIGID_PHASES, seen: total('seen'), dead: total('dead') }, luck: `${((100 * lo(kept)) / shock).toFixed(0)} to ${((100 * hi(kept)) / shock).toFixed(0)}%` };
}

/** The lowest bump that is reported at least once, and every time. */
function findBumpLimits(): string[][] {
  return [0.5, 1, 2, 3.7, 6].map((l) => [
    `${l.toFixed(1)} m`,
    ...LIMIT_SPEEDS.map((kmh) => {
      let some: number | null = null;
      for (let mm = 100; mm <= HIGHEST_MM; mm += 50) {
        const { seen } = crossBump(mm / 1000, l, kmh);
        if (seen > 0) some ??= mm;
        if (seen === PHASES) return `${some} / ${mm} mm`;
      }
      return some === null ? `over ${HIGHEST_MM} mm` : `${some} / over ${HIGHEST_MM} mm`;
    }),
  ]);
}

function writeBumps({ rows, luck, rigid }: ReturnType<typeof crossBumps>, limits: string[][], crossings: number): string {
  return `## 2. How much of a speed bump survives the average of 200 ms?

**On soft springs about 40% for a common bump at 40 km/h, and the app reports no bump of a normal size.**

- A bump of 75 or 100 mm by 3.7 m keeps about 70% of its peak at 20 km/h and 40% from 40 km/h on. A short bump of 1 m keeps under 10% from 40 km/h on, because the average then holds both the push up and the fall.
- The rule asks for 0.80 g after the average, together with a pitch rate over 18 °/s and more than 35 km/h. With soft springs that takes a bump of 400 mm or more. Real speed bumps have 50 to 120 mm.
- A body without any suspension is no exception, although its shocks can pass 0.80 g after the average. In ${rigid.runs} such crossings the app reported ${rigid.seen}. The pitch rate is too low when the vertical value is high enough, or the car falls away so fast that the sensor reads under 0.3 g, and the app discards that row as a dead sensor (in ${rigid.dead} crossings).
- So "Chassis Care" is 100 for nearly every trip, and says nothing about how bumps were taken. The board would have to send the peak of each 200 ms, as \`docs/AUDIT.md\` recommends.

${crossings - rigid.runs} crossings at a constant speed with a perfect board, ${PHASES} for each combination, because it matters when the bump falls within the 200 ms. Each cell: largest true vertical acceleration of the body → largest reported one (share that is left), both in g without gravity. \`n/${PHASES}\` counts the crossings that the app reported as an incident; without it there were none.

${table(['Bump (height × length)', ...BUMP_SPEEDS.map((s) => `${s} km/h`)], rows)}

The share left depends on luck: for 75 mm × 3.7 m at 40 km/h it goes from ${luck}.

Lowest bump that the app reports at least once / every time. The rule only applies above 35 km/h, so nothing is ever reported at 35 km/h or below.

${table(['Bump length', ...LIMIT_SPEEDS.map((s) => `${s} km/h`)], limits)}

The body is a mass on linear springs (1.25 Hz, damping 0.3), with the front and rear axle one after the other. It is not checked against a real car. Real dampers are stiffer in a fast hit, and a spring can reach its stop.

The opposite extreme is a body that follows the bump exactly, as without any suspension. This table is calculated, for a board right above an axle and the best place of the 200 ms window. The shock is \`2π² h v² / L²\`. With \`a = π v 0.2 / L\`, the share left is \`sin(a) / a\`, or \`0.5 / a\` when the window is so long that it is better to catch only one end of the bump. A board in the middle of the car keeps less. The app was also run on this extreme, ${rigid.runs} crossings with the board above an axle and in the middle of the car: ${rigid.seen} incidents.

${table(['Without suspension', ...BUMP_SPEEDS.map((x) => `${x} km/h`)], BUMPS.map(({ name, h, l }) => [
    name,
    ...BUMP_SPEEDS.map((kmh) => {
      const shock = (2 * Math.PI ** 2 * h * (kmh / 3.6) ** 2) / l ** 2 / G;
      const angle = (Math.PI * (kmh / 3.6) * 0.2) / l;
      // Centred on the top, or for a long window only the first or the last quarter of the bump
      const left = Math.max(Math.sin(Math.min(angle, Math.PI)), angle > Math.PI / 2 ? 0.5 : 0) / angle;
      return `${shock.toFixed(2)} → ${(shock * left).toFixed(2)} (${(left * 100).toFixed(0)}%)`;
    }),
  ]))}
`;
}

// ---------------------------------------------------------------------------
// 3. Tilt and GPS delay
// ---------------------------------------------------------------------------

type Variant = { name: string; compensation: LabsisOptions['compensation']; mode: CalibrationMode };
const VARIANTS: Variant[] = [
  { name: 'LABSIS', compensation: 'labsis', mode: 'auto' },
  { name: 'app recalibration', compensation: 'labsis', mode: 'recalibrate_raw' },
  { name: 'no calibration', compensation: 'none', mode: 'auto' },
];

const MOUNTINGS: { name: string; effects: BoardEffects }[] = [
  ...[2, 5, 10, 20].map((deg) => ({ name: `roll ${deg}°`, effects: { tiltDeg: { roll: deg, pitch: 0, yaw: 0 } } })),
  ...[2, 5, 10, 20].map((deg) => ({ name: `pitch ${deg}°`, effects: { tiltDeg: { roll: 0, pitch: deg, yaw: 0 } } })),
  ...[5, 10, 20, 45].map((deg) => ({ name: `turned ${deg}°`, effects: { tiltDeg: { roll: 0, pitch: 0, yaw: deg } } })),
  ...[0.2, 0.5, 1, 2].map((sec) => ({ name: `GPS speed ${sec} s late`, effects: { gpsSpeedDelaySec: sec } })),
];
const DRIVE_SEEDS = [0, 1, 2];

function drivesOn(roadName: string, seeds: readonly number[] = DRIVE_SEEDS): { road: VirtualRoad; seed: number; trip: VirtualTrip }[] {
  const { road } = ROADS[roadName]!;
  return PROFILES.flatMap((profile) =>
    seeds.map((i) => {
      const seed = seedOn(roadName, i);
      return { road, seed, trip: makeVirtualTrip({ roadName, road, profile, seed }) };
    }));
}

/** Scores by mounting (the level board first), drive and variant. */
function mountOnRoad(roadName: string, seedIndex: number): number[][][] {
  const drives = drivesOn(roadName, [seedIndex]);
  return [{}, ...MOUNTINGS.map((m) => m.effects)].map((effects: BoardEffects) =>
    drives.map(({ road, seed, trip }) => {
      // Without noise a parked sensor repeats itself, and the app rightly takes that for a stuck one
      const reports = recordTrip(trip.motion, road.origin, { imuNoise: 1, ...effects }, seed);
      return VARIANTS.map(({ compensation, mode }) =>
        scoreOf(grade(exportLabsisCsv(reports, { name: 'x', seed, vehicle: VIRTUAL_CAR }, { compensation }), mode)));
    }));
}

function writeMounting(byRoad: number[][][][]): string {
  const [level, ...mounted] = byRoad[0]!.map((_, m) => byRoad.flatMap((road) => road[m]!));
  const count = level!.length;
  /** Against the level board with the calibration of LABSIS. */
  const compare = (now: number[][], v: number): string => {
    const change = now.map((s, i) => s[v]! - level![i]![0]!);
    const changed = change.filter((c) => c !== 0).length;
    const sign = (c: number): string => (c > 0 ? `+${c}` : String(c));
    return changed === 0 ? 'same' : `${changed}/${count}, ${sign(lo(change))} to ${sign(hi(change))}`;
  };
  const rows = [{ name: 'level, no delay' }, ...MOUNTINGS].map(({ name }, m) => [
    name,
    ...VARIANTS.map((_, v) => compare(m === 0 ? level! : mounted[m - 1]!, v)),
  ]);
  const delayed = (name: string): string => {
    const now = mounted[MOUNTINGS.findIndex((m) => m.name === name)]!;
    const change = now.map((s, i) => Math.abs(s[0]! - level![i]![0]!));
    return `${change.filter((c) => c > 0).length} of ${count} scores, by up to ${hi(change)}`;
  };
  return `## 3. What tilt and what GPS delay change the grade?

**With the calibration of LABSIS, a mounting within 5° of straight moves the grade by up to 5 points. Without it, 2° of tilt already cost several points.**

- **Tilt to the side or forward:** the tare takes it out. Up to 5° changes few trips, by 1 or 2 points. Without calibration, 5° of pitch cost up to 11 points and 10° of roll up to 15.
- **Turned about the vertical:** no calibration sees this, neither that of LABSIS nor that of the app. 5 to 10° change up to 5 points, and 20° up to 16, because braking and cornering mix. The board has to be mounted straight.
- **GPS delay:** 0.2 s changes ${delayed('GPS speed 0.2 s late')}; 0.5 s ${delayed('GPS speed 0.5 s late')}; 2 s ${delayed('GPS speed 2 s late')}. The limits are checked with the IMU, and the speed plays a smaller part. From 1 s on it upsets the slope tracker, which takes the change in speed out of the tilt, and combined incidents appear or go missing. The delay of the real board is 0.1 to 0.3 s.
- A change to a better score is an error too: a tilted sensor measures less of the cornering.

${count * rows.length * VARIANTS.length} gradings of ${count} drives (${PROFILES.length} drivers, ${Object.keys(ROADS).length} roads, ${DRIVE_SEEDS.length} seeds), with normal IMU noise and one more error at a time. Each cell counts the drives whose score differs from that of the level board with LABSIS, and gives the range of the difference in points.

${table(['Board', ...VARIANTS.map((v) => v.name)], rows)}

"App recalibration" is the option of the app that starts from the raw axes. "No calibration" uses the raw axes as they are.
`;
}

// ---------------------------------------------------------------------------
// 4. Errors against the truth
// ---------------------------------------------------------------------------

const TUNNELS = [{ fromSec: 120, toSec: 150 }];
const GAPS = [{ fromSec: 200, toSec: 210 }];
const SENSOR_ERRORS: [string, BoardEffects][] = [
  ['none', {}],
  ['IMU noise', { imuNoise: TYPICAL_EFFECTS.imuNoise }],
  ['IMU offset', { imuOffset: TYPICAL_EFFECTS.imuOffset }],
  ['IMU scale 3%', { imuScale: TYPICAL_EFFECTS.imuScale }],
  ['IMU resolution', { imuResolution: true }],
  ['tilt 4°, 4°, 3°', { tiltDeg: TYPICAL_EFFECTS.tiltDeg }],
  ['GPS drift', { gpsDriftM: TYPICAL_EFFECTS.gpsDriftM }],
  ['GPS speed 0.2 s late', { gpsSpeedDelaySec: TYPICAL_EFFECTS.gpsSpeedDelaySec }],
  ['GPS speed steps', { gpsSpeedSteps: true }],
  ['tunnel of 30 s', { tunnels: TUNNELS }],
  ['repeated times', { repeatedTimes: TYPICAL_EFFECTS.repeatedTimes }],
  ['gap of 10 s', { gaps: GAPS }],
  ['typical board', TYPICAL_EFFECTS],
  ['typical, with tunnel and gap', { ...TYPICAL_EFFECTS, tunnels: TUNNELS, gaps: GAPS }],
];

/** Errors by sensor error and drive. */
function measureOnRoad(roadName: string): TripErrors[][] {
  const drives = drivesOn(roadName);
  return SENSOR_ERRORS.map(([, effects]) =>
    drives.map(({ road, seed, trip }) => {
      const reports = recordTrip(trip.motion, road.origin, effects, seed);
      const r = grade(exportLabsisCsv(reports, { name: 'x', seed, vehicle: VIRTUAL_CAR }));
      const { points } = reconstructKinematics(r.samplesIso);
      return compareWithTruth({ motion: trip.motion, reports }, road.origin, r.samplesIso, points);
    }));
}

/** The errors of the typical board in one line. */
function describeTypical(byRoad: TripErrors[][][]): string {
  const e = byRoad.flatMap((road) => road[SENSOR_ERRORS.findIndex(([name]) => name === 'typical board')]!);
  const of = (key: keyof TripErrors): number => mean(e.map((x) => Math.abs(x[key])));
  return `${(of('speedMs') * 3.6).toFixed(1)} km/h, ${of('accelLatG').toFixed(2)} g, ${of('headingDeg').toFixed(1)}° of heading and ${of('positionM').toFixed(1)} m`;
}

function writeErrors(byRoad: TripErrors[][][]): string {
  const rows = SENSOR_ERRORS.map(([name], k) => {
    const e = byRoad.flatMap((road) => road[k]!);
    const of = (key: keyof TripErrors, digits: number, scale = 1): string =>
      (mean(e.map((x) => Math.abs(x[key]))) * scale).toFixed(digits);
    return [
      name, of('speedMs', 2, 3.6), of('distancePct', 2), of('accelLonG', 3), of('accelLatG', 3),
      of('accelVertG', 3), of('yawRateDps', 2), of('headingDeg', 1), of('positionM', 2),
    ];
  });
  const count = byRoad.flatMap((road) => road[0]!).length;
  return `## 4. How far is each value from the truth?

**Without sensor errors the app recovers the truth, and with a typical board it stays close enough for everything but bumps and small differences between drivers.**

- **Speed and distance** are exact without errors. The delay of the GPS costs under 1 km/h, and the steps of the firmware almost nothing. A tunnel is the worst case for the speed, which is then a straight line between its two ends. A recording gap takes its distance away, on purpose.
- **Acceleration** is off by about 0.013 g along and across the road even with a perfect board. Along the road that is the slope tracker, which needs about 8 s to follow a new slope. Until then a change of 8% in the slope reads as 0.08 g. Across the road it is the lean of the body, about 9% of the cornering. A typical board gives about 0.02 g.
- **Vertical acceleration** keeps the offset of the sensor, about 0.05 g, because no calibration takes it out.
- **Heading** is off by about 0.6° without errors, 0.8° with a typical board and 1.4° with a tunnel and a gap as well. **Position** is as good as the GPS, about 3 m.
- Each error alone changes only what it should.

${count * rows.length} trips: the same ${count} drives (${PROFILES.length} drivers, ${Object.keys(ROADS).length} roads, ${DRIVE_SEEDS.length} seeds) for each row. Mean over the trips of the RMS error of each trip; for the distance, of the error of the whole trip without its sign. Accelerations and yaw rate are compared with the mean of the true ones over the same 200 ms.

${table(['Error of the board', 'Speed (km/h)', 'Distance (%)', 'Along (g)', 'Across (g)', 'Vertical (g)', 'Yaw rate (°/s)', 'Heading (°)', 'Position (m)'], rows)}
`;
}

// ---------------------------------------------------------------------------
// The document
// ---------------------------------------------------------------------------

const PER_ROAD = { grades: gradeRoad, sweep: sweepRoad, causes: findCauses, errors: measureOnRoad };
const ONCE = { bumps: crossBumps, bumpLimits: findBumpLimits };

interface Done {
  result: unknown;
  trips: number;
}

/** Runs one part of the study, named like "grades town" or "bumps". */
function runPart(part: string): Done {
  tripCount = 0;
  const [kind = '', roadName, seedIndex] = part.split(' ');
  const run = (): unknown => {
    if (!roadName) return ONCE[kind as keyof typeof ONCE]();
    if (kind === 'mounting') return mountOnRoad(roadName, Number(seedIndex));
    return PER_ROAD[kind as keyof typeof PER_ROAD](roadName);
  };
  const result = run();
  return { result, trips: tripCount };
}

/** Spreads the parts over the processor. The results do not depend on how many run at once. */
async function runParts(parts: readonly string[]): Promise<Map<string, Done>> {
  const waiting = [...parts];
  const done = new Map<string, Done>();
  const workers = Math.max(1, Math.min(8, availableParallelism() - 1, parts.length));
  await Promise.all(
    Array.from({ length: workers }, () => new Promise<void>((finish, fail) => {
      const worker = new Worker(new URL(import.meta.url));
      let part: string | undefined;
      const next = (): void => {
        part = waiting.shift();
        if (part !== undefined) worker.postMessage(part);
        else void worker.terminate().then(() => finish());
      };
      worker.on('message', (value: Done) => {
        if (part !== undefined) done.set(part, value);
        next();
      });
      worker.on('error', fail);
      next();
    })),
  );
  return done;
}

async function writeStudy(): Promise<void> {
  const startedMs = Date.now();
  const roads = Object.keys(ROADS);
  // The longest road has the longest parts, so those start first
  const mountings = roads.flatMap((name) => DRIVE_SEEDS.map((i) => `mounting ${name} ${i}`));
  const parts = [...mountings.reverse(), ...Object.keys(PER_ROAD).flatMap((kind) => roads.map((name) => `${kind} ${name}`)), ...Object.keys(ONCE)];
  const done = await runParts(parts);
  const perRoad = <T>(kind: keyof typeof PER_ROAD): Record<string, T> =>
    Object.fromEntries(roads.map((name) => [name, done.get(`${kind} ${name}`)!.result as T]));
  const bumps = done.get('bumps')!;
  const bumpLimits = done.get('bumpLimits')!;
  const trips = [...done.values()].reduce((sum, d) => sum + d.trips, 0);

  const sections = [
    INTRODUCTION(trips, describeTypical(Object.values(perRoad<ReturnType<typeof measureOnRoad>>('errors')))),
    writeProfiles(perRoad('grades'), perRoad('sweep'), Object.values(perRoad<ReturnType<typeof findCauses>>('causes'))),
    writeBumps(bumps.result as ReturnType<typeof crossBumps>, bumpLimits.result as string[][], bumps.trips + bumpLimits.trips),
    writeMounting(mountings.map((part) => done.get(part)!.result as ReturnType<typeof mountOnRoad>)),
    writeErrors(Object.values(perRoad<ReturnType<typeof measureOnRoad>>('errors'))),
    LIMITS,
  ];
  writeFileSync(resolve(process.cwd(), 'docs/VIRTUAL_STUDY.md'), sections.join('\n'));
  console.log(`${trips} trips graded in ${((Date.now() - startedMs) / 1000).toFixed(0)} s: docs/VIRTUAL_STUDY.md`);
}

const INTRODUCTION = (trips: number, typical: string): string => `# What the app can and cannot tell: a study with virtual trips

Written by \`node scripts/virtualStudy.ts\` from ${trips} graded trips. Do not edit it by hand.

Nobody drove these trips. A program makes the road and the driver, so the true motion is known at every moment. A virtual copy of the circuit board records it, a copy of LABSIS exports the CSV, and the app processes that like any other file.

**What this study tests:** the measurement chain, from the sensors to the grade, and whether the grade is consistent with itself. **What it does not test:** whether the thresholds are right, and whether real drivers behave like these. Real drives with a label are still needed for that (issue 35), and grades stay provisional until then.

| Question | Answer |
| --- | --- |
| 1. Does the score separate calm, brisk and aggressive? | Aggressive from the others, in nearly every pair. Calm from brisk almost only through false alarms. |
| 2. How much of a speed bump survives the average of 200 ms? | About 40% at 40 km/h. The app reports no bump of a normal size. |
| 3. What tilt and GPS delay change the grade? | With LABSIS, turning the board by 20° costs up to 16 points and a delay of 2 s up to 8; up to 5° of tilt or rotation stays within 5. Without calibration, 2° of tilt already costs several. |
| 4. How far is each value from the truth? | With a typical board: ${typical}. |

**The drivers** were set from published values before any grade was calculated, and those values were not changed afterwards. The code of the driver was corrected once later, after the first results: the calm driver crawled down slopes, because holding the car on the slope counted as braking. The study with the code from before that gave the same conclusions. The shares are of all the grip of a dry road (0.95 g).

${table(['Driver', 'Accelerating', 'Braking', 'Cornering', 'Cruising, of the speed limit', 'Over a bump', 'From'], [
  ['calm', DRIVER_PROFILES.calm, 'the "cautious" setting of a simulation in [Bae et al. 2020](https://arxiv.org/abs/2001.03908) ¹'],
  ['brisk', DRIVER_PROFILES.brisk, 'their "typical aggressive driver" setting, close to what 24 ordinary drivers reached in [Bosetti et al. 2014](https://doi.org/10.1007/s12544-013-0120-2) ¹'],
  ['aggressive', DRIVER_PROFILES.aggressive, 'the largest values measured in human driving that these two papers quote (Moon, Reymond) ²'],
].map(([name, p, from]) => {
  const d = p as DriverProfile;
  const share = (x: number): string => `${(x * 100).toFixed(0)}% (${(x * 0.95).toFixed(2)} g)`;
  return [name as string, share(d.accelShare), share(d.brakeShare), share(d.cornerShare), `${(d.cruiseShare * 100).toFixed(0)}%`, `${(d.bumpMs * 3.6).toFixed(0)} km/h`, from as string];
}))}

The names are a choice: what one paper calls aggressive is "brisk" here. The settings of Bae et al. are targets for a simulated self-driving car, not measurements of drivers. The table of shares in part 1 does not depend on any of this. The speeds over bumps are from British measurements ([TAL 2/96](https://tsrgd.co.uk/pdf/tal/1996/tal-2-96.pdf) ²). The cruising speeds have no source for a single driver.

The shares are what the driver aims for, not a ceiling. They vary by 10% (one standard deviation, at most 30%) from one stretch between stops to the next, and the end of a stop can add about a tenth more. So the brisk driver, who aims for 0.26 g, sometimes brakes with almost 0.4 g.

¹ Read only in the parts that hold these values. ² Not read: known through the papers that quote it, or through a search summary. The same goes for Green 2000 (reaction time), ETSC PIN Flash 36 (speeding), Gillespie (springs of the car) and the data sheets of the two sensors. Check them before quoting them.

**The roads:**

${Object.entries(ROADS).map(([name, { text, road }]) => `- **${name}**, ${(road.lengthM / 1000).toFixed(1)} km: ${text}.`).join('\n')}

**The board** has these errors when it is "typical": the noise of the recorded trips, offsets of ${TYPICAL_EFFECTS.imuOffset.accelG * 1000} mg and ${TYPICAL_EFFECTS.imuOffset.gyroDps} °/s, a scale off by ${TYPICAL_EFFECTS.imuScale * 100}%, the steps of the sensor and the firmware, a tilt of ${TYPICAL_EFFECTS.tiltDeg.roll}° to the side, ${TYPICAL_EFFECTS.tiltDeg.pitch}° forward and ${TYPICAL_EFFECTS.tiltDeg.yaw}° about the vertical, a GPS drift of ${TYPICAL_EFFECTS.gpsDriftM} m on each axis, a GPS speed ${TYPICAL_EFFECTS.gpsSpeedDelaySec} s late, and one repeated time in 1,000 rows. The sources are in \`src/core/virtualPcb.ts\`.
`;

const LIMITS = `## Limits of this study

- The car is one family car (1,475 kg with the driver, 150 hp), dry road, on default tyres.
- No traffic, gear changes, sideslip, wind, potholes or engine vibration beyond the recorded noise. Real driving is less regular, so real scores will spread more.
- The noise comes from the changes between rows of the recorded trips. That holds some real motion too, so it is rather too high.
- How far a board is turned about the vertical (3°) is an assumption. The recorded trips do not show it.
- The copy of LABSIS gives back every calculated column of both recorded trips to the last decimal, apart from the Kamm index, which needs the limits of that car. What it writes without a GPS fix is an assumption: position and speed 0, as the firmware sends them, and the last heading.
- The body lean of 5° per g is the estimate of the app for a family car, not a measurement.
- A perfect sensor in a parked car repeats itself, and the app then withholds the grade as if the sensor were stuck. So graded trips always have at least some IMU noise.
`;

function writeTrip(file: string, roadName = 'town', profileName = 'brisk', seed = '1'): void {
  const road = ROADS[roadName]?.road;
  const profile = PROFILES.find((p) => p.name === profileName);
  if (!road || !profile) {
    console.error(`Roads: ${Object.keys(ROADS).join(', ')}. Drivers: ${PROFILES.map((p) => p.name).join(', ')}.`);
    process.exit(1);
  }
  writeFileSync(resolve(process.cwd(), file), makeVirtualTrip({ roadName, road, profile, seed: Number(seed), effects: TYPICAL_EFFECTS }).csv);
}

if (!isMainThread) {
  parentPort!.on('message', (part: string) => parentPort!.postMessage(runPart(part)));
} else {
  const [command, file, ...rest] = process.argv.slice(2);
  if (command === 'csv' && file) writeTrip(file, ...rest);
  else await writeStudy();
}
