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
import { TRACK_FLAG } from '../../src/core/soa.ts';
import { processCsvToTrack } from '../../src/workers/telemetry.worker.ts';
import { BASE_MS, labsisCsv, type LabsisRow } from './helpers.ts';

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

  it('summary and track agree across a 10 s recording gap', () => {
    const { trackM, summaryM } = distances(2, (i) => ({ lat: 41.17 + i * 0.001, timestamp_ms: BASE_MS + i * 10_000 }));
    expect(Math.abs(trackM - summaryM)).toBeLessThan(2);
  });

  it('summary and track both reject an impossible GPS jump', () => {
    // One fix 4.2 km away, then back on the route
    const { trackM, summaryM } = distances(20, (i) => ({
      lat: 41.17 + (i * 2) / METERS_PER_DEG_LAT + (i === 10 ? 0.038 : 0),
      speed_kmh: 36,
    }));
    expect(Math.abs(trackM - summaryM)).toBeLessThan(10);
  });

  it('keeps the distance driven before the first GPS fix', () => {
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

describe('A-16 jumps, gaps and unobserved distance', () => {
  /** A drive due north at 36 km/h: 2 m per row. */
  const north = (i: number) => 41.17 + (i * 2) / METERS_PER_DEG_LAT;
  const drive = (i: number): LabsisRow => ({ lat: north(i), speed_kmh: 36 });
  const FAR = 0.038; // 4.2 km of latitude

  function run(count: number, rowAt: (i: number) => LabsisRow) {
    const { trackM, summaryM, track } = distances(count, rowAt);
    expect(Math.abs(trackM - summaryM)).toBeLessThan(0.01);
    const lat = Array.from(track.lat);
    return { distanceM: summaryM, track, minLat: Math.min(...lat), maxLat: Math.max(...lat) };
  }

  it('rejects a wrong first fix instead of the route after it', () => {
    const r = run(20, (i) => ({ ...drive(i), ...(i === 0 ? { lat: north(i) + FAR } : {}) }));
    expect(r.distanceM).toBeCloseTo(38, 0);
    expect(r.maxLat).toBeLessThan(north(20));
    expect(r.minLat).toBeGreaterThan(north(-1));
  });

  it('rejects two impossible fixes in a row', () => {
    const r = run(20, (i) => ({ ...drive(i), ...(i === 10 || i === 11 ? { lat: north(i) + FAR } : {}) }));
    expect(r.distanceM).toBeCloseTo(38, 0);
    expect(r.maxLat).toBeLessThan(north(20));
  });

  it.each([
    ['after', 10],
    ['before', 9],
  ])('rejects a jump just %s a recording gap, although the gap alone could explain it', (_, bad) => {
    const r = run(20, (i) => ({
      ...drive(i),
      timestamp_ms: BASE_MS + i * 200 + (i >= 10 ? 10_000 : 0),
      ...(i === bad ? { lat: north(i) + 0.0045 } : {}), // 500 m
    }));
    expect(r.distanceM).toBeCloseTo(36, 0); // 19 steps, one of them across the gap
    expect(r.maxLat).toBeLessThan(north(20));
  });

  it('keeps the heading through an impossible jump', () => {
    const { track } = run(20, (i) => ({ ...drive(i), ...(i === 10 ? { lon: -8.5 } : {}) }));
    for (const yaw of track.yaw) expect(yaw).toBeCloseTo(Math.PI / 2, 2);
  });

  it('pins an incident on a rejected fix to the route', () => {
    const csv = labsisCsv(20, (i) => ({
      ...drive(i),
      ...(i === 10 ? { lat: north(i) + FAR, accel_lon_comp_g: -0.9 } : {}),
    }));
    const [incident] = processCsvToTrack(csv, undefined, undefined)!.incidents;
    expect(incident!.lat).toBeCloseTo(north(10), 5);
  });

  it('counts a measured tunnel at the end of a trip in both', () => {
    const r = run(100, (i) => (i < 50 ? drive(i) : { lat: '', lon: '', speed_kmh: 36 }));
    expect(r.distanceM).toBeCloseTo(198, 0);
  });

  it('neither moves nor adds distance on a speed held after the last fix', () => {
    const r = run(100, (i) => (i < 50 ? drive(i) : { lat: '', lon: '', speed_kmh: 0 }));
    expect(r.distanceM).toBeCloseTo(98, 0);
    expect(r.maxLat).toBeCloseTo(north(49), 5);
  });

  /** 20 s without a fix (200 m), then a drive north from a first fix. */
  const coldStart = (i: number): LabsisRow =>
    i < 100 ? { lat: '', lon: '', speed_kmh: 36 } : drive(i - 100);

  it('anchors the path before the first fix and turns it to the first GPS heading', () => {
    const { track } = run(200, coldStart);
    expect(track.lat[0]!).toBeCloseTo(north(-100), 5);
    expect(track.lat[50]!).toBeCloseTo(north(-50), 5);
    expect(track.lon[0]!).toBeCloseTo(-8.55, 5);
    expect(track.yaw[0]!).toBeCloseTo(Math.PI / 2, 2);
  });

  it('takes the position of an incident before the first fix from that path', () => {
    const csv = labsisCsv(200, (i) => ({ ...coldStart(i), ...(i === 50 ? { accel_lon_comp_g: -0.9 } : {}) }));
    const [incident] = processCsvToTrack(csv, undefined, undefined)!.incidents;
    expect(incident!.lat).toBeCloseTo(north(-50), 5);
    expect(incident!.lon).toBeCloseTo(-8.55, 5);
  });

  it('adds nothing across a recording gap inside a tunnel', () => {
    // 1 km further on after the gap, still without a fix
    const r = run(60, (i) => ({
      ...(i < 20 ? drive(i) : i < 40 ? { lat: '', lon: '', speed_kmh: 36 } : drive(i + 500)),
      timestamp_ms: BASE_MS + i * 200 + (i >= 30 ? 60_000 : 0),
    }));
    expect(r.distanceM).toBeCloseTo(116, 0); // 59 steps, one of them across the gap
  });
});

describe('A-16 displaced fixes', () => {
  const north = (i: number) => 41.17 + (i * 2) / METERS_PER_DEG_LAT;
  const EAST = -8.55 + 100 / 83_850; // 100 m east of the road
  const noFix: LabsisRow = { lat: '', lon: '', speed_kmh: 36 };
  /** A drive due north at 36 km/h, with the rows of `off` displaced 100 m to the east. */
  const drive = (i: number, off = false): LabsisRow => ({
    lat: north(i),
    speed_kmh: 36,
    ...(off ? { lon: EAST } : {}),
  });

  /** Rows that kept their GPS position. */
  const keptFix = (track: { flags: ArrayLike<number> }, i: number) => (track.flags[i]! & TRACK_FLAG.GPS_VALID) !== 0;

  it.each([
    ['5 s', 25],
    ['20 s', 100],
  ])('drops an offset of %s as a whole, not only at its ends', (_, rows) => {
    const { trackM, summaryM, track } = distances(600, (i) => drive(i, i >= 200 && i < 200 + rows));
    expect(summaryM).toBeCloseTo(1198, 0);
    expect(trackM).toBeCloseTo(1198, 0);
    expect(keptFix(track, 200 + Math.floor(rows / 2))).toBe(false);
  });

  it.each([
    ['10 s', 50],
    ['60 s', 300],
  ])('drops wrong first fixes after %s parked that last until 5 s after moving off', (_, parked) => {
    const { summaryM } = distances(parked + 550, (i) => ({
      ...drive(Math.max(0, i - parked), i < parked + 25),
      speed_kmh: i < parked ? 0 : 36,
    }));
    expect(Math.abs(summaryM - 1098)).toBeLessThan(4);
  });

  it('drops an offset that starts where an outage ends', () => {
    const { summaryM } = distances(600, (i) =>
      i >= 200 && i < 350 ? noFix : drive(i, i >= 350 && i < 375),
    );
    expect(summaryM).toBeCloseTo(1198, 0);
  });

  it('control: keeps a short correct stretch between two outages', () => {
    // 2 s of sky between two tunnels
    const { summaryM, track } = distances(600, (i) =>
      i >= 200 && i < 400 && !(i >= 300 && i < 310) ? noFix : drive(i),
    );
    for (let i = 300; i < 310; i++) expect(keptFix(track, i)).toBe(true);
    expect(summaryM).toBeCloseTo(1198, 0);
  });

  it('keeps the fixes around a repeated one at 144 km/h', () => {
    const fast = (i: number) => 41.17 + (i * 8) / METERS_PER_DEG_LAT;
    const { track } = distances(100, (i) => ({ speed_kmh: 144, lat: fast(i % 10 === 5 ? i - 1 : i) }));
    for (let i = 0; i < 100; i++) expect(keptFix(track, i)).toBe(true);
  });

  it('does not let a wrong position held while parked outrank the driving after it', () => {
    // 60 s parked 4 km from the road, then 40 s of driving before the trip ends
    const { summaryM, track } = distances(500, (i) =>
      i < 300
        ? { lat: north(0) + 0.036, speed_kmh: 0 }
        : drive(i - 300),
    );
    for (let i = 300; i < 500; i++) expect(keptFix(track, i)).toBe(true);
    expect(summaryM).toBeCloseTo(400, 0); // 200 rows of 2 m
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
