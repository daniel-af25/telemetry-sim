/**
 * Offline start, unreachable map servers, the offline map and the 2D pitch of `createMapView`
 * (`src/ui/mapView.ts`, issues #34, #47 and #58), against a fake MapLibre map.
 *
 * Run:
 *   npx vitest run test/ui/mapViewOffline.test.ts
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Listener = (event: unknown) => void;
type Style = string | { sources: Record<string, unknown>; layers: unknown[] };

const fake = vi.hoisted(() => ({ maps: [] as unknown[] }));

vi.mock('maplibre-gl', () => {
  class FakeMap {
    listeners = new Map<string, Listener[]>();
    sources: Record<string, unknown> = {};
    layers = new Set<string>();
    /** Sources with a tile on its way. */
    loading = new Set<string>();
    /** Everything the map was told to load, as JSON. */
    asked: string[] = [];
    pitch: number;
    maxPitch: number;
    terrain: unknown = null;

    constructor(options: { style: Style; pitch: number; maxPitch: number }) {
      this.pitch = options.pitch;
      this.maxPitch = options.maxPitch;
      this.setStyle(options.style);
      fake.maps.push(this);
    }
    setStyle(style: Style) {
      this.asked.push(JSON.stringify(style));
      this.sources = typeof style === 'string' ? {} : { ...style.sources };
      this.layers.clear();
    }
    on(type: string, listener: Listener) {
      this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
    }
    fire(type: string, event: unknown = {}) {
      for (const listener of this.listeners.get(type) ?? []) listener(event);
    }
    getStyle() {
      return { sources: this.sources };
    }
    addSource(id: string, source: unknown) {
      this.asked.push(JSON.stringify(source));
      this.sources[id] = source;
    }
    getSource(id: string) {
      return this.sources[id];
    }
    isSourceLoaded(id: string) {
      return !this.loading.has(id);
    }
    addLayer(layer: { id: string }) {
      this.layers.add(layer.id);
    }
    getLayer(id: string) {
      return this.layers.has(id) ? { id } : undefined;
    }
    setTerrain(terrain: unknown) {
      this.terrain = terrain;
    }
    setMaxPitch(maxPitch: number) {
      this.maxPitch = maxPitch;
      this.pitch = Math.min(this.pitch, maxPitch);
    }
    easeTo(options: { pitch?: number }) {
      this.pitch = Math.min(options.pitch ?? this.pitch, this.maxPitch);
    }
    getZoom() {
      return 15;
    }
    hasImage() {
      return false;
    }
    addControl() {}
    setLayoutProperty() {}
    setLight() {}
    setSky() {}
    remove() {}
  }
  class Control {}
  return {
    Map: FakeMap,
    NavigationControl: Control,
    ScaleControl: Control,
    setWorkerUrl() {},
  };
});

interface FakeMapApi {
  sources: Record<string, unknown>;
  loading: Set<string>;
  asked: string[];
  pitch: number;
  maxPitch: number;
  terrain: unknown;
  fire(type: string, event?: unknown): void;
}

const { createMapView } = await import('../../src/ui/mapView.ts');

let online = true;

function create(options: Parameters<typeof createMapView>[1] = {}) {
  const onStatusChange = vi.fn();
  const view = createMapView({} as HTMLElement, { onStatusChange, ...options });
  return { view, onStatusChange, map: fake.maps.at(-1) as FakeMapApi };
}

beforeEach(() => {
  vi.useFakeTimers();
  online = true;
  vi.stubGlobal('navigator', {
    get onLine() {
      return online;
    },
  });
  vi.stubGlobal('document', {
    createElement: () => ({ getContext: () => null }),
  });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('starting without a network', () => {
  it('shows the offline map without calling back while it is being created', () => {
    online = false;
    const { view, map, onStatusChange } = create({ initialBasemap: 'dark' });
    expect(onStatusChange).not.toHaveBeenCalled();
    expect(view.getBasemap()).toBe('offline');

    map.fire('style.load');
    expect(map.asked.join()).not.toContain('http');
  });

  it('goes back to an online map when the user chooses one', () => {
    online = false;
    const { view, map, onStatusChange } = create();
    map.fire('style.load');
    online = true;
    view.setBasemap('dark');
    expect(view.getBasemap()).toBe('dark');
    expect(map.asked.at(-1)).toContain('cartocdn');
    expect(onStatusChange).toHaveBeenLastCalledWith('ok');
  });
});

describe('servers that do not answer', () => {
  /** The satellite map with its style, and tiles on their way. */
  function createSatellite() {
    const created = create();
    created.view.setBasemap('satellite');
    created.map.fire('style.load');
    created.onStatusChange.mockClear();
    const { map } = created;
    map.loading.add('esri-satellite');
    return {
      ...created,
      tileArrives: (sourceId = 'esri-satellite') => map.fire('sourcedata', { sourceId, tile: {} }),
      tileFails: () =>
        map.fire('error', { sourceId: 'esri-satellite', error: new Error('Failed to fetch') }),
      tileIsRequested: () =>
        map.fire('sourcedataloading', { sourceId: 'esri-satellite', tile: {} }),
    };
  }

  it('falls back when the style never arrives', () => {
    const { view, onStatusChange } = create();
    vi.advanceTimersByTime(5000);
    expect(view.getBasemap()).toBe('offline');
    expect(onStatusChange.mock.calls).toEqual([['offline']]);
  });

  it('never replaces a slow or silent map, but says so until a tile arrives', () => {
    const { view, onStatusChange, tileArrives } = createSatellite();
    vi.advanceTimersByTime(4900);
    expect(onStatusChange).not.toHaveBeenCalled();
    vi.advanceTimersByTime(600_000);
    // The terrain and the trip are not the map
    tileArrives('terrarium-dem');
    tileArrives('telemetry-vehicle-src');
    expect(view.getBasemap()).toBe('satellite');
    expect(onStatusChange.mock.calls).toEqual([['slow']]);
    tileArrives();
    expect(onStatusChange.mock.calls).toEqual([['slow'], ['ok']]);
  });

  it('keeps the map after a failed tile while others are loading', () => {
    const { view, onStatusChange, tileFails, tileArrives } = createSatellite();
    tileFails();
    vi.advanceTimersByTime(30_000);
    expect(view.getBasemap()).toBe('satellite');
    expect(onStatusChange).toHaveBeenLastCalledWith('slow');
    tileArrives();
    expect(onStatusChange).toHaveBeenLastCalledWith('ok');
  });

  it('falls back when every tile has failed', () => {
    const { view, map, onStatusChange, tileFails } = createSatellite();
    tileFails();
    expect(view.getBasemap()).toBe('satellite');
    map.loading.clear();
    tileFails();
    expect(view.getBasemap()).toBe('offline');
    expect(onStatusChange).toHaveBeenLastCalledWith('offline');
  });

  it('keeps a map that has shown a tile when the connection is lost', () => {
    const { view, map, onStatusChange, tileArrives, tileFails, tileIsRequested } =
      createSatellite();
    map.loading.clear();
    tileArrives();
    vi.advanceTimersByTime(60_000);
    expect(onStatusChange).not.toHaveBeenCalled();

    tileIsRequested();
    tileFails();
    vi.advanceTimersByTime(60_000);
    expect(view.getBasemap()).toBe('satellite');
    expect(onStatusChange.mock.calls).toEqual([['slow']]);
    tileIsRequested();
    tileArrives();
    expect(onStatusChange).toHaveBeenLastCalledWith('ok');
  });

  it('says nothing when a requested tile was not needed after all', () => {
    const { map, onStatusChange, tileArrives, tileIsRequested } = createSatellite();
    map.loading.clear();
    tileArrives();
    tileIsRequested();
    vi.advanceTimersByTime(60_000);
    expect(onStatusChange).not.toHaveBeenCalled();
  });

  it('can be tried again', () => {
    const { view, map } = create();
    vi.advanceTimersByTime(5000);
    view.setBasemap('dark');
    expect(view.getBasemap()).toBe('dark');
    map.fire('error', { error: new Error('Failed to fetch') });
    expect(view.getBasemap()).toBe('offline');
  });
});

describe('the offline map', () => {
  it('asks no provider for anything, in 3D too', () => {
    const { view, map } = create({ initial3D: true });
    map.fire('style.load');
    map.asked.length = 0;
    view.setBasemap('offline');
    map.fire('style.load');
    view.set3DMode(false);
    view.set3DMode(true);
    vi.advanceTimersByTime(60_000);
    expect(map.asked.length).toBeGreaterThan(0);
    expect(map.asked.join()).not.toContain('http');
    expect(map.terrain).toBeNull();
  });
});

describe('2D', () => {
  it('cannot be tilted, and 3D tilts the map again', () => {
    const { view, map } = create({ initial3D: true });
    map.fire('style.load');
    view.set3DMode(false);
    expect(map.pitch).toBe(0);
    expect(map.maxPitch).toBe(0);
    view.setBasemap('liberty');
    map.fire('style.load');
    expect(map.maxPitch).toBe(0);
    view.set3DMode(true);
    expect(map.pitch).toBe(65);
  });
});
