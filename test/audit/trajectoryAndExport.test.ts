/**
 * Audit regression: distances, cold GPS start and agreement with LABSIS.
 * Finding A-16 in `docs/AUDIT.md`.
 *
 * Run:
 *   npx vitest run test/audit/trajectoryAndExport.test.ts
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { processCsvToTrack } from '../../src/workers/telemetry.worker.ts';
import { BASE_MS, knownDefect, labsisCsv, type LabsisRow } from './helpers.ts';

const METERS_PER_DEG_LAT = 111_057; // WGS84 meridian at 41°N

function distances(count: number, rowAt: (i: number) => LabsisRow) {
  const { track, summary } = processCsvToTrack(labsisCsv(count, rowAt), undefined, undefined)!;
  return { trackM: track.distM[track.length - 1]!, summaryM: summary.totalDistanceKm * 1000, track };
}

describe('A-16 one definition of distance', () => {
  it('control: summary and track agree on an uninterrupted drive', () => {
    const { trackM, summaryM } = distances(100, (i) => ({ lat: 41.17 + (i * 2) / METERS_PER_DEG_LAT, speed_kmh: 36 }));
    expect(trackM).toBeCloseTo(198, 0);
    expect(Math.abs(trackM - summaryM)).toBeLessThan(2);
  });

  knownDefect('summary and track agree across a 10 s recording gap', () => {
    const { trackM, summaryM } = distances(2, (i) => ({ lat: 41.17 + i * 0.001, timestamp_ms: BASE_MS + i * 10_000 }));
    expect(Math.abs(trackM - summaryM)).toBeLessThan(2);
  });

  knownDefect('summary and track both reject an impossible GPS jump', () => {
    // One fix 4.2 km away, then back on the route
    const { trackM, summaryM } = distances(20, (i) => ({
      lat: 41.17 + (i * 2) / METERS_PER_DEG_LAT + (i === 10 ? 0.038 : 0),
      speed_kmh: 36,
    }));
    expect(Math.abs(trackM - summaryM)).toBeLessThan(10);
  });

  knownDefect('keeps the distance driven before the first GPS fix', () => {
    // 20 s at 36 km/h without a fix (200 m), then a fix heading north
    const { track } = distances(200, (i) => ({
      lat: i < 100 ? '' : 41.17 + ((i - 100) * 2) / METERS_PER_DEG_LAT,
      lon: i < 100 ? '' : -8.55,
      speed_kmh: 36,
    }));
    expect(track.distM[100]!).toBeGreaterThan(180);
    expect(track.distM[100]!).toBeLessThan(220);
  });
});

describe('reconstruction agrees with the columns LABSIS recorded (local trips only)', () => {
  const quantile = (values: number[], q: number): number =>
    [...values].sort((a, b) => a - b)[Math.floor(values.length * q)] ?? Number.NaN;

  for (const id of ['172131', '175207']) {
    const path = resolve('tmp/csv', `session_TRIP_20261117_${id}_telemetry.csv`);

    it.skipIf(!existsSync(path))(`trip ${id}: heading, distance and Kamm index`, () => {
      const csv = readFileSync(path, 'utf-8');
      const [header = '', ...lines] = csv.trim().split(/\r?\n/);
      const names = header.split(',');
      const rows = lines.map((l) => l.split(','));
      const read = (row: string[] | undefined, name: string): number => {
        const raw = row?.[names.indexOf(name)] ?? '';
        return raw === '' ? Number.NaN : Number(raw);
      };
      const { track } = processCsvToTrack(csv, undefined, undefined)!;

      // Match by time, because repairing duplicate timestamps (A-02) removes a few rows
      const startMs = read(rows[0], 'timestamp_ms');
      const indexByMs = new Map(Array.from(track.t, (t, i) => [Math.round(t * 1000), i]));
      const headingErrors: number[] = [];
      const kammErrors: number[] = [];
      rows.forEach((row) => {
        const i = indexByMs.get(read(row, 'timestamp_ms') - startMs);
        if (i === undefined) return;
        kammErrors.push(Math.abs(track.kammIndex[i]! - read(row, 'kamm_index')));
        const heading = read(row, 'heading_deg');
        if (!Number.isFinite(heading) || read(row, 'speed_kmh') < 15) return;
        const delta = 90 - (track.yaw[i]! * 180) / Math.PI - heading;
        headingErrors.push(Math.abs(((((delta + 540) % 360) + 360) % 360) - 180));
      });
      const labsisKm = read(rows.at(-1), 'distance_cum_km');

      expect(kammErrors.length).toBeGreaterThan(rows.length * 0.99);
      expect(quantile(headingErrors, 0.5)).toBeLessThan(2);
      expect(quantile(kammErrors, 0.95)).toBeLessThan(0.02);
      expect(Math.abs(track.distM[track.length - 1]! / 1000 / labsisKm - 1)).toBeLessThan(0.02);
    });
  }
});
