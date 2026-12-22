/**
 * Issue #78: what a report may contain (`src/core/reportData.ts`).
 *
 * Run:
 *   npx vitest run test/reportData.test.ts
 */
import { describe, expect, it } from 'vitest';
import {
  buildReportData,
  DEFAULT_HIDDEN_RANGE,
  DEFAULT_REPORT_OPTIONS,
  findShownPieces,
  MAX_REPORT_INCIDENTS,
  type ReportSource,
} from '../src/core/reportData.ts';
import { DRIVER, HIDDEN_SPEED_KMH, makeReportSource } from './fixtures/reportTrips.ts';

const source = makeReportSource();
const protectedData = buildReportData(source, DEFAULT_REPORT_OPTIONS, 'UTC');
const openData = buildReportData(source, { hidden: null, showDriver: true }, 'UTC');

function shownRows({ track }: ReportSource): number[] {
  return findShownPieces(track, DEFAULT_HIDDEN_RANGE).flatMap(({ start, end }) =>
    Array.from({ length: end - start + 1 }, (_, k) => start + k),
  );
}

function distanceM({ track }: ReportSource, a: number, b: number): number {
  return Math.hypot(track.x[a]! - track.x[b]!, track.y[a]! - track.y[b]!);
}

describe('the hidden zones', () => {
  it('keep every shown point at least 200 m from both ends, on trips in all directions', () => {
    for (let k = 0; k < 24; k++) {
      const trip = makeReportSource({
        rows: 1000,
        headingAt: (share) => (k * Math.PI) / 12 + Math.sin(share * 5),
      });
      const rows = shownRows(trip);
      const last = trip.track.length - 1;
      expect(rows.length).toBeGreaterThan(100);
      for (const row of rows) {
        expect(distanceM(trip, row, 0)).toBeGreaterThanOrEqual(200);
        expect(distanceM(trip, row, last)).toBeGreaterThanOrEqual(200);
      }
      // The circle, and at most the diagonal of one grid cell
      expect(distanceM(trip, rows[0]!, 0)).toBeLessThan(500 + 165);
    }
  });

  it('differ between trips on the same road, but not between reports of one trip', () => {
    const cuts = Array.from({ length: 12 }, (_, k) => {
      const trip = makeReportSource({
        rows: 1000,
        headingAt: () => 0,
        // Another trip along the same road has other GPS noise
        rowAt: (i) => (i === 500 + k ? { lat: '', lon: '' } : {}),
      });
      expect(shownRows(trip)).toEqual(shownRows(trip));
      return Math.round(distanceM(trip, shownRows(trip)[0]!, 0));
    });
    expect(new Set(cuts).size).toBeGreaterThan(1);
    // Rounded to the grid: a few lines instead of twelve lengths
    expect(new Set(cuts).size).toBeLessThanOrEqual(5);
  });

  it('also hide the place when the trip passes it on the way', () => {
    // A closed loop, driven twice
    const loop = makeReportSource({ headingAt: (share) => share * 4 * Math.PI });
    const pieces = findShownPieces(loop.track, DEFAULT_HIDDEN_RANGE);
    expect(pieces).toHaveLength(2);
    for (const row of shownRows(loop)) {
      expect(distanceM(loop, row, 0)).toBeGreaterThanOrEqual(200);
    }
    const { chart, route } = buildReportData(loop, DEFAULT_REPORT_OPTIONS).shown!;
    expect(chart.cutsSec).toHaveLength(1);
    expect(route?.starts).toHaveLength(2);
    // The time spent in the zone is left out too
    const seconds = pieces.map(({ start, end }) => loop.track.t[end]! - loop.track.t[start]!);
    expect(chart.totalSec).toBeCloseTo(seconds[0]! + seconds[1]!, 6);
  });

  it('hide everything before the first and after the last measured position', () => {
    const trip = makeReportSource({
      rowAt: (i) => (i < 300 || i > 2200 ? { lat: '', lon: '', speed_kmh: 0 } : {}),
    });
    const rows = shownRows(trip);
    expect(rows[0]).toBeGreaterThan(300);
    expect(rows.at(-1)).toBeLessThan(2200);
    expect(distanceM(trip, rows[0]!, 300)).toBeGreaterThanOrEqual(200);
  });
});

describe('a protected report', () => {
  it('has no name, time of day or exact numbers of the whole trip', () => {
    expect(protectedData.driverName).toBeNull();
    expect(protectedData.recordedAt).toBe('17/11/2026');
    expect(protectedData.quality.report).toBeNull();
    for (const { score } of protectedData.pillars) expect(score % 5).toBe(0);
    const { distanceKm, durationSec, movingSec } = protectedData.shown!;
    expect(distanceKm * 10).toBeCloseTo(Math.round(distanceKm * 10), 9);
    expect([durationSec % 60, movingSec % 60]).toEqual([0, 0]);
    expect(distanceKm).toBeLessThan(source.summary.totalDistanceKm - 0.3);
  });

  it('takes its peaks, incidents and times from the shown part only', () => {
    const { peakSpeedKmh, peakBrakeG, incidents, omittedIncidents } = protectedData.shown!;
    expect(source.summary.peakSpeedKmh).toBeCloseTo(HIDDEN_SPEED_KMH);
    expect(peakSpeedKmh).toBeLessThan(60);
    expect(peakBrakeG).toBeCloseTo(0.7, 2);
    expect(source.incidents).toHaveLength(4);
    expect(incidents).toHaveLength(3);
    expect(omittedIncidents).toBe(0);
    const startSec = source.track.t[shownRows(source)[0]!]!;
    expect(incidents[0]!.timeSec).toBeCloseTo(900 * 0.2 - startSec, 6);
  });

  it('does not depend on what happens in the hidden part', () => {
    const shown = new Set(shownRows(source));
    const places = new Set([0, source.track.length - 1]);
    const spoil = (values: Float32Array | Float64Array, by: number) =>
      values.map((value, row) => (shown.has(row) || places.has(row) ? value : value + by));
    const { track } = source;
    const other = {
      ...track,
      x: spoil(track.x, 5000) as Float64Array,
      y: spoil(track.y, -7000) as Float64Array,
      ax: spoil(track.ax, 30) as Float32Array,
      ay: spoil(track.ay, 30) as Float32Array,
      speedMs: spoil(track.speedMs, 80) as Float32Array,
      kammIndex: spoil(track.kammIndex, 9) as Float32Array,
    };
    expect(buildReportData({ ...source, track: other }, DEFAULT_REPORT_OPTIONS, 'UTC')).toEqual(
      protectedData,
    );
  });

  it('keeps the grade of the whole trip', () => {
    const { finalScore, grade, scoringVersion } = source.summary;
    expect(protectedData.grade).toEqual({ score: finalScore, letter: grade, scoringVersion });
  });
});

describe('a report without protection', () => {
  it('shows the whole trip with the numbers of the app', () => {
    const { summary, incidents, pillars } = source;
    expect(openData).toMatchObject({ driverName: DRIVER, hidden: null });
    expect(openData.recordedAt).toMatch(/^17\/11\/2026.*\d\d:\d\d$/);
    expect(openData.shown).toMatchObject({
      distanceKm: summary.totalDistanceKm,
      durationSec: summary.totalElapsedSec,
      peakSpeedKmh: summary.peakSpeedKmh,
      peakBrakeG: summary.peakBrakeG,
    });
    expect(openData.shown?.incidents).toHaveLength(incidents.length);
    expect(openData.pillars.map(({ score }) => score)).toEqual(pillars.map(({ score }) => score));
  });
});

describe('unusual trips', () => {
  it('shows nothing of a trip that is all near its ends', () => {
    const short = buildReportData(makeReportSource({ rows: 200 }), DEFAULT_REPORT_OPTIONS);
    expect(short).toMatchObject({ shown: null, nothingShown: 'too_short', grade: null });
    expect(short.gradeBlockers).toEqual(['few_samples', 'little_movement']);
    expect(short.pillars).toEqual([]);
  });

  it('says that a trip has no positions', () => {
    const blind = makeReportSource({ rowAt: () => ({ lat: '', lon: '', speed_kmh: 0 }) });
    expect(buildReportData(blind, DEFAULT_REPORT_OPTIONS)).toMatchObject({
      shown: null,
      nothingShown: 'no_positions',
    });
    expect(buildReportData(blind, { hidden: null, showDriver: false }).shown?.route).toBeNull();
  });

  it('keeps the most severe incidents when there are too many', () => {
    const wild = makeReportSource({
      rowAt: (i) => (i % 40 === 0 ? { accel_lon_comp_g: i % 80 === 0 ? -0.95 : -0.6 } : {}),
    });
    const { incidents, omittedIncidents } = buildReportData(wild, DEFAULT_REPORT_OPTIONS).shown!;
    expect(incidents).toHaveLength(MAX_REPORT_INCIDENTS);
    expect(omittedIncidents).toBeGreaterThan(10);
    expect(incidents.every(({ points }) => points === 7)).toBe(true);
    const times = incidents.map(({ timeSec }) => timeSec);
    expect(times).toEqual([...times].sort((a, b) => a - b));
  });
});
