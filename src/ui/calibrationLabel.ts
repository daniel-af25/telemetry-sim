/**
 * Says which calibration method produced the values on screen.
 *
 * Tests:
 *   npx vitest run test/ui/calibrationLabel.test.ts
 */
import type { CalibrationMethod, CalibrationMode } from '../core/calibration.ts';

export function describeCalibration(
  mode: CalibrationMode,
  method: CalibrationMethod | null,
): string {
  if (method === null) return '';
  if (method === 'csv_compensated') return 'Active method: LABSIS compensation.';
  return mode === 'recalibrate_raw'
    ? 'Active method: raw recalibration.'
    : 'Active method: raw recalibration, because the file has no compensated values.';
}
