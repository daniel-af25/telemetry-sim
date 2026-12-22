/**
 * Finds the road two trips share and compares them on it, place by place.
 *
 * Each trip becomes a path with a node every 10 m of driven distance. Nodes of both paths that are
 * within 25 m and point the same way are matched, and the longest matching that moves forward in
 * both trips is kept. It is split into shared stretches; each starts its own comparison at zero.
 *
 * The distance comes from the speed and not from the positions, whose noise would add length. The
 * positions are averaged over 30 m, and so is the match along the road, because the time difference
 * inherits every metre of error.
 *
 * Differences are main minus ghost: a positive time means that the ghost is ahead.
 *
 * Tests:
 *   npx vitest run test/ghostSync.test.ts
 */
import { wgs84ToEnu, type Wgs84Coord } from './kinematics.ts';
import { TRACK_FLAG, type TelemetryTrackSoA } from './soa.ts';

/** Paths closer than this, in the same direction, are on the same road. */
const CORRIDOR_M = 25;
/** Shorter coincidences, such as a crossing, are not a shared road. */
export const MIN_SHARED_M = 200;
const NODE_STEP_M = 10;
const POSITION_HALF_WINDOW_M = 15;
const MATCH_HALF_WINDOW_M = 150;
/** A place this far past the end of the other path still belongs to it. */
const PATH_END_TOLERANCE_M = 2;
/** 60 degrees. */
const MIN_HEADING_COS = 0.5;
/** Leaving the corridor for less than this, as with a GPS error, does not end a stretch. */
const MAX_UNMATCHED_M = 150;
/** After a longer recording gap it is unknown what the car did, so a stretch ends there. */
const MAX_BRIDGED_GAP_SEC = 60;
/** Below this speed the car is stopped, as for the trip distance. */
const STOPPED_MS = 2 / 3.6;
/** Two stops this close are the same one, for example two places in the queue at a traffic light. */
const SAME_STOP_M = 20;
/** Moving up by less than this does not end a stop. */
const STOP_CREEP_M = 10;
const MIN_STOP_SEC = 2;
/** A car this close to the start or end of its trip still counts as on the stretch next to it. */
const TRIP_EDGE_M = 30;

/** The part of a track that the alignment reads. */
export type RouteTrack = Pick<
  TelemetryTrackSoA,
  'length' | 't' | 'lat' | 'lon' | 'speedMs' | 'flags'
>;

/** A time difference below this is within the error of the GPS: 4 m per axis at town speed. */
export const GPS_TIME_ERROR_SEC = 1;

/** Per row of a track: how far it had driven, and for how long it had been moving. */
export interface RouteProgress {
  distM: Float64Array;
  movingSec: Float64Array;
  /** The part of `movingSec` without a measured speed. A stop there counts as driving. */
  unverifiedSec: Float64Array;
}

/** When both trips waited at the same place. */
export interface SharedStop {
  mainFromSec: number;
  mainToSec: number;
  ghostFromSec: number;
  ghostToSec: number;
}

export interface SharedStretch {
  /** The same places as driven distance in each trip. Both increase. */
  mainDistM: Float64Array;
  ghostDistM: Float64Array;
  stops: SharedStop[];
  /** When each trip left the first place, which is where the comparison is zero. */
  mainStartSec: number;
  ghostStartSec: number;
  /** When the main trip reached the last place. */
  mainEndSec: number;
  /** While the main car is shown on this stretch: also parked at an end of its trip. */
  shownFromSec: number;
  shownToSec: number;
}

export interface GhostAlignment {
  main: RouteProgress;
  ghost: RouteProgress;
  /** In driving order. Empty when the trips share no road. */
  stretches: SharedStretch[];
}

export function extractRoute(track: RouteTrack): RouteTrack {
  const { length, t, lat, lon, speedMs, flags } = track;
  return { length, t, lat, lon, speedMs, flags };
}

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

interface RoutePath extends RouteProgress {
  /** Distance driven without a measured position, per row. */
  blindM: Float64Array;
  /** Distance ranges between long recording gaps. */
  parts: { startM: number; endM: number }[];
  nodeCount: number;
  nodeDistM: Float64Array;
  nodeX: Float64Array;
  nodeY: Float64Array;
  /** Unit vector of travel. */
  headX: Float64Array;
  headY: Float64Array;
  nodePart: Int32Array;
}

/** Index of the last value at or below `target`, or 0. */
export function lastAtOrBelow(values: Float64Array, target: number): number {
  let lo = 0;
  let hi = values.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if ((values[mid] ?? 0) <= target) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Linear interpolation of `ys` over the non-decreasing `xs`, held at both ends. */
export function interpolate(xs: Float64Array, ys: ArrayLike<number>, x: number): number {
  const i = lastAtOrBelow(xs, x);
  const x0 = xs[i] ?? 0;
  const y0 = ys[i] ?? 0;
  if (i + 1 >= xs.length || x <= x0) return y0;
  return y0 + (((ys[i + 1] ?? 0) - y0) * (x - x0)) / ((xs[i + 1] ?? 0) - x0);
}

/** When a trip first reached a distance: at a stop, the moment of arrival. */
export function arrivalSec(t: Float64Array, distM: Float64Array, target: number): number {
  let lo = 0;
  let hi = distM.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((distM[mid] ?? 0) >= target) hi = mid;
    else lo = mid + 1;
  }
  const d1 = distM[lo] ?? 0;
  const t1 = t[lo] ?? 0;
  if (lo === 0 || d1 <= target) return t1;
  const d0 = distM[lo - 1] ?? 0;
  const t0 = t[lo - 1] ?? 0;
  return t0 + ((t1 - t0) * (target - d0)) / (d1 - d0);
}

/** When a trip left a distance: at a stop, the moment of departure. */
export function departureSec(t: Float64Array, distM: Float64Array, target: number): number {
  return interpolate(distM, t, target);
}

function buildPath(track: RouteTrack, origin: Wgs84Coord): RoutePath {
  const n = track.length;
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  const distM = new Float64Array(n);
  const movingSec = new Float64Array(n);
  const unverifiedSec = new Float64Array(n);
  const blindM = new Float64Array(n);
  // Integrals of the position over the distance, which give its average over any range at once
  const sumX = new Float64Array(n);
  const sumY = new Float64Array(n);
  const parts: RoutePath['parts'] = [{ startM: 0, endM: 0 }];

  for (let i = 0; i < n; i++) {
    const enu = wgs84ToEnu(track.lat[i] ?? 0, track.lon[i] ?? 0, origin);
    x[i] = enu.x;
    y[i] = enu.y;
    if (i === 0) continue;

    const dt = (track.t[i] ?? 0) - (track.t[i - 1] ?? 0);
    const flags = track.flags[i] ?? 0;
    const isGap = (flags & TRACK_FLAG.IS_GAP) !== 0;
    const isBlind = isGap || (flags & TRACK_FLAG.IS_TUNNEL_DR) !== 0;
    const prevDist = distM[i - 1] ?? 0;

    if (isGap && dt > MAX_BRIDGED_GAP_SEC) {
      // Far enough apart that nothing links the two sides
      const startM = prevDist + 10 * MAX_UNMATCHED_M;
      parts.push({ startM, endM: startM });
      distM[i] = startM;
      movingSec[i] = movingSec[i - 1] ?? 0;
      unverifiedSec[i] = unverifiedSec[i - 1] ?? 0;
      blindM[i] = blindM[i - 1] ?? 0;
      sumX[i] = sumX[i - 1] ?? 0;
      sumY[i] = sumY[i - 1] ?? 0;
      continue;
    }

    const v0 = track.speedMs[i - 1] ?? 0;
    const v1 = track.speedMs[i] ?? 0;
    const speed = (v0 + v1) / 2;
    const prevX = x[i - 1] ?? 0;
    const prevY = y[i - 1] ?? 0;
    // An estimated speed may have moved nothing, but the path drawn from it has no noise
    const isEstimated = isGap || (flags & TRACK_FLAG.SPEED_ESTIMATED) !== 0;
    let step = isEstimated ? Math.hypot(enu.x - prevX, enu.y - prevY) : speed * dt;
    const moving = speed >= STOPPED_MS || isGap;
    if (!moving || dt <= 0) step = 0;

    const dist = prevDist + step;
    distM[i] = dist;
    const movedSec = moving ? Math.max(0, dt) : 0;
    movingSec[i] = (movingSec[i - 1] ?? 0) + movedSec;
    unverifiedSec[i] = (unverifiedSec[i - 1] ?? 0) + (isEstimated ? movedSec : 0);
    blindM[i] = (blindM[i - 1] ?? 0) + (isBlind ? step : 0);
    sumX[i] = (sumX[i - 1] ?? 0) + (step * (prevX + enu.x)) / 2;
    sumY[i] = (sumY[i - 1] ?? 0) + (step * (prevY + enu.y)) / 2;
    const part = parts[parts.length - 1];
    if (part) part.endM = dist;
  }

  /** The integral of a position up to `target`. */
  const integralAt = (sum: Float64Array, pos: Float64Array, target: number): number => {
    const i = lastAtOrBelow(distM, target);
    const rest = target - (distM[i] ?? 0);
    if (rest <= 0 || i + 1 >= n) return sum[i] ?? 0;
    const p0 = pos[i] ?? 0;
    const slope = ((pos[i + 1] ?? 0) - p0) / ((distM[i + 1] ?? 0) - (distM[i] ?? 0));
    return (sum[i] ?? 0) + rest * (p0 + (slope * rest) / 2);
  };

  const nodeDist: number[] = [];
  const nodePart: number[] = [];
  parts.forEach(({ startM, endM }, part) => {
    const steps = Math.floor((endM - startM) / NODE_STEP_M);
    if (steps < 1) return;
    for (let k = 0; k <= steps; k++) {
      nodeDist.push(startM + k * NODE_STEP_M);
      nodePart.push(part);
    }
    // The rest matters too: a trip often ends with a long stop
    if (endM - startM - steps * NODE_STEP_M > 1) {
      nodeDist.push(endM);
      nodePart.push(part);
    }
  });

  const nodeCount = nodeDist.length;
  const nodeX = new Float64Array(nodeCount);
  const nodeY = new Float64Array(nodeCount);
  for (let k = 0; k < nodeCount; k++) {
    const at = nodeDist[k] ?? 0;
    const part = parts[nodePart[k] ?? 0];
    // Always as much road before as after the node, or it would move along the road
    const half = Math.min(
      POSITION_HALF_WINDOW_M,
      at - (part?.startM ?? 0),
      (part?.endM ?? 0) - at,
    );
    if (half < 0.5) {
      nodeX[k] = interpolate(distM, x, at);
      nodeY[k] = interpolate(distM, y, at);
    } else {
      nodeX[k] = (integralAt(sumX, x, at + half) - integralAt(sumX, x, at - half)) / (2 * half);
      nodeY[k] = (integralAt(sumY, y, at + half) - integralAt(sumY, y, at - half)) / (2 * half);
    }
  }

  const headX = new Float64Array(nodeCount);
  const headY = new Float64Array(nodeCount);
  for (let k = 0; k < nodeCount; k++) {
    const from = nodePart[k - 1] === nodePart[k] ? k - 1 : k;
    const to = nodePart[k + 1] === nodePart[k] ? k + 1 : k;
    const dx = (nodeX[to] ?? 0) - (nodeX[from] ?? 0);
    const dy = (nodeY[to] ?? 0) - (nodeY[from] ?? 0);
    const length = Math.hypot(dx, dy);
    if (length > 0) {
      headX[k] = dx / length;
      headY[k] = dy / length;
    }
  }

  return {
    distM,
    movingSec,
    unverifiedSec,
    blindM,
    parts,
    nodeCount,
    nodeDistM: Float64Array.from(nodeDist),
    nodeX,
    nodeY,
    headX,
    headY,
    nodePart: Int32Array.from(nodePart),
  };
}

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

/** Finds the nodes of a path near a point. */
function createNodeGrid(path: RoutePath): (x: number, y: number, out: number[]) => void {
  const cellOf = (v: number): number => Math.floor(v / CORRIDOR_M);
  const keyOf = (cx: number, cy: number): number => cx * 0x4000000 + cy;
  const first = new Map<number, number>();
  const next = new Int32Array(path.nodeCount).fill(-1);
  for (let k = 0; k < path.nodeCount; k++) {
    const key = keyOf(cellOf(path.nodeX[k] ?? 0), cellOf(path.nodeY[k] ?? 0));
    next[k] = first.get(key) ?? -1;
    first.set(key, k);
  }

  return (x, y, out) => {
    out.length = 0;
    const cx = cellOf(x);
    const cy = cellOf(y);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let k = first.get(keyOf(cx + dx, cy + dy)) ?? -1; k >= 0; k = next[k] ?? -1) {
          const ex = (path.nodeX[k] ?? 0) - x;
          const ey = (path.nodeY[k] ?? 0) - y;
          if (ex * ex + ey * ey <= CORRIDOR_M * CORRIDOR_M) out.push(k);
        }
      }
    }
    out.sort((a, b) => a - b);
  };
}

/** The driven distance of the point of a path that is beside `(x, y)`, or `null` past its ends. */
function distanceBeside(path: RoutePath, node: number, x: number, y: number): number | null {
  let best: number | null = null;
  let bestSq = Infinity;
  for (const a of [node - 1, node]) {
    const b = a + 1;
    if (a < 0 || b >= path.nodeCount || path.nodePart[a] !== path.nodePart[b]) continue;
    const ax = path.nodeX[a] ?? 0;
    const ay = path.nodeY[a] ?? 0;
    const sx = (path.nodeX[b] ?? 0) - ax;
    const sy = (path.nodeY[b] ?? 0) - ay;
    const lengthSq = sx * sx + sy * sy;
    if (lengthSq === 0) continue;
    const along = ((x - ax) * sx + (y - ay) * sy) / lengthSq;
    const pathStarts = path.nodePart[a - 1] !== path.nodePart[a];
    const pathEnds = path.nodePart[b + 1] !== path.nodePart[b];
    const past = Math.max(pathStarts ? -along : 0, pathEnds ? along - 1 : 0) * Math.sqrt(lengthSq);
    if (past > PATH_END_TOLERANCE_M) continue;

    const share = Math.max(0, Math.min(1, along));
    const ex = ax + share * sx - x;
    const ey = ay + share * sy - y;
    const distSq = ex * ex + ey * ey;
    if (distSq < bestSq) {
      bestSq = distSq;
      const from = path.nodeDistM[a] ?? 0;
      best = from + share * ((path.nodeDistM[b] ?? 0) - from);
    }
  }
  return best;
}

/** Highest score among the nodes before a given one. */
function createPrefixMax(size: number) {
  const scores = new Float64Array(size + 1).fill(-Infinity);
  const ids = new Int32Array(size + 1).fill(-1);
  return {
    add(node: number, score: number, id: number): void {
      for (let k = node + 1; k <= size; k += k & -k) {
        if (score > (scores[k] ?? 0)) {
          scores[k] = score;
          ids[k] = id;
        }
      }
    },
    /** The id of the best entry on nodes `0..node - 1`, or -1. */
    before(node: number): number {
      let best = -Infinity;
      let id = -1;
      for (let k = node; k > 0; k -= k & -k) {
        if ((scores[k] ?? 0) > best) {
          best = scores[k] ?? 0;
          id = ids[k] ?? -1;
        }
      }
      return id;
    },
  };
}

interface RouteMatch {
  mainM: number;
  ghostM: number;
}

/**
 * The best matching that moves forward in both paths, as runs without a jump. Every jump costs as
 * much as the shortest shared road is worth, so crossings and changes of lap do not pay off.
 */
function findRuns(main: RoutePath, ghost: RoutePath): RouteMatch[][] {
  const near = createNodeGrid(ghost);
  const prefix = createPrefixMax(ghost.nodeCount);
  const jumpCost = MIN_SHARED_M / NODE_STEP_M;

  const mainM: number[] = [];
  const ghostM: number[] = [];
  const score: number[] = [];
  const previous: number[] = [];
  const jumped: boolean[] = [];
  let bestId = -1;

  /** The latest match of every run that can still go on. */
  let tails: number[] = [];
  const nodes: number[] = [];

  for (let i = 0; i < main.nodeCount; i++) {
    const x = main.nodeX[i] ?? 0;
    const y = main.nodeY[i] ?? 0;
    const at = main.nodeDistM[i] ?? 0;
    near(x, y, nodes);
    tails = tails.filter((tail) => at - (mainM[tail] ?? 0) <= MAX_UNMATCHED_M);

    const added: { id: number; node: number }[] = [];
    const continued = new Set<number>();
    let k = 0;
    while (k < nodes.length) {
      // One match for each time the ghost passed here
      let closest = -1;
      let closestSq = Infinity;
      let last = nodes[k] ?? 0;
      for (; k < nodes.length && (nodes[k] ?? 0) - last <= 1; k++) {
        const node = nodes[k] ?? 0;
        last = node;
        const cos =
          (main.headX[i] ?? 0) * (ghost.headX[node] ?? 0) +
          (main.headY[i] ?? 0) * (ghost.headY[node] ?? 0);
        if (cos < MIN_HEADING_COS) continue;
        const ex = (ghost.nodeX[node] ?? 0) - x;
        const ey = (ghost.nodeY[node] ?? 0) - y;
        const distSq = ex * ex + ey * ey;
        if (distSq < closestSq) {
          closestSq = distSq;
          closest = node;
        }
      }
      if (closest < 0) continue;
      const beside = distanceBeside(ghost, closest, x, y);
      if (beside === null) continue;

      let from = -1;
      let total = -jumpCost;
      let isJump = true;
      for (const tail of tails) {
        const mainStep = at - (mainM[tail] ?? 0);
        const ghostStep = beside - (ghostM[tail] ?? 0);
        const fits = ghostStep >= 0.6 * mainStep - 11 && ghostStep <= 1.6 * mainStep + 15;
        if (fits && (score[tail] ?? 0) > total) {
          total = score[tail] ?? 0;
          from = tail;
          isJump = false;
        }
      }
      const other = prefix.before(closest);
      if (other >= 0 && (score[other] ?? 0) - jumpCost > total) {
        total = (score[other] ?? 0) - jumpCost;
        from = other;
        isJump = true;
      }

      const id = mainM.length;
      mainM.push(at);
      ghostM.push(beside);
      score.push(total + 1);
      previous.push(from);
      jumped.push(isJump);
      if (!isJump) continued.add(from);
      added.push({ id, node: closest });
      if (total + 1 > (bestId < 0 ? 0 : (score[bestId] ?? 0))) bestId = id;
    }

    for (const { id, node } of added) prefix.add(node, score[id] ?? 0, id);
    tails = tails.filter((tail) => !continued.has(tail));
    for (const { id } of added) tails.push(id);
  }

  const runs: RouteMatch[][] = [];
  let run: RouteMatch[] = [];
  for (let id = bestId; id >= 0; id = previous[id] ?? -1) {
    run.push({ mainM: mainM[id] ?? 0, ghostM: ghostM[id] ?? 0 });
    if (jumped[id]) {
      runs.push(run.reverse());
      run = [];
    }
  }
  return runs.reverse();
}

/**
 * Averages how far one trip's distance is ahead of the other's, with a line through the matches
 * nearby. The position error of a single match would otherwise appear in the time difference.
 */
function smoothRun(run: readonly RouteMatch[]): RouteMatch[] {
  const smoothed: RouteMatch[] = [];
  let from = 0;
  let to = 0;
  for (const { mainM, ghostM } of run) {
    while (mainM - (run[from]?.mainM ?? mainM) > MATCH_HALF_WINDOW_M) from++;
    while (to < run.length && (run[to]?.mainM ?? 0) - mainM <= MATCH_HALF_WINDOW_M) to++;

    let sum = 0;
    let sumD = 0;
    let sumO = 0;
    let sumDD = 0;
    let sumDO = 0;
    for (let k = from; k < to; k++) {
      const match = run[k];
      if (!match) continue;
      const d = match.mainM - mainM;
      const offset = match.ghostM - match.mainM - (ghostM - mainM);
      sum += 1;
      sumD += d;
      sumO += offset;
      sumDD += d * d;
      sumDO += d * offset;
    }
    const spread = sum * sumDD - sumD * sumD;
    const correction = spread > 0 ? (sumO * sumDD - sumD * sumDO) / spread : 0;
    smoothed.push({ mainM, ghostM: ghostM + correction });
  }
  return smoothed;
}

// ---------------------------------------------------------------------------
// Stretches
// ---------------------------------------------------------------------------

/** The part a distance belongs to. Averaging can move a match just past the end of its part. */
function partAt(path: RoutePath, distM: number): RoutePath['parts'][number] | undefined {
  const outside = (part: { startM: number; endM: number }): number =>
    Math.max(part.startM - distM, distM - part.endM, 0);
  return path.parts.reduce((best, part) => (outside(part) < outside(best) ? part : best));
}

/**
 * Whether two runs are one stretch with a hole that a tunnel or a recording gap explains: there the
 * positions are not measured, and may leave the corridor although the car stayed on the road.
 */
function isBridged(
  main: RoutePath,
  ghost: RoutePath,
  before: RouteMatch,
  after: RouteMatch,
): boolean {
  if (
    partAt(main, before.mainM) !== partAt(main, after.mainM) ||
    partAt(ghost, before.ghostM) !== partAt(ghost, after.ghostM)
  ) {
    return false;
  }
  const mainHole = after.mainM - before.mainM;
  const ghostHole = after.ghostM - before.ghostM;
  if (Math.min(mainHole, ghostHole) * 3 < Math.max(mainHole, ghostHole)) return false;

  const blindShare = (path: RoutePath, from: number, to: number): number =>
    (interpolate(path.distM, path.blindM, to) - interpolate(path.distM, path.blindM, from)) /
    (to - from);
  return (
    blindShare(main, before.mainM, after.mainM) >= 0.5 ||
    blindShare(ghost, before.ghostM, after.ghostM) >= 0.5
  );
}

interface Stop {
  fromM: number;
  toM: number;
  fromSec: number;
  toSec: number;
}

function findStops({ t, length }: RouteTrack, distM: Float64Array): Stop[] {
  const stops: Stop[] = [];
  for (let i = 1; i < length; i++) {
    const at = distM[i] ?? 0;
    if (at !== distM[i - 1]) continue;
    const last = stops[stops.length - 1];
    if (last && at - last.fromM <= STOP_CREEP_M) {
      last.toM = at;
      last.toSec = t[i] ?? 0;
    } else {
      stops.push({ fromM: at, toM: at, fromSec: t[i - 1] ?? 0, toSec: t[i] ?? 0 });
    }
  }
  return stops.filter((stop) => stop.toSec - stop.fromSec >= MIN_STOP_SEC);
}

/**
 * The ends of a stretch. When both trips stood at one, the comparison starts as they drive off, or
 * ends as they arrive: the wait of only one of them would count otherwise.
 */
function atSharedStops(
  matches: readonly RouteMatch[],
  mainStops: readonly Stop[],
  ghostStops: readonly Stop[],
): { first: RouteMatch | undefined; last: RouteMatch | undefined } {
  const standingAt = (end: RouteMatch | undefined, side: 'fromM' | 'toM') => {
    if (!end) return undefined;
    const closest = (stops: readonly Stop[], place: number): number | undefined =>
      stops
        .map((stop) => stop[side])
        .filter((at) => Math.abs(at - place) <= SAME_STOP_M)
        .sort((a, b) => Math.abs(a - place) - Math.abs(b - place))[0];
    const mainM = closest(mainStops, end.mainM);
    const ghostM = closest(ghostStops, end.ghostM);
    return mainM === undefined || ghostM === undefined ? end : { mainM, ghostM };
  };
  return {
    first: standingAt(matches[0], 'toM'),
    last: standingAt(matches[matches.length - 1], 'fromM'),
  };
}

/**
 * Makes the places of a stop that both trips made the same place, although one car stood a few
 * metres further on. Otherwise the whole wait of one trip would count until the other one has it.
 */
function pairStops(
  matches: readonly RouteMatch[],
  mainStops: readonly Stop[],
  ghostStops: readonly Stop[],
): { matches: RouteMatch[]; stops: SharedStop[] } {
  const { first, last } = atSharedStops(matches, mainStops, ghostStops);
  if (!first || !last) return { matches: [], stops: [] };

  const inside = matches.filter(
    (m) =>
      m.mainM > first.mainM &&
      m.mainM < last.mainM &&
      m.ghostM > first.ghostM &&
      m.ghostM < last.ghostM,
  );
  const all = [first, ...inside, last];
  const mainM = Float64Array.from(all, (m) => m.mainM);
  const ghostM = Float64Array.from(all, (m) => m.ghostM);
  const pairs: [Stop, Stop][] = [];
  let used = 0;
  for (const stop of mainStops) {
    if (stop.fromM <= first.mainM || stop.toM >= last.mainM) continue;
    const place = interpolate(mainM, ghostM, stop.fromM);
    let closest = -1;
    for (let k = used; k < ghostStops.length; k++) {
      const { fromM, toM } = ghostStops[k] ?? { fromM: 0, toM: 0 };
      if (fromM > place + SAME_STOP_M) break;
      const distance = Math.abs(fromM - place);
      if (fromM <= first.ghostM || toM >= last.ghostM || distance > SAME_STOP_M) continue;
      if (closest < 0 || distance < Math.abs((ghostStops[closest]?.fromM ?? 0) - place)) closest = k;
    }
    const other = ghostStops[closest];
    if (!other) continue;
    used = closest + 1;
    pairs.push([stop, other]);
  }

  const paired: RouteMatch[] = [];
  let next = 0;
  const addUntil = (toMainM: number, toGhostM: number) => {
    for (; next < all.length; next++) {
      const match = all[next];
      if (!match || match.mainM >= toMainM) return;
      const before = paired[paired.length - 1];
      // Moving a stop also moves the road next to it
      const isBetween =
        match.mainM < toMainM - SAME_STOP_M &&
        match.ghostM < toGhostM &&
        match.ghostM >= (before?.ghostM ?? 0);
      if (!before || isBetween) paired.push(match);
    }
  };
  for (const [stop, other] of pairs) {
    addUntil(stop.fromM, other.fromM);
    paired.push({ mainM: stop.fromM, ghostM: other.fromM });
    if (stop.toM > stop.fromM) paired.push({ mainM: stop.toM, ghostM: other.toM });
    while (next < all.length - 1 && (all[next]?.mainM ?? 0) <= stop.toM + SAME_STOP_M) next++;
  }
  addUntil(Infinity, Infinity);

  return {
    matches: paired,
    stops: pairs.map(([stop, other]) => ({
      mainFromSec: stop.fromSec,
      mainToSec: stop.toSec,
      ghostFromSec: other.fromSec,
      ghostToSec: other.toSec,
    })),
  };
}

function toStretch(
  main: RoutePath,
  ghost: RoutePath,
  mainTrack: RouteTrack,
  ghostTrack: RouteTrack,
  measured: readonly RouteMatch[],
): SharedStretch | null {
  const { matches, stops } = pairStops(
    measured,
    findStops(mainTrack, main.distM),
    findStops(ghostTrack, ghost.distM),
  );
  const first = matches[0];
  const last = matches[matches.length - 1];
  if (!first || !last || last.mainM - first.mainM < MIN_SHARED_M) return null;

  // A stretch never spans two parts
  const mainPart = partAt(main, first.mainM);
  const ghostPart = partAt(ghost, first.ghostM);
  if (!mainPart || !ghostPart) return null;

  const mainDistM = Float64Array.from(matches, (m) => m.mainM);
  const ghostDistM = new Float64Array(matches.length);
  let reached = ghostPart.startM;
  matches.forEach((match, k) => {
    reached = Math.max(reached, Math.min(ghostPart.endM, match.ghostM));
    ghostDistM[k] = reached;
  });

  const mainStartSec = departureSec(mainTrack.t, main.distM, first.mainM);
  const mainEndSec = arrivalSec(mainTrack.t, main.distM, last.mainM);
  const startsWithTrip = first.mainM - mainPart.startM <= TRIP_EDGE_M;
  const endsWithTrip = mainPart.endM - last.mainM <= TRIP_EDGE_M;
  return {
    mainDistM,
    ghostDistM,
    stops,
    mainStartSec,
    ghostStartSec: departureSec(ghostTrack.t, ghost.distM, ghostDistM[0] ?? 0),
    mainEndSec,
    shownFromSec: startsWithTrip
      ? arrivalSec(mainTrack.t, main.distM, mainPart.startM)
      : arrivalSec(mainTrack.t, main.distM, first.mainM),
    shownToSec: endsWithTrip
      ? departureSec(mainTrack.t, main.distM, mainPart.endM)
      : mainEndSec,
  };
}

function progressOf({ distM, movingSec, unverifiedSec }: RoutePath): RouteProgress {
  return { distM, movingSec, unverifiedSec };
}

/** Finds the stretches of road that two trips share. */
export function alignTrips(mainTrack: RouteTrack, ghostTrack: RouteTrack): GhostAlignment {
  const originRow = mainTrack.flags.findIndex((flags) => (flags & TRACK_FLAG.GPS_VALID) !== 0);
  const ghostHasFix = ghostTrack.flags.some((flags) => (flags & TRACK_FLAG.GPS_VALID) !== 0);
  // The two trips have local coordinates around different origins
  const origin = {
    lat: mainTrack.lat[Math.max(0, originRow)] ?? 0,
    lon: mainTrack.lon[Math.max(0, originRow)] ?? 0,
  };
  const main = buildPath(mainTrack, origin);
  const ghost = buildPath(ghostTrack, origin);

  const stretches: SharedStretch[] = [];
  if (originRow >= 0 && ghostHasFix) {
    let matches: RouteMatch[] = [];
    const close = () => {
      const stretch = toStretch(main, ghost, mainTrack, ghostTrack, matches);
      if (stretch) stretches.push(stretch);
      matches = [];
    };
    for (const run of findRuns(main, ghost)) {
      const smoothed = smoothRun(run);
      const before = matches[matches.length - 1];
      const after = smoothed[0];
      if (before && after && !isBridged(main, ghost, before, after)) close();
      matches.push(...smoothed);
    }
    close();
  }

  return {
    main: progressOf(main),
    ghost: progressOf(ghost),
    stretches,
  };
}

// ---------------------------------------------------------------------------
// Comparison
// ---------------------------------------------------------------------------

/** Main minus ghost at one place of the road. Positive times mean that the ghost is ahead. */
export interface GhostDifference {
  /** Index of the stretch, or -1 where the trips share no road: then nothing else is valid. */
  stretch: number;
  /** The time of the ghost trip after the same time on the stretch, for the car on the map. */
  ghostSec: number;
  timeSec: number;
  /** The same without the time each trip stood still. */
  movingTimeSec: number;
  speedMs: number;
}

/** The difference along the shared road, for a chart. */
export interface GhostProfile {
  /** Shared distance so far, over all stretches. */
  distM: Float64Array;
  mainSec: Float64Array;
  timeSec: Float64Array;
  movingTimeSec: Float64Array;
  /** Index of the first point of each stretch. */
  starts: number[];
}

export interface GhostComparison {
  /** Works for any time in any order. `out` avoids an allocation per frame. */
  at(mainSec: number, out?: GhostDifference): GhostDifference;
  profile: GhostProfile;
  sharedDistM: number;
  /** The differences at the end of each stretch, added up. */
  totalTimeSec: number;
  totalMovingTimeSec: number;
  /** Time on the shared road without a measured speed, where a stop would count as driving. */
  unverifiedSec: { main: number; ghost: number };
}

export function createGhostComparison(
  mainTrack: RouteTrack,
  ghostTrack: RouteTrack,
  alignment: GhostAlignment,
): GhostComparison {
  const { main, ghost, stretches } = alignment;
  const movingAt = (track: RouteTrack, progress: RouteProgress, sec: number): number =>
    interpolate(track.t, progress.movingSec, sec);
  const startMoving = stretches.map((s) => ({
    main: movingAt(mainTrack, main, s.mainStartSec),
    ghost: movingAt(ghostTrack, ghost, s.ghostStartSec),
  }));

  /** When the ghost was where the main car is. */
  function ghostSecAt(stretch: SharedStretch, sec: number): number {
    for (const stop of stretch.stops) {
      // Waiting at the same place: the ghost waits as well, for as long as it did
      if (sec >= stop.mainFromSec && sec <= stop.mainToSec) {
        return Math.min(stop.ghostToSec, stop.ghostFromSec + (sec - stop.mainFromSec));
      }
    }
    const place = interpolate(
      stretch.mainDistM,
      stretch.ghostDistM,
      interpolate(mainTrack.t, main.distM, sec),
    );
    return arrivalSec(ghostTrack.t, ghost.distM, place);
  }

  function at(mainSec: number, out?: GhostDifference): GhostDifference {
    const result = out ?? { stretch: -1, ghostSec: 0, timeSec: 0, movingTimeSec: 0, speedMs: 0 };
    result.stretch = stretches.findIndex(
      (s) => mainSec >= s.shownFromSec && mainSec <= s.shownToSec,
    );
    const stretch = stretches[result.stretch];
    const moving = startMoving[result.stretch];
    if (!stretch || !moving) return result;

    result.ghostSec = stretch.ghostStartSec + (mainSec - stretch.mainStartSec);

    // Parked at an end of the trip, the comparison waits or stays as it ended
    const sec = Math.max(stretch.mainStartSec, Math.min(stretch.mainEndSec, mainSec));
    const sameSec = Math.max(stretch.ghostStartSec, ghostSecAt(stretch, sec));
    result.timeSec = sec - stretch.mainStartSec - (sameSec - stretch.ghostStartSec);
    result.movingTimeSec =
      movingAt(mainTrack, main, sec) -
      moving.main -
      (movingAt(ghostTrack, ghost, sameSec) - moving.ghost);
    result.speedMs =
      interpolate(mainTrack.t, mainTrack.speedMs, sec) -
      interpolate(ghostTrack.t, ghostTrack.speedMs, sameSec);
    return result;
  }

  const size = stretches.reduce((sum, s) => sum + s.mainDistM.length, 0);
  const profile: GhostProfile = {
    distM: new Float64Array(size),
    mainSec: new Float64Array(size),
    timeSec: new Float64Array(size),
    movingTimeSec: new Float64Array(size),
    starts: [],
  };
  let sharedDistM = 0;
  let totalTimeSec = 0;
  let totalMovingTimeSec = 0;
  let point = 0;
  const difference = at(-Infinity);
  for (const stretch of stretches) {
    profile.starts.push(point);
    const firstM = stretch.mainDistM[0] ?? 0;
    const lastM = stretch.mainDistM[stretch.mainDistM.length - 1] ?? 0;
    for (const distM of stretch.mainDistM) {
      const mainSec =
        distM === firstM ? stretch.mainStartSec : arrivalSec(mainTrack.t, main.distM, distM);
      at(mainSec, difference);
      profile.distM[point] = sharedDistM + distM - firstM;
      profile.mainSec[point] = mainSec;
      profile.timeSec[point] = difference.timeSec;
      profile.movingTimeSec[point] = difference.movingTimeSec;
      point++;
    }
    sharedDistM += lastM - firstM;
    totalTimeSec += difference.timeSec;
    totalMovingTimeSec += difference.movingTimeSec;
  }

  const unverified = ({ distM, unverifiedSec }: RouteProgress, places: Float64Array): number =>
    interpolate(distM, unverifiedSec, places[places.length - 1] ?? 0) -
    interpolate(distM, unverifiedSec, places[0] ?? 0);
  const unverifiedSec = {
    main: stretches.reduce((sum, s) => sum + unverified(main, s.mainDistM), 0),
    ghost: stretches.reduce((sum, s) => sum + unverified(ghost, s.ghostDistM), 0),
  };

  return { at, profile, sharedDistM, totalTimeSec, totalMovingTimeSec, unverifiedSec };
}
