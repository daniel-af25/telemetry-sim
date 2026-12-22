/**
 * Issue #73 — terrain heights along a route (src/ui/terrainHeights.ts). No test uses the network.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RoutePoints } from '../../src/core/slopeValidation.ts';
import {
  createTerrainHeights,
  decodeTerrarium,
  mayRequestTerrain,
  type LoadTile,
} from '../../src/ui/terrainHeights.ts';

const TILE = 360 / 2 ** 13;

/** Points along the equator, `tilesApart` tiles from each other. */
function route(count: number, tilesApart: number): RoutePoints {
  return {
    distM: Float64Array.from({ length: count }, (_, i) => i * 20),
    lat: new Float64Array(count).fill(-0.001),
    lon: Float64Array.from({ length: count }, (_, i) => (i + 0.5) * tilesApart * TILE),
    segment: new Int32Array(count),
  };
}

const flatTile = (height: number) => new Float32Array(256 * 256).fill(height);
const never = new AbortController().signal;

afterEach(() => vi.unstubAllGlobals());

describe('decodeTerrarium', () => {
  it('reads heights and refuses impossible ones', () => {
    // 128 * 256 + 100 + 128 / 256 - 32768 = 100.5; black is -32768 m
    const heights = decodeTerrarium([128, 100, 128, 255, 0, 0, 0, 255]);
    expect(heights[0]).toBeCloseTo(100.5, 6);
    expect(heights[1]).toBeNaN();
  });
});

describe('createTerrainHeights', () => {
  it('loads each tile of the route once and never again', async () => {
    const loadTile = vi.fn<LoadTile>(async () => flatTile(70));
    const heights = createTerrainHeights(loadTile);
    const points = route(40, 0.1);
    expect(Array.from(await heights.load(points, never))).toEqual(new Array(40).fill(70));
    expect(loadTile).toHaveBeenCalledTimes(4);
    expect(loadTile.mock.calls[0]?.[0]).toMatch(/\/terrarium\/13\/4096\/4096\.png$/);
    await heights.load(points, never);
    expect(loadTile).toHaveBeenCalledTimes(4);
  });

  it('interpolates between pixels, also across two tiles', async () => {
    // Height is the column number, counted from the first tile
    const loadTile: LoadTile = async (url) => {
      const first = (Number(url.split('/').at(-2)) - 4096) * 256;
      return Float32Array.from({ length: 256 * 256 }, (_, i) => first + (i % 256));
    };
    const points = route(200, 0.01);
    const result = await createTerrainHeights(loadTile).load(points, never);
    result.forEach((h, i) => {
      const column = (i + 0.5) * 2.56 - 0.5;
      if (column < 0 || column > 511) return;
      expect(h).toBeCloseTo(column, 3);
    });
  });

  it('limits the number of tiles and spreads them over the route', async () => {
    const loadTile = vi.fn<LoadTile>(async () => flatTile(5));
    const result = await createTerrainHeights(loadTile).load(route(500, 1), never);
    expect(loadTile).toHaveBeenCalledTimes(48);
    const known = Array.from(result.keys()).filter((i) => Number.isFinite(result[i]));
    expect(known).toHaveLength(48);
    expect(known.at(-1)).toBeGreaterThan(480);
  });

  it('asks for nothing without a known position', async () => {
    const loadTile = vi.fn<LoadTile>(async () => flatTile(5));
    const points = route(3, 1);
    points.lat.fill(Number.NaN);
    const result = await createTerrainHeights(loadTile).load(points, never);
    expect(result.every(Number.isNaN)).toBe(true);
    expect(loadTile).not.toHaveBeenCalled();
  });

  it('leaves the stretch of a failed tile unknown and asks for it again next time', async () => {
    let failing = true;
    const loadTile = vi.fn<LoadTile>(async (url) => {
      if (failing && url.includes('/4097/')) throw new Error('404');
      return flatTile(9);
    });
    const heights = createTerrainHeights(loadTile);
    expect(Array.from(await heights.load(route(3, 1), never))).toEqual([9, Number.NaN, 9]);
    failing = false;
    expect(Array.from(await heights.load(route(3, 1), never))).toEqual([9, 9, 9]);
    expect(loadTile).toHaveBeenCalledTimes(4);
  });

  it('goes on with what arrived when tiles are too slow', async () => {
    const loadTile: LoadTile = (url) =>
      url.includes('/4096/') && url.includes('/4096/4096')
        ? Promise.resolve(flatTile(3))
        : new Promise(() => {});
    const result = await createTerrainHeights(loadTile, 20).load(route(2, 1), never);
    expect(Array.from(result)).toEqual([3, Number.NaN]);
  });

  it('stops when the trip is replaced', async () => {
    const run = new AbortController();
    const signals: AbortSignal[] = [];
    const loadTile: LoadTile = (_, signal) => {
      signals.push(signal);
      return new Promise(() => {});
    };
    const pending = createTerrainHeights(loadTile).load(route(20, 1), run.signal);
    run.abort();
    await expect(pending).rejects.toThrow();
    expect(signals).toHaveLength(4);
    expect(signals.every((s) => s.aborted)).toBe(true);
  });
});

describe('mayRequestTerrain', () => {
  it('contacts no provider for an offline map or without a network', () => {
    vi.stubGlobal('navigator', { onLine: true });
    expect(mayRequestTerrain('dark')).toBe(true);
    expect(mayRequestTerrain('offline')).toBe(false);
    vi.stubGlobal('navigator', { onLine: false });
    expect(mayRequestTerrain('dark')).toBe(false);
  });
});
