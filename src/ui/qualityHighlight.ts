/**
 * Marks the stretches with estimated or missing data on the map: a wide band below the ribbon, a
 * dashed line across a recording gap, and a dot where each stretch starts, because a stretch while
 * the car stood still has no length.
 *
 * Tests:
 *   npx vitest run test/ui/qualityHighlight.test.ts
 */
import type { Feature, LineString, Point } from 'geojson';
import type * as maplibregl from 'maplibre-gl';
import type { RowStretch } from '../core/dataQuality.ts';
import { TRACK_FLAG, type TelemetryTrackSoA } from '../core/soa.ts';

const SOURCE_ID = 'quality-highlight-src';
/** The lowest layer of the main trip. */
const MAIN_ROUTE_LAYER_ID = 'telemetry-ribbon-glow';
export const DOUBTFUL_COLOR = '#ff3dcb';

type HighlightTrack = Pick<TelemetryTrackSoA, 'length' | 'lat' | 'lon' | 'flags'>;
type HighlightFeature = Feature<LineString | Point, { kind: 'estimated' | 'gap' | 'start' }>;
export type Bounds = [sw: [number, number], ne: [number, number]];

function isGapRow(track: HighlightTrack, row: number): boolean {
  return ((track.flags[row] ?? 0) & TRACK_FLAG.IS_GAP) !== 0;
}

/**
 * The rows a stretch is drawn from: it touches the measured rows on both sides. A stretch that ends
 * with a recording gap already ends at one.
 */
function drawnRows(track: HighlightTrack, { startRow, endRow }: RowStretch): [number, number] {
  const last = isGapRow(track, endRow) ? endRow : endRow + 1;
  return [Math.max(0, startRow - 1), Math.min(track.length - 1, last)];
}

export function buildHighlight(
  track: HighlightTrack,
  stretches: readonly RowStretch[],
): HighlightFeature[] {
  const place = (row: number): [number, number] => [track.lon[row] ?? 0, track.lat[row] ?? 0];
  const features: HighlightFeature[] = [];

  for (const stretch of stretches) {
    const [from, to] = drawnRows(track, stretch);
    let line: [number, number][] = [place(from)];
    const flush = (): void => {
      if (line.length < 2) return;
      features.push({
        type: 'Feature',
        properties: { kind: 'estimated' },
        geometry: { type: 'LineString', coordinates: line },
      });
    };
    for (let row = from + 1; row <= to; row++) {
      if (isGapRow(track, row)) {
        flush();
        line = [];
        features.push({
          type: 'Feature',
          properties: { kind: 'gap' },
          geometry: { type: 'LineString', coordinates: [place(row - 1), place(row)] },
        });
      }
      line.push(place(row));
    }
    flush();
    features.push({
      type: 'Feature',
      properties: { kind: 'start' },
      geometry: { type: 'Point', coordinates: place(from) },
    });
  }
  return features;
}

export function stretchBounds(track: HighlightTrack, stretch: RowStretch): Bounds {
  const [from, to] = drawnRows(track, stretch);
  const lon = track.lon.slice(from, to + 1);
  const lat = track.lat.slice(from, to + 1);
  const least = (values: Float64Array): number => values.reduce((a, b) => Math.min(a, b));
  const most = (values: Float64Array): number => values.reduce((a, b) => Math.max(a, b));
  return [
    [least(lon), least(lat)],
    [most(lon), most(lat)],
  ];
}

export interface QualityHighlight {
  /** An empty list takes the marks off the map. */
  show(features: readonly HighlightFeature[]): void;
  /** Adds the marks again after the style of the map has changed. */
  syncMapLayers(): void;
}

export function createQualityHighlight(map: maplibregl.Map): QualityHighlight {
  let shown: readonly HighlightFeature[] = [];

  const width: maplibregl.ExpressionSpecification = [
    'interpolate', ['linear'], ['zoom'], 10, 10, 16, 20,
  ];
  const layers: maplibregl.AddLayerObject[] = [
    {
      id: 'quality-highlight-band',
      type: 'line',
      source: SOURCE_ID,
      filter: ['==', ['get', 'kind'], 'estimated'],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': DOUBTFUL_COLOR, 'line-width': width, 'line-opacity': 0.75 },
    },
    {
      id: 'quality-highlight-gap',
      type: 'line',
      source: SOURCE_ID,
      filter: ['==', ['get', 'kind'], 'gap'],
      paint: { 'line-color': DOUBTFUL_COLOR, 'line-width': 5, 'line-dasharray': [1.5, 1] },
    },
    {
      id: 'quality-highlight-start',
      type: 'circle',
      source: SOURCE_ID,
      filter: ['==', ['get', 'kind'], 'start'],
      paint: {
        'circle-radius': 9,
        'circle-color': DOUBTFUL_COLOR,
        'circle-stroke-width': 2,
        'circle-stroke-color': '#ffffff',
        'circle-pitch-alignment': 'map',
      },
    },
  ];

  function syncMapLayers(): void {
    const data = { type: 'FeatureCollection' as const, features: [...shown] };
    try {
      const source = map.getSource(SOURCE_ID) as maplibregl.GeoJSONSource | undefined;
      if (source) source.setData(data);
      else if (shown.length > 0) map.addSource(SOURCE_ID, { type: 'geojson', data });
      if (shown.length === 0) return;
      const below = map.getLayer(MAIN_ROUTE_LAYER_ID) ? MAIN_ROUTE_LAYER_ID : undefined;
      for (const layer of layers) {
        if (!map.getLayer(layer.id)) map.addLayer(layer, below);
      }
    } catch {
      // The style is changing; its load event calls this again
    }
  }

  return {
    show(features) {
      shown = features;
      syncMapLayers();
    },
    syncMapLayers,
  };
}
