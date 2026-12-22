/**
 * Camera pitch in 2D and 3D (issue #47), and the car above every map (`src/ui/threeLayer.ts`).
 *
 * Run:
 *   npx vitest run test/ui/threeLayer.test.ts
 */
import type * as maplibregl from 'maplibre-gl';
import * as THREE from 'three';
import { expect, it, vi } from 'vitest';
import type { SampleFrame } from '../../src/core/interpolator.ts';
import { resolveVehicleSpecs } from '../../src/core/vehicleSpecs.ts';
import {
  createThreeVehicleLayer,
  placeCameraAtEye,
  placeCarOnTop,
} from '../../src/ui/threeLayer.ts';
import { createProceduralVehicleRig } from '../../src/ui/vehicleRig.ts';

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

it('puts the car above the background of a new map, with the ghost over it', () => {
  // What a style change leaves: the cars first, below every layer of the new map
  const order = ['car', 'offline-background', 'telemetry-ribbon-line'];
  const map = {
    getLayer: (id: string) => (order.includes(id) ? { id } : undefined),
    addLayer: ({ id }: { id: string }) => order.push(id),
    moveLayer: (id: string) => order.push(...order.splice(order.indexOf(id), 1)),
  } as unknown as maplibregl.Map;
  const layer = (id: string) => ({ id }) as maplibregl.CustomLayerInterface;
  for (let i = 0; i < 2; i++) {
    placeCarOnTop(map, layer('car'));
    placeCarOnTop(map, layer('ghost'));
    expect(order).toEqual(['offline-background', 'telemetry-ribbon-line', 'car', 'ghost']);
  }
});

it('finds the eye in a map matrix without moving anything on the screen', () => {
  const view = new THREE.PerspectiveCamera(40, 1.5, 1, 500);
  view.position.set(-12, 7, 5);
  view.lookAt(0, 0, 1);
  view.updateMatrixWorld();
  const mvp = view.projectionMatrix.clone().multiply(view.matrixWorldInverse);
  const camera = new THREE.Camera();

  placeCameraAtEye(camera, mvp);

  expect(camera.position.distanceTo(view.position)).toBeLessThan(1e-6);
  const point = new THREE.Vector3(2, -1, 0.5);
  const seen = point
    .clone()
    .applyMatrix4(camera.matrixWorldInverse)
    .applyMatrix4(camera.projectionMatrix);
  expect(seen.distanceTo(point.clone().applyMatrix4(mvp))).toBeLessThan(1e-9);
});

it('gives every new car the chosen look', () => {
  const setLook = vi.fn();
  const chosen = { paint: '#164a9c', effects: false };
  const three = createThreeVehicleLayer({
    initialSpecs: specs,
    initialLook: { paint: null, effects: true },
    rigFactory: (carSpecs) => ({ ...createProceduralVehicleRig(carSpecs), setLook }),
  });
  expect(setLook).toHaveBeenLastCalledWith({ paint: null, effects: true });

  three.setLook(chosen);
  expect(setLook).toHaveBeenCalledTimes(2);
  three.setSpecs(specs);
  expect(setLook).toHaveBeenCalledTimes(3);
  expect(setLook).toHaveBeenLastCalledWith(chosen);
});
