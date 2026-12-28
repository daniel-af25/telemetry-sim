/**
 * Temporal engine: converts heterogeneous timestamps (epoch ms, epoch s, ISO-8601,
 * relative seconds) to milliseconds, repairs them into one strictly increasing timeline,
 * and computes `elapsedSec`, `dtSec`, and `isGap` (> 1.0 s).
 *
 * Tests:
 *   npx vitest run test/timestamps.test.ts
 */
export const DEFAULT_DT_SEC = 0.2;
export const DEFAULT_GAP_THRESHOLD_SEC = 1.0;
/** More rows than this with one time (5 s at 5 Hz) means the GPS stopped sending. */
export const MAX_REPEATED_TIME_ROWS = 25;
/** A stop of the GPS clock may last this long if the recorded samples fill it. */
export const MAX_BRIDGED_STOP_SEC = 60;
/** Share of the stop that must be recorded, so that the time of its rows is known. */
const MIN_BRIDGED_STOP_SHARE = 0.8;

const EPOCH_MS_THRESHOLD = 1e12;
const ISO_8601_PATTERN = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?$/;

export type TimestampUnit = 'auto' | 'ms';

export interface RepairedTimeline {
  /** Strictly increasing, one entry per input row. */
  timesMs: number[];
  /** Rows whose time was missing, repeated or out of order. */
  repairedCount: number;
  /** Rows in a run of one identical (or unreadable) time longer than `MAX_REPEATED_TIME_ROWS`. */
  frozen: boolean[];
  /** One of those runs cannot be placed in time: too long, without an end, or with few samples. */
  hasUnbridgedStop: boolean;
}

export interface SampleTiming {
  elapsedSec: number;
  dtSec: number;
  isGap: boolean;
}

/**
 * Parses a raw timestamp into milliseconds, supporting:
 * - (a) Unix epoch milliseconds (`>= 1e12`) or epoch seconds (`10` digits → `* 1000`)
 * - (b) ISO-8601 strings (`YYYY-MM-DD HH:MM:SS.sss` or with `T`)
 * - (c) Relative numeric seconds (`0.0`, `0.2`, `0.4` → `* 1000`)
 *
 * With `unit = 'ms'` numbers are always milliseconds, also when relative (`0`, `200`, `400`).
 *
 * Returns `NaN` for empty, nullish, invalid, or legacy non-ISO formats.
 */
export function parseTimestampMs(
  ts: string | number | null | undefined,
  unit: TimestampUnit = 'auto',
): number {
  if (ts === null || ts === undefined) {
    return Number.NaN;
  }

  if (typeof ts === 'number') {
    if (!Number.isFinite(ts)) return Number.NaN;
    return unit === 'ms' || Math.abs(ts) >= EPOCH_MS_THRESHOLD ? ts : ts * 1000;
  }

  const trimmed = ts.trim();
  if (trimmed === '') {
    return Number.NaN;
  }

  const asNum = Number(trimmed);
  if (Number.isFinite(asNum)) {
    return unit === 'ms' || Math.abs(asNum) >= EPOCH_MS_THRESHOLD ? asNum : asNum * 1000;
  }

  if (ISO_8601_PATTERN.test(trimmed)) {
    const normalized = trimmed.includes('T') ? trimmed : trimmed.replace(' ', 'T');
    const ms = Date.parse(normalized);
    return Number.isFinite(ms) ? ms : Number.NaN;
  }

  return Number.NaN;
}

/**
 * Turns the recorded times into a strictly increasing timeline without dropping rows.
 * The firmware reports every 200 ms but sends the time of the latest GPS fix, so a repeated
 * time is a new sample: rows without a usable time are placed between their neighbours.
 */
export function repairTimeline(
  rawMs: readonly number[],
  nominalMs: number = DEFAULT_DT_SEC * 1000,
): RepairedTimeline {
  const n = rawMs.length;
  const raw = (i: number): number => rawMs[i] ?? Number.NaN;

  const unreadable = (i: number): boolean => !Number.isFinite(raw(i));
  const mostReadable = rawMs.filter(Number.isFinite).length * 2 >= n;
  const frozen = new Array<boolean>(n).fill(false);
  let hasUnbridgedStop = false;
  for (let start = 0, i = 1; i <= n; i++) {
    if (i < n && (raw(i) === raw(start) || (unreadable(i) && unreadable(start)))) continue;
    // Unreadable times before the first fix can be counted back from it, if most rows have one
    const coldStart = start === 0 && unreadable(start) && mostReadable;
    if (i - start > MAX_REPEATED_TIME_ROWS && !coldStart) {
      frozen.fill(true, start, i);
      // Unreadable rows start after the last known time, repeated ones carry it
      const known = unreadable(start) ? start - 1 : start;
      if (!isBridged(known, i, raw, nominalMs)) hasUnbridgedStop = true;
    }
    start = i;
  }

  const anchors = longestIncreasingRun(rawMs);
  relaxCrowdedAnchors(anchors, raw, nominalMs);

  const timesMs = new Array<number>(n);
  const first = anchors[0];
  if (first === undefined) {
    for (let i = 0; i < n; i++) timesMs[i] = i * nominalMs;
  } else {
    for (let i = 0; i < first; i++) timesMs[i] = raw(first) - nominalMs * (first - i);
    for (let k = 0; k < anchors.length; k++) {
      const a = anchors[k] ?? 0;
      const b = anchors[k + 1];
      const end = b ?? n;
      const gap = b !== undefined && spansGap(a, b, raw, nominalMs);
      const step =
        b === undefined || gap ? nominalMs : Math.min(nominalMs, (raw(b) - raw(a)) / (b - a));
      // Across a recording gap, rows from the first one whose own time is nearer the far side
      // are counted back from there instead of forward from before the gap
      let afterGap = false;
      for (let i = a; i < end; i++) {
        if (gap && i > a && !afterGap) {
          // A time further past the far side than the gap is long is corrupt, not after it
          afterGap =
            raw(i) - raw(a) > raw(end) - raw(i) && raw(i) - raw(end) <= raw(end) - raw(a);
        }
        timesMs[i] = afterGap ? raw(end) - step * (end - i) : raw(a) + step * (i - a);
      }
    }
  }

  let repairedCount = 0;
  for (let i = 0; i < n; i++) {
    if (!(Math.abs((timesMs[i] ?? 0) - raw(i)) < 0.5)) repairedCount++;
  }

  return { timesMs, repairedCount, frozen, hasUnbridgedStop };
}

/**
 * Indexes of the longest strictly increasing subsequence of the finite times (the first row of
 * a repeated time wins), so one wild value cannot displace the rest of the recording.
 */
function longestIncreasingRun(values: readonly number[]): number[] {
  const tails: number[] = [];
  const previous = new Array<number>(values.length).fill(-1);

  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v === undefined || !Number.isFinite(v)) continue;

    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if ((values[tails[mid] ?? 0] ?? 0) < v) lo = mid + 1;
      else hi = mid;
    }
    if (lo < tails.length && values[tails[lo] ?? 0] === v) continue;

    previous[i] = lo > 0 ? (tails[lo - 1] ?? -1) : -1;
    tails[lo] = i;
  }

  const result: number[] = [];
  for (let i = tails[tails.length - 1] ?? -1; i >= 0; i = previous[i] ?? -1) result.push(i);
  return result.reverse();
}

/** Whether rows `a` to `b` are too far apart to have been recorded without an interruption. */
function spansGap(
  a: number,
  b: number,
  raw: (i: number) => number,
  nominalMs: number,
): boolean {
  return raw(b) - raw(a) - (b - a - 1) * nominalMs > DEFAULT_GAP_THRESHOLD_SEC * 1000;
}

/** Whether the rows from `a` to `b` account for the time between them, up to `MAX_BRIDGED_STOP_SEC`. */
function isBridged(
  a: number,
  b: number,
  raw: (i: number) => number,
  nominalMs: number,
): boolean {
  const clockMs = raw(b) - raw(a);
  const recordedMs = (b - a) * nominalMs;
  // Not a number, and so false, when the stop has no readable time on one side
  return (
    clockMs <= MAX_BRIDGED_STOP_SEC * 1000 &&
    recordedMs >= clockMs * MIN_BRIDGED_STOP_SHARE &&
    recordedMs <= clockMs + DEFAULT_GAP_THRESHOLD_SEC * 1000
  );
}

/**
 * Where rows are squeezed closer than the nominal interval, releases the neighbouring anchor
 * that has spare time around it (the 200, 400, 0, 200 ms pattern becomes four even steps).
 * A recording gap is not spare time: an anchor next to one is never released.
 */
function relaxCrowdedAnchors(
  anchors: number[],
  raw: (i: number) => number,
  nominalMs: number,
): void {
  const toleranceMs = 1;
  const spareMs = (a: number | undefined, b: number | undefined): number =>
    a === undefined || b === undefined || spansGap(a, b, raw, nominalMs)
      ? 0
      : (raw(b) - raw(a)) / (b - a) - nominalMs;

  for (let k = 0; k + 1 < anchors.length; k++) {
    const a = anchors[k] ?? 0;
    const b = anchors[k + 1] ?? 0;
    if (b - a < 2 || spareMs(a, b) >= -toleranceMs) continue;

    const before = spareMs(anchors[k - 1], a);
    const after = spareMs(b, anchors[k + 2]);
    if (before <= toleranceMs && after <= toleranceMs) continue;

    anchors.splice(before > after ? k : k + 1, 1);
    k = Math.max(-1, k - 2); // look again at the widened interval
  }
}

/**
 * Computes `{ elapsedSec, dtSec, isGap }` for each sample in `timestampsMs`, after repairing
 * the timeline. Each interval is measured from the previous repaired time. Gaps with
 * `rawDt > 1.0 s` set `isGap = true` and fall back to `defaultDtSec` (`0.20 s`) for `dtSec`
 * while preserving true `elapsedSec`.
 */
export function computeSampleTiming(
  timestampsMs: readonly number[],
  defaultDtSec: number = DEFAULT_DT_SEC,
): SampleTiming[] {
  const { timesMs } = repairTimeline(timestampsMs, defaultDtSec * 1000);
  const startMs = timesMs[0] ?? 0;

  return timesMs.map((ms, i) => {
    const elapsedSec = (ms - startMs) / 1000;
    if (i === 0) return { elapsedSec, dtSec: defaultDtSec, isGap: false };

    const rawDt = (ms - (timesMs[i - 1] ?? ms)) / 1000;
    const isGap = rawDt > DEFAULT_GAP_THRESHOLD_SEC;
    return { elapsedSec, dtSec: isGap ? defaultDtSec : rawDt, isGap };
  });
}
