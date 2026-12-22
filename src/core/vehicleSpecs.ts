/**
 * Vehicle specifications adapter. Each value comes from one place, in this order: manual, selected
 * car, CSV, catalog entry matched to the CSV car, defaults. A selected car replaces the CSV car.
 * Always computes real running mass (`curbMassKg + payloadKg`, default 75 kg; never GVWR)
 * and estimates parametric geometry (wheelbase, tracks, CG, weight/roll split) when omitted.
 *
 * Tests:
 *   npx vitest run test/vehicleSpecs.test.ts
 */
import { calculateTireRadius } from './kamm.ts';
import type { VehicleSpecs } from './types.ts';
import type { VehicleCatalogEntry } from './vehicleCatalog.ts';

export type GeometrySource = 'measured' | 'estimated';

export interface SessionVehicleMeta {
  pilotWeightKg?: number;
  passengerWeightKg?: number;
  payloadKg?: number;
  surfaceGrip?: number;
  tireSize?: string;
  [key: string]: string | number | undefined;
}

export interface VehicleSpecsOverrides extends Partial<VehicleSpecs> {
  pilotWeightKg?: number;
  passengerWeightKg?: number;
  maxSteerRad?: number;
}

/** Where a value came from; `catalog` is the entry matched to the CSV car. */
export type ValueSource = 'manual' | 'selected' | 'csv' | 'catalog' | 'default';

/**
 * What became of the car the CSV names: `replaced` by a selected one, `not_searched` because there
 * was no catalog to look in, or `conflict` when its `catalog_id` and its name disagree.
 */
export type CsvCarStatus = 'replaced' | 'matched' | 'not_found' | 'not_searched' | 'conflict';

export interface VehicleSources {
  csvCar: CsvCarStatus;
  curbMass: ValueSource;
  power: ValueSource;
  tireSize: ValueSource;
  /** `manual` when measured, else the car whose body and drivetrain the estimate uses. */
  geometry: ValueSource;
  payload: ValueSource;
}

/** An impossible value that was ignored. */
export interface RejectedValue {
  field: 'curbMass' | 'power';
  value: number;
  from: ValueSource;
}

/** The car as the CSV describes it. */
export interface CsvVehicle {
  name?: string;
  curbMassKg?: number;
  powerHp?: number;
  /** Catalog entry of the same car. It only fills what the CSV lacks. */
  match?: Partial<VehicleCatalogEntry> | null;
  /** Why there is no `match`. */
  unmatched?: 'not_found' | 'not_searched' | 'conflict';
}

export interface ResolvedVehicleSpecs extends VehicleSpecs {
  maxSteerRad: number;
  geometrySource: GeometrySource;
  drivetrain?: string;
  dragCd?: number;
  segment?: string;
  bodyStyle?: string;
  torqueNm?: number;
  accel0100S?: number;
  sources?: VehicleSources;
  rejectedValues?: RejectedValue[];
  /** Catalog id of the car identified from the CSV. */
  matchedCatalogId?: number;
}

interface EstimatedGeometry {
  wheelbaseL: number;
  trackF: number;
  trackR: number;
  cgHeight: number;
  frontWeightRatio: number;
  frontRollShare: number;
  maxSteerRad: number;
  /** Degrees of body roll per g of lateral acceleration. */
  rollDegPerG: number;
}

interface PickupClass {
  wheelbaseL: number;
  trackF: number;
  trackR: number;
  frontWeightRatio: number;
}

/**
 * Dimensions of an empty pickup by catalog segment, from manufacturer spec sheets: Toyota Hilux
 * double cab (midsize), Ford F-150 2020 SuperCrew 5.5 ft (full size) and Ram 2500 2013 Crew Cab
 * 6'4" (heavy duty). Front weight shares come from the front and rear weights of the Ram 1500
 * 2019 (full size) and Ram 3500 2027 preliminary (heavy duty, mean of the trucks with a box);
 * midsize takes the 0.58 default.
 */
const PICKUP_CLASSES = new Map<string, PickupClass>([
  ['midsize pickup', { wheelbaseL: 3.085, trackF: 1.54, trackR: 1.55, frontWeightRatio: 0.58 }],
  ['fullsize pickup', { wheelbaseL: 3.68, trackF: 1.72, trackR: 1.72, frontWeightRatio: 0.58 }],
  ['heavy duty pickup', { wheelbaseL: 3.8, trackF: 1.74, trackR: 1.73, frontWeightRatio: 0.59 }],
]);
/**
 * Every other pickup takes the van and pickup class. That includes `Small Pickup`, whose catalog
 * cars have wheelbases from 2.82 to 3.26 m, and trucks whose segment names no pickup class.
 */
const OTHER_PICKUP: PickupClass = {
  wheelbaseL: 3.05,
  trackF: 1.66,
  trackR: 1.66,
  frontWeightRatio: 0.58,
};

/**
 * Typical roll of the body in degrees per g. Published ranges are 2 to 4 for sports cars, 3 to 6 for
 * most passenger cars and 4 to 8 for SUVs (OptimumG, "Bar Talk", table 1), and 3.0 for a Corvette,
 * 4.2 for a Camaro Z-28, 5 to 7 for sedans and 7.5 to 8.5 for soft family cars (Milliken & Milliken,
 * "Race Car Vehicle Dynamics", as quoted in IJERT 14(4), 2021, table 2). No source was found for
 * vans and pickups: they are taken as at least as soft as an SUV.
 */
const ROLL_DEG_PER_G = { sports: 3.5, passenger: 5, small: 5.5, suv: 7, pickup: 7, van: 7.5 };

const DEFAULT_CURB_MASS_KG = 1400;
const DEFAULT_PAYLOAD_KG = 75;
const DEFAULT_POWER_HP = 150;
const DEFAULT_TIRE_SIZE = '205/55 R16';
const DEFAULT_SURFACE_GRIP = 0.95;
/** Limits of what a road car can be. Anything beyond them is an error in the data. */
const MIN_CURB_MASS_KG = 300;
const MAX_CURB_MASS_KG = 7000;
const MAX_POWER_HP = 2500;

export function isPlausibleCurbMassKg(kg: number): boolean {
  return kg >= MIN_CURB_MASS_KG && kg <= MAX_CURB_MASS_KG;
}

export function isPlausiblePowerHp(hp: number): boolean {
  return hp <= MAX_POWER_HP;
}

/** The name shown for a catalog car. Many models already contain their brand. */
export function formatVehicleName(make = '', model = ''): string {
  const brand = make.trim();
  const name = model.trim();
  if (!brand || !name) return brand || name;
  return ` ${toWords(name)} `.includes(` ${toWords(brand)} `) ? name : `${brand} ${name}`;
}

/** Lower-case words, so that "Mercedes-Benz" and "MERCEDES BENZ" compare equal. */
function toWords(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/**
 * Estimates vehicle geometry parameters from catalog `segment`, `body_style`,
 * and `drivetrain` when measured values are not supplied.
 */
export function estimateVehicleGeometry(
  segment?: string,
  bodyStyle?: string,
  drivetrain?: string,
): EstimatedGeometry {
  const seg = (segment ?? '').toLowerCase();
  const body = (bodyStyle ?? '').toLowerCase();
  const drive = (drivetrain ?? '').toLowerCase();

  let wheelbaseL = 2.65;
  let trackF = 1.55;
  let trackR = 1.55;
  let cgHeight = 0.54;
  let maxSteerRad = 0.60;
  let rollDegPerG = ROLL_DEG_PER_G.passenger;

  // Before every other rule: pickup segments also say "small" or "compact", and some trucks
  // carry an SUV segment
  const pickup =
    body.includes('truck') || body.includes('pickup') || seg.includes('pickup')
      ? (PICKUP_CLASSES.get(seg) ?? OTHER_PICKUP)
      : undefined;

  if (pickup) {
    ({ wheelbaseL, trackF, trackR } = pickup);
    cgHeight = 0.72;
    maxSteerRad = 0.62;
    rollDegPerG = ROLL_DEG_PER_G.pickup;
  } else if (
    body.includes('suv') ||
    seg.includes('suv') ||
    body.includes('crossover') ||
    seg.includes('crossover') ||
    body.includes('off-road')
  ) {
    wheelbaseL = 2.78;
    trackF = 1.62;
    trackR = 1.62;
    cgHeight = 0.66;
    maxSteerRad = 0.60;
    rollDegPerG = ROLL_DEG_PER_G.suv;
  } else if (body.includes('van') || body.includes('mpv') || seg.includes('van')) {
    wheelbaseL = 3.05;
    trackF = 1.66;
    trackR = 1.66;
    cgHeight = 0.72;
    maxSteerRad = 0.62;
    rollDegPerG = ROLL_DEG_PER_G.van;
  } else if (
    body.includes('coup') ||
    body.includes('roadster') ||
    body.includes('cabrio') ||
    body.includes('convertible') ||
    seg.includes('sport') ||
    seg.includes('exotic')
  ) {
    wheelbaseL = 2.62;
    trackF = 1.56;
    trackR = 1.58;
    cgHeight = 0.46;
    maxSteerRad = 0.56;
    rollDegPerG = ROLL_DEG_PER_G.sports;
  } else if (
    seg.includes('small') ||
    seg.includes('mini') ||
    seg === 'a' ||
    seg === 'b'
  ) {
    wheelbaseL = 2.50;
    trackF = 1.48;
    trackR = 1.47;
    cgHeight = 0.52;
    maxSteerRad = 0.62;
    rollDegPerG = ROLL_DEG_PER_G.small;
  } else if (
    body.includes('sedan') ||
    body.includes('saloon') ||
    body.includes('wagon') ||
    body.includes('estate') ||
    seg === 'd' ||
    seg === 'e' ||
    seg.includes('executive') ||
    seg.includes('luxury')
  ) {
    wheelbaseL = 2.82;
    trackF = 1.58;
    trackR = 1.59;
    cgHeight = 0.52;
    maxSteerRad = 0.58;
  } else if (body.includes('hatchback') || seg === 'c' || seg.includes('compact')) {
    wheelbaseL = 2.65;
    trackF = 1.54;
    trackR = 1.53;
    cgHeight = 0.53;
    maxSteerRad = 0.60;
  }

  let frontWeightRatio = 0.58;
  let frontRollShare = 0.58;

  if (drive.includes('rwd') || drive.includes('rear')) {
    frontWeightRatio = 0.51;
    frontRollShare = 0.52;
  } else if (drive.includes('awd') || drive.includes('4wd') || drive.includes('all')) {
    frontWeightRatio = 0.55;
    frontRollShare = 0.55;
  } else if (drive.includes('fwd') || drive.includes('front')) {
    frontWeightRatio = 0.60;
    frontRollShare = 0.60;
  }

  // An empty pickup is front heavy whichever axle drives it
  if (pickup) frontWeightRatio = pickup.frontWeightRatio;

  return {
    wheelbaseL,
    trackF,
    trackR,
    cgHeight,
    frontWeightRatio,
    frontRollShare,
    maxSteerRad,
    rollDegPerG,
  };
}

/**
 * Estimates how much the body leans per g, only for display.
 *
 * Roll starts from the typical value of the body type and follows the car's own dimensions: the
 * moment grows with the height of the center of gravity, and the springs resist with the square of
 * their distance. Pitch is the same body on the same springs over the wheelbase instead of the
 * track, taking anti-dive geometry to help as much as anti-roll bars do in a corner.
 */
export function estimateBodyLean(
  geometry: Pick<VehicleSpecs, 'wheelbaseL' | 'trackF' | 'trackR' | 'cgHeight'>,
  typical: EstimatedGeometry,
): { rollRadPerG: number; pitchRadPerG: number } {
  const track = (geometry.trackF + geometry.trackR) / 2;
  const typicalTrack = (typical.trackF + typical.trackR) / 2;
  const rollRadPerG =
    ((typical.rollDegPerG * Math.PI) / 180) *
    (geometry.cgHeight / typical.cgHeight) *
    (typicalTrack / track) ** 2;
  return { rollRadPerG, pitchRadPerG: rollRadPerG * (track / geometry.wheelbaseL) ** 2 };
}

/**
 * Resolves unified `VehicleSpecs` from the selected car, the CSV car and explicit overrides.
 * Running mass is always `curbMassKg + payloadKg` (never catalog `gross_weight_kg` / GVWR),
 * defaulting `payloadKg` to 75 kg. With a selected `catalogEntry`, nothing of the CSV car is used:
 * only the payload and the grip still come from the session.
 */
export function resolveVehicleSpecs(
  catalogEntry?: Partial<VehicleCatalogEntry> | null,
  sessionMeta?: SessionVehicleMeta | null,
  overrides?: VehicleSpecsOverrides | null,
  csvVehicle?: CsvVehicle | null,
): ResolvedVehicleSpecs {
  const selected = catalogEntry ?? undefined;
  const csv = selected ? undefined : (csvVehicle ?? undefined);
  const match = csv?.match ?? undefined;
  const car = selected ?? match;
  const rejectedValues: RejectedValue[] = [];

  const curbMass = pickPlausible(
    'curbMass',
    [
      ['manual', overrides?.curbMassKg],
      ['selected', selected?.weight_kg],
      ['csv', csv?.curbMassKg],
      ['catalog', match?.weight_kg],
    ],
    isPlausibleCurbMassKg,
    DEFAULT_CURB_MASS_KG,
    rejectedValues,
  );
  const curbMassKg = curbMass.value;

  const pilotWeightKg =
    toNonNegativeNumber(overrides?.pilotWeightKg) ??
    toNonNegativeNumber(sessionMeta?.pilotWeightKg) ??
    toNonNegativeNumber(sessionMeta?.['pilot_weight_kg']);

  const passengerWeightKg =
    toNonNegativeNumber(overrides?.passengerWeightKg) ??
    toNonNegativeNumber(sessionMeta?.passengerWeightKg) ??
    toNonNegativeNumber(sessionMeta?.['passenger_weight_kg']);

  const explicitPayload =
    toNonNegativeNumber(overrides?.payloadKg) ??
    toNonNegativeNumber(sessionMeta?.payloadKg) ??
    toNonNegativeNumber(sessionMeta?.['payload_kg']);

  const payloadSource: ValueSource =
    toNonNegativeNumber(overrides?.payloadKg) !== undefined ||
    toNonNegativeNumber(overrides?.pilotWeightKg) !== undefined ||
    toNonNegativeNumber(overrides?.passengerWeightKg) !== undefined
      ? 'manual'
      : explicitPayload !== undefined || pilotWeightKg !== undefined || passengerWeightKg !== undefined
        ? 'csv'
        : 'default';

  const payloadKg =
    explicitPayload !== undefined
      ? explicitPayload
      : pilotWeightKg !== undefined || passengerWeightKg !== undefined
        ? (pilotWeightKg ?? DEFAULT_PAYLOAD_KG) + (passengerWeightKg ?? 0)
        : DEFAULT_PAYLOAD_KG;

  // Running mass: strictly curbMassKg + payloadKg (never gross_weight_kg / GVWR)
  const grossMassKg = curbMassKg + payloadKg;

  const estimated = estimateVehicleGeometry(car?.segment, car?.body_style, car?.drivetrain);

  const geometry = {
    wheelbaseL: toPositiveNumber(overrides?.wheelbaseL) ?? estimated.wheelbaseL,
    trackF: toPositiveNumber(overrides?.trackF) ?? estimated.trackF,
    trackR: toPositiveNumber(overrides?.trackR) ?? estimated.trackR,
    cgHeight: toPositiveNumber(overrides?.cgHeight) ?? estimated.cgHeight,
  };

  const hasMeasuredGeometry =
    toPositiveNumber(overrides?.wheelbaseL) !== undefined ||
    toPositiveNumber(overrides?.trackF) !== undefined ||
    toPositiveNumber(overrides?.trackR) !== undefined ||
    toPositiveNumber(overrides?.cgHeight) !== undefined ||
    toPositiveNumber(overrides?.frontWeightRatio) !== undefined ||
    toPositiveNumber(overrides?.frontRollShare) !== undefined ||
    toPositiveNumber(overrides?.maxSteerRad) !== undefined;

  // Session tire metadata describes the CSV car, so a selected car never takes it
  const sessionTireSize = selected
    ? undefined
    : (toText(sessionMeta?.tireSize) ?? toText(sessionMeta?.['tire_size']));
  const tire = (
    [
      ['manual', overrides?.tireSize],
      ['selected', selected?.tire_size],
      ['csv', sessionTireSize],
      ['catalog', match?.tire_size],
    ] as const
  ).find(([, size]) => toText(size) !== undefined);
  const tireSize = toText(tire?.[1]) ?? DEFAULT_TIRE_SIZE;

  const tireRadiusM =
    toPositiveNumber(overrides?.tireRadiusM) ?? calculateTireRadius(tireSize);

  const power = pickPlausible(
    'power',
    [
      ['manual', overrides?.powerHp],
      ['selected', selected?.power_hp],
      ['csv', csv?.powerHp],
      ['catalog', match?.power_hp],
    ],
    isPlausiblePowerHp,
    DEFAULT_POWER_HP,
    rejectedValues,
  );

  const surfaceGrip =
    toPositiveNumber(overrides?.surfaceGrip) ??
    toPositiveNumber(sessionMeta?.surfaceGrip) ??
    toPositiveNumber(sessionMeta?.['surface_grip']) ??
    DEFAULT_SURFACE_GRIP;

  const carSource: ValueSource = selected ? 'selected' : 'catalog';
  const geometrySourceCar: ValueSource = hasMeasuredGeometry
    ? 'manual'
    : car?.segment || car?.body_style || car?.drivetrain
      ? carSource
      : 'default';

  const name =
    overrides?.name ??
    toText(csv?.name) ??
    toText(formatVehicleName(car?.make, car?.model)) ??
    'Unknown Vehicle';

  return {
    id: overrides?.id ?? car?.id,
    name,
    grossMassKg,
    curbMassKg,
    payloadKg,
    powerHp: power.value,
    ...geometry,
    ...estimateBodyLean(geometry, estimated),
    frontWeightRatio:
      toPositiveNumber(overrides?.frontWeightRatio) ?? estimated.frontWeightRatio,
    frontRollShare:
      toPositiveNumber(overrides?.frontRollShare) ?? estimated.frontRollShare,
    maxSteerRad: toPositiveNumber(overrides?.maxSteerRad) ?? estimated.maxSteerRad,
    tireSize,
    tireRadiusM,
    surfaceGrip,
    geometrySource: hasMeasuredGeometry ? 'measured' : 'estimated',
    drivetrain: car?.drivetrain,
    dragCd: car?.drag_cd,
    segment: car?.segment,
    bodyStyle: car?.body_style,
    torqueNm: car?.torque_nm,
    accel0100S: car?.accel_0_100_s,
    sources: {
      csvCar: selected ? 'replaced' : match ? 'matched' : (csv?.unmatched ?? 'not_found'),
      curbMass: curbMass.source,
      power: power.source,
      tireSize: tire?.[0] ?? 'default',
      geometry: geometrySourceCar,
      payload: payloadSource,
    },
    rejectedValues,
    ...(match?.id !== undefined ? { matchedCatalogId: match.id } : {}),
  };
}

/** The first usable candidate. Impossible ones are reported, except a manual value, which stands. */
function pickPlausible(
  field: RejectedValue['field'],
  candidates: ReadonlyArray<readonly [ValueSource, unknown]>,
  isPlausible: (value: number) => boolean,
  fallback: number,
  rejected: RejectedValue[],
): { value: number; source: ValueSource } {
  for (const [source, raw] of candidates) {
    const value = toPositiveNumber(raw);
    if (value === undefined) continue;
    if (source !== 'manual' && !isPlausible(value)) {
      rejected.push({ field, value, from: source });
      continue;
    }
    return { value, source };
  }
  return { value: fallback, source: 'default' };
}

function toText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

function toPositiveNumber(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? value : undefined;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : undefined;
  }
  return undefined;
}

function toNonNegativeNumber(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 ? value : undefined;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? n : undefined;
  }
  return undefined;
}
