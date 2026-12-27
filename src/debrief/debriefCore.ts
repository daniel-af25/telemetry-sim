/**
 * The calculations of the app for the LABSIS trip debrief, a Node script that makes a PDF after each
 * trip. `scripts/buildDebriefCore.ts` packs this file into one CommonJS file, so that the PDF, the
 * Node-RED dashboard and the app give a trip the same score.
 *
 * It takes what LABSIS has, the CSV of the trip and a row of the table `car_catalog`, and returns
 * plain JSON. Nothing is calculated here that `src/core/` or the labels of the app already do.
 *
 * Tests:
 *   npx vitest run test/debriefCore.test.ts
 */
import { assessDataQuality, type QualityLevel } from '../core/dataQuality.ts';
import { computeDynamicKammLimits } from '../core/kamm.ts';
import { reconstructKinematics } from '../core/kinematics.ts';
import { runTelemetryPipeline } from '../core/pipeline.ts';
import {
  estimateScoreUncertainty,
  type ErrorSource,
  type ScoreInterval,
} from '../core/scoreUncertainty.ts';
import { SCORING_VERSION, type DrivingSkillPillar, type Incident } from '../core/scoring.ts';
import { packToSoA } from '../core/soa.ts';
import type { VehicleCatalogEntry } from '../core/vehicleCatalog.ts';
import { resolveVehicleSpecs } from '../core/vehicleSpecs.ts';
import { describeReason } from '../ui/dataQualityPanel.ts';
import { describeResult, missingGradeReason } from '../ui/gradeLabel.ts';

export { SCORING_VERSION };

/** A row of `car_catalog`, whose empty cells are `null`. */
export type CatalogRow = Record<string, unknown>;

export interface CarLimits {
  latLimit: number;
  accelLimit: number;
  brakeLimit: number;
}

export interface DebriefScore {
  scoringVersion: string;
  /** `null` when the data does not support a score: `noScoreReason` says why. */
  score: number | null;
  grade: string;
  tierLabel: string;
  noScoreReason: string;
  margin: { score: ScoreInterval; mainSource: ErrorSource | null; text: string[] } | null;
  pillars: DrivingSkillPillar[];
  incidents: Incident[];
  limits: CarLimits;
  quality: { level: QualityLevel; reasons: string[] };
  distanceKm: number;
  movingSec: number;
  measuredMovingSec: number;
  peaks: { latG: number; accelG: number; brakeG: number; speedKmh: number };
}

const NUMBERS = [
  'id', 'power_hp', 'torque_nm', 'accel_0_100_s', 'weight_kg', 'drag_cd',
] as const satisfies ReadonlyArray<keyof VehicleCatalogEntry>;
const TEXTS = [
  'make', 'model', 'body_style', 'segment', 'drivetrain', 'tire_size', 'spec_summary',
] as const satisfies ReadonlyArray<keyof VehicleCatalogEntry>;

/** Only the fields that reach the physics. */
function toCatalogEntry(row: CatalogRow | null | undefined): Partial<VehicleCatalogEntry> | null {
  if (!row || Object.keys(row).length === 0) return null;
  const entry: Partial<Record<keyof VehicleCatalogEntry, string | number>> = {};
  for (const key of NUMBERS) {
    const value = row[key];
    if (value === null || value === undefined || value === '') continue;
    const number = Number(value);
    if (Number.isFinite(number)) entry[key] = number;
  }
  for (const key of TEXTS) {
    const value = row[key];
    if (typeof value === 'string' && value.trim() !== '') entry[key] = value;
  }
  return entry as Partial<VehicleCatalogEntry>;
}

/** Scores the CSV that LABSIS exports. Throws, with a message for the user, when it is unusable. */
export function scoreTrip(csvText: string, catalogRow?: CatalogRow | null): DebriefScore {
  const entry = toCatalogEntry(catalogRow);
  const trip = runTelemetryPipeline(csvText, {
    findCatalogVehicle: () => (entry ? { status: 'matched', entry } : { status: 'not_found' }),
  });
  const { samplesIso, summary } = trip;
  const { points } = reconstructKinematics(samplesIso);
  const track = packToSoA(
    points.map((point, i) => {
      const { ax, ay, az, omegaZ, roadGradePct, isGap, speedEstimated } = samplesIso[i]!;
      return {
        ...{ steerRad: 0, rollRad: 0, pitchRad: 0, fzFL: 0, fzFR: 0, fzRL: 0, fzRR: 0 },
        ...{ ax, ay, az, omegaZ, roadGradePct, kammIndex: 0, isSlip: false },
        ...point,
        t: point.elapsedSec,
        yaw: point.yawRad,
        isGap,
        isSpeedEstimated: speedEstimated === true,
      };
    }),
  );
  const quality = assessDataQuality(trip, track);
  const uncertainty = estimateScoreUncertainty({ ...trip, tripMode: 'road' });
  const { latLimit, accelLimit, brakeLimit } = trip.kammLimits;
  const hasFix = points.some((point) => point.gpsValid);
  const placeAt = new Map(points.map((point) => [point.elapsedSec, point]));

  return {
    scoringVersion: summary.scoringVersion,
    score: summary.isSufficientData ? summary.finalScore : null,
    grade: summary.grade,
    tierLabel: summary.tierLabel,
    noScoreReason: missingGradeReason(summary),
    margin: uncertainty && {
      score: uncertainty.interval,
      mainSource: uncertainty.mainSource,
      text: describeResult(uncertainty),
    },
    pillars: trip.pillars,
    // Without a GPS fix, the place comes from the reconstructed path, as on the map of the app
    incidents: trip.incidents.map((incident) => {
      const place = hasFix && incident.lat === null ? placeAt.get(incident.elapsedSec) : undefined;
      return place ? { ...incident, lat: place.lat, lon: place.lon } : incident;
    }),
    limits: { latLimit, accelLimit, brakeLimit },
    quality: {
      level: quality.level,
      reasons: quality.reasons.map((reason) => describeReason(reason, quality)),
    },
    distanceKm: summary.totalDistanceKm,
    movingSec: summary.movingDurationSec,
    measuredMovingSec: summary.measuredMovingSec,
    peaks: {
      latG: summary.peakLatG,
      accelG: summary.peakAccelG,
      brakeG: summary.peakBrakeG,
      speedKmh: summary.peakSpeedKmh,
    },
  };
}

/** The limits of a car on a dry road, for the live dashboard and the columns of the CSV. */
export function carLimits(car: {
  curbMassKg?: number;
  powerHp?: number;
  payloadKg?: number;
  catalogRow?: CatalogRow | null;
}): CarLimits {
  const { curbMassKg, powerHp, payloadKg } = car;
  const specs = resolveVehicleSpecs(
    null,
    payloadKg === undefined ? null : { payloadKg },
    null,
    { curbMassKg, powerHp, match: toCatalogEntry(car.catalogRow) },
  );
  const { latLimit, accelLimit, brakeLimit } = computeDynamicKammLimits(specs, 'road');
  return { latLimit, accelLimit, brakeLimit };
}
