/**
 * Issue #75: the report on the data in words (`src/ui/dataQualityPanel.ts`).
 *
 * Run:
 *   npx vitest run test/ui/dataQualityPanel.test.ts
 */
import { describe, expect, it } from 'vitest';
import {
  describeMeasurements,
  describeQuality,
  describeReason,
  formatShare,
} from '../../src/ui/dataQualityPanel.ts';
import { processCsvToTrack } from '../../src/workers/telemetry.worker.ts';
import { BASE_MS, labsisCsv, type LabsisRow } from '../audit/helpers.ts';

const CAR = { id: 1, weight_kg: 1400, power_hp: 150, tire_size: '205/55 R16' };

function report(rowAt: (i: number) => LabsisRow = () => ({}), rows = 2000) {
  return processCsvToTrack(labsisCsv(rows, rowAt), undefined, CAR).dataQuality;
}

/** A tunnel of 40 s, a gap of 20 s, 20 s without IMU and one row with text. */
const troubled = report((i) => ({
  ...(i >= 1000 && i < 1200 ? { lat: '', lon: '', speed_kmh: 0 } : {}),
  ...(i >= 1500 && i < 1600 ? { accel_x_raw_g: '' } : {}),
  ...(i === 1900 ? { speed_kmh: '<b>x</b>' } : {}),
  timestamp_ms: BASE_MS + i * 200 + (i >= 500 ? 20_000 : 0),
}));

describe('the conclusion in words', () => {
  it('needs no reason for a good trip', () => {
    expect(describeQuality(report())).toBe('Data: Good.');
  });

  it('gives the most important reason first', () => {
    expect(describeQuality(troubled)).toBe(
      'Data: Not enough to compare. No score: missing IMU readings. And 2 more reasons.',
    );
    expect(troubled.reasons.map((reason) => describeReason(reason, troubled))).toEqual([
      'No score: missing IMU readings.',
      'Only 89.9% of the rows have a measured GPS position.',
      'GPS outage of 40.0 s in a row.',
    ]);
  });

  it('names the whole time without data when a gap splits an outage', () => {
    const split = report(
      (i) => ({
        ...(i >= 1000 && i < 1200 ? { lat: '', lon: '', speed_kmh: 0 } : {}),
        timestamp_ms: BASE_MS + i * 200 + (i >= 1100 ? 15_000 : 0),
      }),
      6000,
    );
    expect(describeQuality(split)).toBe(
      'Data: Usable with reservations. No GPS or no recording for 55.0 s in a row.',
    );
  });
});

describe('the measurements in words', () => {
  it('shows every problem with its duration', () => {
    expect(Object.fromEntries(describeMeasurements(troubled))).toMatchObject({
      Rows: '2000 read, 1999 used',
      Rejected: '1 with invalid values',
      'GPS outages': '1 outage, of 40.0 s, at 3 min 40 s',
      Speed: 'estimated in 200 rows: 1 section, of 40.0 s, at 3 min 40 s',
      'Recording gaps': '1 gap, of 20.2 s, at 1 min 40 s',
      IMU: 'no readings in 100 rows (20.0 s)',
    });
  });

  it('says so when nothing is wrong', () => {
    const facts = Object.fromEntries(describeMeasurements(report()));
    expect(facts).toMatchObject({
      Rejected: 'none',
      'GPS position': 'measured in 100% of the rows',
      'GPS outages': 'none',
      Speed: 'measured in all rows',
      'Recording gaps': 'none',
      IMU: 'no faults',
    });
    expect(facts).not.toHaveProperty('First position');
  });

  it('never rounds an incomplete trip up to 100%', () => {
    expect(formatShare(0.99999)).toBe('99.9%');
    expect(formatShare(1)).toBe('100%');
  });
});
