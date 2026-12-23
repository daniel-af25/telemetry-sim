/**
 * Texts that say where each value of the car on screen came from, and which ones are defaults
 * standing in for a missing or impossible value.
 *
 * Tests:
 *   npx vitest run test/ui/vehicleSources.test.ts
 */
import type { ResolvedVehicleSpecs, ValueSource } from '../core/vehicleSpecs.ts';
import type { SelectedVehicle } from '../state/tripRequests.ts';

const SOURCE_LABELS: Record<ValueSource, string> = {
  manual: 'manual value',
  selected: 'selected car',
  csv: 'CSV',
  catalog: 'catalog, car of the CSV',
  default: 'default value',
};

const FIELD_LABELS = { curbMass: 'Curb mass', power: 'Power' } as const;

/**
 * Says that a trip was not graded with the car chosen for it: the catalog did not load, or the car
 * of a saved trip has left it. `null` when it was, or when none was chosen.
 */
export function describeMissingCar(
  chosen: SelectedVehicle | null,
  specs: Pick<ResolvedVehicleSpecs, 'name' | 'sources'>,
): string | null {
  if (!chosen) return null;
  if (specs.sources?.csvCar === 'replaced' && specs.name === chosen.name) return null;
  return `The chosen car (${chosen.name}) was not found in the catalog. Used instead: ${specs.name}.`;
}

export function describeVehicleSources(
  specs: ResolvedVehicleSpecs,
  catalogAvailable: boolean,
): { info: string[]; warnings: string[] } {
  const { sources, rejectedValues = [], matchedCatalogId } = specs;
  if (!sources) return { info: [], warnings: [] };

  const info: string[] = [];
  const unidentified: string[] = [];
  if (sources.csvCar === 'matched') {
    info.push(`Car of the CSV found in the catalog (#${matchedCatalogId}).`);
  } else if (sources.csvCar === 'not_found') {
    info.push('Car of the CSV not found in the catalog.');
  } else if (sources.csvCar === 'conflict') {
    unidentified.push(
      'Car of the CSV not identified: the catalog_id and the vehicle name in the CSV point to ' +
        'different cars.',
    );
  } else if (sources.csvCar === 'not_searched') {
    unidentified.push(
      catalogAvailable
        ? 'Car of the CSV not identified: the catalog had not loaded yet. It is looked up the ' +
            'next time a trip is opened or re-graded.'
        : 'Catalog unavailable: the car of the CSV was not looked up.',
    );
  }

  const geometry =
    sources.geometry === 'manual'
      ? 'entered manually'
      : sources.geometry === 'default'
        ? 'generic (default value)'
        : `estimated (${SOURCE_LABELS[sources.geometry]})`;
  info.push(
    `Curb mass: ${specs.curbMassKg} kg (${SOURCE_LABELS[sources.curbMass]})`,
    `Power: ${specs.powerHp} hp (${SOURCE_LABELS[sources.power]})`,
    `Payload: ${specs.payloadKg} kg (${SOURCE_LABELS[sources.payload]})`,
    `Tyres: ${specs.tireSize} (${SOURCE_LABELS[sources.tireSize]})`,
    `Geometry: ${geometry}`,
  );

  const warnings = [
    ...unidentified,
    ...rejectedValues.map(
      ({ field, value, from }) =>
        `${FIELD_LABELS[field]}: ${value} ${field === 'curbMass' ? 'kg' : 'hp'} ` +
        `(${SOURCE_LABELS[from]}) is impossible and was ignored.`,
    ),
  ];
  const defaults = [
    sources.curbMass === 'default' ? `curb mass (${specs.curbMassKg} kg)` : null,
    sources.power === 'default' ? `power (${specs.powerHp} hp)` : null,
    sources.payload === 'default' ? `payload (${specs.payloadKg} kg)` : null,
    sources.tireSize === 'default' ? `tyres (${specs.tireSize})` : null,
    sources.geometry === 'default' ? 'geometry' : null,
  ].filter((part) => part !== null);
  if (defaults.length > 0) {
    warnings.push(`Default values, for lack of a valid value: ${defaults.join(', ')}.`);
  }

  return { info, warnings };
}
