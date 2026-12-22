/**
 * Terrain heights along a route, from the Terrarium tiles that the 3D map also draws.
 *
 * `queryTerrainElevation` of MapLibre does not fit: it only knows the tiles on screen, at whatever
 * zoom they have, and multiplies heights by the exaggeration of the 3D view.
 *
 * Tests:
 *   npx vitest run test/ui/terrainHeights.test.ts
 */
import type { RoutePoints } from '../core/slopeValidation.ts';

export const TERRARIUM_TILES = [
  'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png',
];

/** 14 m per pixel near 41° N: finer than the survey behind it, and one tile covers 3.7 km. */
const TILE_ZOOM = 13;
const TILE_SIZE = 256;
/** Enough for a route of some 150 km. Longer ones are sampled evenly. */
const MAX_TILES = 48;
const MAX_PARALLEL = 4;
/** After this long the trip is judged with the tiles that did arrive. */
const LOAD_TIMEOUT_MS = 20_000;
const MAX_CACHED_TILES = 2 * MAX_TILES;
const MIN_HEIGHT_M = -500;
const MAX_HEIGHT_M = 9000;

/** The heights of one tile, row by row from the north-west corner. */
export type TileHeights = Float32Array;
export type LoadTile = (url: string, signal: AbortSignal) => Promise<TileHeights>;

/**
 * The only decision on whether terrain may be requested. A map that the user chose to be offline
 * is `'offline'`, and then no provider is contacted.
 */
export function mayRequestTerrain(basemap: string): boolean {
  return basemap !== 'offline' && (typeof navigator === 'undefined' || navigator.onLine !== false);
}

export interface TerrainHeights {
  /** One height per route point, `NaN` where unknown. Rejects only when aborted. */
  load(route: RoutePoints, signal: AbortSignal): Promise<Float64Array>;
}

export function createTerrainHeights(
  loadTile: LoadTile = fetchTile,
  timeoutMs = LOAD_TIMEOUT_MS,
): TerrainHeights {
  /** Tiles by `x/y`, the most recently used last. */
  const cache = new Map<string, TileHeights>();

  async function load(route: RoutePoints, signal: AbortSignal): Promise<Float64Array> {
    const n = route.distM.length;
    const px = new Float64Array(n);
    const py = new Float64Array(n);
    const wanted = new Set<string>();
    for (let i = 0; i < n; i++) {
      const [x, y] = toPixel(route.lat[i] ?? Number.NaN, route.lon[i] ?? Number.NaN);
      px[i] = x;
      py[i] = y;
      if (Number.isFinite(x) && Number.isFinite(y)) wanted.add(tileKey(x, y));
    }

    const tiles = new Map<string, TileHeights>();
    const queue = pickEvenly([...wanted], MAX_TILES).filter((key) => {
      const cached = cache.get(key);
      if (cached) tiles.set(key, cached);
      return !cached;
    });

    const timeout = new AbortController();
    const stop = (): void => timeout.abort();
    const timer = setTimeout(stop, timeoutMs);
    signal.addEventListener('abort', stop);
    const stopped = new Promise<void>((done) => {
      timeout.signal.addEventListener('abort', () => done());
    });

    const work = async (): Promise<void> => {
      for (let key = queue.shift(); key && !timeout.signal.aborted; key = queue.shift()) {
        try {
          tiles.set(key, await loadTile(tileUrl(key), timeout.signal));
        } catch {
          // A tile that fails leaves its stretch unknown
        }
      }
    };
    await Promise.race([Promise.all(Array.from({ length: MAX_PARALLEL }, work)), stopped]);
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
    signal.throwIfAborted();

    for (const [key, tile] of tiles) {
      cache.delete(key);
      cache.set(key, tile);
    }
    for (const key of cache.keys()) {
      if (cache.size <= MAX_CACHED_TILES) break;
      cache.delete(key);
    }
    return px.map((x, i) => heightAt(tiles, x, py[i] ?? Number.NaN));
  }

  return { load };
}

/** Web Mercator position in pixels of the whole world at `TILE_ZOOM`. */
function toPixel(lat: number, lon: number): [number, number] {
  const world = TILE_SIZE * 2 ** TILE_ZOOM;
  const sin = Math.sin((lat * Math.PI) / 180);
  const x = ((lon + 180) / 360) * world;
  const y = (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * world;
  return [x, y];
}

function tileKey(x: number, y: number): string {
  return `${Math.floor(x / TILE_SIZE)}/${Math.floor(y / TILE_SIZE)}`;
}

function tileUrl(key: string): string {
  return (TERRARIUM_TILES[0] ?? '')
    .replace('{z}', String(TILE_ZOOM))
    .replace('{x}/{y}', key);
}

function pickEvenly<T>(items: readonly T[], max: number): T[] {
  if (items.length <= max) return [...items];
  return Array.from({ length: max }, (_, i) => items[Math.floor((i * items.length) / max)]!);
}

/** Interpolates between the four pixels around a position. A pixel holds the height at its centre. */
function heightAt(tiles: ReadonlyMap<string, TileHeights>, x: number, y: number): number {
  const home = tiles.get(tileKey(x, y));
  if (!home) return Number.NaN;
  const x0 = Math.floor(x - 0.5);
  const y0 = Math.floor(y - 0.5);
  const shareX = x - 0.5 - x0;
  const shareY = y - 0.5 - y0;

  const pixel = (col: number, row: number): number => {
    let tile = tiles.get(tileKey(col, row));
    if (!tile) {
      // Beyond the edge of the last tile: repeat its border
      tile = home;
      const left = Math.floor(x / TILE_SIZE) * TILE_SIZE;
      const top = Math.floor(y / TILE_SIZE) * TILE_SIZE;
      col = Math.min(left + TILE_SIZE - 1, Math.max(left, col));
      row = Math.min(top + TILE_SIZE - 1, Math.max(top, row));
    }
    return tile[(row % TILE_SIZE) * TILE_SIZE + (col % TILE_SIZE)] ?? Number.NaN;
  };

  return (
    (pixel(x0, y0) * (1 - shareX) + pixel(x0 + 1, y0) * shareX) * (1 - shareY) +
    (pixel(x0, y0 + 1) * (1 - shareX) + pixel(x0 + 1, y0 + 1) * shareX) * shareY
  );
}

/** Heights from the red, green and blue of a Terrarium tile. An impossible height is unknown. */
export function decodeTerrarium(rgba: ArrayLike<number>): TileHeights {
  const heights = new Float32Array(rgba.length / 4);
  for (let i = 0; i < heights.length; i++) {
    const r = rgba[i * 4] ?? 0;
    const g = rgba[i * 4 + 1] ?? 0;
    const b = rgba[i * 4 + 2] ?? 0;
    const height = r * 256 + g + b / 256 - 32768;
    heights[i] = height >= MIN_HEIGHT_M && height <= MAX_HEIGHT_M ? height : Number.NaN;
  }
  return heights;
}

async function fetchTile(url: string, signal: AbortSignal): Promise<TileHeights> {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
  // The colours are numbers here, so nothing may adjust them
  const image = await createImageBitmap(await response.blob(), {
    colorSpaceConversion: 'none',
    premultiplyAlpha: 'none',
  });
  const canvas = document.createElement('canvas');
  canvas.width = TILE_SIZE;
  canvas.height = TILE_SIZE;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('No 2D canvas');
  ctx.drawImage(image, 0, 0);
  image.close();
  return decodeTerrarium(ctx.getImageData(0, 0, TILE_SIZE, TILE_SIZE).data);
}
