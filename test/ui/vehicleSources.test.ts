/**
 * What the side panel says about the origin of the car's values.
 *
 * Run:
 *   npx vitest run test/ui/vehicleSources.test.ts
 */
import { describe, expect, it } from 'vitest';
import { resolveVehicleSpecs } from '../../src/core/vehicleSpecs.ts';
import { describeMissingCar, describeVehicleSources } from '../../src/ui/vehicleSources.ts';

describe('describeMissingCar', () => {
  const chosen = { id: 7, name: 'Audi A3' };

  it('says nothing when the chosen car was used, or none was chosen', () => {
    const used = resolveVehicleSpecs({ id: 7, make: 'Audi', model: 'A3' });
    expect(describeMissingCar(chosen, used)).toBeNull();
    expect(describeMissingCar(null, used)).toBeNull();
  });

  it('names both cars when the catalog lacks it, or has another car under its number', () => {
    const fromCsv = resolveVehicleSpecs(null, null, null, { name: 'CSV Car' });
    expect(describeMissingCar(chosen, fromCsv)).toMatch(/Audi A3.*CSV Car/);
    const other = resolveVehicleSpecs({ id: 7, make: 'Fiat', model: 'Panda' });
    expect(describeMissingCar(chosen, other)).toMatch(/Audi A3.*Fiat Panda/);
  });
});

describe('describeVehicleSources', () => {
  it('names the source of mass, power and geometry', () => {
    const specs = resolveVehicleSpecs(null, { payloadKg: 150 }, null, {
      curbMassKg: 1635,
      powerHp: 204,
      match: { id: 25374, segment: 'Compact', tire_size: '205/55 R16' },
    });
    const { info, warnings } = describeVehicleSources(specs, true);
    expect(info).toEqual([
      'Carro do CSV identificado no catálogo (#25374).',
      'Massa em vazio: 1635 kg (CSV)',
      'Potência: 204 hp (CSV)',
      'Carga: 150 kg (CSV)',
      'Pneus: 205/55 R16 (catálogo, carro do CSV)',
      'Geometria: estimada (catálogo, carro do CSV)',
    ]);
    expect(warnings).toEqual([]);
  });

  it('says when a default replaced a missing or impossible value', () => {
    const specs = resolveVehicleSpecs({ id: 1, weight_kg: 1, segment: 'Compact' });
    const { info, warnings } = describeVehicleSources(specs, true);
    expect(info).toContain('Massa em vazio: 1400 kg (valor por defeito)');
    expect(info.join()).not.toContain('CSV não identificado');
    expect(warnings).toEqual([
      'Massa em vazio: 1 kg (carro selecionado) é impossível e foi ignorado.',
      'Valores por defeito, por falta de um valor válido: massa em vazio (1400 kg), ' +
        'potência (150 hp), carga (75 kg), pneus (205/55 R16).',
    ]);
  });

  it('says when catalog_id and the vehicle text point to different cars', () => {
    const specs = resolveVehicleSpecs(null, null, null, {
      curbMassKg: 1635,
      powerHp: 204,
      unmatched: 'conflict',
    });
    expect(describeVehicleSources(specs, true).warnings[0]).toContain('catalog_id');
  });

  it('says whether the CSV car was not found or not looked up', () => {
    const csv = { curbMassKg: 1635, powerHp: 204 };
    const specs = resolveVehicleSpecs(null, null, null, csv);
    expect(describeVehicleSources(specs, true).info[0]).toBe(
      'Carro do CSV não identificado no catálogo.',
    );
    const early = resolveVehicleSpecs(null, null, null, { ...csv, unmatched: 'not_searched' });
    expect(describeVehicleSources(early, true).warnings[0]).toContain('ainda não tinha carregado');
    expect(describeVehicleSources(early, false).warnings[0]).toContain('Catálogo indisponível');
    expect(describeVehicleSources(specs, true).info).toContain(
      'Geometria: genérica (valor por defeito)',
    );
  });
});
