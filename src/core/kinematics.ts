/**
 * ENU kinematics (ellipsoidal WGS84 <-> ENU projection), complementary yaw filter
 * (ISO 8855 counter-clockwise from +East), C0 loop-closed tunnel dead-reckoning and the trip
 * distance, which the summary and the track share.
 *
 * Tests:
 *   npx vitest run test/kinematics.test.ts
 */
import type { CalibratedSampleIso } from './types.ts';

const WGS84_A = 6378137.0;
const WGS84_E2 = 0.00669437999;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

const ALPHA_GPS = 0.15;
const MIN_GPS_YAW_SPEED_MS = 2.0;
const MIN_GPS_YAW_DISP_M = 0.2;
/** A fix that could only be reached faster than this is an impossible jump. */
const MAX_PLAUSIBLE_GPS_MS = 260 / 3.6;
/** After this long without a fix, the next one starts a new stretch. */
const MAX_FIX_PAUSE_SEC = 1.0;
/** A contradicted stretch with up to this many fixes on the move (30 s at 5 Hz) is dropped whole. */
const MAX_DISPLACED_FIXES = 150;
/** Below this speed, position changes are GPS jitter and add no distance. */
const MIN_DISTANCE_SPEED_KMH = 2.0;

export interface Wgs84Coord {
  lat: number;
  lon: number;
}

export interface EnuCoord {
  x: number;
  y: number;
}

export type KinematicSample = CalibratedSampleIso & {
  /** The speed is an estimate without a measured speed on both sides: it proves no movement. */
  speedOneSided?: boolean;
};

export interface KinematicPoint {
  sampleIndex: number;
  elapsedSec: number;
  dtSec: number;
  isGap: boolean;
  x: number;
  y: number;
  lat: number;
  lon: number;
  yawRad: number;
  speedMs: number;
  distM: number;
  isTunnelDr: boolean;
  gpsValid: boolean;
}

export interface KinematicsResult {
  origin: Wgs84Coord;
  points: KinematicPoint[];
}

function wgs84CurvatureRadii(originLatDeg: number): { rm: number; rn: number; cosPhi: number } {
  const phi0 = originLatDeg * DEG_TO_RAD;
  const sinPhi = Math.sin(phi0);
  const cosPhi = Math.cos(phi0);
  const denom = 1 - WGS84_E2 * sinPhi * sinPhi;
  const rn = WGS84_A / Math.sqrt(denom);
  const rm = (WGS84_A * (1 - WGS84_E2)) / Math.pow(denom, 1.5);
  return { rm, rn, cosPhi };
}

/**
 * Projects WGS84 `(lat, lon)` degrees into local tangent ENU meters
 * (`+x = East`, `+y = North`) around `origin` using WGS84 radii `R_M` and `R_N`.
 */
export function wgs84ToEnu(lat: number, lon: number, origin: Wgs84Coord): EnuCoord {
  const { rm, rn, cosPhi } = wgs84CurvatureRadii(origin.lat);
  const dLatRad = (lat - origin.lat) * DEG_TO_RAD;
  const dLonRad = (lon - origin.lon) * DEG_TO_RAD;
  return {
    x: dLonRad * rn * cosPhi,
    y: dLatRad * rm,
  };
}

/**
 * Inverse projection from local tangent ENU meters (`+x = East`, `+y = North`)
 * back to WGS84 `(lat, lon)` degrees around `origin`.
 */
export function enuToWgs84(x: number, y: number, origin: Wgs84Coord): Wgs84Coord {
  const { rm, rn, cosPhi } = wgs84CurvatureRadii(origin.lat);
  const dLatRad = y / rm;
  const dLonRad = Math.abs(cosPhi) > 1e-12 ? x / (rn * cosPhi) : 0;
  return {
    lat: origin.lat + dLatRad * RAD_TO_DEG,
    lon: origin.lon + dLonRad * RAD_TO_DEG,
  };
}

function normalizeAngle(rad: number): number {
  return Math.atan2(Math.sin(rad), Math.cos(rad));
}

function shortestAngleDelta(fromRad: number, toRad: number): number {
  return Math.atan2(Math.sin(toRad - fromRad), Math.cos(toRad - fromRad));
}

interface GpsFix {
  index: number;
  lat: number;
  lon: number;
  elapsedSec: number;
  /** When this position was first reported: earlier than `elapsedSec` for a stale repeat on the move. */
  sinceSec: number;
}

interface FixStretch {
  start: number;
  end: number;
  /** Fixes reported while driving. */
  moving: number;
}

function isReachable(from: GpsFix | undefined, to: GpsFix | undefined): boolean {
  if (!from || !to) return true;
  const dt = to.elapsedSec - from.sinceSec;
  if (dt <= 0) return true;
  const step = wgs84ToEnu(to.lat, to.lon, from);
  return Math.hypot(step.x, step.y) <= MAX_PLAUSIBLE_GPS_MS * dt;
}

/**
 * Takes the position away from fixes that are impossible jumps (over 260 km/h).
 *
 * The fixes are split into stretches at impossible steps and at pauses without a fix. Long stretches
 * are trusted first, those with the most driving ahead, then the short ones, longest first. So
 * neither a wrong first fix nor a wrong position held while parked condemns the rest of the trip.
 * A fix is kept if it can be reached from the trusted fix before it and can reach the one after it.
 * A stretch with little driving in it and any fix that fails this is displaced, and dropped whole.
 */
export function dropImpossibleFixes<T extends CalibratedSampleIso>(samples: readonly T[]): T[] {
  const fixes: GpsFix[] = [];
  const stretches: FixStretch[] = [];

  samples.forEach((s, index) => {
    if (!s.gpsValid || s.lat === null || s.lon === null) return;

    const last = fixes[fixes.length - 1];
    const moving = s.speedMs * 3.6 >= MIN_DISTANCE_SPEED_KMH;
    const stale =
      moving &&
      last?.lat === s.lat &&
      last.lon === s.lon &&
      s.elapsedSec - last.sinceSec <= MAX_FIX_PAUSE_SEC;
    const sinceSec = stale ? last.sinceSec : s.elapsedSec;
    const fix = { index, lat: s.lat, lon: s.lon, elapsedSec: s.elapsedSec, sinceSec };

    let stretch = stretches[stretches.length - 1];
    const resumed = !last || fix.elapsedSec - last.elapsedSec > MAX_FIX_PAUSE_SEC;
    if (!stretch || resumed || !isReachable(last, fix)) {
      stretch = { start: fixes.length, end: fixes.length, moving: 0 };
      stretches.push(stretch);
    }
    stretch.end++;
    if (moving) stretch.moving++;
    fixes.push(fix);
  });

  const size = (s: FixStretch): number => s.end - s.start;
  const priority = (s: FixStretch): number => (size(s) > MAX_DISPLACED_FIXES ? s.moving + 1 : 0);
  stretches.sort((a, b) => priority(b) - priority(a) || size(b) - size(a));

  const trusted = new Array<boolean>(fixes.length).fill(false);
  for (const stretch of stretches) {
    const { start, end, moving } = stretch;
    let before = start - 1;
    while (before >= 0 && !trusted[before]) before--;
    let after = end;
    while (after < fixes.length && !trusted[after]) after++;

    const reachable: number[] = [];
    for (let k = start; k < end; k++) {
      if (isReachable(fixes[before], fixes[k]) && isReachable(fixes[k], fixes[after])) {
        reachable.push(k);
        before = k;
      }
    }
    const contradicted = reachable.length < size(stretch);
    if (contradicted && (size(stretch) <= MAX_DISPLACED_FIXES || moving <= MAX_DISPLACED_FIXES)) continue;
    for (const k of reachable) trusted[k] = true;
  }

  const cleaned = [...samples];
  fixes.forEach((fix, k) => {
    const s = samples[fix.index];
    if (!trusted[k] && s) cleaned[fix.index] = { ...s, lat: null, lon: null, gpsValid: false };
  });
  return cleaned;
}

/**
 * Reconstructs continuous local ENU trajectory, complementary-filtered ISO 8855 yaw
 * (CCW from +East), cumulative distance, and C0 loop-closed tunnel dead-reckoning.
 *
 * A dead-reckoned path with no known starting position (before the first fix, or after a recording
 * gap without one) is moved as a whole to end at the next fix, and turned to the first GPS heading.
 * Impossible GPS jumps are treated as rows without a fix.
 */
export function reconstructKinematics(
  input: readonly KinematicSample[],
): KinematicsResult {
  const samples = dropImpossibleFixes(input);
  const firstValid = samples.find(
    (s) => s.gpsValid && s.lat !== null && s.lon !== null,
  );
  const origin: Wgs84Coord =
    firstValid && firstValid.lat !== null && firstValid.lon !== null
      ? { lat: firstValid.lat, lon: firstValid.lon }
      : { lat: 0, lon: 0 };

  const points: KinematicPoint[] = [];
  let prevX = 0;
  let prevY = 0;
  let prevYaw = 0;
  let yawInitialized = false;
  /** True once a fix was seen, until the next recording gap. */
  let positionKnown = false;
  /** Dead-reckoned rows waiting for a fix. `anchored`: they start from a known position. */
  let tunnel: { start: number; anchored: boolean } | null = null;
  /** A path moved onto its first fix whose heading is still arbitrary. */
  let unaligned: { start: number; end: number; pivot: EnuCoord } | null = null;

  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (!s) continue;

    const dt = s.dtSec > 0 ? s.dtSec : 0.2;
    // Temporal gap (> 1.0 s): skip derivatives/integration and re-anchor on next valid fix
    const isGap = s.isGap && i > 0;
    if (isGap) {
      yawInitialized = false;
      positionKnown = false;
      unaligned = null;
      if (tunnel?.anchored) tunnel = null;
    }

    const yawPred = isGap || i === 0 ? prevYaw : normalizeAngle(prevYaw + s.omegaZ * dt);
    const travelM = isGap || i === 0 || s.speedOneSided ? 0 : s.speedMs * dt;
    const base = {
      sampleIndex: s.sampleIndex ?? i,
      elapsedSec: s.elapsedSec,
      dtSec: dt,
      isGap,
      speedMs: s.speedMs,
      distM: 0,
    };

    if (!s.gpsValid || s.lat === null || s.lon === null) {
      // Dead-reckoning inside tunnel (alpha_gps = 0)
      tunnel ??= { start: i, anchored: positionKnown };
      prevX += travelM * Math.cos(yawPred);
      prevY += travelM * Math.sin(yawPred);
      prevYaw = yawPred;
      // lat/lon are filled in once the path has its final shape
      points.push({
        ...base,
        x: prevX,
        y: prevY,
        lat: 0,
        lon: 0,
        yawRad: yawPred,
        isTunnelDr: true,
        gpsValid: false,
      });
      continue;
    }

    // Valid GPS fix
    const enu = wgs84ToEnu(s.lat, s.lon, origin);
    // A heading comes from the step to this fix, unless that step starts across a gap or unknown place
    let hasStep = i > 0 && !isGap;

    if (tunnel) {
      const errX = enu.x - (prevX + travelM * Math.cos(yawPred));
      const errY = enu.y - (prevY + travelM * Math.sin(yawPred));
      const length = i - tunnel.start;

      // Loop-closure distributes the residual linearly; a path without a start moves as a whole
      for (let k = tunnel.start; k < i; k++) {
        const pt = points[k];
        if (!pt) continue;
        const share = tunnel.anchored ? (k - tunnel.start + 1) / (length + 1) : 1;
        pt.x += errX * share;
        pt.y += errY * share;
      }
      if (!tunnel.anchored) {
        hasStep = false;
        if (!isGap) unaligned = { start: tunnel.start, end: i, pivot: enu };
      }
      prevX = points[i - 1]?.x ?? enu.x;
      prevY = points[i - 1]?.y ?? enu.y;
      tunnel = null;
    }

    const dx = hasStep ? enu.x - prevX : 0;
    const dy = hasStep ? enu.y - prevY : 0;

    let yaw = yawPred;
    if (s.speedMs > MIN_GPS_YAW_SPEED_MS && Math.hypot(dx, dy) > MIN_GPS_YAW_DISP_M) {
      const gpsYaw = Math.atan2(dy, dx);
      if (!yawInitialized) {
        yaw = gpsYaw;
        yawInitialized = true;
        if (unaligned) alignPath(points, unaligned, gpsYaw);
        // Backfill initial pre-motion samples with the first valid heading
        for (let k = i - 1; k >= (unaligned?.end ?? 0); k--) {
          const prevPt = points[k];
          if (!prevPt || prevPt.isGap) break;
          prevPt.yawRad = gpsYaw;
        }
        unaligned = null;
      } else {
        yaw = normalizeAngle(yawPred + ALPHA_GPS * shortestAngleDelta(yawPred, gpsYaw));
      }
    }

    points.push({
      ...base,
      x: enu.x,
      y: enu.y,
      lat: s.lat,
      lon: s.lon,
      yawRad: yaw,
      isTunnelDr: false,
      gpsValid: true,
    });

    prevX = enu.x;
    prevY = enu.y;
    prevYaw = yaw;
    positionKnown = true;
  }

  // One rule for distance: nothing across a recording gap, at a standstill, or for an unknown speed
  let distM = 0;
  points.forEach((pt, i) => {
    const s = samples[i];
    const prev = points[i - 1];
    if (prev && s && !pt.isGap && !s.speedOneSided && s.speedMs * 3.6 >= MIN_DISTANCE_SPEED_KMH) {
      distM += Math.hypot(pt.x - prev.x, pt.y - prev.y);
    }
    pt.distM = distM;
    if (!pt.gpsValid) {
      const wgs = enuToWgs84(pt.x, pt.y, origin);
      pt.lat = wgs.lat;
      pt.lon = wgs.lon;
    }
  });

  return { origin, points };
}

/** Turns a path around the fix it ends at, so that its last heading becomes `yawRad`. */
function alignPath(
  points: KinematicPoint[],
  path: { start: number; end: number; pivot: EnuCoord },
  yawRad: number,
): void {
  const delta = shortestAngleDelta(points[path.end - 1]?.yawRad ?? yawRad, yawRad);
  const cos = Math.cos(delta);
  const sin = Math.sin(delta);
  for (let k = path.start; k < path.end; k++) {
    const pt = points[k];
    if (!pt) continue;
    const dx = pt.x - path.pivot.x;
    const dy = pt.y - path.pivot.y;
    pt.x = path.pivot.x + dx * cos - dy * sin;
    pt.y = path.pivot.y + dx * sin + dy * cos;
    pt.yawRad = normalizeAngle(pt.yawRad + delta);
  }
}
