/**
 * Issue #73 — how the slope and its check are written (src/ui/slopeLabel.ts).
 */
import { describe, expect, it } from 'vitest';
import type { SlopeCheck, SlopeComparison } from '../../src/core/slopeValidation.ts';
import { describeSlope, formatSlope, slopeTag, slopeTitle } from '../../src/ui/slopeLabel.ts';

const comparison: SlopeComparison = {
  shiftKind: 'constant',
  shiftPct: 14.2,
  minShiftPct: 14.2,
  maxShiftPct: 14.2,
  before: { rmsePct: 14.6, maePct: 14.1 },
  after: { rmsePct: 1.8, maePct: 1.4 },
  terrainSpreadPct: 3.5,
  shapeConfirmed: true,
  comparedM: 5000,
};

const check = (changes: Partial<SlopeCheck>): SlopeCheck => ({
  status: 'corrected',
  trusted: true,
  implausible: true,
  gradePct: new Float32Array(),
  recordedClimbM: 760,
  shownClimbM: 20,
  comparison: null,
  ...changes,
});

describe('slope labels', () => {
  it('says that a slope was corrected and by how much', () => {
    const corrected = check({ comparison });
    expect(formatSlope(2.04, corrected)).toBe('+2.0');
    expect(slopeTitle(corrected)).toBe('SLOPE (CORR. -14.2)');
    expect(describeSlope(corrected)).toContain('-14.2 points');
    expect(describeSlope(corrected)).toContain('from 14.6 to 1.8 points');
  });

  it('gives the range of a shift that changes, and admits an unconfirmed shape', () => {
    const text = describeSlope(
      check({
        comparison: {
          ...comparison,
          shiftKind: 'moving',
          minShiftPct: 9.6,
          maxShiftPct: 17.8,
          shapeConfirmed: false,
        },
      }),
    );
    expect(text).toContain('between -9.6 and -17.8');
    expect(text).toContain('not the variations');
    expect(text).toContain('follows mainly the map terrain');
  });

  it('says next to the value when it follows mainly the terrain', () => {
    const moving = check({ comparison: { ...comparison, shiftKind: 'moving' } });
    expect(slopeTitle(moving)).toBe('SLOPE (TERRAIN -14.2)');
    expect(describeSlope(check({ comparison }))).not.toContain('follows mainly');
  });

  it.each(['unreliable', 'checking'] as const)('never writes an impossible slope as a fact (%s)', (status) => {
    const impossible = check({ status, trusted: false });
    expect(formatSlope(14.1, impossible)).toBe('+14.1?');
    expect(describeSlope(impossible)).toContain('Unreliable slope');
    expect(describeSlope(impossible)).toContain('760 m');
  });

  it('says that a slope was verified', () => {
    const confirmed = check({ status: 'confirmed', comparison: { ...comparison, shiftPct: 0.4 } });
    expect(slopeTitle(confirmed)).toBe('SLOPE (VERIFIED)');
    expect(describeSlope(confirmed)).toContain('difference of +0.4 points');
  });

  it('says that the terrain does not explain the slope', () => {
    const text = describeSlope(check({ status: 'unreliable', trusted: false, comparison }));
    expect(text).toContain('the map terrain does not explain it');
  });

  it('writes a missing slope as a dash and leaves no text without a trip', () => {
    const missing = check({ status: 'missing', trusted: false });
    expect(formatSlope(Number.NaN, missing)).toBe('—');
    expect(slopeTag(missing)).toBe('NO DATA');
    expect(slopeTag(check({ status: 'unverified' }))).toBe('NOT VERIFIED');
    expect(slopeTitle(null)).toBe('SLOPE');
    expect(describeSlope(null)).toBe('');
    expect(formatSlope(-0.01, null)).toBe('+0.0');
  });
});
