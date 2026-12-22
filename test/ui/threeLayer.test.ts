/**
 * Camera pitch in 2D and 3D (`src/ui/threeLayer.ts`, issue #47).
 *
 * Run:
 *   npx vitest run test/ui/threeLayer.test.ts
 */
import type * as maplibregl from 'maplibre-gl';
import { expect, it, vi } from 'vitest';
import type { SampleFrame } from '../../src/core/interpolator.ts';
import { resolveVehicleSpecs } from '../../src/core/vehicleSpecs.ts';
import { createThreeVehicleLayer } from '../../src/ui/threeLayer.ts';

vi.mock('three', async (importOriginal) => ({
  ...(await importOriginal<typeof import('three')>()),
  WebGLRenderer: class {},
}));

const specs = resolveVehicleSpecs(null, null, null);
const frame = {
  lat: 41.16,
  lon: -8.62,
  yaw: 0.4,
  speedMs: 12,
  steerRad: 0,
  rollRad: 0,
  pitchRad: 0,
} as SampleFrame;

it('keeps the chase and top cameras flat in 2D, and tilts chase again in 3D', () => {
  const pitches: Array<number | undefined> = [];
  const move = (options: { pitch?: number }) => pitches.push(options.pitch);
  const map = {
    getCanvas: () => ({}),
    on() {},
    triggerRepaint() {},
    jumpTo: move,
    easeTo: move,
  } as unknown as maplibregl.Map;

  const three = createThreeVehicleLayer({ initialSpecs: specs });
  three.layer.onAdd?.(map, {} as WebGL2RenderingContext);

  three.set3DMode(false);
  three.updateFrame(frame, specs);
  three.setCameraMode('topdown');
  three.updateFrame(frame, specs);
  three.setCameraMode('chase');
  three.updateFrame(frame, specs);
  expect(pitches).toEqual([0, 0, 0, 0, 0]);

  three.set3DMode(true);
  three.updateFrame(frame, specs);
  expect(pitches.at(-1)).toBe(62);
});
