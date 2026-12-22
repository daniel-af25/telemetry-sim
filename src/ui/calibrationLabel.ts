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
  if (method === 'csv_compensated') return 'Método ativo: compensação do LABSIS.';
  return mode === 'recalibrate_raw'
    ? 'Método ativo: recalibração bruta.'
    : 'Método ativo: recalibração bruta, porque o ficheiro não traz valores compensados.';
}
