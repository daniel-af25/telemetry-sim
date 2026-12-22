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
  findHiddenZones,
  findShownPieces,
  GRID_STEP_DEG,
  HIDDEN_RANGES,
  MAX_REPORT_INCIDENTS,
  type ReportSource,
} from '../src/core/reportData.ts';
import { wgs84ToEnu } from '../src/core/kinematics.ts';
import { TRACK_FLAG } from '../src/core/soa.ts';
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

describe('several reports of one trip', () => {
  /** The centres of the zones around the start, in metres from it, one for each setting. */
  function centresFromStart(trip: ReportSource): Array<{ x: number; y: number }> {
    const { lat, lon } = trip.track;
    return HIDDEN_RANGES.map((range) =>
      wgs84ToEnu(
        findHiddenZones(trip.track, range)[0]!.centre.lat,
        findHiddenZones(trip.track, range)[0]!.centre.lon,
        { lat: lat[0]!, lon: lon[0]! },
      ),
    );
  }
  const trips = Array.from({ length: 60 }, (_, k) =>
    makeReportSource({ rows: 300, from: { lat: 41 + k / 97, lon: -8 } }),
  );

  it('with other settings do not give the place away together', () => {
    let along = 0;
    for (const trip of trips) {
      const centres = centresFromStart(trip);
      for (let k = 1; k < centres.length; k++) {
        const [narrow, wide] = [centres[k - 1]!, centres[k]!];
        const step = { x: wide.x - narrow.x, y: wide.y - narrow.y };
        const size = Math.hypot(step.x, step.y) * Math.hypot(narrow.x, narrow.y);
        // 1 when the wider zone is moved further in the same direction, as seen from the place
        along += (step.x * narrow.x + step.y * narrow.y) / size;
      }
    }
    expect(Math.abs(along / (trips.length * 2))).toBeLessThan(0.25);
  });

  it('keep the place within the promised distance of each zone, one zone inside the next', () => {
    for (const trip of trips) {
      const centres = centresFromStart(trip);
      HIDDEN_RANGES.forEach(({ minM, maxM }, k) => {
        const radiusM = (minM + maxM) / 2;
        const { x, y } = centres[k]!;
        expect(radiusM - Math.hypot(x, y)).toBeGreaterThanOrEqual(minM - 0.5);
        const wider = centres[k + 1];
        if (!wider) return;
        const { minM: nextMin, maxM: nextMax } = HIDDEN_RANGES[k + 1]!;
        expect(Math.hypot(wider.x - x, wider.y - y) + radiusM).toBeLessThan((nextMin + nextMax) / 2);
      });
    }
  });

  it('are cut at the same place when another calibration moves the estimated positions', () => {
    const { track } = makeReportSource({
      rowAt: (i) => (i < 60 || (i > 1000 && i < 1250) ? { lat: '', lon: '', speed_kmh: 0 } : {}),
    });
    const move = (values: Float64Array, by: number) =>
      values.map((value, row) => ((track.flags[row]! & TRACK_FLAG.GPS_VALID) !== 0 ? value : value + by));
    const other = {
      ...track,
      lat: move(track.lat, 0.0001) as Float64Array,
      lon: move(track.lon, 0.0001) as Float64Array,
      x: move(track.x, 8) as Float64Array,
      y: move(track.y, 11) as Float64Array,
    };
    for (const range of HIDDEN_RANGES.slice(0, 2)) {
      const measured = ({ centre }: { centre: unknown }) => centre;
      expect(findHiddenZones(other, range).slice(0, 2).map(measured)).toEqual(
        findHiddenZones(track, range).slice(0, 2).map(measured),
      );
    }
  });
});

describe('a round trip', () => {
  it('shifts the zones of the start and the end alike, so they do not close in on the place', () => {
    const loop = makeReportSource({ headingAt: (share) => share * 2 * Math.PI });
    const last = loop.track.length - 1;
    expect(distanceM(loop, 0, last)).toBeLessThan(100);
    const [start, end] = findHiddenZones(loop.track, DEFAULT_HIDDEN_RANGE);
    const from = (row: number, centre: { lat: number; lon: number }) =>
      wgs84ToEnu(centre.lat, centre.lon, { lat: loop.track.lat[row]!, lon: loop.track.lon[row]! });
    const [a, b] = [from(0, start!.centre), from(last, end!.centre)];
    expect(a.x).toBeCloseTo(b.x, 1);
    expect(a.y).toBeCloseTo(b.y, 1);
  });
});

describe('the edge of a zone', () => {
  it.each([
    ['latitude', Math.PI / 2],
    ['longitude', 0],
  ])('lies on a line of the grid of %s', (axis, heading) => {
    for (let k = 0; k < 8; k++) {
      const trip = makeReportSource({
        rows: 1000,
        headingAt: () => heading,
        rowAt: (i) => (i === 500 + k ? { lat: '', lon: '' } : {}),
      });
      const row = shownRows(trip)[0]!;
      const step =
        axis === 'latitude' ? GRID_STEP_DEG : GRID_STEP_DEG / Math.cos((41 * Math.PI) / 180);
      const value = (axis === 'latitude' ? trip.track.lat : trip.track.lon)[row]!;
      // One row at 58 km/h is 3.2 m, a cell more than 100 m
      expect(value / step - Math.floor(value / step)).toBeLessThan(0.05);
    }
  });

  it('leaves no short piece where the trip looks out of the zone and turns back', () => {
    for (let turnRow = 110; turnRow < 240; turnRow += 6) {
      const trip = makeReportSource({
        headingAt: (share) => (share * 2400 < turnRow ? 0 : Math.PI + 0.02),
      });
      for (const { start, end } of findShownPieces(trip.track, DEFAULT_HIDDEN_RANGE)) {
        expect(trip.track.distM[end]! - trip.track.distM[start]!).toBeGreaterThanOrEqual(200);
      }
    }
  });
});

describe('a protected report', () => {
  it('marks only the ends of the drawn lines', () => {
    const { route } = protectedData.shown!;
    expect(route!.starts).toEqual([route!.lines[0]!.points[0]]);
    expect(route!.ends).toEqual([route!.lines.at(-1)!.points.at(-1)]);
  });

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
