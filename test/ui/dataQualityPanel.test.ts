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
    expect(describeQuality(report())).toBe('Dados: Boa.');
  });

  it('gives the most important reason first', () => {
    expect(describeQuality(troubled)).toBe(
      'Dados: Insuficiente para comparar. Sem nota: leituras do IMU em falta. E mais 2 motivos.',
    );
    expect(troubled.reasons.map((reason) => describeReason(reason, troubled))).toEqual([
      'Sem nota: leituras do IMU em falta.',
      'Só 89,9% das linhas têm posição de GPS medida.',
      'Falha de GPS de 40,0 s seguidos.',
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
      'Dados: Utilizável com reservas. Sem GPS ou sem gravação durante 55,0 s seguidos.',
    );
  });
});

describe('the measurements in words', () => {
  it('shows every problem with its duration', () => {
    expect(Object.fromEntries(describeMeasurements(troubled))).toMatchObject({
      Linhas: '2000 lidas, 1999 usadas',
      Rejeitadas: '1 com valores inválidos',
      'Falhas de GPS': '1 falha, de 40,0 s, aos 3 min 40 s',
      Velocidade: 'estimada em 200 linhas: 1 troço, de 40,0 s, aos 3 min 40 s',
      'Lacunas de gravação': '1 lacuna, de 20,2 s, aos 1 min 40 s',
      IMU: 'sem leituras em 100 linhas (20,0 s)',
    });
  });

  it('says so when nothing is wrong', () => {
    const facts = Object.fromEntries(describeMeasurements(report()));
    expect(facts).toMatchObject({
      Rejeitadas: 'nenhuma',
      'Posição GPS': 'medida em 100% das linhas',
      'Falhas de GPS': 'nenhuma',
      Velocidade: 'medida em todas as linhas',
      'Lacunas de gravação': 'nenhuma',
      IMU: 'sem falhas',
    });
    expect(facts).not.toHaveProperty('Primeira posição');
  });

  it('never rounds an incomplete trip up to 100%', () => {
    expect(formatShare(0.99999)).toBe('99,9%');
    expect(formatShare(1)).toBe('100%');
  });
});
