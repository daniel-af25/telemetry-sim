/**
 * Compact form of the vehicle catalog, shared by `scripts/buildVehicleIndex.ts`, the Web Worker and
 * `scripts/runPipeline.ts`: row layout, format version, and lookup of the car named in a CSV.
 *
 * Tests:
 *   npx vitest run test/vehicleIndex.test.ts
 */
import type { VehicleCatalogEntry } from './vehicleCatalog.ts';

/** Raise it on every change to the row layout or to `hashVehicleText`. */
export const VEHICLE_INDEX_VERSION = 2;

export const VEHICLE_INDEX_FIELDS = [
  'id',
  'makeIdx',
  'model',
  'years',
  'cylIdx',
  'powerHp',
  'curbMassKg',
  'drivetrainIdx',
  'tireSize',
  'dragCd',
  'segmentIdx',
  'bodyStyleIdx',
  'torqueNm',
  'accel0100S',
] as const;

/** One car, in the order of `VEHICLE_INDEX_FIELDS`. An `Idx` points into a string table. */
export type VehicleIndexRow = [
  id: number,
  makeIdx: number,
  model: string,
  years: string,
  cylIdx: number,
  powerHp: number | null,
  curbMassKg: number | null,
  drivetrainIdx: number,
  tireSize: string,
  dragCd: number | null,
  segmentIdx: number,
  bodyStyleIdx: number,
  torqueNm: number | null,
  accel0100S: number | null,
];

export interface VehicleIndexFile {
  version: number;
  count: number;
  makes: string[];
  cylinders: string[];
  drivetrains: string[];
  segments: string[];
  bodyStyles: string[];
  fields: readonly string[];
  rows: VehicleIndexRow[];
  /**
   * `hashVehicleText` of each row's `model // spec_summary`, `HASH_DIGITS` hex digits per row. One
   * string compresses far better than a column of numbers.
   */
  textHashes: string;
}

export interface VehicleSummary {
  id: number;
  make: string;
  model: string;
  years: string;
  cylinders?: string;
  powerHp?: number;
  curbMassKg?: number;
  drivetrain?: string;
  tireSize?: string;
  dragCd?: number;
  segment?: string;
  bodyStyle?: string;
  torqueNm?: number;
  accel0100S?: number;
  /** Hash of the car's `model // spec_summary`. */
  textHash?: number;
}

/** What a CSV says about which car recorded it. */
export interface CsvVehicleKey {
  catalogId?: number;
  vehicle?: string;
}

export interface VehicleLookup {
  /** `conflict`: the `catalog_id` and the `vehicle` text of the CSV point to different cars. */
  status: 'matched' | 'not_found' | 'conflict';
  /** The car, when `matched`. */
  entry?: Partial<VehicleCatalogEntry>;
}

export type VehicleMatcher = (key: CsvVehicleKey) => VehicleLookup;

const HASH_DIGITS = 8;
const NO_HASH = '-'.repeat(HASH_DIGITS);

/** 32-bit FNV-1a: the index stores this instead of the text LABSIS writes in `vehicle`. */
export function hashVehicleText(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Compiles catalog entries into the index. Throws if two different texts share a hash. */
export function buildVehicleIndexFile(entries: Iterable<VehicleCatalogEntry>): VehicleIndexFile {
  const makes = createStringTable();
  const cylinders = createStringTable();
  const drivetrains = createStringTable();
  const segments = createStringTable();
  const bodyStyles = createStringTable();
  const textByHash = new Map<number, string>();
  const rows: VehicleIndexRow[] = [];
  const textHashes: string[] = [];

  for (const entry of entries) {
    const years =
      entry.year_start !== undefined || entry.year_end !== undefined
        ? `${entry.year_start ?? ''}-${entry.year_end ?? ''}`
        : '';

    let textHash = NO_HASH;
    if (entry.model && entry.spec_summary) {
      const text = `${entry.model} // ${entry.spec_summary}`;
      const hash = hashVehicleText(text);
      const other = textByHash.get(hash);
      if (other !== undefined && other !== text) {
        throw new Error(`Vehicle text hash collision: "${other}" and "${text}"`);
      }
      textByHash.set(hash, text);
      textHash = hash.toString(16).padStart(HASH_DIGITS, '0');
    }
    textHashes.push(textHash);

    rows.push([
      entry.id,
      makes.intern(entry.make),
      entry.model,
      years,
      cylinders.intern(entry.cylinders),
      entry.power_hp ?? null,
      // Curb mass only (never gross_weight_kg / GVWR per AGENTS.md)
      entry.weight_kg ?? null,
      drivetrains.intern(entry.drivetrain),
      entry.tire_size ?? '',
      entry.drag_cd ?? null,
      segments.intern(entry.segment),
      bodyStyles.intern(entry.body_style),
      entry.torque_nm ?? null,
      entry.accel_0_100_s ?? null,
    ]);
  }

  return {
    version: VEHICLE_INDEX_VERSION,
    count: rows.length,
    makes: makes.values,
    cylinders: cylinders.values,
    drivetrains: drivetrains.values,
    segments: segments.values,
    bodyStyles: bodyStyles.values,
    fields: VEHICLE_INDEX_FIELDS,
    rows,
    textHashes: textHashes.join(''),
  };
}

/** Expands the index. Throws, with a message for the user, on a format it was not written for. */
export function decodeVehicleIndex(file: VehicleIndexFile): VehicleSummary[] {
  if (file?.version !== VEHICLE_INDEX_VERSION) {
    throw new Error(
      `O catálogo de veículos está no formato ${file?.version ?? 'desconhecido'} e a aplicação ` +
        `precisa do formato ${VEHICLE_INDEX_VERSION}. Recarrega a página; se continuar, ` +
        'gera o índice com "npm run build:catalog".',
    );
  }

  return file.rows.map((row, i) => {
    const [
      id,
      makeIdx,
      model,
      years,
      cylIdx,
      powerHp,
      curbMassKg,
      drivetrainIdx,
      tireSize,
      dragCd,
      segmentIdx,
      bodyStyleIdx,
      torqueNm,
      accel0100S,
    ] = row;

    const textHash = file.textHashes.slice(i * HASH_DIGITS, (i + 1) * HASH_DIGITS);

    const cylinders = file.cylinders[cylIdx];
    const drivetrain = file.drivetrains[drivetrainIdx];
    const segment = file.segments[segmentIdx];
    const bodyStyle = file.bodyStyles[bodyStyleIdx];

    return {
      id,
      make: file.makes[makeIdx] ?? '',
      model,
      years,
      ...(cylinders !== undefined ? { cylinders } : {}),
      ...(powerHp !== null ? { powerHp } : {}),
      ...(curbMassKg !== null ? { curbMassKg } : {}),
      ...(drivetrain !== undefined ? { drivetrain } : {}),
      ...(tireSize !== '' ? { tireSize } : {}),
      ...(dragCd !== null ? { dragCd } : {}),
      ...(segment !== undefined ? { segment } : {}),
      ...(bodyStyle !== undefined ? { bodyStyle } : {}),
      ...(torqueNm !== null ? { torqueNm } : {}),
      ...(accel0100S !== null ? { accel0100S } : {}),
      ...(textHash !== NO_HASH ? { textHash: parseInt(textHash, 16) } : {}),
    };
  });
}

export function vehicleSummaryToEntry(summary: VehicleSummary): Partial<VehicleCatalogEntry> {
  return {
    id: summary.id,
    make: summary.make,
    model: summary.model,
    cylinders: summary.cylinders,
    power_hp: summary.powerHp,
    weight_kg: summary.curbMassKg,
    drivetrain: summary.drivetrain,
    tire_size: summary.tireSize,
    drag_cd: summary.dragCd,
    segment: summary.segment,
    body_style: summary.bodyStyle,
    torque_nm: summary.torqueNm,
    accel_0_100_s: summary.accel0100S,
  };
}

/**
 * Finds the car of a CSV by `catalog_id`, else by its `vehicle` text. With both, the id must be a
 * car of that text. A text that belongs to several cars, with no id, matches only if the physics
 * cannot tell them apart.
 */
export function createVehicleMatcher(cars: readonly VehicleSummary[]): VehicleMatcher {
  const byId = new Map<number, VehicleSummary>();
  const byText = new Map<number, VehicleSummary[]>();
  for (const car of cars) {
    byId.set(car.id, car);
    if (car.textHash === undefined) continue;
    const sharing = byText.get(car.textHash);
    if (sharing) sharing.push(car);
    else byText.set(car.textHash, [car]);
  }

  const matched = (car: VehicleSummary): VehicleLookup => ({
    status: 'matched',
    entry: vehicleSummaryToEntry(car),
  });

  return ({ catalogId, vehicle }) => {
    const sharing = vehicle ? byText.get(hashVehicleText(vehicle)) : undefined;

    if (catalogId !== undefined) {
      const car = byId.get(catalogId);
      if (car && (!vehicle || sharing?.includes(car))) return matched(car);
      return { status: car || sharing ? 'conflict' : 'not_found' };
    }

    const first = sharing?.[0];
    if (!sharing || !first) return { status: 'not_found' };
    const physics = physicsKey(first);
    return sharing.every((car) => physicsKey(car) === physics)
      ? matched(first)
      : { status: 'not_found' };
  };
}

/** The values of a car that reach the physics. */
function physicsKey(car: VehicleSummary): string {
  return JSON.stringify([
    car.curbMassKg,
    car.powerHp,
    car.torqueNm,
    car.accel0100S,
    car.drivetrain,
    car.tireSize,
    car.segment,
    car.bodyStyle,
    car.dragCd,
  ]);
}

function createStringTable(): { values: string[]; intern: (value?: string) => number } {
  const map = new Map<string, number>();
  const values: string[] = [];

  return {
    values,
    intern(value?: string): number {
      if (!value) return -1;
      const existing = map.get(value);
      if (existing !== undefined) return existing;
      const idx = values.length;
      values.push(value);
      map.set(value, idx);
      return idx;
    },
  };
}
