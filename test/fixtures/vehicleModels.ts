/** Shared helpers of the car model tests. */
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { SampleFrame } from '../../src/core/interpolator.ts';
import type { ResolvedVehicleSpecs } from '../../src/core/vehicleSpecs.ts';
import type { PublicModelManifest } from '../../src/ui/vehicleRigFactory.ts';

export const MODELS_DIR = new URL('../../public/models/', import.meta.url);

export const manifest = JSON.parse(
  readFileSync(new URL('manifest.json', MODELS_DIR), 'utf8'),
) as PublicModelManifest;

export function readModelFile(file: string): Uint8Array {
  return new Uint8Array(readFileSync(new URL(file, MODELS_DIR)));
}

export async function loadModelScene(file: string): Promise<THREE.Object3D> {
  const bytes = readModelFile(file);
  return (await new GLTFLoader().parseAsync(bytes.slice().buffer, '')).scene;
}

export const SPECS: ResolvedVehicleSpecs = {
  id: 25374,
  name: 'Test Car',
  curbMassKg: 1400,
  payloadKg: 100,
  grossMassKg: 1500,
  powerHp: 180,
  wheelbaseL: 2.7,
  trackF: 1.6,
  trackR: 1.5,
  cgHeight: 0.54,
  frontWeightRatio: 0.6,
  frontRollShare: 0.6,
  maxSteerRad: 0.6,
  tireSize: '205/55 R16',
  tireRadiusM: 0.316,
  surfaceGrip: 0.95,
  geometrySource: 'estimated',
};

export function makeFrame(overrides: Partial<SampleFrame> = {}): SampleFrame {
  return {
    t: 0,
    lat: 41.172,
    lon: -8.5485,
    x: 0,
    y: 0,
    speedMs: 0,
    ax: 0,
    ay: 0,
    az: 9.80665,
    omegaZ: 0,
    yaw: 0,
    steerRad: 0,
    rollRad: 0,
    pitchRad: 0,
    fzFL: 4000,
    fzFR: 4000,
    fzRL: 3355,
    fzRR: 3355,
    kammIndex: 0,
    roadGradePct: 0,
    distM: 0,
    gpsValid: true,
    isGap: false,
    isTunnelDr: false,
    isSlip: false,
    ...overrides,
  };
}

/** A minimal car model in glTF axes: wheelbase 2.4, tracks 1.4 and wheel radius 0.3. */
export function makeModelScene(): THREE.Group {
  const scene = new THREE.Group();
  const chassis = new THREE.Mesh(
    new THREE.BoxGeometry(1.6, 1.0, 3.8),
    new THREE.MeshStandardMaterial(),
  );
  chassis.geometry.translate(0, 0.8, 0);
  chassis.name = 'chassis';
  scene.add(chassis);

  const wheelGeometry = new THREE.BoxGeometry(0.2, 0.6, 0.6);
  const wheelMaterial = new THREE.MeshStandardMaterial();
  for (const [name, x, z] of [
    ['wheel_FL', 0.7, 1.2],
    ['wheel_FR', -0.7, 1.2],
    ['wheel_RL', 0.7, -1.2],
    ['wheel_RR', -0.7, -1.2],
  ] as const) {
    const wheel = new THREE.Mesh(wheelGeometry, wheelMaterial);
    wheel.name = name;
    wheel.position.set(x, 0.3, z);
    scene.add(wheel);
  }
  return scene;
}
