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
      'Car of the CSV found in the catalog (#25374).',
      'Curb mass: 1635 kg (CSV)',
      'Power: 204 hp (CSV)',
      'Payload: 150 kg (CSV)',
      'Tyres: 205/55 R16 (catalog, car of the CSV)',
      'Geometry: estimated (catalog, car of the CSV)',
    ]);
    expect(warnings).toEqual([]);
  });

  it('says when a default replaced a missing or impossible value', () => {
    const specs = resolveVehicleSpecs({ id: 1, weight_kg: 1, segment: 'Compact' });
    const { info, warnings } = describeVehicleSources(specs, true);
    expect(info).toContain('Curb mass: 1400 kg (default value)');
    expect(info.join()).not.toContain('not identified');
    expect(warnings).toEqual([
      'Curb mass: 1 kg (selected car) is impossible and was ignored.',
      'Default values, for lack of a valid value: curb mass (1400 kg), ' +
        'power (150 hp), payload (75 kg), tyres (205/55 R16).',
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
      'Car of the CSV not found in the catalog.',
    );
    const early = resolveVehicleSpecs(null, null, null, { ...csv, unmatched: 'not_searched' });
    expect(describeVehicleSources(early, true).warnings[0]).toContain('had not loaded yet');
    expect(describeVehicleSources(early, false).warnings[0]).toContain('Catalog unavailable');
    expect(describeVehicleSources(specs, true).info).toContain(
      'Geometry: generic (default value)',
    );
  });
});
