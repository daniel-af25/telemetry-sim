/**
 * Trips for the report, through the real pipeline. The recorder is parked at both ends, and what
 * happens near them carries markers that must not be in a protected report.
 */
import type { ReportSource } from '../../src/core/reportData.ts';
import { processCsvToTrack } from '../../src/workers/telemetry.worker.ts';
import { BASE_MS, labsisCsv, type LabsisRow } from '../audit/helpers.ts';

export const HOME = { lat: 41.234567, lon: -8.654321 };
export const DRIVER = 'Zulmira <b>"Marcador"</b> & Filhos';
export const SESSION = 'TRIP_20261117_172131';
/** Only driven near the ends. */
export const HIDDEN_SPEED_KMH = 97;
export const CAR = { id: 1, weight_kg: 1400, power_hp: 150, tire_size: '205/55 R16' };

const M_PER_DEG_LAT = 111_060;
const M_PER_DEG_LON = 83_900;

export interface TripShape {
  /** Heading in radians after `share` (0 to 1) of the trip. */
  headingAt?: (share: number) => number;
  rows?: number;
  rowAt?: (i: number) => LabsisRow;
  from?: { lat: number; lon: number };
}

export function makeReportSource(shape: TripShape = {}): ReportSource {
  const { rows = 2400, rowAt, from = HOME } = shape;
  const headingAt = shape.headingAt ?? ((share) => 0.6 + 1.2 * Math.sin(share * 9));
  let east = 0;
  let north = 0;
  const cells: LabsisRow[] = [];
  for (let i = 0; i < rows; i++) {
    const toEnd = Math.min(i, rows - 1 - i);
    const speed = toEnd < 10 ? 0 : toEnd < 25 ? HIDDEN_SPEED_KMH : 50 + 8 * Math.sin(i / 40);
    const heading = headingAt(i / rows);
    east += (speed / 3.6) * 0.2 * Math.cos(heading);
    north += (speed / 3.6) * 0.2 * Math.sin(heading);
    cells.push({
      lat: (from.lat + north / M_PER_DEG_LAT).toFixed(7),
      lon: (from.lon + east / M_PER_DEG_LON).toFixed(7),
      speed_kmh: speed.toFixed(2),
      driver: `"${DRIVER.replaceAll('"', '""')}"`,
      session_id: SESSION,
      // A hard brake close to home, and three in the shown part
      accel_lon_comp_g: i === 20 ? -0.913 : [900, 1200, 1500].includes(i) ? -0.7 : 0.05,
      ...rowAt?.(i),
    });
  }
  const payload = processCsvToTrack(labsisCsv(rows, (i) => cells[i]!), undefined, CAR);
  return {
    track: payload.track,
    incidents: payload.incidents,
    pillars: payload.pillars,
    summary: payload.summary,
    dataQuality: payload.dataQuality,
    kammLimits: payload.kammLimits,
    vehicleSpecs: payload.vehicleSpecs,
    driverName: payload.sessionVehicleMeta?.driver ?? null,
    tripMode: 'road',
    recordedAtMs: BASE_MS,
  };
}
