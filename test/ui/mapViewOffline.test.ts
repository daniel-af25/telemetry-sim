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
  asked: string[];
  pitch: number;
  maxPitch: number;
  terrain: unknown;
  fire(type: string, event?: unknown): void;
}

const { createMapView } = await import('../../src/ui/mapView.ts');

let online = true;
let hidden = false;
let onVisibilityChange = () => {};

function create(options: Parameters<typeof createMapView>[1] = {}) {
  const onStatusChange = vi.fn();
  const view = createMapView({} as HTMLElement, { onStatusChange, ...options });
  return { view, onStatusChange, map: fake.maps.at(-1) as FakeMapApi };
}

beforeEach(() => {
  vi.useFakeTimers();
  online = true;
  hidden = false;
  vi.stubGlobal('navigator', {
    get onLine() {
      return online;
    },
  });
  vi.stubGlobal('document', {
    get hidden() {
      return hidden;
    },
    createElement: () => ({ getContext: () => null }),
    addEventListener: (_type: string, listener: () => void) => {
      onVisibilityChange = listener;
    },
    removeEventListener() {},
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
  it('falls back when the style never arrives', () => {
    const { view, onStatusChange } = create();
    vi.advanceTimersByTime(5000);
    expect(view.getBasemap()).toBe('dark');
    expect(onStatusChange).toHaveBeenLastCalledWith('slow');
    vi.advanceTimersByTime(15_000);
    expect(view.getBasemap()).toBe('offline');
    expect(onStatusChange).toHaveBeenLastCalledWith('offline');
  });

  it('falls back when the style is there but no tile arrives', () => {
    const { view, map } = create();
    view.setBasemap('satellite');
    map.fire('style.load');
    map.fire('sourcedata', { sourceId: 'esri-satellite' });
    vi.advanceTimersByTime(20_000);
    expect(view.getBasemap()).toBe('offline');
  });

  it('keeps a slow map while anything online still arrives', () => {
    const { view, map, onStatusChange } = create();
    view.setBasemap('satellite');
    map.fire('style.load');
    for (let i = 0; i < 3; i++) {
      vi.advanceTimersByTime(15_000);
      map.fire('sourcedata', { sourceId: 'terrarium-dem', tile: {} });
    }
    expect(view.getBasemap()).toBe('satellite');
    expect(onStatusChange).toHaveBeenLastCalledWith('slow');
    map.fire('sourcedata', { sourceId: 'esri-satellite', tile: {} });
    expect(onStatusChange).toHaveBeenLastCalledWith('ok');
  });

  it('is not fooled by the tiles of the trip, which come from the app', () => {
    const { view, map } = create();
    view.setBasemap('satellite');
    map.fire('style.load');
    vi.advanceTimersByTime(15_000);
    map.fire('sourcedata', { sourceId: 'telemetry-vehicle-src', tile: {} });
    vi.advanceTimersByTime(5000);
    expect(view.getBasemap()).toBe('offline');
  });

  it('gives up sooner when a tile of the map fails, unless another one arrives', () => {
    const { view, map } = create();
    const fail = () => map.fire('error', { sourceId: 'esri-satellite', error: new Error('503') });
    view.setBasemap('satellite');
    map.fire('style.load');
    fail();
    vi.advanceTimersByTime(3000);
    map.fire('sourcedata', { sourceId: 'esri-satellite', tile: {} });
    vi.advanceTimersByTime(60_000);
    expect(view.getBasemap()).toBe('satellite');

    view.setBasemap('dark');
    view.setBasemap('satellite');
    map.fire('style.load');
    fail();
    vi.advanceTimersByTime(3000);
    fail();
    map.fire('sourcedata', { sourceId: 'terrarium-dem', tile: {} });
    vi.advanceTimersByTime(2000);
    expect(view.getBasemap()).toBe('offline');
  });

  it('keeps the map once a tile has arrived', () => {
    const { view, map } = create();
    view.setBasemap('satellite');
    map.fire('style.load');
    map.fire('sourcedata', { sourceId: 'esri-satellite', tile: {} });
    vi.advanceTimersByTime(60_000);
    expect(view.getBasemap()).toBe('satellite');
  });

  it('waits while the tab is in the background', () => {
    hidden = true;
    const { view } = create();
    vi.advanceTimersByTime(60_000);
    expect(view.getBasemap()).toBe('dark');
    hidden = false;
    onVisibilityChange();
    vi.advanceTimersByTime(20_000);
    expect(view.getBasemap()).toBe('offline');
  });

  it('can be tried again', () => {
    const { view, map } = create();
    vi.advanceTimersByTime(20_000);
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
