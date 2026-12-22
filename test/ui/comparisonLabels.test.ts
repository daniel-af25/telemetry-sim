/**
 * Issue #76: the comparison of several trips in words (`src/ui/comparisonLabels.ts`) and the scale of
 * its drawing (`src/ui/comparisonPanel.ts`).
 *
 * Run:
 *   npx vitest run test/ui/comparisonLabels.test.ts
 */
import { describe, expect, it } from 'vitest';
import type { DataQualityReport } from '../../src/core/dataQuality.ts';
import { compareTrips, type TripTime } from '../../src/core/sessionComparison.ts';
import {
  describeCommonRoad,
  describeCounted,
  describeExclusion,
  describeReservations,
  describeRoadTotal,
  describeSettings,
  describeTimes,
  describeWarnings,
  PART_METRICS,
  partName,
} from '../../src/ui/comparisonLabels.ts';
import { fitDrawing } from '../../src/ui/comparisonPanel.ts';
import { compareRoad, fasterBetween, graded, SETTINGS } from '../fixtures/comparedTrips.ts';
import { driveTrip, makeRoad } from '../fixtures/ghostTrips.ts';

const letterOf = (id: string): string => id.toUpperCase();
const time = (id: string, verdict: TripTime['verdict'], behindSec = 0): TripTime => ({
  id,
  verdict,
  behindSec,
  movingSec: 10,
  stoppedSec: 0,
  errorSec: 0.1,
  isEstimated: false,
  stop: null,
});

describe('who was faster', () => {
  it('names one trip only when all the others are clearly slower', () => {
    expect(describeTimes([time('a', 'slower', 2.31), time('b', 'fastest')], letterOf)).toBe(
      'B mais rápida, por 2,3 s',
    );
    expect(
      describeTimes([time('a', 'slower', 4), time('b', 'fastest'), time('c', 'slower', 1.5)], letterOf),
    ).toBe('B mais rápida, por 1,5 s');
    expect(
      describeTimes([time('a', 'similar', 0.1), time('b', 'similar'), time('c', 'slower', 3)], letterOf),
    ).toBe('Sem diferença clara entre A e B');
  });

  it('is nobody without a clear difference or a measured speed', () => {
    expect(describeTimes([time('a', 'similar', 0.4), time('b', 'similar')], letterOf)).toBe(
      'Sem diferença clara',
    );
    const estimated = { ...time('b', 'unjudged'), isEstimated: true };
    expect(describeTimes([time('a', 'unjudged'), estimated], letterOf)).toBe(
      'Sem comparação: B tem velocidade estimada',
    );
  });

  it('is nobody next to a trip that stopped, and says which one', () => {
    const stopped = (id: string, stop: TripTime['stop'] = 'here') => ({ ...time(id, 'unjudged'), stop });
    expect(describeTimes([time('a', 'unjudged'), stopped('b')], letterOf)).toBe(
      'Sem comparação: B parou aqui',
    );
    expect(describeTimes([stopped('a'), stopped('b'), stopped('c', 'beside')], letterOf)).toBe(
      'Sem comparação: A e B pararam aqui; C parou ao lado',
    );
    expect(
      describeTimes([time('a', 'slower', 2), stopped('b'), time('c', 'fastest')], letterOf),
    ).toBe('C mais rápida, por 2,0 s (B parou aqui)');
  });

  it('says how many parts are not in the total', () => {
    const totals = [time('a', 'slower', 2), time('b', 'fastest')];
    const road = (parts: number, isTooMuch = false) => ({
      totals,
      leftOut: { parts, lengthM: 100, isTooMuch },
    });
    expect(describeCounted(road(0))).toBe('Todo o percurso comum');
    expect(describeCounted(road(2))).toBe('Percurso comum sem 2 partes com paragens');
    expect(describeRoadTotal(road(2), letterOf)).toBe('B mais rápida, por 2,0 s');
    expect(describeRoadTotal(road(5, true), letterOf)).toBe(
      'Sem comparação: as paragens deixam pouco percurso',
    );
  });

  it('agrees with a corner that really was driven faster', () => {
    const road = makeRoad([[0, 0], [1000, 0], [1000, 1000]]);
    const { parts } = compareRoad(
      driveTrip(road),
      driveTrip(road, { speedAt: fasterBetween(920, 1080, 1.6) }),
    );
    expect(parts.map(partName)).toEqual(['Reta 1', 'Curva 1 (esquerda)', 'Reta 2']);
    expect(describeTimes(parts[1]!.results, letterOf)).toMatch(/^B mais rápida, por \d,\d s$/);
    expect(describeTimes(parts[2]!.results, letterOf)).toBe('Sem diferença clara');
  });
});

describe('the rest in words', () => {
  it('names the parts, the road and the settings', () => {
    expect(partName({ kind: 'right', number: 3 })).toBe('Curva 3 (direita)');
    const road = makeRoad([[0, 0], [1000, 0], [1000, 1000]]);
    expect(describeCommonRoad(compareRoad(driveTrip(road), driveTrip(road)))).toBe(
      '2,0 km em comum: 1 curva e 2 retas.',
    );
    expect(describeSettings(SETTINGS)).toBe(
      'Estrada · piso 0,95 · calibração automática · notas v2.3, provisórias',
    );
  });

  it('writes every value of a part', () => {
    const result = {
      ...time('a', 'similar'),
      fromSec: 0,
      toSec: 10,
      stoppedSec: 12,
      isEstimated: true,
      averageSpeedMs: 10,
      lowestSpeedMs: 5,
      peakGrip: 0.876,
      peakBrakeG: 0.345,
      peakLatG: 0.2,
      incidentCount: 1,
    };
    expect(PART_METRICS.map(({ format }) => format(result))).toEqual([
      '10,0 s (est.)', '36 km/h', '18 km/h', '88%', '0,34 g', '0,20 g', '1', '12,0 s',
    ]);
    expect(PART_METRICS[1]!.format({ ...result, averageSpeedMs: null })).toBe('–');
  });

  it('explains an exclusion with what is missing, and lists every reservation', () => {
    const report = {
      reasons: ['few_samples', 'default_vehicle_values'],
      needs: { movingSec: 200 },
      vehicle: { defaults: ['tireSize'] },
    } as unknown as DataQualityReport;
    expect(describeExclusion({ exclusions: ['insufficient', 'surface_grip'] }, report)).toBe(
      'Insuficiente para comparar. Sem nota: menos de 1500 amostras (5 min). Outra aderência do piso.',
    );
    expect(describeReservations({ reservations: ['default_vehicle_values'] }, report)).toEqual({
      label: 'Utilizável com reservas',
      reasons: ['Limites calculados com valores por defeito: pneus.'],
    });
    expect(describeReservations({ reservations: [] }, report).label).toBe('Boa');
  });

  it('warns about other roads, calibrations and too few trips', () => {
    const road = driveTrip(makeRoad([[0, 0], [2000, 0]]));
    const other = driveTrip(makeRoad([[0, 5000], [2000, 5000]]));
    const warn = (...trips: Parameters<typeof compareTrips>[0]) =>
      describeWarnings(compareTrips(trips, SETTINGS), letterOf);
    const raw = { calibration: { method: 'stationary_tare' as const, warning: null } };

    expect(warn(graded('a', road), graded('b', road))).toEqual([]);
    expect(warn(graded('a', road), graded('b', other))[0]).toContain('percursos diferentes');
    expect(warn(graded('a', road), graded('b', road), graded('c', other))[0]).toContain(
      'C não partilha estrada',
    );
    expect(warn(graded('a', road), graded('b', road, {}, raw))[0]).toContain('calibração diferentes');
    expect(warn(graded('a', road))[0]).toContain('pelo menos duas');
  });
});

it('draws the road with north up, inside the drawing, without stretching it', () => {
  const place = fitDrawing([{ x: [0, 1000], y: [0, 0] }, { x: [1000, 1000], y: [0, 1000] }]);
  const [west, south] = place(0, 0);
  const [east, north] = place(1000, 1000);
  expect(north).toBeLessThan(south);
  expect(east).toBeGreaterThan(west);
  expect(east - west).toBeCloseTo(south - north, 6);
  for (const value of [west, south, east, north]) expect(value).toBeGreaterThanOrEqual(13.9);
  expect(east).toBeLessThanOrEqual(260);
  expect(south).toBeLessThanOrEqual(190);
});
