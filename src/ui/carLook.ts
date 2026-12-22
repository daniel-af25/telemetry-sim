/**
 * Paint color, reflections and contact shadow of the main car.
 *
 * The materials of a model are shared by every car made from it, so a car gets its own copies of the
 * ones that change. The files are never changed. The ghost has its own look and uses none of this.
 *
 * Tests:
 *   npx vitest run test/ui/carLook.test.ts
 */
import * as THREE from 'three';

export interface CarLook {
  /** `#rrggbb`, or `null` for the color of the model. */
  paint: string | null;
  /** Contact shadow and reflections. */
  effects: boolean;
}

export const DEFAULT_CAR_LOOK: CarLook = { paint: null, effects: true };

type Finish = Partial<
  Pick<
    THREE.MeshPhysicalMaterial,
    'metalness' | 'roughness' | 'clearcoat' | 'clearcoatRoughness' | 'envMapIntensity'
  >
>;

/** The files are matte, made for a scene without anything to reflect. */
const REFLECTIVE_FINISH = new Map<string, Finish>([
  ['paint', { metalness: 0.35, roughness: 0.6, clearcoat: 0.9, clearcoatRoughness: 0.06 }],
  ['glass', { metalness: 0, roughness: 0.05 }],
  ['rim', { metalness: 0.75, roughness: 0.3 }],
  ['lights', { roughness: 0.2 }],
]);

const SHADOW_MARGIN_M = 0.8;

/** Draws a rounded box that is dark under the car and fades out around it. */
function createContactShadow(body: THREE.Box3): THREE.Mesh {
  const size = body.getSize(new THREE.Vector3());
  const center = body.getCenter(new THREE.Vector3());
  const material = new THREE.ShaderMaterial({
    uniforms: { halfSize: { value: new THREE.Vector2(size.x / 2, size.y / 2) } },
    vertexShader: /* glsl */ `
      varying vec2 vPosition;
      void main() {
        vPosition = position.xy;
        vec4 seen = modelViewMatrix * vec4(position, 1.0);
        // Closer to the eye along the same line of sight: it looks the same, but the uneven terrain
        // no longer cuts through it
        seen.xyz *= 1.0 - min(0.5, 0.01 + 1.5 / length(modelViewMatrix[3].xyz));
        gl_Position = projectionMatrix * seen;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec2 halfSize;
      varying vec2 vPosition;
      void main() {
        const float radius = 0.45;
        vec2 q = abs(vPosition) - halfSize + radius;
        float outside = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - radius;
        float core = 0.7 * (1.0 - smoothstep(-0.3, 0.25, outside));
        float halo = 0.4 * (1.0 - smoothstep(-0.3, 0.75, outside));
        gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0 - (1.0 - core) * (1.0 - halo));
      }`,
    // Only darkens the map. Not `transparent`, which would draw it after the car and over the wheels
    blending: THREE.CustomBlending,
    blendSrc: THREE.ZeroFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.ZeroFactor,
    blendDstAlpha: THREE.OneFactor,
    depthWrite: false,
  });
  const shadow = new THREE.Mesh(
    new THREE.PlaneGeometry(size.x + 2 * SHADOW_MARGIN_M, size.y + 2 * SHADOW_MARGIN_M),
    material,
  );
  shadow.name = 'contact_shadow';
  shadow.position.set(center.x, center.y, 0);
  shadow.renderOrder = -1;
  return shadow;
}

export interface CarLookControl {
  set(look: CarLook): void;
  /** Frees the copies and the shadow, never the shared originals. */
  dispose(): void;
}

/** Gives a car, before its first pose, its own paint and finish. `body` is its suspended part. */
export function applyCarLook(car: THREE.Object3D, body: THREE.Object3D): CarLookControl {
  const copies = new Map<
    THREE.Material,
    { copy: THREE.MeshPhysicalMaterial; color: THREE.Color; matte: Required<Finish> }
  >();
  const toOwn = (material: THREE.Material): THREE.Material => {
    if (!(material instanceof THREE.MeshStandardMaterial)) return material;
    if (!REFLECTIVE_FINISH.has(material.name)) return material;
    let own = copies.get(material);
    if (!own) {
      const copy = new THREE.MeshPhysicalMaterial();
      THREE.MeshStandardMaterial.prototype.copy.call(copy, material);
      copy.defines = { STANDARD: '', PHYSICAL: '' };
      const { metalness, roughness, envMapIntensity } = material;
      own = {
        copy,
        color: material.color.clone(),
        matte: { metalness, roughness, envMapIntensity, clearcoat: 0, clearcoatRoughness: 0 },
      };
      copies.set(material, own);
    }
    return own.copy;
  };
  car.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const material = obj.material as THREE.Material | THREE.Material[];
    obj.material = Array.isArray(material) ? material.map(toOwn) : toOwn(material);
  });

  car.updateMatrixWorld(true);
  const shadow = createContactShadow(new THREE.Box3().setFromObject(body));
  car.add(shadow);

  return {
    set({ paint, effects }) {
      shadow.visible = effects;
      for (const { copy, color, matte } of copies.values()) {
        Object.assign(copy, matte, effects ? REFLECTIVE_FINISH.get(copy.name) : {});
        if (copy.name !== 'paint') continue;
        if (paint === null) copy.color.copy(color);
        else copy.color.set(paint);
      }
    },
    dispose() {
      for (const { copy } of copies.values()) copy.dispose();
      shadow.removeFromParent();
      shadow.geometry.dispose();
      (shadow.material as THREE.Material).dispose();
    },
  };
}

const SKY_WIDTH = 256;
const SKY_HEIGHT = 128;

/**
 * What the car reflects: a ground, a bright horizon and a sky, as an equirectangular image made
 * here, so that nothing is downloaded. Its sides differ a little, which makes reflections move
 * when the car turns.
 */
export function createSkyTexture(): THREE.DataTexture {
  const ground = new THREE.Color(0.06, 0.06, 0.07);
  const horizon = new THREE.Color(1.05, 1.02, 0.98);
  const zenith = new THREE.Color(0.31, 0.35, 0.42);
  const color = new THREE.Color();
  const data = new Uint16Array(SKY_WIDTH * SKY_HEIGHT * 4);

  for (let row = 0; row < SKY_HEIGHT; row++) {
    // From straight down (-1) to straight up (+1)
    const height = Math.sin(((row + 0.5) / SKY_HEIGHT - 0.5) * Math.PI);
    for (let column = 0; column < SKY_WIDTH; column++) {
      const azimuth = (column / SKY_WIDTH) * 2 * Math.PI;
      if (height < 0) {
        color.lerpColors(ground, horizon, 0.25 * Math.exp(height * 14));
      } else {
        color.lerpColors(horizon, zenith, 1 - Math.exp(-height * 3.5));
        color.multiplyScalar(1 + 0.3 * Math.cos(azimuth) * (1 - height));
      }
      const at = (row * SKY_WIDTH + column) * 4;
      data[at] = THREE.DataUtils.toHalfFloat(color.r);
      data[at + 1] = THREE.DataUtils.toHalfFloat(color.g);
      data[at + 2] = THREE.DataUtils.toHalfFloat(color.b);
      data[at + 3] = THREE.DataUtils.toHalfFloat(1);
    }
  }

  const texture = new THREE.DataTexture(
    data,
    SKY_WIDTH,
    SKY_HEIGHT,
    THREE.RGBAFormat,
    THREE.HalfFloatType,
  );
  texture.mapping = THREE.EquirectangularReflectionMapping;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.wrapS = THREE.RepeatWrapping;
  texture.needsUpdate = true;
  return texture;
}
