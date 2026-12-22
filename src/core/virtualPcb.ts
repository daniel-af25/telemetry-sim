/**
 * A virtual copy of the telemetry board and of what LABSIS makes of its reports: `TrueMotion` in,
 * LABSIS v2.2 CSV out. Without `effects` the sensors are perfect, and only the averaging over 200 ms
 * and the decimals of the file remain. Every effect can be switched on alone.
 *
 * The board follows the firmware in use: up to 40 IMU samples, one every 5 ms, averaged into a
 * report every 200 ms, with the latest GPS fix. LABSIS follows the two recorded trips: its tare,
 * slope tracker, heading, distance and Kamm index were worked out from them, and give their columns
 * back to the last decimal.
 *
 * Not modelled: the low-pass filter of the MPU6050 (about 21 Hz, so weak next to the averaging),
 * the temperature, the position of the board away from the centre of gravity, and reports lost
 * on the way to LABSIS.
 *
 * Tests:
 *   npx vitest run test/virtualTrips.test.ts
 */
import { ALPHA_GRADE } from './calibration.ts';
import { escapeCsvField } from './csvUtils.ts';
import { computeDynamicKammLimits, computeKammIndex } from './kamm.ts';
import { enuToWgs84, wgs84ToEnu, type KinematicPoint, type Wgs84Coord } from './kinematics.ts';
import { resolveLimitCar } from './limitSpeed.ts';
import type { CalibratedSampleIso } from './types.ts';
import {
  createRandom,
  driveRoad,
  MOTION_STEP_SEC,
  moveAlongRoad,
  type DriverProfile,
  type TrueMotion,
  type VirtualRoad,
} from './virtualDriver.ts';
import { resolveVehicleSpecs, type ResolvedVehicleSpecs } from './vehicleSpecs.ts';

const GRAVITY_MS2 = 9.80665;
const DEG = Math.PI / 180;
const IMU_PER_REPORT = 40;
const REPORT_SEC = IMU_PER_REPORT * MOTION_STEP_SEC;

export interface TimeSpan {
  fromSec: number;
  toSec: number;
}

/** What is wrong with the board. Everything left out is perfect. */
export interface BoardEffects {
  /** 1 is the noise of the recorded trips. */
  imuNoise?: number;
  /** Largest offset; each axis gets it with a random sign. */
  imuOffset?: { accelG: number; gyroDps: number };
  /** Share by which each axis reads too much or too little, with a random sign. */
  imuScale?: number;
  /** Whole steps of the sensor, then mg and 0.01 °/s as the firmware sends them. */
  imuResolution?: boolean;
  /** How the board is turned in the car: right side down, nose down, and to the left. */
  tiltDeg?: { roll: number; pitch: number; yaw: number };
  /** One sigma of the position error on each axis, in metres. It drifts slowly. */
  gpsDriftM?: number;
  /** The speed of the GPS is this old. */
  gpsSpeedDelaySec?: number;
  /** The firmware cuts the speed to 0.1 knot and to 0.1 km/h, and below 1.2 km/h to zero. */
  gpsSpeedSteps?: boolean;
  /** No fix: the firmware then sends 0 for position and speed. */
  tunnels?: readonly TimeSpan[];
  /** Share of the reports that repeat the last fix, with its time. */
  repeatedTimes?: number;
  /** No reports at all. */
  gaps?: readonly TimeSpan[];
}

/**
 * Sizes for a board like the real one.
 *
 * - Offset 50 mg and scale 3%: MPU-6000/6050 product specification (zero-g output on X and Y,
 *   calibration tolerance). Its ±20 °/s for the gyro is far from this board: at standstill the
 *   medians of both recorded trips are within 0.2 °/s, so that is used.
 * - Tilt: the recorded trips read about 4° of roll and 4 to 11° of pitch at rest, road included.
 *   How far the board is turned about the vertical cannot be seen in them; 3° is an assumption.
 * - Drift: 2.5 m CEP (NEO-6 data sheet), which is 2.1 m on each axis.
 * - Speed delay: the recorded trips fit 0.1 to 0.3 s (A-32 in `docs/AUDIT.md`).
 * - Repeated times: 9 in 9,088 recorded rows.
 */
export const TYPICAL_EFFECTS = {
  imuNoise: 1,
  imuOffset: { accelG: 0.05, gyroDps: 0.2 },
  imuScale: 0.03,
  imuResolution: true,
  tiltDeg: { roll: 4, pitch: 4, yaw: 3 },
  gpsDriftM: 2.1,
  gpsSpeedDelaySec: 0.2,
  gpsSpeedSteps: true,
  repeatedTimes: 0.001,
} as const satisfies BoardEffects;

/**
 * One sigma of a report, in g and °/s, on the axes of the board: median change from one report to
 * the next two in the recorded trips, standing still and driving without cornering. Driving also
 * holds real motion, so this is rather too much than too little.
 */
const NOISE = {
  parked: { accel: [0.0014, 0.0014, 0.001], gyro: [0.08, 0.07, 0.045] },
  driving: { accel: [0.02, 0.01, 0.0165], gyro: [0.9, 0.8, 0.5] },
} as const;
const ACCEL_STEPS_PER_G = 4096;
const GYRO_STEPS_PER_DPS = 32.8;
const ACCEL_RANGE_G = 8;
const GYRO_RANGE_DPS = 1000;
/**
 * The position error wanders over minutes and never jumps. At rest the recorded positions moved by
 * 0.3 and 1.8 m on each axis within 10 s; these values give 0.8 m.
 */
const DRIFT_SEC = 120;
const DRIFT_SMOOTH_SEC = 5;

/** One report of the board, as it reaches LABSIS. Axes: X right, Y forward, Z up. */
export interface BoardReport {
  /** The time in the report: that of its GPS fix. */
  fixSec: number;
  /** Index in `TrueMotion` of the end of the 40 averaged samples. */
  motionIndex: number;
  lat: number;
  lon: number;
  hasFix: boolean;
  speedKmh: number;
  accelG: [number, number, number];
  gyroDps: [number, number, number];
}

const isWithin = (spans: readonly TimeSpan[] | undefined, sec: number): boolean =>
  spans?.some((s) => sec >= s.fromSec && sec < s.toSec) ?? false;

const roundTo = (value: number, steps: number): number => {
  const scaled = value * steps;
  return (Math.sign(scaled) * Math.round(Math.abs(scaled))) / steps;
};

/** Records a drive. The same seed gives the same reports, and each effect has its own chance. */
export function recordTrip(
  motion: TrueMotion,
  origin: Wgs84Coord,
  effects: BoardEffects = {},
  seed = 1,
): BoardReport[] {
  const noise = createRandom(seed, 'imu noise');
  const drift = createRandom(seed, 'gps drift');
  const repeats = createRandom(seed, 'repeated times');
  const signs = createRandom(seed, 'imu errors');
  const randomSign = (): number => (signs.uniform() < 0.5 ? -1 : 1);
  const offsetSigns = Array.from({ length: 6 }, randomSign);
  const scaleSigns = Array.from({ length: 6 }, randomSign);
  const turn = boardRotation(effects.tiltDeg);
  const { fx, fy, fz, wx, wy, wz } = motion.body;

  /** The six axes of the board at one sample, in g and °/s. */
  const readImu = (i: number, out: number[]): void => {
    const isMoving = motion.speedMs[i]! > 0;
    const sigma = isMoving ? NOISE.driving : NOISE.parked;
    for (let axis = 0; axis < 6; axis++) {
      const isGyro = axis > 2;
      const k = axis % 3;
      const [a, b, c] = isGyro ? [wx[i]!, wy[i]!, wz[i]!] : [fx[i]!, fy[i]!, fz[i]!];
      let value = turn[k]![0]! * a + turn[k]![1]! * b + turn[k]![2]! * c;
      value /= isGyro ? DEG : GRAVITY_MS2;
      if (effects.imuScale) value *= 1 + scaleSigns[axis]! * effects.imuScale;
      if (effects.imuOffset) {
        value += offsetSigns[axis]! * (isGyro ? effects.imuOffset.gyroDps : effects.imuOffset.accelG);
      }
      if (effects.imuNoise) {
        // The noise of a mean of 40 independent samples is the wanted one
        const one = (isGyro ? sigma.gyro[k]! : sigma.accel[k]!) * Math.sqrt(IMU_PER_REPORT);
        value += effects.imuNoise * one * noise.normal();
      }
      if (effects.imuResolution) {
        const range = isGyro ? GYRO_RANGE_DPS : ACCEL_RANGE_G;
        const steps = isGyro ? GYRO_STEPS_PER_DPS : ACCEL_STEPS_PER_G;
        value = roundTo(Math.max(-range, Math.min(range, value)), steps);
      }
      out[axis] = value;
    }
  };

  const keep = Math.exp(-REPORT_SEC / DRIFT_SEC);
  const lag = REPORT_SEC / DRIFT_SMOOTH_SEC;
  const errors = [drift.normal(), drift.normal()].map((value) => ({ value, smooth: value }));

  const reports: BoardReport[] = [];
  const sample = new Array<number>(6).fill(0);
  let fix: Pick<BoardReport, 'fixSec' | 'lat' | 'lon' | 'hasFix' | 'speedKmh'> | null = null;
  for (let end = IMU_PER_REPORT; end < motion.length; end += IMU_PER_REPORT) {
    const sums = new Array<number>(6).fill(0);
    for (let i = end - IMU_PER_REPORT + 1; i <= end; i++) {
      readImu(i, sample);
      for (let axis = 0; axis < 6; axis++) sums[axis]! += sample[axis]!;
    }
    const mean = sums.map((sum, axis) => {
      const value = sum / IMU_PER_REPORT;
      return effects.imuResolution ? roundTo(value, axis > 2 ? 100 : 1000) : value;
    });

    for (const e of errors) {
      e.value = keep * e.value + Math.sqrt(1 - keep * keep) * drift.normal();
      e.smooth += lag * (e.value - e.smooth);
    }
    const sec = (end / IMU_PER_REPORT) * REPORT_SEC;
    const repeat = effects.repeatedTimes ? repeats.uniform() < effects.repeatedTimes : false;
    if (!fix || !repeat) {
      const hasFix = !isWithin(effects.tunnels, sec);
      const sigma = effects.gpsDriftM ?? 0;
      const place = enuToWgs84(
        motion.x[end]! + sigma * errors[0]!.smooth,
        motion.y[end]! + sigma * errors[1]!.smooth,
        origin,
      );
      const delay = Math.round((effects.gpsSpeedDelaySec ?? 0) / MOTION_STEP_SEC);
      const speedKmh = motion.groundSpeedMs[Math.max(0, end - delay)]! * 3.6;
      fix = {
        fixSec: sec,
        hasFix,
        lat: hasFix ? place.lat : 0,
        lon: hasFix ? place.lon : 0,
        speedKmh: !hasFix ? 0 : effects.gpsSpeedSteps ? firmwareSpeed(speedKmh) : speedKmh,
      };
    }
    if (isWithin(effects.gaps, sec)) continue;
    reports.push({
      ...fix,
      motionIndex: end,
      accelG: [mean[0]!, mean[1]!, mean[2]!],
      gyroDps: [mean[3]!, mean[4]!, mean[5]!],
    });
  }
  return reports;
}

/** `format_speed_kmh`: whole tenths of a knot, then whole tenths of km/h, and nothing below 1.2. */
function firmwareSpeed(kmh: number): number {
  const tenthKnots = Math.floor((kmh / 1.852) * 10 + 1e-9);
  const tenthKmh = Math.floor((tenthKnots * 1852) / 1000);
  return tenthKmh < 12 ? 0 : tenthKmh / 10;
}

/** Rows: right, forward and up of the board, each in the axes of the car (forward, left, up). */
function boardRotation(tilt: BoardEffects['tiltDeg']): number[][] {
  const [cr, sr] = [Math.cos((tilt?.roll ?? 0) * DEG), Math.sin((tilt?.roll ?? 0) * DEG)];
  const [cp, sp] = [Math.cos((tilt?.pitch ?? 0) * DEG), Math.sin((tilt?.pitch ?? 0) * DEG)];
  const [cy, sy] = [Math.cos((tilt?.yaw ?? 0) * DEG), Math.sin((tilt?.yaw ?? 0) * DEG)];
  const forward = [cy * cp, sy * cp, -sp];
  const left = [cy * sp * sr - sy * cr, sy * sp * sr + cy * cr, cp * sr];
  const up = [cy * sp * cr + sy * sr, sy * sp * cr - cy * sr, cp * cr];
  return [left.map((v) => 0 - v), forward, up];
}

// ---------------------------------------------------------------------------
// LABSIS
// ---------------------------------------------------------------------------

const TARE_ROWS = 25;
const MIN_STEP_M = 0.2;
const MIN_STEP_KMH = 2;
const EARTH_RADIUS_M = 6371000;
/** Noon on 1 January 2020. LABSIS writes local time, so any zone will do. */
const START_MS = Date.UTC(2020, 0, 1, 12);

export interface VirtualTripInfo {
  /** Such as the road and the driver. The file says that it is synthetic whatever this is. */
  name: string;
  seed: number;
  vehicle: ResolvedVehicleSpecs;
  /** Further `# key=value` lines, such as the effects that are on. */
  metadata?: Record<string, string>;
}

export interface LabsisOptions {
  /** `none` leaves out the tare and the slope tracker: the compensated columns are the raw ones. */
  compensation?: 'labsis' | 'none';
}

const COLUMNS = [
  'sample_index', 'timestamp', 'timestamp_ms', 'elapsed_s', 'dt_s', 'lat', 'lon', 'speed_kmh',
  'speed_ms', 'distance_cum_km', 'heading_deg', 'accel_x_raw_g', 'accel_y_raw_g', 'accel_z_raw_g',
  'accel_lat_comp_g', 'accel_lon_comp_g', 'gyro_x_dps', 'gyro_y_dps', 'gyro_z_dps',
  'road_grade_pct', 'kamm_index', 'session_id', 'driver', 'vehicle', 'power_hp', 'curb_weight_kg',
  'pilot_weight_kg', 'passenger_weight_kg', 'payload_kg', 'gross_mass_kg', 'limit_lat_g',
  'limit_accel_g', 'limit_brake_g',
];

/**
 * The CSV that LABSIS v2.2 would export for these reports.
 *
 * Assumed, because the recorded trips do not show it: a row without a fix has position and speed 0
 * and keeps the last heading, and a trip without a single standstill takes its median as the tare.
 */
export function exportLabsisCsv(
  reports: readonly BoardReport[],
  info: VirtualTripInfo,
  options: LabsisOptions = {},
): string {
  const { vehicle } = info;
  const limits = computeDynamicKammLimits(vehicle, 'road');
  const isCompensated = options.compensation !== 'none';
  const tare = isCompensated ? labsisTare(reports) : { x: 0, y: 0 };
  let slope = tare.y;
  let elapsed = 0;
  let distanceM = 0;
  let heading: number | null = null;

  const name = `SYNTHETIC ${info.name}`;
  const constant = [
    name.replace(/\W+/g, '_'),
    'SYNTHETIC DRIVER',
    'SYNTHETIC CAR',
    vehicle.powerHp,
    vehicle.curbMassKg,
    vehicle.payloadKg,
    0,
    vehicle.payloadKg,
    vehicle.curbMassKg + vehicle.payloadKg,
    limits.latLimit,
    limits.accelLimit,
    limits.brakeLimit,
  ]
    .map((v) => escapeCsvField(v))
    .join(',');

  const lines = [
    '# synthetic=true',
    '# note=Made-up trip for testing. Nobody drove it, and the place has no meaning.',
    `# trip=${info.name.replace(/\s+/g, ' ')}`,
    `# seed=${info.seed}`,
    ...Object.entries(info.metadata ?? {}).map(([k, v]) => `# ${k}=${v.replace(/\s+/g, ' ')}`),
    COLUMNS.join(','),
  ];
  reports.forEach((r, i) => {
    const prev = reports[i - 1];
    const ms = Math.round(START_MS + r.fixSec * 1000);
    const stepSec = prev ? Math.round((r.fixSec - prev.fixSec) * 1000) / 1000 : 0;
    const dt = stepSec > 0 && stepSec <= 1 ? stepSec : REPORT_SEC;
    if (prev) elapsed += stepSec > 0 ? stepSec : REPORT_SEC;

    const [x, y, z] = r.accelG;
    const speedMs = r.speedKmh / 3.6;
    if (prev) {
      const gain = (speedMs - prev.speedKmh / 3.6) / dt / GRAVITY_MS2;
      const apparent = y - gain;
      if (
        isCompensated &&
        stepSec <= 1 &&
        Math.abs(r.gyroDps[2]) < 8 &&
        Math.abs(gain) < 0.35 &&
        r.speedKmh > 10 &&
        Math.abs(apparent - slope) < 0.25
      ) {
        slope += ALPHA_GRADE * (apparent - slope);
      }
      if (prev.hasFix && r.hasFix && r.speedKmh >= MIN_STEP_KMH) {
        const step = greatCircle(prev, r);
        distanceM += step.lengthM;
        if (step.lengthM > MIN_STEP_M) heading = step.bearingDeg;
      }
    }
    const latG = x - tare.x;
    const lonG = y - slope;
    // LABSIS writes the sine of the slope, not its tangent
    const gradePct = (slope - tare.y) * 100;

    lines.push(
      [
        i,
        new Date(ms).toISOString().replace('T', ' ').replace('Z', ''),
        ms,
        elapsed.toFixed(3),
        dt.toFixed(3),
        r.lat.toFixed(7),
        r.lon.toFixed(7),
        r.speedKmh.toFixed(2),
        speedMs.toFixed(3),
        (distanceM / 1000).toFixed(5),
        heading === null ? '' : heading.toFixed(2),
        x.toFixed(4),
        y.toFixed(4),
        z.toFixed(4),
        latG.toFixed(4),
        lonG.toFixed(4),
        r.gyroDps[0].toFixed(2),
        r.gyroDps[1].toFixed(2),
        r.gyroDps[2].toFixed(2),
        gradePct.toFixed(1),
        computeKammIndex(lonG, latG, limits).toFixed(4),
        constant,
      ].join(','),
    );
  });
  return lines.join('\n') + '\n';
}

/** Mean of the first 25 steady reports at a standstill, wherever in the trip and on any slope. */
function labsisTare(reports: readonly BoardReport[]): { x: number; y: number } {
  const x: number[] = [];
  const y: number[] = [];
  let last: BoardReport['gyroDps'] | null = null;
  for (const r of reports) {
    if (r.speedKmh >= 0.8 || !r.hasFix) continue;
    const isSteady = r.gyroDps.every((v, k) => last === null || Math.abs(v - last[k]!) < 0.5);
    last = r.gyroDps;
    const [ax, ay, az] = r.accelG;
    const total = Math.hypot(ax, ay, az);
    if (!isSteady || Math.abs(ax) >= 0.35 || Math.abs(ay) >= 0.35 || total < 0.85 || total > 1.15) continue;
    x.push(ax);
    y.push(ay);
    if (x.length === TARE_ROWS) break;
  }
  const mean = (values: number[]): number => values.reduce((a, b) => a + b, 0) / values.length;
  if (x.length > 0) return { x: mean(x), y: mean(y) };
  const median = (values: number[]): number => values.sort((a, b) => a - b)[values.length >> 1] ?? 0;
  return { x: median(reports.map((r) => r.accelG[0])), y: median(reports.map((r) => r.accelG[1])) };
}

function greatCircle(a: Wgs84Coord, b: Wgs84Coord): { lengthM: number; bearingDeg: number } {
  const [lat1, lat2, dLon] = [a.lat * DEG, b.lat * DEG, (b.lon - a.lon) * DEG];
  const h =
    Math.sin((lat2 - lat1) / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  const bearing = Math.atan2(
    Math.sin(dLon) * Math.cos(lat2),
    Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon),
  );
  return {
    lengthM: 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(h)),
    bearingDeg: (bearing / DEG + 360) % 360,
  };
}

// ---------------------------------------------------------------------------
// A whole trip, and how far the app is from its truth
// ---------------------------------------------------------------------------

/** A common family car, on the default tyres that the app gives a car it does not know. */
export const VIRTUAL_CAR: ResolvedVehicleSpecs = resolveVehicleSpecs(null, { payloadKg: 75 }, null, {
  curbMassKg: 1400,
  powerHp: 150,
});

export interface VirtualTripInput extends LabsisOptions {
  /** Such as "town". */
  roadName: string;
  road: VirtualRoad;
  profile: DriverProfile;
  /** Of the driver and of the board. */
  seed: number;
  effects?: BoardEffects;
  vehicle?: ResolvedVehicleSpecs;
}

export interface VirtualTrip {
  motion: TrueMotion;
  reports: BoardReport[];
  csv: string;
}

export function makeVirtualTrip(input: VirtualTripInput): VirtualTrip {
  const { road, profile, seed, effects = {}, vehicle = VIRTUAL_CAR } = input;
  const speeds = driveRoad(road, resolveLimitCar(vehicle).car, vehicle.surfaceGrip, profile, seed);
  const motion = moveAlongRoad(road, speeds, vehicle);
  const reports = recordTrip(motion, road.origin, effects, seed);
  const info: VirtualTripInfo = {
    name: `${input.roadName} ${profile.name}`,
    seed,
    vehicle,
    metadata: { effects: JSON.stringify(effects) },
  };
  return { motion, reports, csv: exportLabsisCsv(reports, info, input) };
}

/** RMS over the trip, unless told otherwise. Accelerations against the mean of the true ones. */
export interface TripErrors {
  speedMs: number;
  /** Of the whole trip, signed, in percent. */
  distancePct: number;
  accelLonG: number;
  accelLatG: number;
  accelVertG: number;
  yawRateDps: number;
  /** While driving at 10 km/h or more. */
  headingDeg: number;
  positionM: number;
}

/** Compares what the app made of a trip, row by row, with the motion that was recorded. */
export function compareWithTruth(
  trip: Pick<VirtualTrip, 'motion' | 'reports'>,
  origin: Wgs84Coord,
  samples: readonly CalibratedSampleIso[],
  points: readonly KinematicPoint[],
): TripErrors {
  const { motion, reports } = trip;
  if (samples.length !== reports.length || points.length !== reports.length) {
    throw new Error('The app did not keep every report.');
  }
  const sums = { speed: 0, lon: 0, lat: 0, vert: 0, yaw: 0, heading: 0, position: 0 };
  let headings = 0;
  reports.forEach(({ motionIndex: end }, i) => {
    const s = samples[i]!;
    const p = points[i]!;
    const mean = (values: Float64Array): number => {
      let sum = 0;
      for (let k = end - IMU_PER_REPORT + 1; k <= end; k++) sum += values[k]!;
      return sum / IMU_PER_REPORT;
    };
    const place = wgs84ToEnu(p.lat, p.lon, origin);
    sums.speed += (s.speedMs - motion.groundSpeedMs[end]!) ** 2;
    sums.lon += (s.ax - mean(motion.ax)) ** 2;
    sums.lat += (s.ay - mean(motion.ay)) ** 2;
    sums.vert += (s.az - GRAVITY_MS2 - mean(motion.az)) ** 2;
    sums.yaw += (s.omegaZ - mean(motion.omegaZ)) ** 2;
    sums.position += (place.x - motion.x[end]!) ** 2 + (place.y - motion.y[end]!) ** 2;
    if (motion.speedMs[end]! * 3.6 >= 10) {
      const off = p.yawRad - motion.yawRad[end]!;
      sums.heading += Math.atan2(Math.sin(off), Math.cos(off)) ** 2;
      headings++;
    }
  });
  const rms = (sum: number, n = reports.length): number => Math.sqrt(sum / Math.max(1, n));
  const trueM = motion.distM[reports[reports.length - 1]!.motionIndex]!;
  return {
    speedMs: rms(sums.speed),
    distancePct: ((points[points.length - 1]!.distM - trueM) / trueM) * 100,
    accelLonG: rms(sums.lon) / GRAVITY_MS2,
    accelLatG: rms(sums.lat) / GRAVITY_MS2,
    accelVertG: rms(sums.vert) / GRAVITY_MS2,
    yawRateDps: rms(sums.yaw) / DEG,
    headingDeg: rms(sums.heading, headings) / DEG,
    positionM: rms(sums.position),
  };
}
