/**
 * Issue #75: the stretches with estimated or missing data on the map (`src/ui/qualityHighlight.ts`).
 *
 * Run:
 *   npx vitest run test/ui/qualityHighlight.test.ts
 */
import type * as maplibregl from 'maplibre-gl';
import { describe, expect, it, vi } from 'vitest';
import type { RowStretch } from '../../src/core/dataQuality.ts';
import { TRACK_FLAG } from '../../src/core/soa.ts';
import {
  buildHighlight,
  createQualityHighlight,
  stretchBounds,
} from '../../src/ui/qualityHighlight.ts';

/** Ten rows going east, with a recording gap before row 6. */
const track = {
  length: 10,
  lat: Float64Array.from({ length: 10 }, () => 41),
  lon: Float64Array.from({ length: 10 }, (_, i) => i),
  flags: Uint8Array.from({ length: 10 }, (_, i) => (i === 6 ? TRACK_FLAG.IS_GAP : 0)),
};
const stretch = (startRow: number, endRow: number): RowStretch => ({
  startRow,
  endRow,
  startSec: 0,
  endSec: 1,
});
const drawn = (stretches: RowStretch[]) =>
  buildHighlight(track, stretches).map(({ properties, geometry }) => [
    properties.kind,
    geometry.type === 'Point'
      ? geometry.coordinates[0]
      : geometry.coordinates.map(([lon]) => lon),
  ]);

describe('buildHighlight', () => {
  it('draws a stretch between the measured rows around it, with a dot at its start', () => {
    expect(drawn([stretch(2, 3)])).toEqual([
      ['estimated', [1, 2, 3, 4]],
      ['start', 1],
    ]);
    expect(drawn([stretch(0, 0)])[0]).toEqual(['estimated', [0, 1]]);
  });

  it('draws a recording gap apart, and nothing of the good data after it', () => {
    expect(drawn([stretch(6, 6)])).toEqual([
      ['gap', [5, 6]],
      ['start', 5],
    ]);
    expect(drawn([stretch(4, 7)])).toEqual([
      ['estimated', [3, 4, 5]],
      ['gap', [5, 6]],
      ['estimated', [6, 7, 8]],
      ['start', 3],
    ]);
  });

  it('finds the part of the map to show', () => {
    expect(stretchBounds(track, stretch(2, 3))).toEqual([[1, 41], [4, 41]]);
  });
});

describe('createQualityHighlight', () => {
  it('comes back below the ribbon after a change of map, and goes away', () => {
    let layers = new Set(['telemetry-ribbon-glow']);
    let source: { setData: ReturnType<typeof vi.fn> } | undefined;
    const addLayer = vi.fn((layer: { id: string }, _before?: string) => void layers.add(layer.id));
    const map = {
      getSource: () => source,
      addSource: () => (source = { setData: vi.fn() }),
      getLayer: (id: string) => layers.has(id),
      addLayer,
    } as unknown as maplibregl.Map;
    const highlight = createQualityHighlight(map);

    highlight.show(buildHighlight(track, [stretch(2, 3)]));
    expect(addLayer).toHaveBeenCalledTimes(3);
    expect(addLayer.mock.calls.every(([, before]) => before === 'telemetry-ribbon-glow')).toBe(true);

    layers = new Set(['telemetry-ribbon-glow']);
    source = undefined;
    highlight.syncMapLayers();
    expect(addLayer).toHaveBeenCalledTimes(6);

    highlight.show([]);
    expect(source!.setData).toHaveBeenLastCalledWith({ type: 'FeatureCollection', features: [] });
  });
});
