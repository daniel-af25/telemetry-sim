/**
 * `VehicleRig` drawn from a `.glb` car model, moved by the same skeleton as the procedural rig.
 *
 * A model has five sibling nodes: `chassis`, `wheel_FL`, `wheel_FR`, `wheel_RL` and `wheel_RR`, in
 * meters with glTF axes (+Y up, +Z front, +X left), tires at Y = 0 and the origin halfway between
 * the axles. Its geometry and materials are shared by every rig made from it.
 *
 * A generic model is stretched to the car's wheelbase, tracks and wheel radius. An exact model keeps
 * its own dimensions. This is only what is drawn: physics and scores use the specs.
 *
 * Tests:
 *   npx vitest run test/ui/gltfVehicleRig.test.ts
 */
import * as THREE from 'three';
import type { ResolvedVehicleSpecs } from '../core/vehicleSpecs.ts';
import {
  createRigSkeleton,
  resolveRigGeometry,
  WHEEL_IDS,
  type RigGeometry,
  type VehicleRig,
  type WheelId,
} from './vehicleRig.ts';

export interface VehicleModel {
  chassis: THREE.Object3D;
  wheels: Record<WheelId, THREE.Object3D>;
  wheelbaseM: number;
  trackFrontM: number;
  trackRearM: number;
  wheelRadiusM: number;
  heightM: number;
}

/** glTF (+X left, +Y up, +Z front) to ISO 8855 (+X front, +Y left, +Z up). */
const GLTF_TO_ISO = new THREE.Quaternion().setFromRotationMatrix(
  new THREE.Matrix4().makeBasis(
    new THREE.Vector3(0, 1, 0),
    new THREE.Vector3(0, 0, 1),
    new THREE.Vector3(1, 0, 0),
  ),
);

/** Finds the parts of a loaded model and measures it. Throws when it is not a car model. */
export function readVehicleModel(scene: THREE.Object3D): VehicleModel {
  const part = (name: string): THREE.Object3D => {
    const found = scene.getObjectByName(name);
    if (!found) throw new Error(`The model has no node named ${name}`);
    return found;
  };
  const wheels = {
    FL: part('wheel_FL'),
    FR: part('wheel_FR'),
    RL: part('wheel_RL'),
    RR: part('wheel_RR'),
  };
  const chassis = part('chassis');
  const { FL, FR, RL, RR } = wheels;
  const model: VehicleModel = {
    chassis,
    wheels,
    wheelbaseM: (FL.position.z + FR.position.z - RL.position.z - RR.position.z) / 2,
    trackFrontM: FL.position.x - FR.position.x,
    trackRearM: RL.position.x - RR.position.x,
    wheelRadiusM: FL.position.y,
    heightM: new THREE.Box3().setFromObject(chassis).max.y,
  };
  const sizes = [model.wheelbaseM, model.trackFrontM, model.trackRearM, model.wheelRadiusM];
  if (!sizes.every((size) => Number.isFinite(size) && size > 0)) {
    throw new Error('The wheels of the model are not where a car has them');
  }
  return model;
}

/** A copy of a model part, turned to ISO axes and placed at its own origin. */
function toIso(part: THREE.Object3D): THREE.Group {
  const copy = part.clone();
  copy.position.set(0, 0, 0);
  const turned = new THREE.Group();
  turned.quaternion.copy(GLTF_TO_ISO);
  turned.add(copy);
  return turned;
}

/** Where the wheels of the drawn car are: the car's own dimensions, or those of an exact model. */
function fitGeometry(
  model: VehicleModel,
  specs: ResolvedVehicleSpecs,
  exact: boolean,
): RigGeometry {
  const car = resolveRigGeometry(specs);
  if (!exact) return car;

  const lr = model.wheelbaseM * specs.frontWeightRatio;
  const wheelRadiusM = model.wheelRadiusM;
  return {
    ...car,
    lf: model.wheelbaseM - lr,
    lr,
    trackF: model.trackFrontM,
    trackR: model.trackRearM,
    wheelRadiusM,
    cgZ: Math.max(wheelRadiusM + 0.08, specs.cgHeight || 0.54),
  };
}

export function createGltfVehicleRig(
  model: VehicleModel,
  specs: ResolvedVehicleSpecs,
  { exact = false }: { exact?: boolean } = {},
): VehicleRig {
  const geometry = fitGeometry(model, specs, exact);
  const { lf, lr, trackF, trackR, wheelRadiusM, cgZ } = geometry;

  // The height of the body follows the wheels, so that they stay centered in their arches
  const scaleZ = wheelRadiusM / model.wheelRadiusM;
  const scaleX = (lf + lr) / model.wheelbaseM;
  const scaleY = (trackF + trackR) / (model.trackFrontM + model.trackRearM);

  const { rig, chassis, wheels } = createRigSkeleton({
    ...geometry,
    // Above the roof, which on a van is far higher than on the procedural car
    accelArrowZ: Math.max(cgZ + 0.72, model.heightM * scaleZ + 0.15),
  });

  const body = new THREE.Group();
  body.name = 'model_body';
  // The model's origin is halfway between the axles, on the ground; the rig's is at the CG
  body.position.set((lf - lr) / 2, 0, -cgZ);
  body.scale.set(scaleX, scaleY, scaleZ);
  body.add(toIso(model.chassis));
  chassis.add(body);

  const parts = [body];
  for (const id of WHEEL_IDS) {
    const wheel = new THREE.Group();
    wheel.name = `model_wheel_${id}`;
    wheel.scale.setScalar(scaleZ);
    wheel.add(toIso(model.wheels[id]));
    wheels[id].add(wheel);
    parts.push(wheel);
  }

  return {
    ...rig,
    dispose() {
      // The model's meshes are shared with other rigs and stay
      for (const part of parts) part.removeFromParent();
      rig.dispose();
    },
  };
}

/** Frees the geometry and materials that the rigs of a model share. */
export function disposeVehicleModel(model: VehicleModel): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();

  for (const part of [model.chassis, ...Object.values(model.wheels)]) {
    part.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      geometries.add(obj.geometry);
      for (const material of [obj.material].flat()) materials.add(material);
    });
  }

  for (const geometry of geometries) geometry.dispose();
  for (const material of materials) material.dispose();
}
