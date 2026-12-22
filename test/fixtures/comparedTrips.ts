/** Graded trips for the comparison, made from the synthetic ones of the ghost car. */
import type { DataQualityReport } from '../../src/core/dataQuality.ts';
import {
  compareTrips,
  type ComparableTrip,
  type CommonRoad,
  type ComparisonSettings,
} from '../../src/core/sessionComparison.ts';
import { cruise, type Trip } from './ghostTrips.ts';
import { SPECS } from './vehicleModels.ts';

export const SETTINGS: ComparisonSettings = {
  tripMode: 'road',
  surfaceGrip: 0.95,
  calibrationMode: 'auto',
  scoringVersion: 'v2.3',
};

const LIMITS = {
  accelLimit: 0.4,
  brakeLimit: 0.5,
  latLimit: 0.45,
  gripLimitG: 0.95,
} as ComparableTrip['kammLimits'];

export function graded(
  id: string,
  { track }: Trip,
  overrides: Partial<ComparableTrip> = {},
  quality: Partial<DataQualityReport> = {},
): ComparableTrip {
  return {
    id,
    settings: SETTINGS,
    track,
    summary: { finalScore: 90, scoringVersion: 'v2.3' },
    incidents: [],
    vehicleSpecs: SPECS,
    kammLimits: LIMITS,
    dataQuality: {
      level: 'good',
      reasons: [],
      calibration: { method: 'csv_compensated', warning: null },
      ...quality,
    },
    ...overrides,
  };
}

/** Compares good trips, called `a`, `b`, `c` and so on. */
export function compareRoad(...trips: Trip[]): CommonRoad {
  const { road } = compareTrips(
    trips.map((trip, i) => graded(String.fromCharCode(97 + i), trip)),
    SETTINGS,
  );
  if (!road) throw new Error('no common road');
  return road;
}

/** The usual speed, multiplied between two places, with 20 m to change it. */
export function fasterBetween(fromM: number, toM: number, factor: number): (u: number) => number {
  return (u) => {
    const inside = Math.max(0, Math.min(1, (u - fromM) / 20, (toM - u) / 20));
    return cruise(u) * (1 + (factor - 1) * inside);
  };
}
