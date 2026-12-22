/** Issue #44: the active calibration method is visible (`src/ui/calibrationLabel.ts`). */
import { describe, expect, it } from 'vitest';
import { runTelemetryPipeline } from '../../src/core/pipeline.ts';
import type { CalibrationMode } from '../../src/core/calibration.ts';
import { describeCalibration } from '../../src/ui/calibrationLabel.ts';
import { labsisCsv } from '../audit/helpers.ts';

function labelOf(csv: string, calibrationMode: CalibrationMode): string {
  const { calibrationStats } = runTelemetryPipeline(csv, { calibrationMode });
  return describeCalibration(calibrationMode, calibrationStats.method);
}

describe('active calibration method', () => {
  const withoutCompensation = labsisCsv(20, () => ({
    accel_lat_comp_g: '',
    accel_lon_comp_g: '',
  }));

  it('follows the choice of the user', () => {
    expect(labelOf(labsisCsv(20), 'auto')).toContain('compensação do LABSIS');
    expect(labelOf(labsisCsv(20), 'recalibrate_raw')).toBe('Método ativo: recalibração bruta.');
  });

  it('says why raw recalibration is used when the file has no compensated values', () => {
    expect(labelOf(withoutCompensation, 'auto')).toContain('recalibração bruta, porque');
  });

  it('says nothing before a trip is loaded', () => {
    expect(describeCalibration('auto', null)).toBe('');
  });
});
