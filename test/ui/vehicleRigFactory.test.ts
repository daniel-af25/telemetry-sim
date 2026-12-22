/**
 * Issue #24: which model a car gets, and how it replaces the simple car.
 *
 * Run:
 *   npx vitest run test/ui/vehicleRigFactory.test.ts
 */
import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ResolvedVehicleSpecs } from '../../src/core/vehicleSpecs.ts';
import type { VehicleRig } from '../../src/ui/vehicleRig.ts';
import {
  chooseVehicleModel,
  createVehicleRigFactory,
  type VehicleRigFactoryOptions,
} from '../../src/ui/vehicleRigFactory.ts';
import { makeFrame, makeModelScene, manifest, SPECS } from '../fixtures/vehicleModels.ts';

const URLS = { models: '/app/models/', localModels: '/app/local-models/' };
const LOCAL = { '25374': 'my-car.glb' };

/** Lets every pending load settle. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function hasModel(rig: VehicleRig): boolean {
  return rig.getObject3D().getObjectByName('model_body') !== undefined;
}

/** A car of a body style, without a local model. */
function car(bodyStyle: string) {
  return { ...SPECS, id: 1, bodyStyle };
}

function makeFactory(options: Partial<VehicleRigFactoryOptions> = {}) {
  const fetchJson = vi.fn(async (url: string): Promise<unknown> =>
    url.endsWith('local-models/manifest.json') ? {} : manifest,
  );
  const loadScene = vi.fn(async (_url: string): Promise<THREE.Object3D> => makeModelScene());
  const factory = createVehicleRigFactory({
    baseUrl: '/app/',
    fetchJson,
    loadScene,
    ...options,
  });
  return { factory, fetchJson, loadScene };
}

/** Creates a rig and gives it a pose, which starts the load. */
function show(
  factory: ReturnType<typeof makeFactory>['factory'],
  specs: ResolvedVehicleSpecs = car('Van'),
) {
  const onLoaded = vi.fn();
  const rig = factory(specs, onLoaded);
  rig.updatePose(makeFrame({ steerRad: 0.2 }), specs, { exaggerate: 2, showForceVectors: true });
  return { rig, onLoaded };
}

afterEach(() => vi.restoreAllMocks());

describe('chooseVehicleModel', () => {
  const choose = (
    specs: { id?: number; bodyStyle?: string },
    local: Record<string, string> | null = LOCAL,
    urls: Parameters<typeof chooseVehicleModel>[3] = URLS,
  ) => chooseVehicleModel(specs, manifest, local, urls);

  it('takes the local model of the exact car first', () => {
    expect(choose({ id: 25374, bodyStyle: 'Hatchback' })).toEqual({
      url: '/app/local-models/my-car.glb',
      exact: true,
    });
  });

  it('takes the generic model of the body style next', () => {
    for (const model of manifest.models) {
      for (const bodyStyle of model.bodyStyles) {
        expect(choose({ id: 1, bodyStyle })).toEqual({
          url: `/app/models/vehicles/${model.id}.glb`,
          exact: false,
        });
      }
    }
  });

  it('takes the sedan when the body style is unknown', () => {
    for (const bodyStyle of [undefined, '', 'Limousine']) {
      expect(choose({ bodyStyle })?.url).toBe('/app/models/vehicles/sedan.glb');
    }
  });

  it('ignores local models where there are none, as in a build', () => {
    const choice = choose({ id: 25374, bodyStyle: 'Hatchback' }, LOCAL, { models: URLS.models });

    expect(choice?.url).toBe('/app/models/vehicles/hatchback.glb');
  });

  it('keeps the simple car without a list of models', () => {
    expect(chooseVehicleModel({ id: 1 }, null, null, URLS)).toBeNull();
  });
});

describe('createVehicleRigFactory', () => {
  it('shows the simple car, then swaps in the model with the same pose', async () => {
    const { factory, fetchJson, loadScene } = makeFactory();
    const rig = factory(car('Van'));
    expect(fetchJson).not.toHaveBeenCalled();
    expect(rig.getObject3D().getObjectByName('knuckle_FL')).toBeDefined();

    const onLoaded = vi.fn();
    const shown = factory(car('Van'), onLoaded);
    shown.updatePose(makeFrame({ steerRad: 0.2 }), car('Van'), { showForceVectors: true });
    expect(hasModel(shown)).toBe(false);
    await settle();

    expect(hasModel(shown)).toBe(true);
    expect(onLoaded).toHaveBeenCalledOnce();
    expect(shown.getObject3D().children).toHaveLength(1);
    expect(shown.getObject3D().getObjectByName('knuckle_FL')!.rotation.z).toBe(0.2);
    expect(shown.getObject3D().getObjectByName('force_vectors')!.visible).toBe(true);
    expect(loadScene).toHaveBeenCalledExactlyOnceWith('/app/models/vehicles/van.glb');
  });

  it('asks for the local models only when it has an address for them', async () => {
    const build = makeFactory();
    show(build.factory);
    await settle();
    expect(build.fetchJson.mock.calls).toEqual([['/app/models/manifest.json']]);

    const development = makeFactory({
      localModelsUrl: URLS.localModels,
      fetchJson: vi.fn(async (url: string) =>
        url.includes('local-models') ? LOCAL : manifest,
      ),
    });
    show(development.factory, { ...SPECS, id: 25374 });
    await settle();
    expect(development.loadScene).toHaveBeenCalledExactlyOnceWith('/app/local-models/my-car.glb');
  });

  it('never shows the car of a rig that was replaced while loading', async () => {
    const pending: ((scene: THREE.Object3D) => void)[] = [];
    const { factory } = makeFactory({
      loadScene: () => new Promise<THREE.Object3D>((resolve) => pending.push(resolve)),
    });
    const van = show(factory, car('Van'));
    await settle();
    van.rig.dispose();
    const coupe = show(factory, car('Coupé (two-door)'));
    await settle();

    pending[1]!(makeModelScene());
    await settle();
    pending[0]!(makeModelScene());
    await settle();

    expect(hasModel(coupe.rig)).toBe(true);
    expect(hasModel(van.rig)).toBe(false);
    expect(van.onLoaded).not.toHaveBeenCalled();
  });

  it('keeps the simple car when the network fails, and tries again with the next car', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const loadScene = vi
      .fn<(url: string) => Promise<THREE.Object3D>>()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockImplementation(async () => makeModelScene());
    const { factory } = makeFactory({ loadScene });

    const first = show(factory);
    await settle();
    expect(hasModel(first.rig)).toBe(false);
    expect(first.rig.getObject3D().getObjectByName('knuckle_FL')!.rotation.z).toBe(0.2);
    expect(warn).toHaveBeenCalledOnce();

    const second = show(factory);
    await settle();
    expect(hasModel(second.rig)).toBe(true);
  });

  it('keeps the simple car without the list of models, or with a file that is no car', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const offline = makeFactory({
      fetchJson: async () => {
        throw new TypeError('Failed to fetch');
      },
    });
    const wrong = makeFactory({ loadScene: async () => new THREE.Group() });
    const rigs = [show(offline.factory), show(wrong.factory)];
    await settle();

    for (const { rig } of rigs) expect(hasModel(rig)).toBe(false);
    expect(offline.loadScene).not.toHaveBeenCalled();
  });

  it('loads a model once, and frees it only with the factory', async () => {
    const scene = makeModelScene();
    const freed = vi.fn();
    (scene.getObjectByName('chassis') as THREE.Mesh).geometry.addEventListener('dispose', freed);
    const loadScene = vi.fn(async () => scene);
    const { factory } = makeFactory({ loadScene });

    const first = show(factory);
    await settle();
    first.rig.dispose();
    const second = show(factory);
    await settle();

    expect(loadScene).toHaveBeenCalledOnce();
    expect(hasModel(second.rig)).toBe(true);
    second.rig.dispose();
    expect(freed).not.toHaveBeenCalled();

    factory.dispose();
    await settle();
    expect(freed).toHaveBeenCalledOnce();
  });
});

describe('ghost look', () => {
  const materialsOf = (rig: VehicleRig): THREE.Material[] => {
    const materials: THREE.Material[] = [];
    rig.getObject3D().traverse((obj) => {
      if (obj instanceof THREE.Mesh) materials.push(...[obj.material].flat());
    });
    return materials;
  };

  it('makes the ghost translucent and leaves the main car as it was', async () => {
    const scene = makeModelScene();
    const shared = (scene.getObjectByName('chassis') as THREE.Mesh)
      .material as THREE.MeshStandardMaterial;
    const color = shared.color.getHex();
    const { factory } = makeFactory({ loadScene: async () => scene });

    const main = show(factory).rig;
    const ghost = factory(car('Van'), undefined, { ghost: true });
    for (const material of materialsOf(ghost)) expect(material.transparent).toBe(true);
    ghost.updatePose(makeFrame(), car('Van'));
    await settle();

    expect(hasModel(ghost)).toBe(true);
    for (const material of materialsOf(ghost)) {
      expect(material.transparent).toBe(true);
      expect(material.opacity).toBeLessThan(0.6);
    }
    expect(materialsOf(main)).toContain(shared);
    expect(materialsOf(ghost)).not.toContain(shared);
    expect(shared).toMatchObject({ transparent: false, opacity: 1 });
    expect(shared.color.getHex()).toBe(color);
  });

  it('frees only what is its own', async () => {
    const scene = makeModelScene();
    const chassis = scene.getObjectByName('chassis') as THREE.Mesh;
    const freedShared = vi.fn();
    chassis.geometry.addEventListener('dispose', freedShared);
    (chassis.material as THREE.Material).addEventListener('dispose', freedShared);
    const { factory } = makeFactory({ loadScene: async () => scene });

    const main = show(factory).rig;
    const ghost = factory(car('Van'), undefined, { ghost: true });
    ghost.updatePose(makeFrame(), car('Van'));
    await settle();

    const own = materialsOf(ghost).find((m) => m instanceof THREE.MeshStandardMaterial)!;
    const freedOwn = vi.fn();
    own.addEventListener('dispose', freedOwn);
    ghost.dispose();
    expect(freedOwn).toHaveBeenCalledOnce();
    main.dispose();
    expect(freedShared).not.toHaveBeenCalled();
  });
});
