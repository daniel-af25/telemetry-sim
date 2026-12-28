/**
 * Issue #20 — Phase 1.5b: Timing Engine (src/core/timestamps.ts)
 * Target in telemetry-sim: test/timestamps.test.ts
 *
 * Contract locked by this test:
 *   - parseTimestampMs(ts: string | number | null | undefined): number
 *       Supports: (a) epoch ms (>= 1e12 or 10-16 digit string), (b) ISO-8601
 *       ("YYYY-MM-DD HH:MM:SS.sss" or with "T"), (c) relative seconds (0.0, 0.2, ...).
 *       Returns NaN for invalid/empty inputs.
 *   - computeSampleTiming(timestampsMs: readonly number[], defaultDtSec?: number): SampleTiming[]
 *       Returns { elapsedSec, dtSec, isGap } for each sample.
 *       Gaps with rawDt > 1.0 s mark isGap = true and use defaultDtSec (0.20 s) in dtSec.
 */
import { describe, expect, it } from 'vitest';
import {
  computeSampleTiming,
  MAX_BRIDGED_STOP_SEC,
  MAX_REPEATED_TIME_ROWS,
  parseTimestampMs,
  repairTimeline,
} from '../src/core/timestamps.ts';

describe('timestamps — parseTimestampMs', () => {
  it('faz parse de epoch em milissegundos (número e string)', () => {
    expect(parseTimestampMs(1794936091800)).toBe(1794936091800);
    expect(parseTimestampMs('1794936091800')).toBe(1794936091800);
    // Epoch in seconds (10 digits) must be converted to ms
    expect(parseTimestampMs('1794936091')).toBe(1794936091000);
  });

  it('faz parse de ISO-8601 com espaço e milissegundos (formato generate_trip_debrief.js)', () => {
    const t0 = parseTimestampMs('2026-11-17 17:21:31.800');
    const t1 = parseTimestampMs('2026-11-17 17:21:32.000');
    const t2 = parseTimestampMs('2026-11-17T17:21:32.200');

    expect(Number.isFinite(t0)).toBe(true);
    expect(t1 - t0).toBe(200);
    expect(t2 - t1).toBe(200);
  });

  it('suporta timestamps numéricos relativos em segundos para fixtures sintéticas (0.0, 0.2, 0.4)', () => {
    const t0 = parseTimestampMs(0.0);
    const t1 = parseTimestampMs(0.2);
    const t2 = parseTimestampMs('0.4');

    expect(t0).toBe(0);
    expect(t1 - t0).toBeCloseTo(200, 6);
    expect(t2 - t1).toBeCloseTo(200, 6);
  });

  it('retorna NaN para strings vazias, inválidas ou formato legado descontinuado', () => {
    expect(Number.isNaN(parseTimestampMs(''))).toBe(true);
    expect(Number.isNaN(parseTimestampMs('invalid'))).toBe(true);
    expect(Number.isNaN(parseTimestampMs('18:32:03 07/11/26'))).toBe(true);
    expect(Number.isNaN(parseTimestampMs(null))).toBe(true);
    expect(Number.isNaN(parseTimestampMs(undefined))).toBe(true);
  });
});

describe('timestamps — computeSampleTiming (dt & isGap)', () => {
  it('calcula elapsedSec e dtSec=0.20 s a 5 Hz sem marcar gaps', () => {
    const base = 1794936091800;
    const timing = computeSampleTiming([base, base + 200, base + 400, base + 600]);

    expect(timing).toHaveLength(4);
    expect(timing[0]).toEqual({ elapsedSec: 0, dtSec: 0.2, isGap: false });
    expect(timing[1]?.elapsedSec).toBeCloseTo(0.2, 6);
    expect(timing[1]?.dtSec).toBeCloseTo(0.2, 6);
    expect(timing[1]?.isGap).toBe(false);
    expect(timing[3]?.elapsedSec).toBeCloseTo(0.6, 6);
  });

  it('sinaliza isGap=true quando rawDt > 1.0 s sem corromper dtSec nem elapsedSec', () => {
    const base = 1794936091800;
    const timing = computeSampleTiming([
      base,
      base + 200,
      base + 2700, // 2.5 s gap (> 1.0 s)
      base + 2900,
    ]);

    expect(timing[1]?.isGap).toBe(false);
    expect(timing[2]?.isGap).toBe(true);
    expect(timing[2]?.dtSec).toBeCloseTo(0.2, 6);
    expect(timing[2]?.elapsedSec).toBeCloseTo(2.7, 6);
    expect(timing[3]?.isGap).toBe(false);
    expect(timing[3]?.dtSec).toBeCloseTo(0.2, 6);
  });

  it('usa fallback 0.20 s quando timestamps são NaN', () => {
    const timing = computeSampleTiming([Number.NaN, Number.NaN, Number.NaN]);

    expect(timing[0]?.elapsedSec).toBe(0);
    expect(timing[1]?.dtSec).toBeCloseTo(0.2, 6);
    expect(timing[2]?.elapsedSec).toBeCloseTo(0.4, 6);
    expect(timing[2]?.isGap).toBe(false);
  });
});

describe('timestamps — repairTimeline', () => {
  const steps = (timesMs: readonly number[]): number[] =>
    timesMs.slice(1).map((t, i) => Math.round(t - timesMs[i]!));

  it('restores even 200 ms steps for the patterns found in the recorded trips', () => {
    for (const stamps of [
      [0, 200, 600, 600, 800],
      [0, 200, 400, 800, 800, 1000],
      [0, 200, 400, 800, 600, 1000, 1200],
    ]) {
      const { timesMs } = repairTimeline(stamps);
      expect(steps(timesMs)).toEqual(stamps.slice(1).map(() => 200));
    }
  });

  it('does not let one wild time displace the rows around it', () => {
    const { timesMs, repairedCount } = repairTimeline([0, 200, 9_000_000, 600, 800, 1000]);
    expect(timesMs).toEqual([0, 200, 400, 600, 800, 1000]);
    expect(repairedCount).toBe(1);
  });

  it('flags only a long run of one time as a GPS failure', () => {
    const run = (rows: number): number[] => [0, ...new Array<number>(rows).fill(200), 60_000];
    expect(repairTimeline(run(MAX_REPEATED_TIME_ROWS)).frozen).not.toContain(true);

    const frozen = repairTimeline(run(MAX_REPEATED_TIME_ROWS + 1));
    expect(frozen.frozen.filter(Boolean)).toHaveLength(MAX_REPEATED_TIME_ROWS + 1);
    expect(steps(frozen.timesMs).every((step) => step > 0)).toBe(true);
  });
});

describe('timestamps — recording gaps', () => {
  const elapsed = (stamps: readonly number[]): number[] =>
    computeSampleTiming(stamps).map((t) => Math.round(t.elapsedSec * 10) / 10);
  const gaps = (stamps: readonly number[]): boolean[] =>
    computeSampleTiming(stamps).map((t) => t.isGap);

  it('keeps rows that repeat the first time after a gap on the far side of it', () => {
    const stamps = [0, 200, 60_000, 60_000, 60_200, 60_400, 60_600];
    expect(elapsed(stamps)).toEqual([0, 0.2, 60, 60.1, 60.2, 60.4, 60.6]);
    expect(gaps(stamps)).toEqual([false, false, true, false, false, false, false]);
  });

  it('places an out-of-order row on the side of the gap its own time indicates', () => {
    const stamps = [0, 200, 60_200, 60_000, 60_400];
    expect(elapsed(stamps)).toEqual([0, 0.2, 59.8, 60, 60.4]);
    expect(gaps(stamps)).toEqual([false, false, true, false, false]);
  });

  it('flags a long run without a readable time, except a short cold start', () => {
    const blank = (rows: number): number[] => new Array<number>(rows).fill(Number.NaN);
    const good = (from: number, rows: number): number[] =>
      Array.from({ length: rows }, (_, i) => from + i * 200);
    const run = MAX_REPEATED_TIME_ROWS + 1;

    expect(repairTimeline(blank(100)).frozen).toContain(true);
    expect(repairTimeline([...good(0, 100), ...blank(run), ...good(60_000, 100)]).frozen)
      .toContain(true);
    expect(repairTimeline([...blank(run), ...good(60_000, 100)]).frozen).not.toContain(true);
    expect(repairTimeline([...blank(100), ...good(60_000, run)]).frozen).toContain(true);
  });
});

describe('timestamps — a stop of the GPS clock', () => {
  const NOMINAL_MS = 200;
  const good = (from: number, rows: number): number[] =>
    Array.from({ length: rows }, (_, i) => from + i * NOMINAL_MS);
  /** 20 s of good times, a stop with `rows` samples while the clock moves `clockMs`, 20 s more. */
  const stop = (rows: number, clockMs: number, value?: number): number[] => {
    const before = good(0, 100);
    const last = before[99]!;
    // The last good row is the first one with the repeated time
    const inside = new Array<number>(rows - 1).fill(value ?? last);
    return [...before, ...inside, ...good(last + clockMs, 100)];
  };
  const isUnbridged = (stamps: readonly number[]): boolean => repairTimeline(stamps).hasUnbridgedStop;
  const LIMIT_MS = MAX_BRIDGED_STOP_SEC * 1000;

  it('is bridged up to 60 s when the samples fill it', () => {
    expect(isUnbridged(good(0, 500))).toBe(false);
    expect(isUnbridged(stop(LIMIT_MS / NOMINAL_MS, LIMIT_MS))).toBe(false);
    expect(isUnbridged(stop(LIMIT_MS / NOMINAL_MS + 1, LIMIT_MS + NOMINAL_MS))).toBe(true);
  });

  it('accepts a few lost samples, but not many', () => {
    expect(isUnbridged(stop(80, 20_000))).toBe(false);
    expect(isUnbridged(stop(79, 20_000))).toBe(true);
  });

  it('is not bridged when it holds more samples than time', () => {
    expect(isUnbridged(stop(105, 20_000))).toBe(false);
    expect(isUnbridged(stop(106, 20_000))).toBe(true);
  });

  it('is not bridged without a time on both sides', () => {
    expect(isUnbridged([...good(0, 100), ...new Array<number>(100).fill(19_800)])).toBe(true);
    expect(isUnbridged([...good(0, 100), ...new Array<number>(100).fill(Number.NaN)])).toBe(true);
  });

  it('treats unreadable times like repeated ones', () => {
    expect(isUnbridged(stop(100, 20_000, Number.NaN))).toBe(false);
    expect(isUnbridged(stop(50, 20_000, Number.NaN))).toBe(true);
  });

  it('spreads the rows over the stop without a recording gap', () => {
    const { timesMs, frozen } = repairTimeline(stop(100, 20_000));
    expect(timesMs).toEqual(good(0, timesMs.length));
    expect(frozen.filter(Boolean)).toHaveLength(100);
  });

  it('needs every stop to be bridged', () => {
    const first = stop(100, 20_000);
    const later = (first.at(-1) ?? 0) + NOMINAL_MS;
    expect(isUnbridged([...first, ...stop(100, 20_000).map((ms) => ms + later)])).toBe(false);
    expect(isUnbridged([...first, ...stop(50, 40_000).map((ms) => ms + later)])).toBe(true);
  });
});

describe('timestamps — rows far from their neighbours across a gap', () => {
  const elapsed = (stamps: readonly number[]): number[] =>
    computeSampleTiming(stamps).map((t) => Math.round(t.elapsedSec * 10) / 10);

  it('keeps a row well ahead of the first time after a gap on the far side of it', () => {
    expect(elapsed([0, 200, 62_000, 60_000, 60_200, 60_400]))
      .toEqual([0, 0.2, 59.8, 60, 60.2, 60.4]);
  });

  it('counts readable rows before accepting a cold start', () => {
    const stamps = Array.from({ length: 2000 }, (_, i) =>
      i >= 1000 && i % MAX_REPEATED_TIME_ROWS === 0 ? i * 200 : Number.NaN,
    );
    expect(repairTimeline(stamps).frozen).toContain(true);
  });
});

describe('timestamps — a corrupt time right before a gap', () => {
  it('leaves that row, and the blank rows after it, before the gap', () => {
    const stamps = [0, 200, 9e12, Number.NaN, 60_000, 60_200];
    const elapsed = computeSampleTiming(stamps).map((t) => Math.round(t.elapsedSec * 10) / 10);
    expect(elapsed).toEqual([0, 0.2, 0.4, 0.6, 60, 60.2]);
  });
});
