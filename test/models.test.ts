/**
 * Issue #24: every published car model, and nothing but the approved ones, plus the lossless
 * indexing that made them smaller.
 *
 * Run:
 *   npx vitest run test/models.test.ts
 */
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  assertSameGeometry,
  indexGlb,
  readCorners,
  readElements,
  readGlb,
  writeGlb,
  type Glb,
} from '../scripts/indexModel.ts';
import { loadModelScene, manifest, MODELS_DIR, readModelFile } from './fixtures/vehicleModels.ts';

const APPROVED = [
  'convertible',
  'coupe',
  'hatchback',
  'pickup',
  'sedan',
  'suv',
  'van',
  'wagon',
];
const PARTS = ['chassis', 'wheel_FL', 'wheel_FR', 'wheel_RL', 'wheel_RR'];
const MATERIALS = ['glass', 'lights', 'paint', 'rim', 'tire', 'trim'];
/** Every non-empty `body_style` of the catalog. */
const CATALOG_BODY_STYLES = [
  'Hatchback',
  'SUV (Sports Utility Vehicle)',
  'Wagon (station wagon, estate, combi, touring)',
  'Coupé (two-door)',
  'Van',
  'Convertible (spider/spyder, cabrio/cabriolet, drop/open/soft top)',
  'Truck',
];

interface ModelJson {
  scene: number;
  scenes: { nodes: number[] }[];
  nodes: {
    name: string;
    translation?: number[];
    rotation?: number[];
    scale?: number[];
    matrix?: number[];
    children?: number[];
  }[];
  materials: {
    name: string;
    pbrMetallicRoughness: { metallicFactor: number; roughnessFactor: number };
  }[];
}

describe('published car models', () => {
  it('holds exactly the manifest, the credits and the eight approved files', () => {
    const files = readdirSync(fileURLToPath(MODELS_DIR), { recursive: true })
      .map((path) => String(path).replaceAll('\\', '/'))
      .sort();

    expect(files).toEqual(
      [
        'CREDITS.md',
        'manifest.json',
        'vehicles',
        ...APPROVED.map((id) => `vehicles/${id}.glb`),
      ].sort(),
    );
    expect(manifest.models.map((model) => model.id).sort()).toEqual(APPROVED);
    for (const model of manifest.models) {
      expect(model.file).toBe(`vehicles/${model.id}.glb`);
    }
  });

  it('covers every body style of the catalog, with the sedan for the empty one', () => {
    const styles = manifest.models.flatMap((model) => model.bodyStyles);

    expect(styles.sort()).toEqual(['', ...CATALOG_BODY_STYLES].sort());
    expect(manifest.fallback).toBe('sedan');
    expect(manifest.models.find((model) => model.id === 'sedan')?.bodyStyles).toEqual(['']);
  });

  for (const entry of manifest.models) {
    describe(entry.id, () => {
      const glb = readGlb(readModelFile(entry.file));
      const json = glb.json as unknown as ModelJson;

      it('has the five parts side by side, each wheel only translated', () => {
        const roots = json.scenes[json.scene]!.nodes.map((index) => json.nodes[index]!);

        expect(roots.map((node) => node.name)).toEqual(PARTS);
        expect(json.nodes).toHaveLength(PARTS.length);
        for (const node of roots) {
          expect(node.children ?? node.rotation ?? node.scale ?? node.matrix).toBeUndefined();
        }
        expect(roots[0]!.translation).toBeUndefined();
      });

      it('stands on the ground with the front towards +Z and matches the manifest', async () => {
        const scene = await loadModelScene(entry.file);
        const box = new THREE.Box3().setFromObject(scene, true);
        const wheel = (name: string) => scene.getObjectByName(name)!;
        const { wheelbaseM, trackFrontM, trackRearM, wheelRadiusM } = entry;

        expect(Math.abs(box.min.y)).toBeLessThan(0.005);
        for (const name of PARTS.slice(1)) {
          const bottom = new THREE.Box3().setFromObject(wheel(name), true).min.y;
          expect(Math.abs(bottom)).toBeLessThan(0.005);
          expect(wheel(name).position.y).toBeCloseTo(wheelRadiusM, 2);
        }
        for (const [name, x, z] of [
          ['wheel_FL', trackFrontM / 2, wheelbaseM / 2],
          ['wheel_FR', -trackFrontM / 2, wheelbaseM / 2],
          ['wheel_RL', trackRearM / 2, -wheelbaseM / 2],
          ['wheel_RR', -trackRearM / 2, -wheelbaseM / 2],
        ] as const) {
          expect(wheel(name).position.x).toBeCloseTo(x, 2);
          expect(wheel(name).position.z).toBeCloseTo(z, 2);
        }

        const size = box.getSize(new THREE.Vector3());
        expect(size.z).toBeGreaterThan(3.5);
        expect(size.z).toBeLessThan(5.6);
        expect(size.x).toBeGreaterThan(1.7);
        expect(size.x).toBeLessThan(2.3);
        expect(size.y).toBeGreaterThan(1.2);
        expect(size.y).toBeLessThan(2.1);
      });

      it('has the six materials, no textures, and vertex colors on the lights', () => {
        expect(json.materials.map((material) => material.name).sort()).toEqual(MATERIALS);
        for (const { pbrMetallicRoughness: pbr } of json.materials) {
          expect(pbr.metallicFactor).toBeLessThanOrEqual(0.3);
          expect(pbr.roughnessFactor).toBeGreaterThanOrEqual(0.4);
          expect(pbr.roughnessFactor).toBeLessThanOrEqual(0.7);
        }
        for (const key of ['images', 'textures', 'extensionsUsed', 'cameras', 'animations']) {
          expect(glb.json[key]).toBeUndefined();
        }
        const lights = json.materials.findIndex((material) => material.name === 'lights');
        const primitives = glb.json.meshes.flatMap((mesh) => mesh.primitives);
        for (const primitive of primitives.filter((p) => p.material === lights)) {
          expect(primitive.attributes['COLOR_0']).toBeDefined();
        }
      });

      it('is indexed, within the size and triangle limits', () => {
        const primitives = glb.json.meshes.flatMap((mesh) => mesh.primitives);
        expect(primitives.every((primitive) => primitive.indices !== undefined)).toBe(true);
        expect(readModelFile(entry.file).byteLength).toBeLessThan(1_000_000);

        // The wheel mesh is drawn four times
        const triangles = glb.json.meshes.map(
          (mesh) => mesh.primitives.reduce((sum, p) => sum + readCorners(glb, p).length, 0) / 3,
        );
        expect(triangles[0]! + 4 * triangles[1]!).toBeLessThanOrEqual(60_000);
      });
    });
  }
});

describe('indexModel', () => {
  /** The unindexed form of a model: one vertex per triangle corner. */
  function expand(glb: Glb): Glb {
    const accessors: Glb['json']['accessors'] = [];
    const bufferViews: Glb['json']['bufferViews'] = [];
    const chunks: number[] = [];
    const meshes = glb.json.meshes.map((mesh) => ({
      ...mesh,
      primitives: mesh.primitives.map((primitive) => {
        const corners = readCorners(glb, primitive);
        const attributes: Record<string, number> = {};
        for (const [name, index] of Object.entries(primitive.attributes)) {
          const values = readElements(glb, index);
          const byteOffset = chunks.length;
          for (const vertex of corners) chunks.push(...values[vertex]!);
          bufferViews.push({ buffer: 0, byteOffset, byteLength: chunks.length - byteOffset });
          attributes[name] = accessors.length;
          accessors.push({
            ...glb.json.accessors[index]!,
            bufferView: bufferViews.length - 1,
            count: corners.length,
          });
        }
        return { attributes, material: primitive.material };
      }),
    }));
    return {
      json: { ...glb.json, meshes, accessors, bufferViews, buffers: [{ byteLength: chunks.length }] },
      bin: Uint8Array.from(chunks),
    };
  }

  it('merges identical vertices without changing a triangle, normal or color', () => {
    const published = readGlb(readModelFile('vehicles/hatchback.glb'));
    const unindexed = expand(published);
    const indexed = readGlb(writeGlb(indexGlb(unindexed)));

    expect(() => assertSameGeometry(unindexed, indexed)).not.toThrow();
    expect(() => assertSameGeometry(published, indexed)).not.toThrow();
    expect(writeGlb(indexed).byteLength).toBeLessThan(writeGlb(unindexed).byteLength * 0.6);
  });

  it('notices a changed color', () => {
    const published = readGlb(readModelFile('vehicles/hatchback.glb'));
    const changed = readGlb(writeGlb(published));
    const primitive = changed.json.meshes
      .flatMap((mesh) => mesh.primitives)
      .find((p) => p.attributes['COLOR_0'] !== undefined)!;
    const first = readElements(changed, primitive.attributes['COLOR_0']!)[0]!;
    first[0] = first[0]! ^ 1;

    expect(() => assertSameGeometry(published, changed)).toThrow(/COLOR_0/);
  });
});
