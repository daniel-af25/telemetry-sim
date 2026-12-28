/**
 * Multi-format telemetry CSV parser (`labsis_v22_export` 33 columns and `generic_iso`).
 * Preserves tunnel rows (empty or 0,0 `lat/lon` -> `gpsValid: false`), applies robust
 * milli-G detection (median |accelZ| > 100 || p95 xy > 15), spike filtering, and `extraChannels` discovery.
 *
 * Tests:
 *   npx vitest run test/parser.test.ts
 */
import { splitCsvLine } from './csvUtils.ts';
import {
  computeSampleTiming,
  parseTimestampMs,
  repairTimeline,
  type SampleTiming,
} from './timestamps.ts';
import type { TelemetryPointRaw } from './types.ts';

const MILLI_G_MEDIAN_ACCEL_Z_THRESHOLD = 100;
const MILLI_G_P95_XY_THRESHOLD = 15;
const SPIKE_ACCEL_LIMIT_G = 25;
const SPIKE_GYRO_LIMIT_DPS = 2000;
/** A working accelerometer measures about 1 g. Readings far below that mean there is no sensor. */
const IMU_DEAD_ACCEL_G = 0.3;
/** Identical readings for this long (5 s at 5 Hz) mean a stuck bus: real values keep changing. */
const IMU_FROZEN_MIN_ROWS = 25;
/** An isolated bad reading repeats the last good one for this long (1 s), then reads as level. */
const IMU_HOLD_ROWS = 5;

export type CsvProfile = 'labsis_v22_export' | 'generic_iso';

export interface ParsedSessionVehicleMeta {
  sessionId?: string;
  driver?: string;
  vehicle?: string;
  /** Catalog id of the car, for exports that have a `catalog_id` column. */
  catalogId?: number;
  powerHp?: number;
  curbWeightKg?: number;
  pilotWeightKg?: number;
  passengerWeightKg?: number;
  payloadKg?: number;
  grossMassKg?: number;
  limitLatG?: number;
  limitAccelG?: number;
  limitBrakeG?: number;
}

export interface RejectedRowCounts {
  /** Fewer cells than the header. */
  incompleteRow: number;
  /** Text where a number was expected. */
  invalidValue: number;
  /** Acceleration or rotation beyond the sensor's plausible range. */
  spike: number;
}

/** Rows without a trustworthy IMU reading. Each row counts once. */
export interface ImuRowCounts {
  missing: number;
  dead: number;
  frozen: number;
  /** Rows rejected for unreadable or impossible IMU values. */
  invalid: number;
}

export interface ParseCsvResult {
  columns: string[];
  delimiter: ',' | ';';
  rejectedRows: RejectedRowCounts;
  imuRows: ImuRowCounts;
  profile: CsvProfile;
  metadata: Record<string, string>;
  sessionVehicleMeta?: ParsedSessionVehicleMeta;
  scalingFactor: number;
  extraChannels: string[];
  data: TelemetryPointRaw[];
  /** Rows whose time was missing, repeated or out of order, and was repaired. */
  repairedTimestampCount: number;
  /** One entry per `data` row: true without a trustworthy IMU reading. */
  imuFault: boolean[];
  /** One entry per `data` row: true while the GPS time was frozen. */
  gpsTimeFrozen: boolean[];
  /** A stop of the GPS time that the recorded samples cannot bridge. */
  hasUnbridgedStop: boolean;
  /** One entry per `data` row: true when the speed was unknown and `speed` is an estimate. */
  speedEstimated: boolean[];
  /** Estimated rows without a measured speed on both sides: they prove no movement. */
  speedOneSided: boolean[];
}

const GENERIC_CORE_COLUMNS = new Set([
  'timestamp',
  'lat',
  'lon',
  'speed',
  'accelX',
  'accelY',
  'accelZ',
  'gyroZ',
  'gyroX',
  'gyroY',
  'alt',
]);

const V22_KNOWN_COLUMNS = new Set([
  'sample_index',
  'timestamp',
  'timestamp_ms',
  'elapsed_s',
  'dt_s',
  'lat',
  'lon',
  'speed_kmh',
  'speed_ms',
  'distance_cum_km',
  'heading_deg',
  'accel_x_raw_g',
  'accel_y_raw_g',
  'accel_z_raw_g',
  'accel_lat_comp_g',
  'accel_lon_comp_g',
  'gyro_x_dps',
  'gyro_y_dps',
  'gyro_z_dps',
  'road_grade_pct',
  'kamm_index',
  'session_id',
  'driver',
  'vehicle',
  'power_hp',
  'curb_weight_kg',
  'pilot_weight_kg',
  'passenger_weight_kg',
  'payload_kg',
  'gross_mass_kg',
  'limit_lat_g',
  'limit_accel_g',
  'limit_brake_g',
  'catalog_id',
]);

interface RawParsedRow {
  timestamp: string | number;
  timestampMs: number;
  lat: number | null;
  lon: number | null;
  gpsValid: boolean;
  speed: number;
  accelX: number;
  accelY: number;
  accelZ: number;
  accelLatCompG?: number;
  accelLonCompG?: number;
  gyroZ: number;
  gyroX?: number;
  gyroY?: number;
  alt?: number;
  roadGradePct?: number;
  kammIndex?: number;
  extras?: Record<string, number>;
}

/**
 * Multi-format telemetry CSV parser supporting:
 * - `labsis_v22_export` (33-column session exports with compensated G, road grade, and vehicle metadata)
 * - `generic_iso` (ISO 8855 / synthetic fixtures with `# key=value` headers and robust milli-G detection)
 */
export function parseCsv(csvContent: string): ParseCsvResult {
  const metadata: Record<string, string> = {};
  const lines = csvContent.split(/\r?\n/);

  let headerLine: string | null = null;
  const dataLines: string[] = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    if (trimmed.startsWith('#')) {
      const commentBody = trimmed.slice(1).trim();
      const eqIdx = commentBody.indexOf('=');
      if (eqIdx !== -1) {
        const key = commentBody.slice(0, eqIdx).trim();
        const value = commentBody.slice(eqIdx + 1).trim();
        if (key) {
          metadata[key] = value;
        }
      }
      continue;
    }

    if (headerLine === null) {
      headerLine = trimmed;
    } else {
      dataLines.push(trimmed);
    }
  }

  if (!headerLine) {
    return {
      profile: 'generic_iso',
      columns: [],
      delimiter: ',',
      rejectedRows: { incompleteRow: 0, invalidValue: 0, spike: 0 },
      imuRows: { missing: 0, dead: 0, frozen: 0, invalid: 0 },
      metadata,
      scalingFactor: 1,
      extraChannels: [],
      data: [],
      repairedTimestampCount: 0,
      imuFault: [],
      gpsTimeFrozen: [],
      hasUnbridgedStop: false,
      speedEstimated: [],
      speedOneSided: [],
    };
  }

  const delimiter = headerLine.includes(';') && !headerLine.includes(',') ? ';' : ',';
  const headers = splitCsvLine(headerLine, delimiter).map((h) => h.trim());
  const colIndex = new Map<string, number>();

  headers.forEach((header, idx) => {
    colIndex.set(header, idx);
  });

  const isV22 =
    metadata['frame'] !== 'iso8855' &&
    (colIndex.has('accel_x_raw_g') ||
      colIndex.has('speed_kmh') ||
      (colIndex.has('accel_lat_comp_g') && colIndex.has('accel_lon_comp_g')));

  const profile: CsvProfile = isV22 ? 'labsis_v22_export' : 'generic_iso';
  const knownCols = isV22 ? V22_KNOWN_COLUMNS : GENERIC_CORE_COLUMNS;

  const candidateExtraChannels = headers.filter((h) => h !== '' && !knownCols.has(h));
  const numericExtraSet = new Set<string>();

  const rawRows: RawParsedRow[] = [];
  const rejectedRows: RejectedRowCounts = { incompleteRow: 0, invalidValue: 0, spike: 0 };
  const absAccelZValues: number[] = [];
  const maxAbsXyValues: number[] = [];
  let sessionVehicleMeta: ParsedSessionVehicleMeta | undefined;
  /** Rows dropped because of what the IMU wrote; they count against the grade. */
  let rejectedImuRows = 0;

  for (const line of dataLines) {
    const cells = splitCsvLine(line, delimiter).map((c) => c.trim());
    if (cells.length < headers.length) {
      rejectedRows.incompleteRow++;
      continue;
    }

    const rawTimestamp = getCell(cells, colIndex, 'timestamp');
    const numericTs = Number(rawTimestamp);
    const timestamp: string | number =
      rawTimestamp !== '' && Number.isFinite(numericTs) ? numericTs : rawTimestamp;

    const rawTsMs = isV22 ? getCell(cells, colIndex, 'timestamp_ms') : '';
    const timestampMs =
      rawTsMs !== '' ? parseTimestampMs(rawTsMs, 'ms') : parseTimestampMs(timestamp);

    const rawLat = parseOptionalNumber(cells, colIndex, 'lat');
    const rawLon = parseOptionalNumber(cells, colIndex, 'lon');
    const isTunnel =
      rawLat === undefined ||
      rawLon === undefined ||
      (rawLat === 0 && rawLon === 0);
    const lat = isTunnel ? null : rawLat;
    const lon = isTunnel ? null : rawLon;
    const gpsValid = !isTunnel;

    const reading = parseReading(cells, colIndex, isV22 ? 'speed_kmh' : 'speed');
    // Without a fix the firmware sends 0.0. NaN marks the speed as unknown until it is estimated.
    const speed = reading === 0 && !gpsValid ? Number.NaN : reading;
    // A blank IMU cell is NaN (unknown, never zero); text that is not a number is null
    const accelX = parseReading(cells, colIndex, isV22 ? 'accel_x_raw_g' : 'accelX');
    const accelY = parseReading(cells, colIndex, isV22 ? 'accel_y_raw_g' : 'accelY');
    const accelZ = parseReading(cells, colIndex, isV22 ? 'accel_z_raw_g' : 'accelZ');
    const gyroZ = parseReading(cells, colIndex, isV22 ? 'gyro_z_dps' : 'gyroZ');

    if (
      speed === null ||
      accelX === null ||
      accelY === null ||
      accelZ === null ||
      gyroZ === null
    ) {
      rejectedRows.invalidValue++;
      if ([accelX, accelY, accelZ, gyroZ].includes(null)) rejectedImuRows++;
      continue;
    }

    if (Number.isFinite(accelZ)) absAccelZValues.push(Math.abs(accelZ));
    if (Number.isFinite(accelX) && Number.isFinite(accelY)) {
      maxAbsXyValues.push(Math.max(Math.abs(accelX), Math.abs(accelY)));
    }

    const row: RawParsedRow = {
      timestamp,
      timestampMs,
      lat,
      lon,
      gpsValid,
      speed,
      accelX,
      accelY,
      accelZ,
      gyroZ,
    };

    const gyroX = parseOptionalNumber(
      cells,
      colIndex,
      isV22 ? 'gyro_x_dps' : 'gyroX',
    );
    const gyroY = parseOptionalNumber(
      cells,
      colIndex,
      isV22 ? 'gyro_y_dps' : 'gyroY',
    );
    const alt = parseOptionalNumber(cells, colIndex, 'alt');
    if (gyroX !== undefined) row.gyroX = gyroX;
    if (gyroY !== undefined) row.gyroY = gyroY;
    if (alt !== undefined) row.alt = alt;

    if (isV22) {
      const accelLatCompG = parseOptionalNumber(cells, colIndex, 'accel_lat_comp_g');
      const accelLonCompG = parseOptionalNumber(cells, colIndex, 'accel_lon_comp_g');
      const roadGradePct = parseOptionalNumber(cells, colIndex, 'road_grade_pct');
      const kammIndex = parseOptionalNumber(cells, colIndex, 'kamm_index');
      if (accelLatCompG !== undefined) row.accelLatCompG = accelLatCompG;
      if (accelLonCompG !== undefined) row.accelLonCompG = accelLonCompG;
      if (roadGradePct !== undefined) row.roadGradePct = roadGradePct;
      if (kammIndex !== undefined) row.kammIndex = kammIndex;

      if (!sessionVehicleMeta) {
        sessionVehicleMeta = extractV22SessionMeta(cells, colIndex);
      }
    }

    if (candidateExtraChannels.length > 0) {
      const extras: Record<string, number> = {};
      for (const channel of candidateExtraChannels) {
        const val = parseOptionalNumber(cells, colIndex, channel);
        if (val !== undefined) {
          extras[channel] = val;
          numericExtraSet.add(channel);
        }
      }
      if (Object.keys(extras).length > 0) {
        row.extras = extras;
      }
    }

    rawRows.push(row);
  }

  const medianAbsAccelZ = computeMedian(absAccelZValues);
  const p95MaxAbsXy = computePercentile(maxAbsXyValues, 0.95);
  const scalingFactor =
    !isV22 &&
    (medianAbsAccelZ > MILLI_G_MEDIAN_ACCEL_Z_THRESHOLD ||
      p95MaxAbsXy > MILLI_G_P95_XY_THRESHOLD)
      ? 1000
      : 1;

  const filteredRows: RawParsedRow[] = [];
  for (const row of rawRows) {
    const accelX = row.accelX / scalingFactor;
    const accelY = row.accelY / scalingFactor;
    const accelZ = row.accelZ / scalingFactor;

    if (
      Math.abs(accelX) > SPIKE_ACCEL_LIMIT_G ||
      Math.abs(accelY) > SPIKE_ACCEL_LIMIT_G ||
      Math.abs(accelZ) > SPIKE_ACCEL_LIMIT_G ||
      Math.abs(row.accelLatCompG ?? 0) > SPIKE_ACCEL_LIMIT_G ||
      Math.abs(row.accelLonCompG ?? 0) > SPIKE_ACCEL_LIMIT_G ||
      Math.abs(row.gyroZ) > SPIKE_GYRO_LIMIT_DPS
    ) {
      rejectedRows.spike++;
      rejectedImuRows++;
      continue;
    }

    filteredRows.push({
      ...row,
      accelX,
      accelY,
      accelZ,
    });
  }

  const { counts, fault: imuFault } = checkImuReadings(filteredRows);
  const imuRows = { ...counts, invalid: rejectedImuRows };

  const timeline = repairTimeline(filteredRows.map((r) => r.timestampMs));
  const timing = computeSampleTiming(timeline.timesMs);
  // While the GPS time stands still, its speed is an old one: estimate it like a missing speed
  const isStale = filteredRows.map(
    (row, i) => timeline.frozen[i] === true && row.timestampMs === filteredRows[i - 1]?.timestampMs,
  );
  filteredRows.forEach((row, i) => {
    if (isStale[i]) row.speed = Number.NaN;
  });
  const { estimated: speedEstimated, oneSided: speedOneSided } = estimateUnknownSpeeds(
    filteredRows,
    timing,
  );
  const data: TelemetryPointRaw[] = filteredRows.map((row, idx) => {
    const sampleTiming = timing[idx];
    return {
      ...row,
      timestampMs: timeline.timesMs[idx] ?? row.timestampMs,
      elapsedSec: sampleTiming?.elapsedSec ?? 0,
      dtSec: sampleTiming?.dtSec ?? 0.2,
      isGap: sampleTiming?.isGap ?? false,
      ...(speedEstimated[idx] ? { speedEstimated: true } : {}),
    };
  });

  const extraChannels = candidateExtraChannels.filter((ch) => numericExtraSet.has(ch));

  return {
    profile,
    columns: headers,
    delimiter,
    rejectedRows,
    imuRows,
    metadata,
    ...(sessionVehicleMeta ? { sessionVehicleMeta } : {}),
    scalingFactor,
    extraChannels,
    data,
    repairedTimestampCount: timeline.repairedCount,
    imuFault,
    gpsTimeFrozen: timeline.frozen,
    hasUnbridgedStop: timeline.hasUnbridgedStop,
    speedEstimated,
    speedOneSided,
  };
}

/**
 * Finds rows with a missing, dead (0 g) or frozen IMU and, so that playback still works,
 * replaces their unusable values with the last good ones or with a level, still car.
 */
function checkImuReadings(rows: RawParsedRow[]): {
  counts: Omit<ImuRowCounts, 'invalid'>;
  fault: boolean[];
} {
  const counts = { missing: 0, dead: 0, frozen: 0 };
  const fault = new Array<boolean>(rows.length).fill(false);
  const hasCompensated = rows.some(
    (r) => r.accelLatCompG !== undefined && r.accelLonCompG !== undefined,
  );

  const signatures = rows.map((r) =>
    [r.accelX, r.accelY, r.accelZ, r.gyroX, r.gyroY, r.gyroZ].join(),
  );
  const frozen = new Array<boolean>(rows.length).fill(false);
  for (let start = 0, i = 1; i <= rows.length; i++) {
    if (i < rows.length && signatures[i] === signatures[start]) continue;
    if (i - start >= IMU_FROZEN_MIN_ROWS) frozen.fill(true, start, i);
    start = i;
  }

  const level = { accelX: 0, accelY: 0, accelZ: 1, gyroZ: 0 };
  const channels = ['accelX', 'accelY', 'accelZ', 'gyroZ'] as const;
  let lastGood = level;
  let badRows = 0;

  rows.forEach((row, i) => {
    const blank = channels.some((c) => Number.isNaN(row[c]));
    const incompletePair =
      hasCompensated && (row.accelLatCompG === undefined || row.accelLonCompG === undefined);
    const dead = !blank && Math.hypot(row.accelX, row.accelY, row.accelZ) < IMU_DEAD_ACCEL_G;

    if (blank || incompletePair) counts.missing++;
    else if (dead) counts.dead++;
    else if (frozen[i]) counts.frozen++;
    fault[i] = blank || incompletePair || dead || frozen[i] === true;

    if (!blank && !dead) {
      lastGood = { accelX: row.accelX, accelY: row.accelY, accelZ: row.accelZ, gyroZ: row.gyroZ };
      badRows = 0;
      return;
    }
    const fallback = ++badRows > IMU_HOLD_ROWS ? level : lastGood;
    for (const c of channels) {
      if (dead || Number.isNaN(row[c])) row[c] = fallback[c];
    }
  });

  return { counts, fault };
}

/** The firmware pauses for about 1.1 s when it restarts the GPS during an outage. */
export const MAX_REPORT_PAUSE_SEC = 2.0;

/**
 * Fills unknown speeds, interpolating over time between the last and the next known ones (so a
 * parked car stays at 0). With one side only it holds that value and marks the row `oneSided`,
 * as it does with no side at all. Recording gaps are not crossed, but a report pause of up to 2 s
 * between two rows without a speed does not split their stretch.
 */
function estimateUnknownSpeeds(
  rows: RawParsedRow[],
  timing: SampleTiming[],
): { estimated: boolean[]; oneSided: boolean[] } {
  const unknown = rows.map((r) => Number.isNaN(r.speed));
  const oneSided = new Array<boolean>(rows.length).fill(false);
  const elapsed = (i: number): number => timing[i]?.elapsedSec ?? 0;

  for (let start = 0; start < rows.length; start++) {
    if (!unknown[start]) continue;

    let end = start + 1;
    while (end < rows.length && unknown[end] && elapsed(end) - elapsed(end - 1) <= MAX_REPORT_PAUSE_SEC) {
      end++;
    }

    const before = start > 0 && !timing[start]?.isGap ? rows[start - 1] : undefined;
    const after = end < rows.length && !timing[end]?.isGap ? rows[end] : undefined;
    const from = before?.speed ?? after?.speed ?? 0;
    const to = after?.speed ?? from;
    const spanSec = before && after ? elapsed(end) - elapsed(start - 1) : 0;

    for (let i = start; i < end; i++) {
      const row = rows[i];
      if (!row) continue;
      const share = spanSec > 0 ? (elapsed(i) - elapsed(start - 1)) / spanSec : 0;
      row.speed = from + (to - from) * share;
      oneSided[i] = !(before && after);
    }
    start = end - 1;
  }

  return { estimated: unknown, oneSided };
}

function extractV22SessionMeta(
  cells: string[],
  colIndex: Map<string, number>,
): ParsedSessionVehicleMeta {
  const sessionId = parseOptionalString(cells, colIndex, 'session_id');
  const driver = parseOptionalString(cells, colIndex, 'driver');
  const vehicle = parseOptionalString(cells, colIndex, 'vehicle');
  const catalogId = parseOptionalNumber(cells, colIndex, 'catalog_id');
  const powerHp = parseOptionalNumber(cells, colIndex, 'power_hp');
  const curbWeightKg = parseOptionalNumber(cells, colIndex, 'curb_weight_kg');
  const pilotWeightKg = parseOptionalNumber(cells, colIndex, 'pilot_weight_kg');
  const passengerWeightKg = parseOptionalNumber(cells, colIndex, 'passenger_weight_kg');
  const payloadKg = parseOptionalNumber(cells, colIndex, 'payload_kg');
  const grossMassKg = parseOptionalNumber(cells, colIndex, 'gross_mass_kg');
  const limitLatG = parseOptionalNumber(cells, colIndex, 'limit_lat_g');
  const limitAccelG = parseOptionalNumber(cells, colIndex, 'limit_accel_g');
  const limitBrakeG = parseOptionalNumber(cells, colIndex, 'limit_brake_g');

  return {
    ...(sessionId !== undefined ? { sessionId } : {}),
    ...(driver !== undefined ? { driver } : {}),
    ...(vehicle !== undefined ? { vehicle } : {}),
    ...(catalogId !== undefined ? { catalogId } : {}),
    ...(powerHp !== undefined ? { powerHp } : {}),
    ...(curbWeightKg !== undefined ? { curbWeightKg } : {}),
    ...(pilotWeightKg !== undefined ? { pilotWeightKg } : {}),
    ...(passengerWeightKg !== undefined ? { passengerWeightKg } : {}),
    ...(payloadKg !== undefined ? { payloadKg } : {}),
    ...(grossMassKg !== undefined ? { grossMassKg } : {}),
    ...(limitLatG !== undefined ? { limitLatG } : {}),
    ...(limitAccelG !== undefined ? { limitAccelG } : {}),
    ...(limitBrakeG !== undefined ? { limitBrakeG } : {}),
  };
}

function computeMedian(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid] ?? 0;
  }
  const a = sorted[mid - 1] ?? 0;
  const b = sorted[mid] ?? 0;
  return (a + b) / 2;
}

function computePercentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor(p * (sorted.length - 1))));
  return sorted[idx] ?? 0;
}

function getCell(
  cells: string[],
  colIndex: Map<string, number>,
  name: string,
): string {
  const idx = colIndex.get(name);
  return idx !== undefined ? (cells[idx] ?? '') : '';
}

/** NaN for a blank cell, null for a cell that is not a number. */
function parseReading(
  cells: string[],
  colIndex: Map<string, number>,
  name: string,
): number | null {
  const raw = getCell(cells, colIndex, name);
  if (raw === '') return Number.NaN;
  const num = Number(raw);
  return Number.isFinite(num) ? num : null;
}

function parseOptionalString(
  cells: string[],
  colIndex: Map<string, number>,
  name: string,
): string | undefined {
  const raw = getCell(cells, colIndex, name);
  return raw !== '' ? raw : undefined;
}

function parseOptionalNumber(
  cells: string[],
  colIndex: Map<string, number>,
  name: string,
): number | undefined {
  const raw = getCell(cells, colIndex, name);
  if (raw === '') return undefined;
  const num = Number(raw);
  return Number.isFinite(num) ? num : undefined;
}
