/**
 * Keeps the road slope of the trip on screen checked against the terrain while trips, calibrations
 * and the network change. Heights that arrive for a trip that is no longer shown are ignored.
 *
 * Tests:
 *   npx vitest run test/ui/slopeChecker.test.ts
 */
import {
  checkSlope,
  sampleRoute,
  type RoutePoints,
  type SlopeCheck,
} from '../core/slopeValidation.ts';
import type { TelemetryTrackSoA } from '../core/soa.ts';

export interface SlopeCheckerOptions {
  loadHeights(route: RoutePoints, signal: AbortSignal): Promise<Float64Array>;
  /** Whether terrain may be requested now. */
  mayLoad(): boolean;
  /** Called with every result after the one that `start` returned. */
  onChange(check: SlopeCheck): void;
}

export interface SlopeChecker {
  /** What to show for this trip for now. Grading the same trip again keeps its result. */
  start(track: TelemetryTrackSoA): SlopeCheck;
  /** Call when `mayLoad` may answer differently: loads what is missing, or stops loading. */
  refresh(): void;
}

export function createSlopeChecker(options: SlopeCheckerOptions): SlopeChecker {
  let current: { track: TelemetryTrackSoA; route: RoutePoints; check: SlopeCheck } | null = null;
  let loading: AbortController | null = null;

  function stop(): void {
    loading?.abort();
    loading = null;
  }

  function load(trip: NonNullable<typeof current>): void {
    const run = new AbortController();
    loading = run;
    trip.check = { ...trip.check, status: 'checking' };

    const finish = (heights: Float64Array | null): void => {
      if (loading !== run) return;
      loading = null;
      trip.check = checkSlope(trip.track, trip.route, heights);
      options.onChange(trip.check);
    };
    options.loadHeights(trip.route, run.signal).then(finish, () => finish(null));
  }

  function needsTerrain({ route, check }: NonNullable<typeof current>): boolean {
    return check.status !== 'missing' && !check.comparison && route.lat.some(Number.isFinite);
  }

  return {
    start(track) {
      if (current && hasSameSlope(current.track, track)) return current.check;
      stop();
      const route = sampleRoute(track);
      current = { track, route, check: checkSlope(track, route, null) };
      if (needsTerrain(current) && options.mayLoad()) load(current);
      return current.check;
    },

    refresh() {
      if (!current) return;
      if (loading && !options.mayLoad()) {
        stop();
        current.check = checkSlope(current.track, current.route, null);
        options.onChange(current.check);
      } else if (!loading && needsTerrain(current) && options.mayLoad()) {
        load(current);
        options.onChange(current.check);
      }
    },
  };
}

/** The same place, time and slope: only limits, car or payload changed. */
function hasSameSlope(a: TelemetryTrackSoA, b: TelemetryTrackSoA): boolean {
  return (
    a.length === b.length &&
    a.roadGradePct.every((v, i) => v === b.roadGradePct[i]) &&
    a.t.every((v, i) => v === b.t[i]) &&
    a.lat.every((v, i) => v === b.lat[i]) &&
    a.lon.every((v, i) => v === b.lon[i])
  );
}
