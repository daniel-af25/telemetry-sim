/**
 * Issue #79: paint color, reflections and shadow of the main car (`src/ui/carLook.ts`).
 *
 * Run:
 *   npx vitest run test/ui/carLook.test.ts
 */
import * as THREE from 'three';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createSkyTexture } from '../../src/ui/carLook.ts';
import { loadCarLook, PAINT_COLORS, saveCarLook } from '../../src/ui/carLookPanel.ts';
import type { VehicleRig } from '../../src/ui/vehicleRig.ts';
import { createVehicleRigFactory } from '../../src/ui/vehicleRigFactory.ts';
import { loadModelScene, makeFrame, manifest, SPECS } from '../fixtures/vehicleModels.ts';

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const RED = '#b0121b';

type Material = THREE.MeshPhysicalMaterial;

function meshes(car: THREE.Object3D): THREE.Mesh[] {
  const found: THREE.Mesh[] = [];
  car.traverse((obj) => {
    if (obj instanceof THREE.Mesh) found.push(obj);
  });
  return found;
}

/** The materials of the parts of a model, by name. */
function materials(car: THREE.Object3D): Map<string, Material> {
  return new Map(
    meshes(car)
      .map((mesh) => mesh.material as Material)
      .filter((material) => material.name !== '')
      .map((material) => [material.name, material]),
  );
}

const colors = (car: THREE.Object3D) =>
  Object.fromEntries([...materials(car)].map(([name, { color }]) => [name, color.getHex()]));

let shared: THREE.Object3D;
let factory: ReturnType<typeof createVehicleRigFactory>;
beforeEach(async () => {
  shared = await loadModelScene('vehicles/sedan.glb');
  factory = createVehicleRigFactory({
    baseUrl: '/',
    fetchJson: async () => manifest,
    loadScene: async () => shared,
  });
});

async function show(look?: { ghost?: boolean }): Promise<VehicleRig> {
  const rig = factory(SPECS, undefined, look);
  rig.updatePose(makeFrame(), SPECS);
  await settle();
  expect(rig.getObject3D().getObjectByName('model_body')).toBeDefined();
  return rig;
}

const shadowOf = (rig: VehicleRig) => rig.getObject3D().getObjectByName('contact_shadow');

describe('paint color', () => {
  it('changes only the paint, only on that car, and can go back', async () => {
    const original = colors(shared);
    const main = await show();
    const other = await show();
    const ghost = await show({ ghost: true });
    const ghostColors = colors(ghost.getObject3D());
    expect(colors(main.getObject3D())).toEqual(original);

    main.setLook!({ paint: RED, effects: true });

    const red = new THREE.Color(RED).getHex();
    expect(red).not.toBe(original.paint);
    expect(colors(main.getObject3D())).toEqual({ ...original, paint: red });
    expect(colors(other.getObject3D())).toEqual(original);
    expect(colors(ghost.getObject3D())).toEqual(ghostColors);
    expect(colors(shared)).toEqual(original);

    main.setLook!({ paint: null, effects: true });
    expect(colors(main.getObject3D())).toEqual(original);
  });

  it('is on the simple car and stays when the model arrives', async () => {
    const rig = factory(SPECS);
    rig.setLook!({ paint: RED, effects: false });
    const paint = () => colors(rig.getObject3D()).paint;
    expect(paint()).toBe(new THREE.Color(RED).getHex());

    rig.updatePose(makeFrame(), SPECS);
    await settle();
    expect(rig.getObject3D().getObjectByName('model_body')).toBeDefined();
    expect(paint()).toBe(new THREE.Color(RED).getHex());
    expect(shadowOf(rig)!.visible).toBe(false);
  });
});

describe('shadow and reflections', () => {
  it('are on by default, and off restores the finish of the file', async () => {
    const rig = await show();
    const paint = () => materials(rig.getObject3D()).get('paint')!;
    const file = materials(shared).get('paint')!;
    expect(shadowOf(rig)!.visible).toBe(true);
    expect(paint().clearcoat).toBeGreaterThan(0.5);
    const glass = materials(rig.getObject3D()).get('glass')!;
    expect(glass.roughness).toBeLessThan(materials(shared).get('glass')!.roughness);

    rig.setLook!({ paint: null, effects: false });
    expect(shadowOf(rig)!.visible).toBe(false);
    expect(paint()).toMatchObject({
      clearcoat: 0,
      metalness: file.metalness,
      roughness: file.roughness,
    });
  });

  it('put the shadow flat on the ground, around the car, while the body leans', async () => {
    const rig = await show();
    rig.updatePose(makeFrame({ rollRad: 0.1, pitchRad: 0.05 }), SPECS);
    const car = rig.getObject3D();
    car.updateMatrixWorld(true);
    const shadow = new THREE.Box3().setFromObject(shadowOf(rig)!);
    const body = new THREE.Box3().setFromObject(car.getObjectByName('model_body')!);

    expect(shadow.min.z).toBeCloseTo(0);
    expect(shadow.max.z).toBeCloseTo(0);
    expect(shadow.min.x).toBeLessThan(body.min.x);
    expect(shadow.max.x).toBeGreaterThan(body.max.x);
    expect(shadow.min.y).toBeLessThan(body.min.y);
    expect(shadow.max.y).toBeGreaterThan(body.max.y);
  });

  it('are not on the ghost', async () => {
    const ghost = await show({ ghost: true });
    expect(shadowOf(ghost)).toBeUndefined();
    expect(ghost.setLook).toBeDefined();
    ghost.setLook!({ paint: RED, effects: true });
    expect(colors(ghost.getObject3D()).paint).not.toBe(new THREE.Color(RED).getHex());
  });

  it('reflect a sky that is brighter than the ground', () => {
    const { data, width, height } = createSkyTexture().image as {
      data: Uint16Array;
      width: number;
      height: number;
    };
    const brightness = (row: number) =>
      THREE.DataUtils.fromHalfFloat(data[row * width * 4 + 1] ?? Number.NaN);
    const [ground, horizon, zenith] = [0, height / 2, height - 1].map(brightness);
    expect(ground).toBeLessThan(zenith!);
    expect(zenith).toBeLessThan(horizon!);
  });
});

it('frees all that is its own over many car changes, and nothing that is shared', async () => {
  const freed = new Map<THREE.EventDispatcher<{ dispose: object }>, number>();
  const track = (car: THREE.Object3D) => {
    const things = new Set(meshes(car).flatMap(({ geometry, material }) => [geometry, material]));
    for (const thing of things as Set<THREE.Material>) {
      freed.set(thing, 0);
      thing.addEventListener('dispose', () => freed.set(thing, freed.get(thing)! + 1));
    }
    return [...things] as THREE.Material[];
  };
  const originals = track(shared);

  for (let i = 0; i < 5; i++) {
    const rig = await show();
    const own = track(rig.getObject3D()).filter((thing) => !originals.includes(thing));
    expect(own.some((thing) => thing.name === 'paint')).toBe(true);
    rig.dispose();
    for (const thing of own) expect(freed.get(thing)).toBeGreaterThan(0);
  }
  for (const thing of originals) expect(freed.get(thing)).toBe(0);
});

describe('the choice in the browser', () => {
  it('is remembered', () => {
    const saved = new Map<string, string>();
    const storage = () => ({
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => void saved.set(key, value),
    });
    expect(loadCarLook(storage)).toEqual({ paint: null, effects: true });
    for (const { paint } of PAINT_COLORS) {
      saveCarLook(storage, { paint, effects: false });
      expect(loadCarLook(storage)).toEqual({ paint, effects: false });
    }
  });

  it('falls back to the default when it is unreadable or storage is blocked', () => {
    const fallback = { paint: null, effects: true };
    for (const text of ['{', '7', 'null', '{"paint":"url(x)","effects":"no"}']) {
      expect(loadCarLook(() => ({ getItem: () => text }))).toEqual(fallback);
    }
    const blocked = vi.fn(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    expect(loadCarLook(blocked)).toEqual(fallback);
    expect(() => saveCarLook(blocked, fallback)).not.toThrow();
  });
});
