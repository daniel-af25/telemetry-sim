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
    expect(path.x[k - 1]).toBe(GAP - 1);
    expect(path.x[k]).toBe(GAP);
    expect(path.ggGap.filter((g) => g === 1)).toHaveLength(1);
    expect(path.x[0]).toBe(0);
    expect(path.x.at(-1)).toBe(SAMPLES - 1);
  });

  it('keeps the peak of a group that starts with NaN, and skips an all-NaN group', () => {
    // 90,000 samples form groups of 271 (series) and 151 (G-G)
    const track = trip(SAMPLES);
    track.speedMs.fill(Number.NaN, 271 * 10, 271 * 10 + 1);
    track.speedMs[271 * 10 + 5] = 50;
    track.ax.fill(Number.NaN, 151 * 10, 151 * 10 + 1);
    track.ax[151 * 10 + 5] = 7;
    for (const channel of [track.omegaZ, track.ay, track.speedMs]) channel.fill(Number.NaN, 271 * 20, 271 * 21);
    for (const channel of [track.ax, track.ay]) channel.fill(Number.NaN, 151 * 40, 151 * 41);

    const series = buildDownsampledSeries(track);
    const path = buildDownsampledPath(track);

    expect(Math.max(...series.speedKmh.filter(Number.isFinite))).toBeCloseTo(180, 3);
    expect(Math.max(...path.axG.filter(Number.isFinite))).toBeCloseTo(7 / G, 5);
    // No points come from the all-NaN group
    expect(series.t.some((t) => t >= 271 * 20 * 0.2 && t < 271 * 21 * 0.2)).toBe(false);
    expect(series.t.some((t) => t >= 271 * 21 * 0.2)).toBe(true);
    expect(path.axG.filter((v) => !Number.isFinite(v)).length).toBeLessThanOrEqual(1);
  });

  it('stays close to a curved track', () => {
    // 2 m between samples, weaving with a tightest radius of about 53 m
    const track = trip(20_000, (i) => ({ x: i * 2, y: 30 * Math.sin((i * 2) / 40) }));
    const path = buildDownsampledPath(track);

    let worst = 0;
    let k = 1;
    for (let i = 0; i < track.length; i++) {
      const px = track.x[i]!;
      const py = track.y[i]!;
      while (k < path.x.length - 1 && path.x[k]! < px) k++;
      const ax = path.x[k - 1]!;
      const ay = path.y[k - 1]!;
      const dx = path.x[k]! - ax;
      const dy = path.y[k]! - ay;
      const f = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
      worst = Math.max(worst, Math.hypot(px - ax - f * dx, py - ay - f * dy));
    }
    expect(worst).toBeLessThan(1);
  });

  it('keeps both point sets bounded when gaps are frequent', () => {
    const path = buildDownsampledPath(trip(SAMPLES, (i) => ({ isGap: i % 3 === 0 })));

    expect(path.x.length).toBeLessThanOrEqual(2400);
    expect(path.axG.length).toBeLessThanOrEqual(2400);
  });

  it('keeps every sample of a short trip and accepts an empty one', () => {
    expect(Array.from(buildDownsampledPath(trip(50)).x)).toEqual(Array.from({ length: 50 }, (_, i) => i));
    expect(buildDownsampledSeries(trip(50)).t).toHaveLength(50);
    expect(buildDownsampledSeries(trip(0)).t).toHaveLength(0);
    expect(buildDownsampledSeries(trip(0)).durationSec).toBe(0);
  });
});
