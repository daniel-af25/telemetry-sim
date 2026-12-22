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
  type ScoredSample,
} from '../src/core/scoring.ts';
import {
  createRandom,
  ERROR_SOURCES,
  estimateScoreUncertainty,
  findInterval,
  perturbSamples,
  varyCar,
  type ScoreUncertainty,
  type UncertaintyInput,
} from '../src/core/scoreUncertainty.ts';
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
function grade(samples: ScoredSample[], specs: ResolvedVehicleSpecs = KNOWN_CAR): UncertaintyInput {
  const totalDistanceKm = samples.reduce((sum, s) => sum + s.speedMs * s.dtSec, 0) / 1000;
  const movingDurationSec = samples.filter((s) => s.speedMs > 2 / 3.6).length * 0.2;
  const incidents = detectIncidents(samples, computeDynamicKammLimits(specs, 'road'));
  const pillars = computeDrivingSkillPillars(
    samples,
    incidents,
    computeEffectiveDistanceKm(totalDistanceKm, movingDurationSec),
  );
  return {
    samplesIso: samples,
    vehicleSpecs: specs,
    pillars,
    tripMode: 'road',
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

  it('holds the true score of at least 90 % of the recordings', () => {
    let recordings = 0;
    let held = 0;
    for (const vigour of [0.33, 0.38, 0.45]) {
      for (let i = 0; i < 16; i++) {
        const truth = makeDrive(100 + i, vigour);
        const trueScore = grade(truth).summary.finalScore;
        // A recording is the truth with one set of errors
        const recorded = truth.map((sample) => ({ ...sample }));
        const random = createRandom(500 + i, 0);
        perturbSamples(truth, recorded, random, ERROR_SOURCES, -1);
        const { interval } = estimate(grade(recorded, varyCar(KNOWN_CAR, random, -1)), { seed: i });
        recordings += 1;
        if (trueScore >= interval.low && trueScore <= interval.high) held += 1;
      }
    }
    expect(held / recordings).toBeGreaterThanOrEqual(0.9);
  });
});

describe('findInterval', () => {
  it('is one-sided at 100 and always contains the score', () => {
    expect(findInterval(100, [100, 100, 98, 96, 100])).toEqual({ low: 96, high: 100 });
    for (const repeated of [[80, 82, 84], [60, 62, 64], [71, 72, 73]]) {
      const { low, high } = findInterval(72, repeated);
      expect(low).toBeLessThanOrEqual(72);
      expect(high).toBeGreaterThanOrEqual(72);
    }
  });

  it('does not go below the lowest score there is', () => {
    expect(findInterval(25, [30, 35, 40], 21).low).toBe(21);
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
