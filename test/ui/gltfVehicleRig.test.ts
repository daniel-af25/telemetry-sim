/**
 * Issue #24: the `.glb` rig stands, faces and moves like the procedural rig.
 *
 * Run:
 *   npx vitest run test/ui/gltfVehicleRig.test.ts
 */
import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import {
  createGltfVehicleRig,
  disposeVehicleModel,
  readVehicleModel,
} from '../../src/ui/gltfVehicleRig.ts';
import { createProceduralVehicleRig, type VehicleRig } from '../../src/ui/vehicleRig.ts';
import {
  loadModelScene,
  makeFrame,
  makeModelScene,
  manifest,
  SPECS,
} from '../fixtures/vehicleModels.ts';

const lr = SPECS.wheelbaseL * SPECS.frontWeightRatio;
const lf = SPECS.wheelbaseL - lr;
const WHEELS = [
  ['FL', lf, SPECS.trackF / 2],
  ['FR', lf, -SPECS.trackF / 2],
  ['RL', -lr, SPECS.trackR / 2],
  ['RR', -lr, -SPECS.trackR / 2],
] as const;

function node(rig: VehicleRig, name: string): THREE.Object3D {
  const found = rig.getObject3D().getObjectByName(name);
  if (!found) throw new Error(`No node ${name}`);
  return found;
}

/** Box of a node in the rig frame (ISO 8855). */
function boxOf(rig: VehicleRig, name: string): THREE.Box3 {
  rig.getObject3D().updateMatrixWorld(true);
  return new THREE.Box3().setFromObject(node(rig, name), true);
}

/** Mean position along the car of the lamp vertices that pass the color test. */
function meanLampX(rig: VehicleRig, isColor: (c: THREE.Color) => boolean): number {
  rig.getObject3D().updateMatrixWorld(true);
  const point = new THREE.Vector3();
  const color = new THREE.Color();
  let sum = 0;
  let count = 0;
  node(rig, 'model_body').traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const material = obj.material as THREE.MeshStandardMaterial;
    if (material.name !== 'lights') return;
    expect(material.vertexColors).toBe(true);
    const positions = obj.geometry.getAttribute('position');
    const colors = obj.geometry.getAttribute('color');
    for (let i = 0; i < positions.count; i++) {
      if (!isColor(color.fromBufferAttribute(colors, i))) continue;
      sum += point.fromBufferAttribute(positions, i).applyMatrix4(obj.matrixWorld).x;
      count++;
    }
  });
  expect(count).toBeGreaterThan(0);
  return sum / count;
}

describe('gltfVehicleRig', () => {
  for (const entry of manifest.models) {
    it(`${entry.id}: headlamps in front, red lamps behind, tires on the ground at the car's wheels`, async () => {
      const model = readVehicleModel(await loadModelScene(entry.file));
      const rig = createGltfVehicleRig(model, SPECS);

      // Blue-gray is only on the headlamps (white and amber are on both ends of some models)
      expect(meanLampX(rig, (c) => c.b > 0.25 && c.r < 0.3)).toBeGreaterThan(1);
      expect(meanLampX(rig, (c) => c.r > 0.2 && c.g < 0.1 && c.b < 0.1)).toBeLessThan(-1);
      for (const [id, x, y] of WHEELS) {
        const box = boxOf(rig, `model_wheel_${id}`);
        const center = box.getCenter(new THREE.Vector3());
        expect(center.x).toBeCloseTo(x, 3);
        expect(center.y).toBeCloseTo(y, 3);
        expect(center.z).toBeCloseTo(SPECS.tireRadiusM, 3);
        expect(box.min.z).toBeCloseTo(0, 2);
      }
      // The body is longer than wide and clear of the ground
      const body = boxOf(rig, 'model_body');
      const size = body.getSize(new THREE.Vector3());
      expect(size.x).toBeGreaterThan(size.y * 1.5);
      expect(body.min.z).toBeGreaterThan(0.1);
      // The acceleration arrows stay above the roof
      expect(node(rig, 'accel_arrow_lon').position.z).toBeGreaterThan(body.max.z);
    });
  }

  it('puts the left wheels at +Y and the front wheels at +X', () => {
    const rig = createGltfVehicleRig(readVehicleModel(makeModelScene()), SPECS);

    for (const [id, x, y] of WHEELS) {
      expect(node(rig, `knuckle_${id}`).position.x).toBeCloseTo(x);
      expect(node(rig, `knuckle_${id}`).position.y).toBeCloseTo(y);
    }
  });

  it('keeps the real dimensions of an exact model, with arrows and discs at its wheels', () => {
    const rig = createGltfVehicleRig(readVehicleModel(makeModelScene()), SPECS, { exact: true });
    const front = 2.4 * (1 - SPECS.frontWeightRatio);

    expect(node(rig, 'model_body').scale.toArray()).toEqual([1, 1, 1]);
    expect(node(rig, 'knuckle_FL').position.x).toBeCloseTo(front);
    expect(node(rig, 'knuckle_RR').position.x).toBeCloseTo(front - 2.4);
    expect(node(rig, 'knuckle_FL').position.y).toBeCloseTo(0.7);
    expect(node(rig, 'knuckle_FL').position.z).toBeCloseTo(0.3);

    const discs = node(rig, 'force_vectors').children.filter(
      (child) => child instanceof THREE.Mesh && child.geometry instanceof THREE.CircleGeometry,
    );
    expect(discs.map((disc) => [disc.position.x, disc.position.y])).toEqual(
      (['FL', 'FR', 'RL', 'RR'] as const).map((id) => {
        const { x, y } = node(rig, `knuckle_${id}`).position;
        return [x, y];
      }),
    );
  });

  it('moves like the procedural rig on the same frame, at any exaggeration', () => {
    const rig = createGltfVehicleRig(readVehicleModel(makeModelScene()), SPECS);
    const reference = createProceduralVehicleRig(SPECS);
    const frame = makeFrame({ steerRad: 0.3, rollRad: 0.02, pitchRad: -0.01, speedMs: 10 });

    for (const exaggerate of [1, 4, 8]) {
      for (const car of [rig, reference]) car.updatePose(frame, SPECS, { dtSec: 0.1, exaggerate });
      for (const name of ['chassis', 'knuckle_FL', 'knuckle_RL', 'wheel_FL', 'wheel_RR']) {
        expect(node(rig, name).rotation.toArray()).toEqual(node(reference, name).rotation.toArray());
      }
      expect(node(rig, 'chassis').position.z).toBeCloseTo(node(reference, 'chassis').position.z);
      expect(rig.getWheelSpinRad()).toBeCloseTo(reference.getWheelSpinRad());
    }
  });

  it('tilts only the body: a left turn lowers its right side, braking lowers its nose', () => {
    const rig = createGltfVehicleRig(readVehicleModel(makeModelScene()), SPECS);
    const corner = (x: number, y: number): number => {
      rig.getObject3D().updateMatrixWorld(true);
      return new THREE.Vector3(x, y, 0).applyMatrix4(node(rig, 'chassis').matrixWorld).z;
    };
    const wheelZ = boxOf(rig, 'model_wheel_FR').min.z;

    rig.updatePose(makeFrame({ rollRad: 0.03 }), SPECS);
    expect(corner(0, -1)).toBeLessThan(corner(0, 1));
    rig.updatePose(makeFrame({ pitchRad: 0.03 }), SPECS);
    expect(corner(2, 0)).toBeLessThan(corner(-2, 0));
    expect(boxOf(rig, 'model_wheel_FR').min.z).toBeCloseTo(wheelZ);
  });

  it('shares the meshes of a model, so disposing one car does not break the next', () => {
    const scene = makeModelScene();
    const model = readVehicleModel(scene);
    const geometry = (model.chassis as THREE.Mesh).geometry;
    const freed = vi.fn();
    geometry.addEventListener('dispose', freed);

    createGltfVehicleRig(model, SPECS).dispose();
    const next = createGltfVehicleRig(model, SPECS);

    expect(freed).not.toHaveBeenCalled();
    expect(boxOf(next, 'model_body').isEmpty()).toBe(false);
    // The source scene is left as it was loaded
    expect(scene.getObjectByName('wheel_FL')!.position.z).toBe(1.2);

    next.dispose();
    disposeVehicleModel(model);
    expect(freed).toHaveBeenCalledOnce();
  });

  it('refuses a file that is not a car model', () => {
    const scene = makeModelScene();
    scene.remove(scene.getObjectByName('wheel_RR')!);

    expect(() => readVehicleModel(scene)).toThrow(/wheel_RR/);
  });
});
