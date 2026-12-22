/**
 * Issue #73 — road slope against terrain heights (src/core/slopeValidation.ts).
 *
 * The recorded slope of the synthetic trips comes from the same low-pass filter as the real one:
 * it starts at zero, learns 2.5% per sample above 10 km/h, and carries the tilt of the board.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { reconstructKinematics } from '../src/core/kinematics.ts';
import { runTelemetryPipeline } from '../src/core/pipeline.ts';
import {
  checkSlope,
  isImplausibleSlope,
  sampleRoute,
  terrainSlope,
  type SlopeCheck,
} from '../src/core/slopeValidation.ts';
import { packToSoA, type ProcessedFrameInput, type TelemetryTrackSoA } from '../src/core/soa.ts';

const DT = 0.2;

interface TripOptions {
  lengthM?: number;
  /** Real height of the road. */
  heightAt?: (distM: number) => number;
  /** Error of the recorded slope, in percentage points. */
  shiftAt?: (distM: number) => number;
  noise?: (i: number) => number;
  /** Stands still here for a minute. */
  standAtM?: number;
  /** Loses 60 s and 1 km of road here. */
  gapAtM?: number;
  /** No GPS between these two distances. */
  tunnel?: [number, number];
}

interface Trip {
  track: TelemetryTrackSoA;
  /** Road distance of a sample, which goes on during a recording gap. */
  roadM: number[];
  slopeAt: (roadM: number) => number;
}

/** A hill of 30 m every 2 km: up to 4.7% steep. */
const hills = (d: number): number => 15 * Math.sin((2 * Math.PI * d) / 2000);
const flat = (): number => 0;
const LAT_PER_M = 1 / 111_195;

function makeTrip(options: TripOptions = {}): Trip {
  const { lengthM = 5000, heightAt = hills, shiftAt = flat, noise = flat, standAtM, gapAtM, tunnel } =
    options;
  const slopeAt = (d: number): number => (heightAt(d + 1) - heightAt(d - 1)) * 50;
  const frames: ProcessedFrameInput[] = [];
  const roadM: number[] = [];
  let road = 0;
  let distM = 0;
  let t = 0;
  let learned = 0;
  let standing = 0;
  let gapDone = false;

  for (let i = 0; road < lengthM; i++) {
    const stands = standAtM !== undefined && road >= standAtM && standing < 300;
    if (stands) standing++;
    const isGap = gapAtM !== undefined && !gapDone && road >= gapAtM;
    const speedMs = stands ? 0 : 12;
    t += isGap ? 60 : DT;
    if (isGap) {
      road += 1000;
      gapDone = true;
    } else {
      road += speedMs * DT;
      distM += speedMs * DT;
    }
    if (!isGap && !stands) learned += 0.025 * (slopeAt(road) + shiftAt(road) - learned);
    const isTunnelDr = tunnel !== undefined && road >= tunnel[0] && road < tunnel[1];
    roadM.push(road);
    frames.push({
      t,
      lat: 10 + road * LAT_PER_M,
      lon: 20,
      x: 0,
      y: road,
      speedMs,
      ax: 0,
      ay: 0,
      az: 9.8,
      omegaZ: 0,
      yaw: 0,
      steerRad: 0,
      rollRad: 0,
      pitchRad: 0,
      fzFL: 0,
      fzFR: 0,
      fzRL: 0,
      fzRR: 0,
      kammIndex: 0,
      roadGradePct: learned + noise(i),
      distM,
      gpsValid: !isTunnelDr,
      isGap,
      isTunnelDr,
      isSlip: false,
    });
  }
  return { track: packToSoA(frames), roadM, slopeAt };
}

/** Deterministic noise between -1 and 1. */
const random = (i: number): number => {
  const v = Math.sin(i * 12.9898) * 43758.5453;
  return 2 * (v - Math.floor(v)) - 1;
};

/** Checks a trip with the terrain of `terrainAt`, by default the road itself. */
function check(trip: Trip, terrainAt: (roadM: number) => number = hills): SlopeCheck {
  const route = sampleRoute(trip.track);
  const heights = Array.from(route.lat, (lat) => terrainAt((lat - 10) / LAT_PER_M));
  return checkSlope(trip.track, route, heights);
}

/** Mean difference between the shown slope and the road that the tracker sees, some 90 m earlier. */
function shownError(trip: Trip, result: SlopeCheck, from = 300, to = Infinity): number {
  let sum = 0;
  let count = 0;
  trip.roadM.forEach((d, i) => {
    if (d < from || d > to) return;
    sum += Math.abs((result.gradePct[i] ?? Number.NaN) - trip.slopeAt(d - 94));
    count++;
  });
  return sum / count;
}

describe('sampleRoute', () => {
  it('places a point every 20 m, whatever the speed', () => {
    const route = sampleRoute(makeTrip({ lengthM: 1000, standAtM: 500 }).track);
    expect(route.distM.length).toBeGreaterThanOrEqual(49);
    expect(route.distM.length).toBeLessThanOrEqual(51);
    route.distM.forEach((d, i) => {
      if (i > 0) expect(d - (route.distM[i - 1] ?? 0)).toBeCloseTo(20, 6);
    });
  });

  it('never joins the two sides of a recording gap', () => {
    const trip = makeTrip({ gapAtM: 2000 });
    const route = sampleRoute(trip.track);
    expect(new Set(route.segment)).toEqual(new Set([0, 1]));
    // 1 km of road with 1 m of climb per metre was driven during the gap
    const slope = terrainSlope(
      route,
      Array.from(route.lat, (lat) => ((lat - 10) / LAT_PER_M > 2500 ? 1000 : 0)),
    );
    for (const pct of slope) if (Number.isFinite(pct)) expect(Math.abs(pct)).toBeLessThan(1e-6);
  });

  it('asks for no height where the position was estimated', () => {
    const route = sampleRoute(makeTrip({ tunnel: [1000, 1500] }).track);
    const unknown = Array.from(route.distM).filter((_, i) => Number.isNaN(route.lat[i]));
    expect(Math.min(...unknown)).toBeGreaterThanOrEqual(980);
    expect(Math.max(...unknown)).toBeLessThanOrEqual(1520);
    expect(unknown.length).toBeGreaterThan(20);
  });

  it('gives no terrain slope at a cliff, which no road climbs', () => {
    const route = sampleRoute(makeTrip().track);
    const slope = terrainSlope(route, Array.from(route.distM, (d) => (d > 2000 ? 50 : 0)));
    const unknown = Array.from(route.distM).filter((_, i) => Number.isNaN(slope[i]));
    expect(unknown.length).toBeGreaterThan(0);
    expect(unknown.every((d) => Math.abs(d - 2000) <= 60)).toBe(true);
  });

  it('is empty for an empty track', () => {
    expect(sampleRoute(packToSoA([])).distM).toHaveLength(0);
  });
});

describe('checkSlope with terrain', () => {
  it('measures a 5% ramp to within 0.2 points', () => {
    const ramp = (d: number): number => d * 0.05;
    const result = check(makeTrip({ heightAt: ramp }), ramp);
    expect(result.comparison?.before.rmsePct).toBeLessThan(0.2);
    expect(result.comparison?.shiftPct).toBeCloseTo(0, 1);
  });

  it.each([14, -14, 3])('takes out a constant shift of %d points', (shift) => {
    const trip = makeTrip({ shiftAt: () => shift });
    const result = check(trip);
    expect(result.status).toBe('corrected');
    expect(result.trusted).toBe(true);
    expect(result.comparison?.shiftKind).toBe('constant');
    expect(result.comparison?.shiftPct).toBeCloseTo(shift, 0);
    expect(shownError(trip, result)).toBeLessThan(1);
    expect(result.comparison?.after.rmsePct).toBeLessThan(1);
    expect(result.comparison?.shapeConfirmed).toBe(true);
  });

  it('does not push the start below the road while the tracker is still learning', () => {
    const result = check(makeTrip({ shiftAt: () => 15 }));
    for (const pct of result.gradePct) expect(Math.abs(pct)).toBeLessThan(6);
  });

  it('follows a shift that drifts', () => {
    const trip = makeTrip({ lengthM: 8000, shiftAt: (d) => d / 800 });
    const result = check(trip);
    expect(result.status).toBe('corrected');
    expect(result.comparison?.shiftKind).toBe('moving');
    expect(shownError(trip, result)).toBeLessThan(1);
  });

  it('follows a board that moves during the trip', () => {
    const trip = makeTrip({ lengthM: 6000, shiftAt: (d) => (d < 2000 ? 9 : 17) });
    const result = check(trip);
    expect(result.comparison?.shiftKind).toBe('moving');
    expect(result.comparison?.minShiftPct).toBeCloseTo(9, 0);
    expect(result.comparison?.maxShiftPct).toBeCloseTo(17, 0);
    expect(shownError(trip, result)).toBeLessThan(1);
  });

  it('keeps one shift when noise is all that changes', () => {
    const trip = makeTrip({ shiftAt: () => 10, noise: (i) => 2 * random(i) });
    const result = check(trip, (d) => hills(d) + 1.5 * random(Math.round(d / 20)));
    expect(result.status).toBe('corrected');
    expect(result.comparison?.shiftKind).toBe('constant');
    expect(result.comparison?.shiftPct).toBeCloseTo(10, 0);
  });

  it('is not misled by a bridge', () => {
    // The terrain is 40 m lower for 300 m, and the road is level with the banks
    const trip = makeTrip({ shiftAt: () => 14 });
    const result = check(trip, (d) => hills(d) - (d > 2000 && d < 2300 ? 40 : 0));
    expect(result.status).toBe('corrected');
    expect(result.comparison?.shiftPct).toBeCloseTo(14, 0);
    expect(shownError(trip, result)).toBeLessThan(1);
  });

  it.each([1500, 2500, 4000, 5500, 7000, 8500, 9500, 10_500])(
    'trusts a correct motorway trip over a viaduct at %d m',
    (startM) => {
      // 600 m long and up to 35 m above the valley
      const valley = (d: number): number =>
        d > startM && d < startM + 600 ? 35 * Math.sin((Math.PI * (d - startM)) / 600) : 0;
      const trip = makeTrip({ lengthM: 12_000 });
      const result = check(trip, (d) => hills(d) - valley(d));
      expect(result.trusted).toBe(true);
      expect(shownError(trip, result)).toBeLessThan(1);
    },
  );

  it('compares nothing inside a tunnel', () => {
    // The terrain over the tunnel is a mountain
    const trip = makeTrip({ shiftAt: () => 14, tunnel: [2000, 3000] });
    const result = check(trip, (d) => hills(d) + (d > 1980 && d < 3020 ? (d - 1980) * 0.15 : 0));
    expect(result.comparison?.shiftPct).toBeCloseTo(14, 0);
    expect(shownError(trip, result)).toBeLessThan(1);
  });

  it('gives a standing car no extra weight', () => {
    const trip = makeTrip({ shiftAt: (d) => (d > 900 && d < 1100 ? 30 : 14), standAtM: 1000 });
    const result = check(trip);
    expect(result.comparison?.shiftPct).toBeCloseTo(14, 0);
  });

  it('works on both sides of a recording gap', () => {
    const trip = makeTrip({ lengthM: 6000, shiftAt: () => 14, gapAtM: 2000 });
    const result = check(trip, (d) => hills(d) + (d > 2500 ? 300 : 0));
    expect(result.status).toBe('corrected');
    expect(result.comparison?.shiftPct).toBeCloseTo(14, 0);
  });

  it.each([
    [12_000, 900, 20],
    [30_000, 1200, 8],
    [100_000, 900, 8],
  ])('follows a board that moves near an end: trip of %d m, last or first %d m, %d points', (lengthM, partM, tilt) => {
    const atEnd = makeTrip({ lengthM, heightAt: flat, shiftAt: (d) => (d > lengthM - partM ? tilt : 0) });
    const atStart = makeTrip({ lengthM, heightAt: flat, shiftAt: (d) => (d < partM ? tilt : 0) });
    const nearlyFlat = (d: number): number => 0.3 * random(Math.round(d / 20));
    for (const trip of [atEnd, atStart]) {
      const result = check(trip, nearlyFlat);
      expect(result.status).toBe('corrected');
      expect(result.comparison?.shiftKind).toBe('moving');
      // Well after the board moved, which the tracker takes some 300 m to show
      expect(Math.abs(result.gradePct.at(-1) ?? 99)).toBeLessThan(2);
      expect(shownError(trip, result, 200, 400)).toBeLessThan(2);
    }
  });

  it.each([5000, 12_000, 30_000])(
    'never shows a stretch that is still wrong as a fact (trip of %d m)',
    (lengthM) => {
      // Too short for a median over 750 m to each side to follow
      const trip = makeTrip({ lengthM, shiftAt: (d) => (d > lengthM - 500 ? 20 : 0) });
      expect(check(trip)).toMatchObject({ status: 'unreliable', trusted: false });
    },
  );

  it('shows no impossible slope where the terrain is unknown', () => {
    const trip = makeTrip({ lengthM: 12_000, shiftAt: (d) => (d > 9000 ? 25 : 0) });
    const result = check(trip, (d) => (d > 8800 ? Number.NaN : hills(d)));
    expect(result).toMatchObject({ status: 'unreliable', trusted: false });
  });

  it('accepts a mountain road that the terrain shows as well', () => {
    const mountain = (d: number): number => d * 0.13 + hills(d) / 5;
    const trip = makeTrip({ heightAt: mountain, shiftAt: () => 4 });
    const result = check(trip, mountain);
    expect(result.status).toBe('corrected');
    expect(shownError(trip, result)).toBeLessThan(1);
  });

  it('does not take a tile without a survey for flat land', () => {
    const climb = makeTrip({ heightAt: (d) => d * 0.09 });
    const result = check(climb, flat);
    expect(result).toMatchObject({ status: 'unverified', comparison: null });
    expect(result.gradePct.at(-1)).toBeCloseTo(9, 0);
  });

  it('leaves a slope alone when the difference is lost in the scatter of the terrain', () => {
    const trip = makeTrip({ lengthM: 1000 });
    const result = check(trip, (d) => hills(d) + 1.5 * Math.sin(d / 90) + 0.012 * d);
    expect(result).toMatchObject({ status: 'confirmed', trusted: true });
    expect(result.gradePct).toBe(trip.track.roadGradePct);
    expect(Math.abs(result.comparison?.shiftPct ?? 0)).toBeGreaterThan(0.3);
  });

  it('confirms a slope that is right', () => {
    expect(check(makeTrip()).status).toBe('confirmed');
  });

  it('accepts terrain that is missing for a part of the route', () => {
    const trip = makeTrip({ shiftAt: () => 14 });
    const result = check(trip, (d) => (d > 1500 && d < 3000 ? Number.NaN : hills(d)));
    expect(result.status).toBe('corrected');
    expect(shownError(trip, result)).toBeLessThan(1);
  });

  it('says so when the terrain does not explain the slope', () => {
    const upsideDown = check(makeTrip({ shiftAt: () => 5 }), (d) => -hills(d));
    expect(upsideDown.status).toBe('unreliable');
    expect(upsideDown.trusted).toBe(false);
    expect(upsideDown.comparison?.after.rmsePct).toBeGreaterThan(4);

    const wild = makeTrip({ shiftAt: (d) => 25 * random(Math.floor(d / 150)) });
    expect(check(wild).status).toBe('unreliable');
  });

  it('refuses a small error that is still worse than calling the road level', () => {
    const low = (d: number): number => hills(d) / 2.5;
    const result = check(makeTrip({ heightAt: low, shiftAt: () => 5 }), (d) => -low(d));
    expect(result.comparison?.after.rmsePct).toBeLessThan(4);
    expect(result.status).toBe('unreliable');
  });

  it('refuses a large error in steep country, however much the terrain varies', () => {
    const steep = (d: number): number => 3 * hills(d);
    const trip = makeTrip({ heightAt: steep, shiftAt: (d) => 12 * Math.sin(d / 100) });
    const result = check(trip, steep);
    expect(result.comparison?.after.rmsePct).toBeLessThan(result.comparison?.terrainSpreadPct ?? 0);
    expect(result.status).toBe('unreliable');
  });

  it('says when the terrain confirms the level but not the variations', () => {
    const trip = makeTrip({ heightAt: flat, shiftAt: (d) => 3 + 1.2 * Math.sin(d / 60) });
    const result = check(trip, (d) => 3 * Math.sin(d / 170));
    expect(result.status).toBe('corrected');
    expect(result.comparison?.shapeConfirmed).toBe(false);
  });

  it('does not correct from a trip that is too short', () => {
    const result = check(makeTrip({ lengthM: 300, shiftAt: () => 5 }));
    expect(result.status).toBe('unverified');
    expect(result.comparison).toBeNull();
  });

  it('never changes the recorded values', () => {
    const { track } = makeTrip({ shiftAt: () => 14 });
    const recorded = Float32Array.from(track.roadGradePct);
    const result = check({ track, roadM: [], slopeAt: flat });
    expect(result.gradePct).not.toBe(track.roadGradePct);
    expect(track.roadGradePct).toEqual(recorded);
  });

  it('checks a 200 km trip without a noticeable pause', () => {
    const trip = makeTrip({ lengthM: 200_000, shiftAt: (d) => 8 + Math.sin(d / 20_000) });
    const started = performance.now();
    expect(check(trip).status).toBe('corrected');
    expect(performance.now() - started).toBeLessThan(2000);
  });
});

describe('checkSlope without terrain', () => {
  const withoutTerrain = ({ track }: Trip): SlopeCheck => checkSlope(track, sampleRoute(track), null);

  it('marks an impossible slope as unreliable and keeps the recorded value', () => {
    const trip = makeTrip({ shiftAt: () => 14 });
    const result = withoutTerrain(trip);
    expect(result).toMatchObject({ status: 'unreliable', trusted: false, implausible: true });
    expect(result.gradePct).toBe(trip.track.roadGradePct);
  });

  it('treats too little terrain like none', () => {
    const result = check(makeTrip({ shiftAt: () => 14 }), (d) => (d > 1500 ? Number.NaN : hills(d)));
    expect(result).toMatchObject({ status: 'unreliable', comparison: null });
  });

  it('leaves a plausible slope as not verified', () => {
    expect(withoutTerrain(makeTrip({ shiftAt: () => 2 }))).toMatchObject({
      status: 'unverified',
      trusted: true,
    });
  });

  it('allows a long climb of 9% and a short one of 18%', () => {
    expect(isImplausibleSlope(makeTrip({ heightAt: (d) => d * 0.09 }).track)).toBe(false);
    const steep = (d: number): number => Math.min(Math.max(d - 2000, 0), 400) * 0.18;
    expect(isImplausibleSlope(makeTrip({ heightAt: steep }).track)).toBe(false);
  });

  it('detects an impossible descent and an impossible part of a trip', () => {
    expect(isImplausibleSlope(makeTrip({ shiftAt: () => -14 }).track)).toBe(true);
    expect(isImplausibleSlope(makeTrip({ shiftAt: (d) => (d > 2500 ? 15 : 0) }).track)).toBe(true);
    expect(isImplausibleSlope(makeTrip({ lengthM: 400, shiftAt: () => 60 }).track)).toBe(true);
  });

  it('ignores the time a car stands still on a steep slope', () => {
    const steepStop = makeTrip({ shiftAt: (d) => (d > 950 && d < 1050 ? 40 : 0), standAtM: 1050 });
    expect(isImplausibleSlope(steepStop.track)).toBe(false);
  });

  it('knows a missing slope from a flat road', () => {
    const { track } = makeTrip();
    const result = withoutTerrain({
      track: { ...track, roadGradePct: new Float32Array(track.length) },
      roadM: [],
      slopeAt: flat,
    });
    expect(result).toMatchObject({ status: 'missing', trusted: false });
    expect(result.gradePct.every(Number.isNaN)).toBe(true);
  });

  it('accepts an empty and a parked trip', () => {
    const empty = packToSoA([]);
    expect(checkSlope(empty, sampleRoute(empty), null).status).toBe('unverified');
    expect(withoutTerrain(makeTrip({ lengthM: 2, standAtM: 0 })).status).toBe('unverified');
  });
});

describe('recorded trips without terrain', () => {
  const path = (id: string): string =>
    resolve(process.cwd(), `tmp/csv/session_TRIP_20261117_${id}_telemetry.csv`);

  it.skipIf(!existsSync(path('172131')) || !existsSync(path('175207')))(
    'finds the slope of 172131 impossible and that of 175207 plausible',
    () => {
      const statusOf = (id: string): string => {
        const samples = runTelemetryPipeline(readFileSync(path(id), 'utf8')).samplesIso;
        const { points } = reconstructKinematics(samples);
        const { track } = makeTrip();
        const recorded: TelemetryTrackSoA = {
          ...track,
          length: samples.length,
          distM: Float32Array.from(points, (p) => p.distM),
          roadGradePct: Float32Array.from(samples, (s) => s.roadGradePct),
        };
        return isImplausibleSlope(recorded) ? 'impossible' : 'plausible';
      };
      expect(statusOf('172131')).toBe('impossible');
      expect(statusOf('175207')).toBe('plausible');
    },
  );
});
