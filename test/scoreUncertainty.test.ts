/**
 * Issue #90: the margin of error of the grade (`src/core/scoreUncertainty.ts`) and the way the worker
 * calculates it.
 *
 * Run:
 *   npx vitest run test/scoreUncertainty.test.ts
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { computeDynamicKammLimits } from '../src/core/kamm.ts';
import { runTelemetryPipeline } from '../src/core/pipeline.ts';
import {
  computeDrivingSkillPillars,
  computeEffectiveDistanceKm,
  computeOverallScore,
  detectIncidents,
  SCORING_VERSION,
  type Incident,
  type ScoredSample,
} from '../src/core/scoring.ts';
import {
  createRandom,
  ERROR_SOURCES,
  estimateScoreUncertainty,
  findInterval,
  perturbSamples,
  varyCar,
  type ErrorSource,
  type ScoreUncertainty,
  type UncertaintyInput,
} from '../src/core/scoreUncertainty.ts';
import type { TripMode } from '../src/core/types.ts';
import { resolveVehicleSpecs, type ResolvedVehicleSpecs } from '../src/core/vehicleSpecs.ts';
import type { ScoreUncertaintyResponse } from '../src/workers/protocol.ts';
import { createUncertaintyRunner } from '../src/workers/telemetry.worker.ts';
import { makeDrive } from './fixtures/drives.ts';

const KNOWN_CAR = resolveVehicleSpecs(null, { payloadKg: 75 }, null, {
  curbMassKg: 1500,
  powerHp: 150,
  match: {
    segment: 'Compact',
    body_style: 'Hatchback',
    drivetrain: 'FWD',
    tire_size: '205/55 R16',
  },
});
const FAST = { repetitions: 100, sourceRepetitions: 0 };

/** Grades samples by the real rules, as the pipeline does. */
function grade(
  samples: ScoredSample[],
  specs: ResolvedVehicleSpecs = KNOWN_CAR,
  tripMode: TripMode = 'road',
): UncertaintyInput {
  const totalDistanceKm = samples.reduce((sum, s) => sum + s.speedMs * s.dtSec, 0) / 1000;
  const movingDurationSec = samples.filter((s) => s.speedMs > 2 / 3.6).length * 0.2;
  const incidents = detectIncidents(samples, computeDynamicKammLimits(specs, tripMode));
  const pillars = computeDrivingSkillPillars(
    samples,
    incidents,
    computeEffectiveDistanceKm(totalDistanceKm, movingDurationSec),
  );
  return {
    samplesIso: samples,
    vehicleSpecs: specs,
    pillars,
    tripMode,
    summary: {
      isSufficientData: true,
      finalScore: computeOverallScore(pillars).score,
      totalDistanceKm,
      movingDurationSec,
    },
  };
}

const width = ({ interval }: ScoreUncertainty): number => interval.high - interval.low;
const estimate = (input: UncertaintyInput, options = {}): ScoreUncertainty =>
  estimateScoreUncertainty(input, { ...FAST, ...options })!;

describe('the margin of a grade', () => {
  it('is the present grade when every error is zero', () => {
    for (const vigour of [0.2, 0.4, 0.5]) {
      const input = grade(makeDrive(1, vigour));
      const score = input.summary.finalScore;
      const result = estimate(input, { amplitude: 0, repetitions: 5, sourceRepetitions: 2 });
      expect(result.interval).toEqual({ low: score, high: score });
      expect(result.pillars).toEqual(input.pillars.map((p) => ({ low: p.score, high: p.score })));
      expect(result.gradeProbabilities.filter((g) => g.probability > 0)).toEqual([
        { grade: computeOverallScore(input.pillars).grade, probability: 1 },
      ]);
      expect(result.mainSource).toBeNull();
    }
  });

  it('never gets narrower with larger errors, beyond 2 points of statistical error', () => {
    for (const vigour of [0.3, 0.38, 0.45]) {
      const input = grade(makeDrive(2, vigour));
      const widths = [0, 0.5, 1, 1.5].map((amplitude) => width(estimate(input, { amplitude })));
      for (let i = 1; i < widths.length; i++) {
        expect(widths[i]).toBeGreaterThanOrEqual(widths[i - 1]! - 2);
      }
      expect(widths[3]).toBeGreaterThan(widths[0]!);
    }
  });

  it('is wider for a trip close to a threshold than for one far from it', () => {
    const far = estimate(grade(makeDrive(3, 0.15)));
    const close = estimate(grade(makeDrive(3, 0.38)));
    expect(width(far)).toBe(0);
    expect(width(close)).toBeGreaterThan(5);
  });

  it('does not exist without a grade', () => {
    const input = grade(makeDrive(1, 0.4));
    input.summary = { ...input.summary, isSufficientData: false };
    expect(estimateScoreUncertainty(input)).toBeNull();
  });

  it('is always the same, and moves by at most 4 points with another seed', () => {
    const input = grade(makeDrive(4, 0.38));
    const results = [1, 2, 3, 4, 5].map((seed) => estimate(input, { seed, repetitions: 400 }));
    expect(estimate(input, { seed: 1, repetitions: 400 })).toEqual(results[0]);
    for (const end of ['low', 'high'] as const) {
      const bounds = results.map(({ interval }) => interval[end]);
      expect(Math.max(...bounds) - Math.min(...bounds)).toBeLessThanOrEqual(4);
    }
  });

  it('leaves the trip and the grade as they are', () => {
    const input = grade(makeDrive(5, 0.4));
    const before = structuredClone(input);
    const result = estimate(input);
    expect(input).toEqual(before);
    expect(result.score).toBe(input.summary.finalScore);
    const total = result.gradeProbabilities.reduce((sum, g) => sum + g.probability, 0);
    expect(total).toBeCloseTo(1, 9);
  });

  it('names the source with the largest effect', () => {
    const unknownCar = resolveVehicleSpecs(null, null, null);
    const input = grade(makeDrive(6, 0.4), unknownCar);
    expect(estimate(input, { sourceRepetitions: 40 }).mainSource).toBe('car');
  });

  it('uses the limits of competition mode for a grade of that mode', () => {
    const drive = makeDrive(1, 0.5);
    const input = grade(drive, KNOWN_CAR, 'competition');
    const { finalScore } = input.summary;
    expect(finalScore).toBeGreaterThan(grade(drive).summary.finalScore);
    const { interval } = estimate(input, { amplitude: 0, repetitions: 5 });
    expect(interval).toEqual({ low: finalScore, high: finalScore });
  });

  it('gives a better grade a chance too, although errors mostly lower the score', () => {
    const input = grade(makeDrive(4, 0.38));
    expect(computeOverallScore(input.pillars).grade).toBe('A');
    const { gradeProbabilities } = estimate(input, { repetitions: 400 });
    expect(gradeProbabilities[0]!.probability).toBeGreaterThan(0.1);
  });

  it('is not certain of a grade that is at its lowest', () => {
    const icy = { ...KNOWN_CAR, surfaceGrip: 0.25 };
    const input = grade(makeDrive(2, 0.12, 7200), icy);
    expect(input.pillars[0]!.score).toBe(20);
    // Errors that lower a pillar further do not show in its score, but they do here
    expect(estimate(input).pillars[0]!.high).toBeGreaterThan(50);
  });

  it('gives no probabilities that contradict the interval', () => {
    const gradeOf = (score: number) =>
      computeOverallScore([{ name: '', desc: '', score, grade: '', color: '' }]).grade;
    for (const vigour of [0.1, 0.12, 0.16, 0.2]) {
      const input = grade(makeDrive(2, vigour), { ...KNOWN_CAR, surfaceGrip: 0.4 });
      const { interval, gradeProbabilities } = estimate(input);
      for (const { grade: letter, probability } of gradeProbabilities) {
        const all = Array.from({ length: 101 }, (_, score) => score);
        const isInside = all.some(
          (score) => score >= interval.low && score <= interval.high && gradeOf(score) === letter,
        );
        if (isInside) expect(probability).toBeGreaterThanOrEqual(0.01);
        else expect(probability).toBeLessThanOrEqual(0.1);
      }
    }
  });

  it.each([0.33, 0.38, 0.45])(
    'holds the true score of nine in ten recordings, with typical peaks of %f g',
    (vigour) => {
      const recordings = 16;
      let held = 0;
      for (let i = 0; i < recordings; i++) {
        const truth = makeDrive(100 + i, vigour);
        const trueScore = grade(truth).summary.finalScore;
        // A recording is the truth with one set of errors
        const recorded = truth.map((sample) => ({ ...sample }));
        const random = createRandom(500 + i, 0);
        perturbSamples(truth, recorded, random, ERROR_SOURCES, -1);
        const { interval } = estimate(grade(recorded, varyCar(KNOWN_CAR, random, -1)), { seed: i });
        if (trueScore >= interval.low && trueScore <= interval.high) held += 1;
      }
      expect(held / recordings).toBeGreaterThanOrEqual(0.9);
    },
    20_000,
  );
});

describe('findInterval', () => {
  it('is one-sided at 100 and always contains the score', () => {
    expect(findInterval(100, [100, 100, 98, 96, 100], [100, 100])).toEqual({ low: 96, high: 100 });
    for (const values of [[80, 82, 84], [60, 62, 64], [71, 72, 73]]) {
      const { low, high } = findInterval(72, values, values);
      expect(low).toBeLessThanOrEqual(72);
      expect(high).toBeGreaterThanOrEqual(72);
    }
  });

  it('reaches twice as far up as the repetitions fall, and as far down as the mirror image', () => {
    expect(findInterval(80, [73, 75, 77], [82, 85]).high).toBe(94);
    expect(findInterval(80, [82, 85, 88], [72, 76]).low).toBe(72);
  });
});

describe('each error', () => {
  const still = makeDrive(1, 0.2).map((sample) => ({ ...sample, ax: 0, ay: 0 }));
  const lateral = (source: ErrorSource): number[] => {
    const out = still.map((sample) => ({ ...sample }));
    perturbSamples(still, out, createRandom(3, 0), [source], 1);
    return out.map((sample) => sample.ay / 9.80665);
  };
  const mean = (values: number[]): number => values.reduce((a, b) => a + b, 0) / values.length;
  const spread = (values: number[]): number =>
    Math.sqrt(mean(values.map((value) => (value - mean(values)) ** 2)));
  const steps = (values: number[]): number[] => values.slice(1).map((v, i) => v - values[i]!);

  it('noise is new in every row', () => {
    expect(spread(lateral('noise'))).toBeCloseTo(0.003, 3);
    expect(spread(steps(lateral('noise')))).toBeCloseTo(0.003 * Math.SQRT2, 3);
  });

  it('an offset is the same for the whole trip', () => {
    expect(mean(lateral('offset'))).not.toBe(0);
    expect(spread(lateral('offset'))).toBeLessThan(1e-9);
  });

  it('tilt has a constant part and a slow drift', () => {
    const trips = Array.from({ length: 60 }, (_, i) => {
      const out = still.map((sample) => ({ ...sample }));
      perturbSamples(still, out, createRandom(9, i), ['tilt'], 1);
      return out.map((sample) => sample.ay / 9.80665);
    });
    // The constant part of 0.027 g, with little left of the drift in the mean of 6 minutes
    expect(spread(trips.map(mean))).toBeGreaterThan(0.02);
    expect(spread(trips.map(mean))).toBeLessThan(0.036);
    const within = mean(trips.map(spread));
    expect(within).toBeGreaterThan(0.018);
    expect(within).toBeLessThan(0.03);
    expect(mean(trips.map((trip) => spread(steps(trip))))).toBeLessThan(within / 5);
  });
});

describe('values of the car', () => {
  it('keeps every value that the user typed', () => {
    const typed = resolveVehicleSpecs(
      null,
      null,
      { curbMassKg: 1500, powerHp: 150, payloadKg: 80, tireSize: '225/45 R17', wheelbaseL: 2.6 },
      null,
    );
    expect(varyCar(typed, createRandom(1, 1), 1)).toEqual(typed);
  });

  it('varies a default much more than a known value, and never the grip of the road', () => {
    const spread = (specs: ResolvedVehicleSpecs): number => {
      const all = Array.from({ length: 200 }, (_, i) => varyCar(specs, createRandom(1, i), 1));
      expect(new Set(all.map((s) => s.surfaceGrip))).toEqual(new Set([specs.surfaceGrip]));
      const masses = all.map((s) => s.curbMassKg / specs.curbMassKg);
      return Math.max(...masses) - Math.min(...masses);
    };
    expect(spread(resolveVehicleSpecs(null, null, null))).toBeGreaterThan(5 * spread(KNOWN_CAR));
  });
});

describe('the calculation in the worker', () => {
  function setup() {
    const answers: ScoreUncertaintyResponse[] = [];
    const slices: Array<() => void> = [];
    const runner = createUncertaintyRunner((a) => answers.push(a), (s) => slices.push(s), 1);
    /** Runs what is waiting, as the event loop would. */
    const drain = () => {
      let count = 0;
      for (let slice = slices.shift(); slice; slice = slices.shift(), count++) slice();
      return count;
    };
    return { answers, slices, runner, drain };
  }

  it('works in slices after the trip was sent, and answers once', () => {
    const { answers, runner, drain } = setup();
    const input = grade(makeDrive(1, 0.38));
    runner.start('primary-1', input);
    expect(answers).toEqual([]);
    expect(drain()).toBeGreaterThan(1);
    expect(answers).toEqual([
      {
        type: 'SCORE_UNCERTAINTY',
        requestId: 'primary-1',
        uncertainty: estimateScoreUncertainty(input),
      },
    ]);
  });

  it('never answers for a grade that was replaced, also when the new one has none', () => {
    const { answers, slices, runner, drain } = setup();
    const input = grade(makeDrive(1, 0.38));
    runner.start('primary-1', input);
    slices.shift()!();
    runner.start('primary-2', input);
    drain();
    expect(answers.map((a) => a.requestId)).toEqual(['primary-2']);

    runner.start('primary-3', input);
    slices.shift()!();
    runner.start('primary-4', {
      ...input,
      summary: { ...input.summary, isSufficientData: false },
    });
    drain();
    expect(answers).toHaveLength(1);
  });

  it('says so when the calculation fails', () => {
    const { answers, runner, drain } = setup();
    const broken = { ...grade(makeDrive(1, 0.3)), vehicleSpecs: null as never };
    runner.start('primary-1', broken);
    drain();
    expect(answers).toEqual([
      { type: 'SCORE_UNCERTAINTY', requestId: 'primary-1', uncertainty: null },
    ]);
  });
});

describe('the recorded trips', () => {
  for (const id of ['172131', '175207']) {
    const file = resolve(process.cwd(), `tmp/csv/session_TRIP_20261117_${id}_telemetry.csv`);
    it.skipIf(!existsSync(file))(`${id} keeps its grade of 100, with a one-sided margin`, () => {
      const result = runTelemetryPipeline(readFileSync(file, 'utf-8'), { tripMode: 'road' });
      expect(result.summary.finalScore).toBe(100);
      expect(result.incidents).toHaveLength(0);
      const { interval } = estimate({ ...result, tripMode: 'road' });
      expect(interval.high).toBe(100);
      expect(interval.low).toBeLessThan(100);
    });
  }
});

describe('the pillars without their lowest score', () => {
  it('are only given when asked for: every grade keeps the rules of v2.3', () => {
    const samples = makeDrive(2, 0.5);
    const { pillars } = grade(samples);
    const many = Array.from({ length: 60 }, (_, i) => ({
      category: (['lateral', 'braking', 'slip', 'bump', 'acceleration'] as const)[i % 5]!,
      points: 7,
    })) as Incident[];
    const usual = computeDrivingSkillPillars(samples, many, 5);
    expect(usual.map((p) => p.score)).toEqual([20, 20, 20, 20, 25]);
    expect(computeDrivingSkillPillars(samples, many, 5, true)).toEqual(usual);
    const free = computeDrivingSkillPillars(samples, many, 5, false).map((p) => p.score);
    expect(Math.max(...free)).toBeLessThan(0);
    expect(SCORING_VERSION).toBe('v2.3');
    expect(pillars.every((p) => p.score >= 20 && p.score <= 100)).toBe(true);
  });
});
