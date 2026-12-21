/**
 * Shared helpers for the audit regression tests (`docs/AUDIT.md`).
 *
 * `knownDefect` marks a confirmed defect that is not fixed yet. It asserts the CORRECT behaviour
 * and expects that assertion to fail, so `npm run check` stays green while the defect exists.
 * Once the defect is fixed the test turns red: replace `knownDefect` with `it` to lock the fix in.
 *
 * List every open defect with its real failure message (PowerShell):
 *   $env:AUDIT_STRICT='1'; npx vitest run test/audit; Remove-Item Env:AUDIT_STRICT
 */
import { it } from 'vitest';

export const knownDefect = process.env['AUDIT_STRICT'] === '1' ? it : it.fails;

export const G = 9.80665;
export const BASE_MS = 1794936091800;

const LABSIS_DEFAULTS = {
  sample_index: 0,
  timestamp: '',
  timestamp_ms: BASE_MS,
  elapsed_s: 0,
  dt_s: 0.2,
  lat: 41.17,
  lon: -8.55,
  speed_kmh: 50,
  speed_ms: 13.889,
  distance_cum_km: 0,
  heading_deg: 0,
  accel_x_raw_g: 0,
  accel_y_raw_g: 0,
  accel_z_raw_g: 1,
  accel_lat_comp_g: 0,
  accel_lon_comp_g: 0,
  gyro_x_dps: 0,
  gyro_y_dps: 0,
  gyro_z_dps: 0,
  road_grade_pct: 0,
  kamm_index: 0,
  session_id: 'TRIP_AUDIT',
  driver: 'Test Driver',
  vehicle: 'CSV CAR',
  power_hp: 204,
  curb_weight_kg: 1635,
  pilot_weight_kg: 75,
  passenger_weight_kg: 75,
  payload_kg: 150,
  gross_mass_kg: 1785,
  limit_lat_g: 0.47,
  limit_accel_g: 0.48,
  limit_brake_g: 0.52,
} satisfies Record<string, string | number>;

export type LabsisRow = Partial<Record<keyof typeof LABSIS_DEFAULTS, string | number>>;

/**
 * Builds a 33-column LABSIS v2.2 CSV. Rows are 0.2 s apart unless `timestamp_ms` is given.
 * Pass `''` for a cell to simulate a missing measurement.
 */
export function labsisCsv(count: number, rowAt: (i: number) => LabsisRow = () => ({})): string {
  const columns = Object.keys(LABSIS_DEFAULTS) as Array<keyof typeof LABSIS_DEFAULTS>;
  const lines = [columns.join(',')];
  for (let i = 0; i < count; i++) {
    const row = {
      ...LABSIS_DEFAULTS,
      sample_index: i,
      timestamp_ms: BASE_MS + i * 200,
      // A working accelerometer never repeats exactly: identical readings count as a stuck sensor
      accel_z_raw_g: 1 + (i % 5) * 1e-4,
      ...rowAt(i),
    };
    lines.push(columns.map((c) => row[c]).join(','));
  }
  return lines.join('\n');
}
