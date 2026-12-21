/**
 * Downsampling of the long-trip plots in `src/ui/topDownLab.ts` (finding A-28).
 *
 * Run:
 *   npx vitest run test/ui/topDownLab.test.ts
 */
import { describe, expect, it } from 'vitest';
import { packToSoA, type ProcessedFrameInput } from '../../src/core/soa.ts';
import { buildDownsampledPath, buildDownsampledSeries } from '../../src/ui/topDownLab.ts';

const G = 9.80665;
const SAMPLES = 90_000;
// Odd indices that a fixed-stride sampler would skip
const PEAK = 40_001;
const DIP = 40_003;
const GAP = 60_001;

const frame: ProcessedFrameInput = {
  t: 0, lat: 41.17, lon: -8.55, x: 0, y: 0, speedMs: 10, ax: 0, ay: 0, az: G,
  omegaZ: 0, yaw: 0, steerRad: 0, rollRad: 0, pitchRad: 0,
  fzFL: 0, fzFR: 0, fzRL: 0, fzRR: 0, kammIndex: 0, roadGradePct: 0, distM: 0,
  gpsValid: true, isGap: false, isTunnelDr: false, isSlip: false,
};

function trip(count: number, overrides: (i: number) => Partial<ProcessedFrameInput> = () => ({})) {
  return packToSoA(
    Array.from({ length: count }, (_, i) => ({ ...frame, t: i * 0.2, x: i, ...overrides(i) })),
  );
}

const longTrip = trip(SAMPLES, (i) => {
  if (i === PEAK) return { ax: 7, ay: 8, omegaZ: 1, speedMs: 50 };
  if (i === DIP) return { ax: -7, ay: -8, omegaZ: -1, speedMs: 0 };
  return { isGap: i === GAP };
});

describe('long-trip downsampling', () => {
  it('keeps one-sample peaks and the gap in the time series', () => {
    const series = buildDownsampledSeries(longTrip);

    expect(series.t.length).toBeLessThanOrEqual(2000);
    expect(Math.max(...series.speedKmh)).toBeCloseTo(180, 3);
    expect(Math.min(...series.speedKmh)).toBe(0);
    expect(Math.max(...series.ayG)).toBeCloseTo(8 / G, 5);
    expect(Math.min(...series.ayG)).toBeCloseTo(-8 / G, 5);
    expect(Math.max(...series.yawDegS)).toBeCloseTo(180 / Math.PI, 3);
    expect(Math.min(...series.yawDegS)).toBeCloseTo(-180 / Math.PI, 3);

    // One break, on the first point at or after the gap, with no line across it
    const k = series.gap.indexOf(1);
    expect(series.gap.filter((g) => g === 1)).toHaveLength(1);
    expect(series.t[k - 1]!).toBeLessThan(GAP * 0.2);
    expect(series.t[k]!).toBeGreaterThanOrEqual(GAP * 0.2);
    expect(series.t[0]).toBe(0);
    expect(series.t.at(-1)).toBeCloseTo((SAMPLES - 1) * 0.2, 6);
  });

  it('keeps one-sample peaks and the gap in the map and G-G path', () => {
    const path = buildDownsampledPath(longTrip);

    expect(path.x.length).toBeLessThanOrEqual(2400);
    expect(Math.max(...path.axG)).toBeCloseTo(7 / G, 5);
    expect(Math.min(...path.axG)).toBeCloseTo(-7 / G, 5);
    expect(Math.max(...path.ayG)).toBeCloseTo(8 / G, 5);
    expect(Math.min(...path.ayG)).toBeCloseTo(-8 / G, 5);

    const k = path.gap.indexOf(1);
    expect(path.gap.filter((g) => g === 1)).toHaveLength(1);
    expect(path.x[k - 1]!).toBeLessThan(GAP);
    expect(path.x[k]!).toBeGreaterThanOrEqual(GAP);
  });

  it('keeps every sample of a short trip and accepts an empty one', () => {
    expect(Array.from(buildDownsampledPath(trip(50)).x)).toEqual(Array.from({ length: 50 }, (_, i) => i));
    expect(buildDownsampledSeries(trip(50)).t).toHaveLength(50);
    expect(buildDownsampledSeries(trip(0)).t).toHaveLength(0);
    expect(buildDownsampledSeries(trip(0)).durationSec).toBe(0);
  });
});
