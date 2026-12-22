/**
 * The route of the ghost: a thin dashed line below the ribbon of the main trip.
 *
 * Tests:
 *   npx vitest run test/ui/ghostCar.test.ts
 */
import type { Feature, LineString } from 'geojson';
import type * as maplibregl from 'maplibre-gl';
import { TRACK_FLAG, type TelemetryTrackSoA } from '../core/soa.ts';

const SOURCE_ID = 'ghost-route-src';
const LAYER_ID = 'ghost-route-line';
/** The lowest layer of the main trip. */
const MAIN_ROUTE_LAYER_ID = 'telemetry-ribbon-glow';
export const GHOST_COLOR = '#a855f7';

/** One line per stretch without a recording gap. */
export function buildGhostRoute(
  track: Pick<TelemetryTrackSoA, 'length' | 'lat' | 'lon' | 'flags'>,
): Feature<LineString>[] {
  const lines: [number, number][][] = [[]];
  for (let i = 0; i < track.length; i++) {
    if (((track.flags[i] ?? 0) & TRACK_FLAG.IS_GAP) !== 0) lines.push([]);
    lines[lines.length - 1]?.push([track.lon[i] ?? 0, track.lat[i] ?? 0]);
  }
  return lines
    .filter((coordinates) => coordinates.length >= 2)
    .map((coordinates) => ({
      type: 'Feature',
      properties: {},
      geometry: { type: 'LineString', coordinates },
    }));
}

export interface GhostRoute {
  /** `null` takes the line off the map. */
  show(track: TelemetryTrackSoA | null): void;
  /** Adds the line again after the style of the map has changed. */
  syncMapLayers(): void;
}

export function createGhostRoute(map: maplibregl.Map): GhostRoute {
  let features: Feature<LineString>[] = [];

  function syncMapLayers(): void {
    const data = { type: 'FeatureCollection' as const, features };
    try {
      const source = map.getSource(SOURCE_ID) as maplibregl.GeoJSONSource | undefined;
      if (source) source.setData(data);
      else if (features.length > 0) map.addSource(SOURCE_ID, { type: 'geojson', data });

      if (features.length > 0 && !map.getLayer(LAYER_ID)) {
        map.addLayer(
          {
            id: LAYER_ID,
            type: 'line',
            source: SOURCE_ID,
            layout: { 'line-join': 'round' },
            paint: {
              'line-color': GHOST_COLOR,
              'line-width': ['interpolate', ['linear'], ['zoom'], 10, 1.5, 16, 3],
              'line-dasharray': [3, 2],
              'line-opacity': 0.6,
            },
          },
          map.getLayer(MAIN_ROUTE_LAYER_ID) ? MAIN_ROUTE_LAYER_ID : undefined,
        );
      }
    } catch {
      // The style is changing; its load event calls this again
    }
  }

  return {
    show(track) {
      features = track ? buildGhostRoute(track) : [];
      syncMapLayers();
    },
    syncMapLayers,
  };
}
