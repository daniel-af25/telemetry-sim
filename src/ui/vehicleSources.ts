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
  manual: 'valor manual',
  selected: 'carro selecionado',
  csv: 'CSV',
  catalog: 'catálogo, carro do CSV',
  default: 'valor por defeito',
};

const FIELD_LABELS = { curbMass: 'Massa em vazio', power: 'Potência' } as const;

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
  return `O carro escolhido (${chosen.name}) não foi encontrado no catálogo. Foi usado: ${specs.name}.`;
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
    info.push(`Carro do CSV identificado no catálogo (#${matchedCatalogId}).`);
  } else if (sources.csvCar === 'not_found') {
    info.push('Carro do CSV não identificado no catálogo.');
  } else if (sources.csvCar === 'conflict') {
    unidentified.push(
      'Carro do CSV não identificado: o catalog_id e o nome do veículo no CSV indicam carros ' +
        'diferentes.',
    );
  } else if (sources.csvCar === 'not_searched') {
    unidentified.push(
      catalogAvailable
        ? 'Carro do CSV não identificado: o catálogo ainda não tinha carregado. É procurado no ' +
            'próximo carregamento ou reavaliação.'
        : 'Catálogo indisponível: o carro do CSV não foi procurado.',
    );
  }

  const geometry =
    sources.geometry === 'manual'
      ? 'introduzida manualmente'
      : sources.geometry === 'default'
        ? 'genérica (valor por defeito)'
        : `estimada (${SOURCE_LABELS[sources.geometry]})`;
  info.push(
    `Massa em vazio: ${specs.curbMassKg} kg (${SOURCE_LABELS[sources.curbMass]})`,
    `Potência: ${specs.powerHp} hp (${SOURCE_LABELS[sources.power]})`,
    `Carga: ${specs.payloadKg} kg (${SOURCE_LABELS[sources.payload]})`,
    `Pneus: ${specs.tireSize} (${SOURCE_LABELS[sources.tireSize]})`,
    `Geometria: ${geometry}`,
  );

  const warnings = [
    ...unidentified,
    ...rejectedValues.map(
      ({ field, value, from }) =>
        `${FIELD_LABELS[field]}: ${value} ${field === 'curbMass' ? 'kg' : 'hp'} ` +
        `(${SOURCE_LABELS[from]}) é impossível e foi ignorado.`,
    ),
  ];
  const defaults = [
    sources.curbMass === 'default' ? `massa em vazio (${specs.curbMassKg} kg)` : null,
    sources.power === 'default' ? `potência (${specs.powerHp} hp)` : null,
    sources.payload === 'default' ? `carga (${specs.payloadKg} kg)` : null,
    sources.tireSize === 'default' ? `pneus (${specs.tireSize})` : null,
    sources.geometry === 'default' ? 'geometria' : null,
  ].filter((part) => part !== null);
  if (defaults.length > 0) {
    warnings.push(`Valores por defeito, por falta de um valor válido: ${defaults.join(', ')}.`);
  }

  return { info, warnings };
}
