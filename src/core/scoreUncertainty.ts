/**
 * Margin of error of a grade. The evaluation of `kamm.ts` and `scoring.ts` is repeated on the same
 * trip with small plausible errors taken out of it, each repetition being one trip that could have
 * given this recording. The rules of the grade are not copied here, and the grade never changes.
 *
 * The margin covers the measurement: sensors and unmeasured values of the car. It says nothing about
 * the scoring rules, their thresholds or the grip of the road, which is a setting of the user.
 *
 * Errors are applied to the calibrated samples, so what the calibration removed is not counted again.
 *
 * Tests:
 *   npx vitest run test/scoreUncertainty.test.ts
 */
import { computeDynamicKammLimits, calculateTireRadius, parseAverageTireWidthMm } from './kamm.ts';
import type { TelemetryPipelineResult } from './pipeline.ts';
import {
  computeDrivingSkillPillars,
  computeEffectiveDistanceKm,
  computeOverallScore,
  detectIncidents,
  PILLAR_CATEGORY_MAP,
  type Incident,
  type OverallScoreResult,
  type ScoredSample,
} from './scoring.ts';
import type { TripMode } from './types.ts';
import type { ResolvedVehicleSpecs, ValueSource } from './vehicleSpecs.ts';

const GRAVITY_MS2 = 9.80665;
const DEG_TO_RAD = Math.PI / 180;
const MM_PER_INCH = 25.4;

export type ErrorSource = 'noise' | 'offset' | 'scale' | 'tilt' | 'speed' | 'car';
export const ERROR_SOURCES: readonly ErrorSource[] = [
  'noise',
  'offset',
  'scale',
  'tilt',
  'speed',
  'car',
];

/**
 * One standard deviation of each error, unless it says otherwise.
 *
 * MPU-6050 values: product specification PS-MPU-6000A-00 rev. 3.3, sections 6.1 and 6.2. A typical
 * value (accelerometer) is taken as one standard deviation, and a minimum and maximum (gyroscope) as
 * an even spread. "Measured" is on the two recorded trips, with the LABSIS compensation.
 */
export const ERROR_SIZES = {
  /**
   * Measured from row to row over 18 stops of at least 5 s, engine and passengers included: the
   * median stop has 0.003 g, 0.1 °/s of yaw and 0.3 °/s of pitch. The sensor alone would give
   * 0.0006 g (400 µg/√Hz over the 2.5 Hz that an average of 200 ms lets through), which is also what
   * the quietest stops have.
   */
  noiseG: 0.003,
  noiseYawDps: 0.1,
  noisePitchDps: 0.3,
  /** Zero-g change of ±35 mg over 0 to 70 °C, for a board 10 °C away from the calibration. */
  offsetXyG: 0.005,
  /** No calibration touches this axis. Measured at rest: 0.966 g on both trips instead of 1 g. */
  offsetZG: 0.034,
  /** Measured at rest, after the calibration: the mean of a stop differs from 0 by about this. */
  offsetYawDps: 0.1,
  offsetPitchDps: 0.2,
  /** ±3 % typical, one value per axis. */
  scaleAccel: 0.03,
  /** ±3 % at most. */
  scaleGyro: 0.03 / Math.sqrt(3),
  /**
   * What the calibration left of the roll of the board. Measured as the mean of `ay - u * omega` while
   * driving: 0.018 g and -0.034 g, which is 1.5°. Of the pitch it leaves 0.002 g.
   */
  rollRad: 0.027,
  pitchRad: 0.002,
  /** Board turned on the floor. Measured as the share of `ax` that shows up in `ay`: 0.022, -0.036. */
  yawRad: 0.03,
  /**
   * Slope and camber of the road that the calibration did not follow. Measured as the spread of the
   * means over 10 s of `ax - du/dt` (0.031 and 0.026 g) and `ay - u * omega` (0.018 and 0.030 g). The
   * means of neighbouring 10 s are correlated by 0.4 to 0.9, about what a drift over 20 s gives.
   */
  slopeRad: 0.027,
  driftSec: 20,
  /** u-blox NEO-6 data sheet GPS.G6-HW-09005: 0.1 m/s for half of the readings. */
  speedMs: 0.15,
  /** GPS speed is late by 0.1 to 0.3 s (finding A-32): an even spread, always late. */
  speedLagSec: [0.1, 0.3],
  /**
   * Mass and power of a car that is known. A catalog mass may or may not include the driver of 75 kg
   * of Regulation (EU) 1230/2012, and UN Regulation 85 allows 5 % of the power.
   */
  knownMassKg: 75 / Math.sqrt(12),
  knownPower: 0.05 / Math.sqrt(3),
  /** Tires of a known car: spread between the versions of one model in the catalog (since 2005). */
  knownTireWidth: 0.03,
  knownTireRadius: 0.008,
  /** Default values: distance to them (as a logarithm) of the cars of the catalog since 2005. */
  defaultMass: 0.25,
  defaultPower: 0.55,
  defaultTireWidth: 0.13,
  defaultTireRadius: 0.085,
  /** Typed in LABSIS as the weight of the people: 7 kg of luggage each, as in the same regulation. */
  typedPayloadKg: 7,
  /** Nobody said who was in the car: the recorded trips have 75 and 150 kg. */
  defaultPayloadKg: 37.5,
} as const;

/** The most common classes of the catalog since 2005, for a car of unknown class. */
const CAR_CLASSES = [
  { share: 0.2, segment: 'Compact', bodyStyle: 'Hatchback', drivetrain: 'FWD' },
  { share: 0.2, segment: 'Medium SUV', bodyStyle: 'SUV', drivetrain: 'AWD' },
  { share: 0.15, segment: 'Small', bodyStyle: 'Hatchback', drivetrain: 'FWD' },
  { share: 0.15, segment: 'Medium', bodyStyle: 'Wagon', drivetrain: 'FWD' },
  { share: 0.15, segment: 'Medium Premium', bodyStyle: 'Sedan', drivetrain: 'RWD' },
  { share: 0.15, segment: 'Coupe', bodyStyle: 'Coupé', drivetrain: 'RWD' },
] as const;

export const GRADES: ReadonlyArray<OverallScoreResult['grade']> = ['A+', 'A', 'B', 'C', 'D'];

/** Repetitions with every error at once, and with each source on its own to find the main one. */
export const REPETITIONS = 400;
export const SOURCE_REPETITIONS = 100;
const DEFAULT_SEED = 90;
/** Share of the repetitions inside the interval. */
export const CONFIDENCE = 0.9;
/** Found by the coverage on trips with a known truth: see `findInterval` and the README. */
const UPWARD_REACH = 2;
/** A grade inside the interval with less than this is a contradiction. */
const MIN_GRADE_SHARE = 0.01;

export interface ScoreInterval {
  low: number;
  high: number;
}

export interface ScoreUncertainty {
  /** The grade on screen, which the interval always contains. */
  score: number;
  interval: ScoreInterval;
  /** In the order of the pillars. */
  pillars: ScoreInterval[];
  /** Empty when they are too uncertain to show. */
  gradeProbabilities: Array<{ grade: OverallScoreResult['grade']; probability: number }>;
  /** `null` when the interval has no width. */
  mainSource: ErrorSource | null;
  repetitions: number;
}

export type UncertaintyInput = Pick<
  TelemetryPipelineResult,
  'samplesIso' | 'vehicleSpecs' | 'pillars'
> & {
  tripMode: TripMode;
  summary: Pick<
    TelemetryPipelineResult['summary'],
    'isSufficientData' | 'finalScore' | 'totalDistanceKm' | 'movingDurationSec'
  >;
};

export interface UncertaintyOptions {
  repetitions?: number;
  sourceRepetitions?: number;
  seed?: number;
  /** Multiplies every error. */
  amplitude?: number;
}

/** The scores of the pillars, in their order. */
type Pillars = number[];

export interface UncertaintyJob {
  /** Does one repetition. `true` when it was the last one. */
  step(): boolean;
  /** `null` until the last repetition. */
  result(): ScoreUncertainty | null;
}

/** Repeats the evaluation step by step, so that a worker can stop in between. */
export function createUncertaintyJob(
  input: UncertaintyInput,
  options: UncertaintyOptions = {},
): UncertaintyJob | null {
  if (!input.summary.isSufficientData) return null;
  const { repetitions = REPETITIONS, sourceRepetitions = SOURCE_REPETITIONS } = options;
  const { seed = DEFAULT_SEED, amplitude = 1 } = options;
  const evaluate = createEvaluator(input);
  const shown = input.summary.finalScore;

  const lowest = findLowestPillars(input);
  const recorded = evaluate(createRandom(seed, 0), [], 0);
  const cut = (pillars: Pillars): Pillars =>
    pillars.map((score, k) => Math.max(lowest[k]!, Math.min(100, score)));
  /** As far on the other side of the recording, and further upwards: see `findInterval`. */
  const mirror = (pillars: Pillars): Pillars =>
    pillars.map((score, k) => {
      const distance = recorded[k]! - score;
      return recorded[k]! + (distance > 0 ? UPWARD_REACH : 1) * distance;
    });

  const together: Pillars[] = [];
  const alone = ERROR_SOURCES.map((source) => ({ source, sum: 0 }));
  const total = repetitions + (sourceRepetitions > 0 ? alone.length * sourceRepetitions : 0);
  let done = 0;

  return {
    step() {
      if (done < total) {
        if (done < repetitions) {
          together.push(evaluate(createRandom(seed, done), ERROR_SOURCES, amplitude));
        } else {
          const k = done - repetitions;
          const entry = alone[Math.floor(k / sourceRepetitions)]!;
          const pillars = evaluate(
            createRandom(seed, repetitions + (k % sourceRepetitions)),
            [entry.source],
            amplitude,
          );
          // With the mirror image, because a pillar at its lowest hides what lowers it further
          for (const side of [pillars, mirror(pillars)]) {
            entry.sum += Math.abs(toScore(cut(side)) - shown);
          }
        }
        done += 1;
      }
      return done >= total;
    },

    result() {
      if (done < total) return null;
      const repeated = together.map(cut);
      const mirrored = together.map((pillars) => cut(mirror(pillars)));
      const scores = repeated.map(toScore);
      const mirroredScores = mirrored.map(toScore);
      const interval = findInterval(shown, scores, mirroredScores);
      const main = alone.reduce((a, b) => (b.sum > a.sum ? b : a));
      return {
        score: shown,
        interval,
        pillars: input.pillars.map(({ score }, k) =>
          findInterval(
            score,
            repeated.map((pillars) => pillars[k]!),
            mirrored.map((pillars) => pillars[k]!),
          ),
        ),
        gradeProbabilities: findGradeProbabilities(interval, [...scores, ...mirroredScores]),
        mainSource: main.sum > 0 && interval.low < interval.high ? main.source : null,
        repetitions,
      };
    },
  };
}

/** The whole calculation at once. `null` for a trip without a grade. */
export function estimateScoreUncertainty(
  input: UncertaintyInput,
  options?: UncertaintyOptions,
): ScoreUncertainty | null {
  const job = createUncertaintyJob(input, options);
  while (job && !job.step());
  return job?.result() ?? null;
}

/**
 * The interval from the 5th to the 95th percentile, of the repetitions and of their mirror image,
 * whichever reaches further.
 *
 * The recording already holds one set of errors, and the repetitions add another. Both push quiet
 * driving over a threshold more often than they hide an incident, so the repetitions lie too low and
 * the percentiles alone often leave out the true score. How far they fall below the recording tells
 * how far the recording may have fallen below the truth. The first set of errors costs more than the
 * second one, because close events merge, so upwards that distance counts `UPWARD_REACH` times.
 *
 * The mirror image is taken of the pillars before their lowest score applies. A pillar that is at its
 * lowest in every repetition would otherwise look certain, however far the errors moved it.
 */
export function findInterval(
  score: number,
  repeated: readonly number[],
  mirrored: readonly number[],
): ScoreInterval {
  const tail = (1 - CONFIDENCE) / 2;
  const [p05 = score, p95 = score] = findPercentiles(repeated, tail);
  const [m05 = score, m95 = score] = findPercentiles(mirrored, tail);
  return {
    low: Math.min(score, p05, m05),
    high: Math.max(score, p95, m95, Math.min(100, score + UPWARD_REACH * (score - p05))),
  };
}

/** The lower and the upper one, both rounded outwards. */
function findPercentiles(values: readonly number[], tail: number): number[] {
  const sorted = [...values].sort((a, b) => a - b);
  const last = sorted.length - 1;
  return sorted.length === 0
    ? []
    : [sorted[Math.floor(tail * last)]!, sorted[Math.ceil((1 - tail) * last)]!];
}

/**
 * From the same scores as the interval. Empty when a grade inside the interval was hardly ever
 * reached: the two would contradict each other, and the probabilities are the weaker ones.
 */
function findGradeProbabilities(
  interval: ScoreInterval,
  scores: readonly number[],
): ScoreUncertainty['gradeProbabilities'] {
  const counts = new Map(GRADES.map((grade) => [grade, 0]));
  for (const score of scores) counts.set(toGrade(score), counts.get(toGrade(score))! + 1);
  const best = GRADES.indexOf(toGrade(interval.high));
  const worst = GRADES.indexOf(toGrade(interval.low));
  const inside = GRADES.slice(best, worst + 1);
  if (inside.some((grade) => counts.get(grade)! < MIN_GRADE_SHARE * scores.length)) return [];
  return GRADES.map((grade) => ({ grade, probability: counts.get(grade)! / scores.length }));
}

function rate(pillars: Pillars): OverallScoreResult {
  return computeOverallScore(
    pillars.map((score) => ({ name: '', desc: '', score, grade: '', color: '' })),
  );
}
const toScore = (pillars: Pillars): number => rate(pillars).score;
const toGrade = (score: number): OverallScoreResult['grade'] => rate([score]).grade;

/** The lowest scores there are, from more incidents of each category than any trip has. */
function findLowestPillars(input: UncertaintyInput): Pillars {
  const worst = Object.values(PILLAR_CATEGORY_MAP)
    .flat()
    .map((category) => ({ category, points: 1e6 }) as Incident);
  return computeDrivingSkillPillars(input.samplesIso, worst).map((p) => p.score);
}

export interface Random {
  /** Even, from 0 to 1. */
  uniform(): number;
  /** Normal, with a standard deviation of 1. */
  normal(): number;
}

/** Each repetition has numbers of its own, so that a source gets the same ones in any company. */
export function createRandom(seed: number, repetition: number): Random {
  let state = Math.imul(seed + 1, 0x9e3779b1) ^ Math.imul(repetition + 1, 0x85ebca6b);
  let spare: number | null = null;
  const uniform = (): number => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
  const normal = (): number => {
    if (spare !== null) {
      const value = spare;
      spare = null;
      return value;
    }
    for (;;) {
      const u = 2 * uniform() - 1;
      const v = 2 * uniform() - 1;
      const s = u * u + v * v;
      if (s === 0 || s >= 1) continue;
      const factor = Math.sqrt((-2 * Math.log(s)) / s);
      spare = v * factor;
      return u * factor;
    }
  };
  return { uniform, normal };
}

/** The pillars without their lowest score. */
type Evaluate = (random: Random, sources: readonly ErrorSource[], amplitude: number) => Pillars;

function createEvaluator(input: UncertaintyInput): Evaluate {
  const { samplesIso, vehicleSpecs, tripMode, summary } = input;
  const buffer = samplesIso.map((sample) => ({ ...sample }));
  return (random, sources, amplitude) => {
    const share = perturbSamples(samplesIso, buffer, random, sources, amplitude);
    const specs = sources.includes('car') ? varyCar(vehicleSpecs, random, amplitude) : vehicleSpecs;
    const incidents = detectIncidents(buffer, computeDynamicKammLimits(specs, tripMode));
    const distanceKm = computeEffectiveDistanceKm(
      summary.totalDistanceKm * share,
      summary.movingDurationSec,
    );
    return computeDrivingSkillPillars(buffer, incidents, distanceKm, false).map((p) => p.score);
  };
}

/**
 * Writes to `out` the trip without one set of errors. Returns its distance as a share of the
 * recorded one. A negative amplitude adds the errors instead, which is how tests make a recording.
 */
export function perturbSamples(
  samples: readonly ScoredSample[],
  out: ScoredSample[],
  { uniform, normal }: Random,
  sources: readonly ErrorSource[],
  amplitude: number,
): number {
  const E = ERROR_SIZES;
  const size = (source: ErrorSource, value: number): number =>
    sources.includes(source) ? value * amplitude : 0;
  const constant = (source: ErrorSource, value: number): number => normal() * size(source, value);

  // The same for the whole trip
  const offsetX = constant('offset', E.offsetXyG * GRAVITY_MS2);
  const offsetY = constant('offset', E.offsetXyG * GRAVITY_MS2);
  const offsetZ = constant('offset', E.offsetZG * GRAVITY_MS2);
  const offsetYaw = constant('offset', E.offsetYawDps * DEG_TO_RAD);
  const offsetPitch = constant('offset', E.offsetPitchDps * DEG_TO_RAD);
  const scaleX = 1 + constant('scale', E.scaleAccel);
  const scaleY = 1 + constant('scale', E.scaleAccel);
  const scaleZ = 1 + constant('scale', E.scaleAccel);
  const scaleYaw = 1 + constant('scale', E.scaleGyro);
  const scalePitch = 1 + constant('scale', E.scaleGyro);
  const pitch = constant('tilt', E.pitchRad);
  const roll = constant('tilt', E.rollRad);
  const yaw = constant('tilt', E.yawRad);
  const [minLag, maxLag] = E.speedLagSec;
  const lagSec = size('speed', minLag + (maxLag - minLag) * uniform());

  const noise = size('noise', E.noiseG * GRAVITY_MS2);
  const noiseYaw = size('noise', E.noiseYawDps * DEG_TO_RAD);
  const noisePitch = size('noise', E.noisePitchDps * DEG_TO_RAD);
  const slope = size('tilt', E.slopeRad);
  const speed = size('speed', E.speedMs);

  // Slow drifts, which keep their size however far apart the rows are
  let slopeX = normal();
  let slopeY = normal();
  let speedDrift = normal();
  let recorded = 0;
  let corrected = 0;

  for (let i = 0; i < samples.length; i++) {
    const from = samples[i]!;
    const to = out[i]!;
    const keep = Math.exp(-Math.max(0, from.dtSec) / E.driftSec);
    const renew = Math.sqrt(1 - keep * keep);
    if (slope !== 0) {
      slopeX = keep * slopeX + renew * normal();
      slopeY = keep * slopeY + renew * normal();
    }
    if (speed !== 0) speedDrift = keep * speedDrift + renew * normal();

    const ax = (from.ax - offsetX - (noise && noise * normal())) / scaleX;
    const ay = (from.ay - offsetY - (noise && noise * normal())) / scaleY;
    const az = (from.az - offsetZ - (noise && noise * normal())) / scaleZ;
    to.ax = ax - (pitch + slope * slopeX) * az + yaw * ay;
    to.ay = ay - (roll + slope * slopeY) * az - yaw * ax;
    to.az = az;
    to.omegaZ = (from.omegaZ - offsetYaw - (noiseYaw && noiseYaw * normal())) / scaleYaw;
    if (from.omegaY !== undefined) {
      to.omegaY = (from.omegaY - offsetPitch - (noisePitch && noisePitch * normal())) / scalePitch;
    }
    // The firmware reports a car at rest as 0
    to.speedMs =
      from.speedMs > 0 ? Math.max(0, from.speedMs + lagSec * from.ax + speed * speedDrift) : 0;

    recorded += from.speedMs * from.dtSec;
    corrected += to.speedMs * from.dtSec;
  }
  return recorded > 0 ? corrected / recorded : 1;
}

/** The car with other plausible values. One that the user typed is a fact and stays. */
export function varyCar(
  specs: ResolvedVehicleSpecs,
  { uniform, normal }: Random,
  amplitude: number,
): ResolvedVehicleSpecs {
  const E = ERROR_SIZES;
  const from = (key: 'curbMass' | 'power' | 'tireSize' | 'payload' | 'geometry'): ValueSource =>
    specs.sources?.[key] ?? 'default';
  /** Drawn even when it is not used, so that a source does not change the numbers of the others. */
  const draw = (source: ValueSource, known: number, unknown: number): number =>
    normal() * amplitude * (source === 'manual' ? 0 : source === 'default' ? unknown : known);

  const massSource = from('curbMass');
  const curbMassKg =
    massSource === 'default'
      ? specs.curbMassKg * Math.exp(draw(massSource, 0, E.defaultMass))
      : specs.curbMassKg + draw(massSource, E.knownMassKg, 0);
  const powerFactor = Math.exp(draw(from('power'), E.knownPower, E.defaultPower));
  const payloadKg = Math.max(
    0,
    specs.payloadKg + draw(from('payload'), E.typedPayloadKg, E.defaultPayloadKg),
  );
  const widthFactor = Math.exp(draw(from('tireSize'), E.knownTireWidth, E.defaultTireWidth));
  const radiusFactor = Math.exp(draw(from('tireSize'), E.knownTireRadius, E.defaultTireRadius));
  const tireSize =
    widthFactor === 1 && radiusFactor === 1
      ? specs.tireSize
      : describeTire(
          parseAverageTireWidthMm(specs.tireSize) * widthFactor,
          calculateTireRadius(specs.tireSize) * radiusFactor,
        );

  let classPick = uniform();
  const isOtherClass = uniform() < Math.abs(amplitude);
  const carClass =
    from('geometry') === 'default' && isOtherClass
      ? CAR_CLASSES.find(({ share }) => (classPick -= share) < 0)
      : undefined;

  return {
    ...specs,
    curbMassKg,
    payloadKg,
    grossMassKg: curbMassKg + payloadKg,
    powerHp: specs.powerHp * powerFactor,
    // A stronger car also takes less time to 100 km/h
    ...(specs.accel0100S !== undefined ? { accel0100S: specs.accel0100S / powerFactor } : {}),
    tireSize,
    ...(carClass
      ? {
          segment: carClass.segment,
          bodyStyle: carClass.bodyStyle,
          drivetrain: carClass.drivetrain,
        }
      : {}),
  };
}

/** A size on a 16 inch rim with this width and radius, which is how the limits take a tire. */
function describeTire(widthMm: number, radiusM: number): string {
  const width = Math.round(Math.min(385, Math.max(125, widthMm)));
  const sidewallMm = radiusM * 1000 - (16 * MM_PER_INCH) / 2;
  const aspect = Math.round(Math.min(95, Math.max(20, (100 * sidewallMm) / width)));
  return `${width}/${aspect} R16`;
}
