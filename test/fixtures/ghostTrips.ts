/**
 * Trips with a known truth for the alignment of two trips: a road, a speed profile, and what a
 * recorder would have written, with GPS errors. Everything runs through the real kinematics.
 */
import { reconstructKinematics, enuToWgs84, type KinematicSample } from '../../src/core/kinematics.ts';
import { packToSoA, type TelemetryTrackSoA } from '../../src/core/soa.ts';

const ORIGIN = { lat: 40, lon: -8 };
const ROW_SEC = 0.2;

export type Point = readonly [x: number, y: number];

export interface Road {
  lengthM: number;
  /** The point after `u` metres. */
  at(u: number): Point;
}

/** A road through corner points, with the corners rounded. */
export function makeRoad(corners: readonly Point[], radiusM = 40): Road {
  const raw: Point[] = [];
  corners.forEach((to, i) => {
    const from = corners[i - 1];
    if (!from) return;
    const steps = Math.round(Math.hypot(to[0] - from[0], to[1] - from[1]));
    for (let k = i === 1 ? 0 : 1; k <= steps; k++) {
      const share = k / steps;
      raw.push([from[0] + (to[0] - from[0]) * share, from[1] + (to[1] - from[1]) * share]);
    }
  });
  const rounded = raw.map((_, i): Point => {
    const half = Math.min(radiusM, i, raw.length - 1 - i);
    const near = raw.slice(i - half, i + half + 1);
    const mean = (axis: 0 | 1): number => near.reduce((sum, p) => sum + p[axis], 0) / near.length;
    return [mean(0), mean(1)];
  });
  const dist = [0];
  for (let i = 1; i < rounded.length; i++) {
    const [ax, ay] = rounded[i - 1]!;
    const [bx, by] = rounded[i]!;
    dist.push(dist[i - 1]! + Math.hypot(bx - ax, by - ay));
  }

  const lengthM = dist[dist.length - 1]!;
  return {
    lengthM,
    at(u) {
      let lo = 0;
      let hi = dist.length - 2;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (dist[mid]! <= u) lo = mid;
        else hi = mid - 1;
      }
      const [ax, ay] = rounded[lo]!;
      const [bx, by] = rounded[lo + 1]!;
      const share = (u - dist[lo]!) / (dist[lo + 1]! - dist[lo]!);
      return [ax + (bx - ax) * share, ay + (by - ay) * share];
    },
  };
}

/** The same road driven from its end. */
export function reverseRoad(road: Road): Road {
  return { lengthM: road.lengthM, at: (u) => road.at(road.lengthM - u) };
}

/** Between 9 and 19 m/s along the road, as in town and on open road. */
export const cruise = (u: number): number => 14 + 5 * Math.sin(u / 180);

export interface TripOptions {
  /** Speed at a place of the road, in m/s. */
  speedAt?: (u: number) => number;
  /** Multiplies the speed everywhere. */
  pace?: number;
  stops?: { atM: number; sec: number }[];
  /** Standing still before driving off. */
  parkedSec?: number;
  fromM?: number;
  toM?: number;
  /** Slowly changing GPS error, as from the atmosphere and reflections (one sigma per axis). */
  driftM?: number;
  /** Error that is new in every row (one sigma per axis). */
  jitterM?: number;
  speedNoiseMs?: number;
  /** Shifts the car sideways, as in another lane. */
  offset?: Point;
  /** Ranges of the road without GPS. */
  tunnels?: { fromM: number; toM: number }[];
  /** Ranges of the road without any row. */
  gaps?: { fromM: number; toM: number }[];
  startSec?: number;
  seed?: number;
}

export interface Trip {
  track: TelemetryTrackSoA;
  /** Where on the road the car was at a time. */
  placeAt(sec: number): number;
  /** When the car first reached a place. */
  timeAt(u: number): number;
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

export function driveTrip(road: Road, options: TripOptions = {}): Trip {
  const { speedAt = cruise, pace = 1, driftM = 0, jitterM = 0, offset = [0, 0] } = options;
  const noise = createNoise(options.seed ?? 1);
  const toM = options.toM ?? road.lengthM;
  const stops = [...(options.stops ?? [])];

  // The truth, ten times finer than the rows
  const fine = ROW_SEC / 10;
  const places: number[] = [];
  let u = options.fromM ?? 0;
  let waitSec = options.parkedSec ?? 0;
  while (u < toM) {
    places.push(u);
    if (waitSec > 1e-9) {
      waitSec -= fine;
      continue;
    }
    // Midpoint rule
    const half = u + (speedAt(u) * pace * fine) / 2;
    const next = u + speedAt(half) * pace * fine;
    const stop = stops[0];
    if (stop && next >= stop.atM) {
      u = stop.atM;
      waitSec = stop.sec;
      stops.shift();
    } else {
      u = next;
    }
  }
  places.push(toM);

  const placeAt = (sec: number): number => {
    const at = Math.max(0, Math.min(places.length - 1, sec / fine));
    const i = Math.min(places.length - 2, Math.floor(at));
    return places[i]! + (places[i + 1]! - places[i]!) * (at - i);
  };
  const timeAt = (place: number): number => {
    let lo = 0;
    let hi = places.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (places[mid]! >= place) hi = mid;
      else lo = mid + 1;
    }
    const p1 = places[lo]!;
    const p0 = places[lo - 1] ?? p1;
    return (lo - (p1 > p0 ? (p1 - place) / (p1 - p0) : 0)) * fine;
  };

  const inside = (ranges: { fromM: number; toM: number }[] | undefined, at: number): boolean =>
    ranges?.some((r) => at > r.fromM && at < r.toM) ?? false;

  const samples: KinematicSample[] = [];
  const start = options.startSec ?? 0;
  const keep = Math.exp(-ROW_SEC / 30);
  let driftX = driftM * noise();
  let driftY = driftM * noise();
  let lastSec = 0;
  let lastHeading: number | null = null;
  for (let row = 0; row * 10 < places.length; row++) {
    const sec = row * ROW_SEC;
    const place = places[row * 10]!;
    driftX = keep * driftX + driftM * Math.sqrt(1 - keep * keep) * noise();
    driftY = keep * driftY + driftM * Math.sqrt(1 - keep * keep) * noise();
    if (inside(options.gaps, place)) continue;

    const [x, y] = road.at(place);
    const [bx, by] = road.at(place - 1);
    const [ax, ay] = road.at(place + 1);
    const heading = Math.atan2(ay - by, ax - bx);
    const dtSec = samples.length === 0 ? ROW_SEC : sec - lastSec;
    const turned = lastHeading === null ? 0 : heading - lastHeading;
    const moving = placeAt(sec + fine) - placeAt(sec - fine) > 1e-6;
    const trueSpeed = moving ? speedAt(place) * pace : 0;
    const hidden = inside(options.tunnels, place);
    const wgs = enuToWgs84(
      x + offset[0] + driftX + jitterM * noise(),
      y + offset[1] + driftY + jitterM * noise(),
      ORIGIN,
    );
    samples.push({
      sampleIndex: samples.length,
      elapsedSec: start + sec,
      dtSec,
      isGap: samples.length > 0 && dtSec > 1,
      lat: hidden ? null : wgs.lat,
      lon: hidden ? null : wgs.lon,
      gpsValid: !hidden,
      speedMs: Math.max(0, trueSpeed + (moving ? (options.speedNoiseMs ?? 0) * noise() : 0)),
      ax: 0,
      ay: 0,
      az: 9.80665,
      roadGradePct: 0,
      omegaZ: Math.atan2(Math.sin(turned), Math.cos(turned)) / dtSec,
    });
    lastSec = sec;
    lastHeading = heading;
  }

  const { points } = reconstructKinematics(samples);
  const zero = {
    ax: 0, ay: 0, az: 9.80665, omegaZ: 0, steerRad: 0, rollRad: 0, pitchRad: 0,
    fzFL: 0, fzFR: 0, fzRL: 0, fzRR: 0, kammIndex: 0, roadGradePct: 0, isSlip: false,
  };
  const track = packToSoA(
    points.map((p) => ({
      ...zero,
      ...p,
      t: p.elapsedSec,
      yaw: p.yawRad,
      // The speed comes from the GPS too
      isSpeedEstimated: samples[p.sampleIndex]?.gpsValid === false,
    })),
  );
  return {
    track,
    placeAt: (sec) => placeAt(sec - start),
    timeAt: (place) => start + timeAt(place),
  };
}
