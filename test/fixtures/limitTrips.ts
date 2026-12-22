/**
 * A road with known corners, and what a recorder at 5 Hz would have written on it: positions with a
 * slowly drifting GPS error, and a gyro with noise and an offset.
 */
import { enuToWgs84 } from '../../src/core/kinematics.ts';
import { TRACK_FLAG, type TelemetryTrackSoA } from '../../src/core/soa.ts';

const STEP_M = 0.5;
const ROW_SEC = 0.2;
const ORIGIN = { lat: 40, lon: -8 };

export interface CurvedRoad {
  lengthM: number;
  curvatureAt(m: number): number;
  /** Place and radius of the middle of every corner. */
  corners: { atM: number; radiusM: number }[];
}

/** Quarter turns, one to each side in turn, with easing at both ends and 120 m of straight between. */
export function roadWithCorners(radii: readonly number[], straightM = 120): CurvedRoad {
  const curvature: number[] = [];
  const corners: CurvedRoad['corners'] = [];
  const add = (lengthM: number, at: (share: number) => number): void => {
    const steps = Math.round(lengthM / STEP_M);
    for (let i = 0; i < steps; i++) curvature.push(at(i / steps));
  };
  radii.forEach((radiusM, i) => {
    const k = (i % 2 === 0 ? 1 : -1) / radiusM;
    const easeM = Math.max(8, radiusM * 0.4);
    const arcM = (Math.PI / 2) * radiusM - easeM;
    add(straightM, () => 0);
    corners.push({ atM: curvature.length * STEP_M + easeM + arcM / 2, radiusM });
    add(easeM, (share) => k * share);
    add(arcM, () => k);
    add(easeM, (share) => k * (1 - share));
  });
  add(straightM, () => 0);
  return {
    lengthM: curvature.length * STEP_M,
    curvatureAt: (m) => curvature[Math.max(0, Math.min(curvature.length - 1, Math.floor(m / STEP_M)))]!,
    corners,
  };
}

/** Pieces of constant curvature one after the other, without easing. 0 is a straight. */
export function roadOfPieces(pieces: readonly (readonly [lengthM: number, curvature: number])[]): CurvedRoad {
  const curvature = pieces.flatMap(([lengthM, k]) =>
    new Array<number>(Math.round(lengthM / STEP_M)).fill(k),
  );
  return {
    lengthM: curvature.length * STEP_M,
    curvatureAt: (m) => curvature[Math.max(0, Math.min(curvature.length - 1, Math.floor(m / STEP_M)))]!,
    corners: [],
  };
}

function createNoise(seed: number): () => number {
  let state = seed >>> 0;
  const uniform = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let z = state;
    z = Math.imul(z ^ (z >>> 15), z | 1);
    z ^= z + Math.imul(z ^ (z >>> 7), z | 61);
    return ((z ^ (z >>> 14)) >>> 0) / 4294967296;
  };
  return () => Math.sqrt(-2 * Math.log(1 - uniform())) * Math.cos(2 * Math.PI * uniform());
}

export interface DriveOptions {
  speedMs?: number;
  /** The car brakes to a standstill here. */
  stop?: { atM: number; sec: number };
  /** One sigma per axis, in metres. */
  driftM?: number;
  gyroNoiseDps?: number;
  gyroOffsetDps?: number;
  /** A gyro that always reads zero. */
  deadGyro?: boolean;
  tunnel?: { fromM: number; toM: number };
  /** No rows here. */
  gap?: { fromM: number; toM: number };
  seed?: number;
}

export interface Drive {
  track: TelemetryTrackSoA;
  /** The true place of each row. */
  placeM: number[];
}

export function driveRoad(road: CurvedRoad, options: DriveOptions = {}): Drive {
  const { speedMs = 10, driftM = 0, gyroNoiseDps = 0, gyroOffsetDps = 0, stop, tunnel, gap } = options;
  const noise = createNoise(options.seed ?? 1);
  const keep = Math.exp(-ROW_SEC / 30);
  const rad = Math.PI / 180;
  const speedAt = (m: number): number =>
    stop ? Math.min(speedMs, Math.sqrt(2 * 1.5 * Math.abs(m - stop.atM)) + 0.05) : speedMs;

  const rows: { t: number; m: number; x: number; y: number; v: number; w: number; flags: number }[] = [];
  let m = 0;
  let x = 0;
  let y = 0;
  let heading = 0;
  let driftX = driftM * noise();
  let driftY = driftM * noise();
  let waitSec = stop?.sec ?? 0;
  let wasInGap = false;
  for (let t = 0; m < road.lengthM; t += ROW_SEC) {
    const waits = stop !== undefined && waitSec > 0 && m >= stop.atM - 0.1;
    const v = waits ? 0 : speedAt(m);
    const inside = (range?: { fromM: number; toM: number }): boolean =>
      range !== undefined && m > range.fromM && m < range.toM;
    if (!inside(gap)) {
      let flags: number = inside(tunnel)
        ? TRACK_FLAG.IS_TUNNEL_DR | TRACK_FLAG.SPEED_ESTIMATED
        : TRACK_FLAG.GPS_VALID;
      if (wasInGap) flags |= TRACK_FLAG.IS_GAP;
      const w = waits ? 0 : v * road.curvatureAt(m);
      rows.push({
        t,
        m,
        x: x + driftX,
        y: y + driftY,
        v,
        w: options.deadGyro ? 0 : w + (gyroOffsetDps + gyroNoiseDps * noise()) * rad,
        flags,
      });
    }
    wasInGap = inside(gap);
    driftX = keep * driftX + driftM * Math.sqrt(1 - keep * keep) * noise();
    driftY = keep * driftY + driftM * Math.sqrt(1 - keep * keep) * noise();
    if (waits) {
      waitSec -= ROW_SEC;
      continue;
    }
    for (let i = 0; i < 20; i++) {
      const step = (speedAt(m) * ROW_SEC) / 20;
      heading += road.curvatureAt(m) * step;
      x += Math.cos(heading) * step;
      y += Math.sin(heading) * step;
      m += step;
    }
  }

  const n = rows.length;
  const f32 = (value: (row: (typeof rows)[number]) => number): Float32Array => Float32Array.from(rows, value);
  const zero = (): Float32Array => new Float32Array(n);
  const wgs = rows.map((r) => enuToWgs84(r.x, r.y, ORIGIN));
  return {
    placeM: rows.map((r) => r.m),
    track: {
      length: n,
      t: Float64Array.from(rows, (r) => r.t),
      lat: Float64Array.from(wgs, (p) => p.lat),
      lon: Float64Array.from(wgs, (p) => p.lon),
      x: Float64Array.from(rows, (r) => r.x),
      y: Float64Array.from(rows, (r) => r.y),
      speedMs: f32((r) => r.v),
      omegaZ: f32((r) => r.w),
      distM: f32((r) => r.m),
      flags: Uint8Array.from(rows, (r) => r.flags),
      ax: zero(), ay: zero(), az: zero(), yaw: zero(), steerRad: zero(), rollRad: zero(), pitchRad: zero(),
      fzFL: zero(), fzFR: zero(), fzRL: zero(), fzRR: zero(), kammIndex: zero(), roadGradePct: zero(),
    },
  };
}
