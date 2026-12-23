/**
 * Issue #93: the example trips (`scripts/buildDemoTrip.ts`) and their marks in the app
 * (`src/ui/demoTrip.ts`).
 *
 * Run:
 *   npx vitest run test/demoTrip.test.ts
 */
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { circuitRoad, DEMO_TRIPS, gradeDemoTrip, makeDemoTrip } from '../scripts/buildDemoTrip.ts';
import { alignTrips } from '../src/core/ghostSync.ts';
import { wgs84ToEnu } from '../src/core/kinematics.ts';
import { runTelemetryPipeline } from '../src/core/pipeline.ts';
import { buildReportData, DEFAULT_REPORT_OPTIONS } from '../src/core/reportData.ts';
import { checkSlope, sampleRoute } from '../src/core/slopeValidation.ts';
import { DRIVER_PROFILES } from '../src/core/virtualDriver.ts';
import { DEMO_FILES, demoDriver, isMadeUp, loadDemoTrip, madeUpNote } from '../src/ui/demoTrip.ts';
import { renderReportHtml } from '../src/ui/reportHtml.ts';
import { processCsvToTrack } from '../src/workers/telemetry.worker.ts';
import { makeReportSource } from './fixtures/reportTrips.ts';

const DEMO_FOLDER = new URL('../public/demo/', import.meta.url);
const [brisk, calm] = DEMO_TRIPS.map((trip) => {
  const made = makeDemoTrip(trip);
  return { ...made, result: runTelemetryPipeline(made.csv) };
});
if (!brisk || !calm) throw new Error('Two examples are expected');

describe('the example files', () => {
  it('are exactly what the script makes, and nothing else is in the folder', () => {
    expect(readdirSync(DEMO_FOLDER).sort()).toEqual(DEMO_TRIPS.map((trip) => trip.fileName).sort());
    expect(DEMO_TRIPS.map((trip) => trip.fileName)).toEqual(Object.values(DEMO_FILES));
    for (const [i, trip] of DEMO_TRIPS.entries()) {
      const file = readFileSync(new URL(trip.fileName, DEMO_FOLDER), 'utf-8');
      // Not toBe, which would print a megabyte
      expect(file === [brisk, calm][i]!.csv, trip.fileName).toBe(true);
    }
  });

  it('use the unchanged drivers', () => {
    expect(DEMO_TRIPS.map((trip) => trip.profile)).toEqual([DRIVER_PROFILES.brisk, DRIVER_PROFILES.calm]);
  });

  it('say in every name that they are made up', () => {
    for (const { csv, result } of [brisk, calm]) {
      const { metadata, sessionVehicleMeta, vehicleSpecs } = result;
      expect(csv.startsWith('# synthetic=true\n# note=Made-up trip.')).toBe(true);
      expect(isMadeUp(metadata)).toBe(true);
      expect(metadata['attribution']).toContain('© OpenStreetMap contributors');
      expect(sessionVehicleMeta?.sessionId).toMatch(/^SYNTHETIC/);
      expect(sessionVehicleMeta?.driver).toMatch(/^SYNTHETIC/);
      expect(vehicleSpecs.name).toMatch(/^SYNTHETIC/);
    }
  });
});

describe('the example trip', () => {
  const { result } = brisk;

  it('is three laps of the circuit, from the start line back to it', () => {
    const road = circuitRoad(3, 120);
    expect(road.lengthM / 3).toBeGreaterThan(4550);
    expect(road.lengthM / 3).toBeLessThan(4700);
    const last = result.samplesIso.at(-1)!;
    const end = wgs84ToEnu(last.lat!, last.lon!, road.origin);
    expect(Math.hypot(end.x, end.y)).toBeLessThan(25);
    expect(Math.hypot(road.x.at(-1)!, road.y.at(-1)!)).toBeLessThan(10);
    expect(result.summary.totalDistanceKm).toBeCloseTo(road.lengthM / 1000, 0);
  });

  it('has a grade that is not perfect and a few incidents, some of them really over the limits', () => {
    const { summary, incidents } = result;
    expect(summary.isSufficientData).toBe(true);
    expect(summary.totalElapsedSec).toBeGreaterThan(300);
    expect(summary.finalScore).toBeGreaterThan(70);
    expect(summary.finalScore).toBeLessThan(95);
    expect(incidents.length).toBeGreaterThanOrEqual(5);
    expect(incidents.length).toBeLessThanOrEqual(15);
    expect(new Set(incidents.map((i) => i.category)).size).toBeGreaterThan(1);
    expect(gradeDemoTrip(brisk)).toEqual({ score: 88, incidents: 11, real: 4 });
  });

  it('has the same limits and score with the grip of the track, as the app says', () => {
    const onTrack = runTelemetryPipeline(brisk.csv, { vehicleOverrides: { surfaceGrip: 1.05 } });
    const { accelLimit, brakeLimit, latLimit } = result.kammLimits;
    expect(onTrack.kammLimits).toMatchObject({ accelLimit, brakeLimit, latLimit });
    expect(onTrack.summary.finalScore).toBe(result.summary.finalScore);
  });

  it('has a slope that the app accepts, against the heights of the track', () => {
    const { track } = processCsvToTrack(brisk.csv, undefined, undefined);
    const road = circuitRoad(1, 120);
    const route = sampleRoute(track);
    const heights = Float64Array.from(route.distM, (_, i) => {
      const place = wgs84ToEnu(route.lat[i]!, route.lon[i]!, road.origin);
      let nearest = 0;
      let least = Infinity;
      for (let k = 0; k < road.x.length; k += 4) {
        const away = (road.x[k]! - place.x) ** 2 + (road.y[k]! - place.y) ** 2;
        if (away < least) [least, nearest] = [away, k];
      }
      return road.z[nearest]!;
    });
    expect(checkSlope(track, route, heights).trusted).toBe(true);
    expect(['corrected', 'confirmed']).toContain(checkSlope(track, route, heights).status);
  });
});

describe('the calm trip', () => {
  it('has no incidents and shares its lap with the other one', () => {
    expect(calm.result.incidents).toEqual([]);
    expect(calm.result.summary.isSufficientData).toBe(true);
    const { stretches } = alignTrips(processCsvToTrack(brisk.csv, undefined, undefined).track, processCsvToTrack(calm.csv, undefined, undefined).track);
    expect(stretches.length).toBeGreaterThan(0);
  });
});

describe('loading an example', () => {
  const answer = (body: string, status = 200) => {
    const urls: string[] = [];
    const fetchFile = (async (url: string) => {
      urls.push(url);
      return new Response(body, { status });
    }) as typeof fetch;
    return { urls, fetchFile };
  };

  it('asks below the base path', async () => {
    const { urls, fetchFile } = answer(calm.csv);
    expect(await loadDemoTrip('/telemetry-sim/', 'calm', fetchFile)).toBe(calm.csv);
    expect(urls).toEqual(['/telemetry-sim/demo/made-up-trip-algarve-calm.csv']);
  });

  it('says what happened when it fails', async () => {
    await expect(loadDemoTrip('/', 'brisk', answer('', 404).fetchFile)).rejects.toThrow(/could not be loaded: the server answered 404/);
    await expect(loadDemoTrip('/', 'brisk', answer('<!doctype html>').fetchFile)).rejects.toThrow(/another file/);
    const interrupted = (async () => ({ ok: true, status: 200, text: () => Promise.reject(new TypeError('x')) })) as unknown as typeof fetch;
    await expect(loadDemoTrip('/', 'brisk', interrupted)).rejects.toThrow(/the download was interrupted/);
    const offline = (async () => { throw new TypeError('Failed to fetch'); }) as typeof fetch;
    await expect(loadDemoTrip('/', 'brisk', offline)).rejects.toThrow(/no connection/);
  });
});

describe('the marks of a made-up trip', () => {
  it('tells the examples, other made-up trips and recorded trips apart', () => {
    expect(demoDriver(brisk.result.metadata)).toBe('brisk');
    expect(demoDriver(calm.result.metadata)).toBe('calm');
    expect(demoDriver({ synthetic: 'true', trip: 'town brisk' })).toBeNull();
    expect(madeUpNote({ synthetic: 'true', trip: 'town brisk' })).toBe('Made-up trip: nobody drove it.');
    expect(isMadeUp({})).toBe(false);
    expect(madeUpNote({ place: 'x' })).toBeNull();
  });

  it('are in the report, whatever is hidden, and escaped', () => {
    const report = (metadata: Record<string, string>): string =>
      renderReportHtml(buildReportData({ ...makeReportSource(), madeUpNote: madeUpNote(metadata) }, DEFAULT_REPORT_OPTIONS, 'UTC'));
    const file = report(brisk.result.metadata);
    expect(file).toContain('Made-up trip: nobody drove it.');
    expect(file).toContain('© OpenStreetMap contributors');
    expect(report({ synthetic: 'true', place: '<img src=x>' })).not.toContain('<img');
    expect(report({})).not.toContain('Made-up');
  });
});
