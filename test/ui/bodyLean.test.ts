/**
 * Issue #80: the lean that is drawn on the map and in the labs (`src/ui/bodyLean.ts`).
 *
 * Run:
 *   npx vitest run test/ui/bodyLean.test.ts
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { resolveVehicleSpecs } from '../../src/core/vehicleSpecs.ts';
import { formatLean, MAX_ROLL_RAD, shownLean } from '../../src/ui/bodyLean.ts';
import { createGltfVehicleRig, readVehicleModel } from '../../src/ui/gltfVehicleRig.ts';
import { loadModelScene, makeFrame, manifest } from '../fixtures/vehicleModels.ts';

/** The labs accept up to 8, the slider up to 6. */
const MAX_EXAGGERATION = 8;
const car = (bodyStyle: string) => resolveVehicleSpecs({ body_style: bodyStyle });
const suv = car('SUV (Sports Utility Vehicle)');
const coupe = car('Coupé (two-door)');

/** A corner at `g`, with the lean of a car. */
const corner = (specs: typeof suv, g: number) =>
  makeFrame({ rollRad: g * specs.rollRadPerG!, pitchRad: g * specs.pitchRadPerG! });

describe('shownLean', () => {
  it('is exact for a gentle drive', () => {
    expect(shownLean({ rollRad: 0.01, pitchRad: -0.003 }, 4)).toEqual({
      rollRad: 0.04,
      pitchRad: -0.012,
      limited: false,
    });
  });

  it('never reaches the limit, keeps the direction and still tells an SUV from a coupé', () => {
    for (const g of [0.2, 0.5, 1]) {
      const [high, low] = [suv, coupe].map((specs) =>
        shownLean(corner(specs, g), 6),
      ) as [ReturnType<typeof shownLean>, ReturnType<typeof shownLean>];
      expect(high.rollRad).toBeGreaterThan(low.rollRad);
      expect(high.pitchRad / high.rollRad).toBeCloseTo(suv.pitchRadPerG! / suv.rollRadPerG!);
      expect(high.rollRad).toBeLessThan(MAX_ROLL_RAD);
    }
    const left = shownLean({ rollRad: 0.1, pitchRad: 0.05 }, 6);
    const right = shownLean({ rollRad: -0.1, pitchRad: -0.05 }, 6);
    expect([right.rollRad, right.pitchRad]).toEqual([-left.rollRad, -left.pitchRad]);
  });

  for (const entry of manifest.models) {
    it(`${entry.id}: no tire comes out through the body at the largest exaggeration`, async () => {
      const specs = car(entry.bodyStyles[0]!);
      const model = readVehicleModel(await loadModelScene(entry.file));
      const rig = createGltfVehicleRig(model, specs);
      const root = rig.getObject3D();
      const body: THREE.Mesh[] = [];
      root.getObjectByName('model_body')!.traverse((obj) => {
        if (obj instanceof THREE.Mesh) body.push(obj);
      });
      const ray = new THREE.Raycaster();
      const down = new THREE.Vector3(0, 0, -1);

      for (const [roll, pitch] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1]] as const) {
        const { rollRad, pitchRad } = corner(specs, 1);
        rig.updatePose(makeFrame({ rollRad: roll * rollRad, pitchRad: pitch * pitchRad }), specs, {
          exaggerate: MAX_EXAGGERATION,
        });
        root.updateMatrixWorld(true);
        for (const id of ['FL', 'FR', 'RL', 'RR']) {
          const tire = new THREE.Box3().setFromObject(
            root.getObjectByName(`model_wheel_${id}`)!,
            true,
          );
          const top = tire.getCenter(new THREE.Vector3()).setZ(5);
          ray.set(top, down);
          const [skin] = ray.intersectObjects(body, false);
          expect(skin!.point.z, `${id} ${roll} ${pitch}`).toBeGreaterThan(tire.max.z);
        }
      }
    });
  }
});

it('writes the estimated angles without exaggeration', () => {
  expect(formatLean({ rollRad: Math.PI / 90, pitchRad: -Math.PI / 180 })).toBe(
    'roll +2.00° · pitch -1.00°',
  );
});
