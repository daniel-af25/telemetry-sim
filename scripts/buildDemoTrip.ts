/**
 * Makes the example trips in `public/demo/`: the virtual driver of `src/core/virtualDriver.ts` on
 * the main circuit of the Autódromo Internacional do Algarve, recorded by the virtual board of
 * `src/core/virtualPcb.ts`. Nobody drove them. It needs no internet, and the same files come out
 * every time.
 *
 * The shape of the track is in `data/algarve-circuit.json`, from OpenStreetMap (ODbL).
 *
 * Run:
 *   node scripts/buildDemoTrip.ts
 *   node scripts/buildDemoTrip.ts seeds   # the drives that the first example was chosen from
 *
 * Tests:
 *   npx vitest run test/demoTrip.test.ts
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { computeKammIndex } from '../src/core/kamm.ts';
import { wgs84ToEnu } from '../src/core/kinematics.ts';
import { resolveLimitCar } from '../src/core/limitSpeed.ts';
import { runTelemetryPipeline } from '../src/core/pipeline.ts';
import {
  driveRoad,
  DRIVER_PROFILES,
  moveAlongRoad,
  roadFromPositions,
  type DriverProfile,
  type RoadPosition,
  type VirtualRoad,
} from '../src/core/virtualDriver.ts';
import {
  exportLabsisCsv,
  recordTrip,
  TYPICAL_EFFECTS,
  VIRTUAL_CAR,
  type VirtualTrip,
} from '../src/core/virtualPcb.ts';
import { DEMO_FILES, DEMO_PLACE } from '../src/ui/demoTrip.ts';

const CIRCUIT_URL = new URL('../data/algarve-circuit.json', import.meta.url);
const OUTPUT_URL = new URL('../public/demo/', import.meta.url);

/** The line of the virtual driver is rounded over this length to each side of a corner. */
const SMOOTH_M = 10;
const POSITION_STEP_M = 5;

interface Circuit {
  points: [number, number][];
  startLine: [number, number];
  heights: number[];
}

/** `laps` laps from the start line back to it. */
export function circuitRoad(laps: number, speedLimitKmh: number): VirtualRoad {
  const circuit = JSON.parse(readFileSync(CIRCUIT_URL, 'utf-8')) as Circuit;
  const origin = { lat: circuit.startLine[0], lon: circuit.startLine[1] };
  const corners = [...circuit.points, circuit.points[0]!].map(([lat, lon]) => wgs84ToEnu(lat, lon, origin));
  const along = [0];
  for (let i = 1; i < corners.length; i++) {
    const [a, b] = [corners[i - 1]!, corners[i]!];
    along.push(along[i - 1]! + Math.hypot(b.x - a.x, b.y - a.y));
  }
  const lapM = along[along.length - 1]!;

  /** A place on the lap, which goes on after its end. */
  const placeAt = (distM: number): RoadPosition => {
    const m = ((distM % lapM) + lapM) % lapM;
    const k = Math.max(1, along.findIndex((end) => end >= m));
    const share = (m - along[k - 1]!) / (along[k]! - along[k - 1]!);
    const [a, b] = [corners[k - 1]!, corners[k]!];
    const h = (m / lapM) * circuit.heights.length;
    const low = circuit.heights[Math.floor(h) % circuit.heights.length]!;
    const high = circuit.heights[(Math.floor(h) + 1) % circuit.heights.length]!;
    return {
      x: a.x + (b.x - a.x) * share,
      y: a.y + (b.y - a.y) * share,
      heightM: low + (high - low) * (h % 1),
    };
  };

  const steps = Math.round(lapM / POSITION_STEP_M);
  const lap = Array.from({ length: steps }, (_, i) => placeAt((i / steps) * lapM));
  // The start line is the origin
  const start = lap.reduce((best, p, i) => (Math.hypot(p.x, p.y) < Math.hypot(lap[best]!.x, lap[best]!.y) ? i : best), 0);
  const positions = Array.from({ length: laps * steps + 1 }, (_, i) => lap[(start + i) % steps]!);
  return roadFromPositions(positions, { origin, speedLimitKmh, smoothM: SMOOTH_M });
}

export interface DemoTrip {
  /** In `public/demo/`. */
  fileName: string;
  profile: DriverProfile;
  laps: number;
  /** Of the driver and of the board. */
  seed: number;
}

/**
 * The profiles are unchanged. The seed of the first trip was chosen among eight, because it has the
 * fewest incidents and the largest share of real ones. It also has the best score, so it is not a
 * typical result.
 */
export const DEMO_TRIPS: readonly DemoTrip[] = [
  { fileName: DEMO_FILES.brisk, profile: DRIVER_PROFILES.brisk, laps: 3, seed: 1 },
  { fileName: DEMO_FILES.calm, profile: DRIVER_PROFILES.calm, laps: 1, seed: 2 },
];

const SPEED_LIMIT_KMH = 120;
/**
 * An assumption: the asphalt of a race track holds a little better than the 0.95 of a dry road, and
 * the driver uses a share of it. The limits of the app are the same for both.
 */
const TRACK_GRIP = 1.05;

/** What the general note of a virtual trip says about the place is wrong here. */
const GENERAL_NOTE = '# note=Made-up trip for testing. Nobody drove it, and the place has no meaning.';
const DEMO_NOTE = '# note=Made-up trip. Nobody drove it. Only the shape of the race track is real.';

export function makeDemoTrip({ profile, laps, seed }: DemoTrip): Pick<VirtualTrip, 'motion' | 'reports' | 'csv'> {
  const road = circuitRoad(laps, SPEED_LIMIT_KMH);
  const speeds = driveRoad(road, resolveLimitCar(VIRTUAL_CAR).car, TRACK_GRIP, profile, seed);
  const motion = moveAlongRoad(road, speeds, VIRTUAL_CAR);
  const reports = recordTrip(motion, road.origin, TYPICAL_EFFECTS, seed);
  const csv = exportLabsisCsv(reports, {
    name: `algarve circuit ${profile.name}`,
    seed,
    vehicle: VIRTUAL_CAR,
    metadata: {
      place: DEMO_PLACE,
      attribution: '© OpenStreetMap contributors, ODbL 1.0, https://www.openstreetmap.org/copyright',
    },
  });
  if (!csv.includes(GENERAL_NOTE)) throw new Error('The note of the virtual trips has changed.');
  return { motion, reports, csv: csv.replace(GENERAL_NOTE, DEMO_NOTE) };
}

const GRAVITY_MS2 = 9.80665;

/** Score and incidents as the app gives them, and in how many the true motion passed the limits. */
export function gradeDemoTrip(trip: ReturnType<typeof makeDemoTrip>): { score: number; incidents: number; real: number } {
  const { incidents, kammLimits, samplesIso, summary } = runTelemetryPipeline(trip.csv);
  /** Over one report, in g. */
  const mean = (values: Float64Array, end: number): number =>
    values.subarray(end - 39, end + 1).reduce((a, b) => a + b, 0) / 40 / GRAVITY_MS2;
  const real = incidents.filter(({ elapsedSec }) => {
    const row = samplesIso.findIndex((s) => s.elapsedSec >= elapsedSec - 1e-6);
    return trip.reports
      .slice(Math.max(0, row - 2), row + 3)
      .some(({ motionIndex: end }) =>
        computeKammIndex(mean(trip.motion.ax, end), mean(trip.motion.ay, end), kammLimits) > 1);
  });
  return { score: summary.finalScore, incidents: incidents.length, real: real.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === 'seeds') {
    for (let seed = 1; seed <= 8; seed++) {
      const { score, incidents, real } = gradeDemoTrip(makeDemoTrip({ ...DEMO_TRIPS[0]!, seed }));
      console.log(`seed ${seed}: score ${score}, ${incidents} incidents, ${real} of them really over a limit`);
    }
    process.exit();
  }
  mkdirSync(OUTPUT_URL, { recursive: true });
  for (const trip of DEMO_TRIPS) {
    const { csv } = makeDemoTrip(trip);
    writeFileSync(new URL(trip.fileName, OUTPUT_URL), csv);
    console.log(`public/demo/${trip.fileName}: ${(csv.length / 1024).toFixed(0)} KB`);
  }
}
