/**
 * Chooses the `.glb` model of a car and swaps it in when it has loaded.
 *
 * The first match wins: a local model of that exact car (development only), the generic model of its
 * body style, the fallback model (`sedan`) when the style is unknown, and the procedural rig.
 * The procedural rig is shown while a model loads, and stays when it cannot be loaded.
 *
 * Tests:
 *   npx vitest run test/ui/vehicleRigFactory.test.ts
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { SampleFrame } from '../core/interpolator.ts';
import type { ResolvedVehicleSpecs } from '../core/vehicleSpecs.ts';
import { applyCarLook, DEFAULT_CAR_LOOK } from './carLook.ts';
import {
  createGltfVehicleRig,
  disposeVehicleModel,
  readVehicleModel,
  type VehicleModel,
} from './gltfVehicleRig.ts';
import {
  applyGhostLook,
  createProceduralVehicleRig,
  type VehicleRig,
  type VehicleRigUpdateOptions,
} from './vehicleRig.ts';

/** `public/models/manifest.json`. The dimensions describe each file. */
export interface PublicModelManifest {
  /** Id of the model for an unknown body style. */
  fallback: string;
  models: {
    id: string;
    /** Path under `models/`. */
    file: string;
    /** Values of `body_style` in the vehicle catalog. */
    bodyStyles: string[];
    wheelbaseM: number;
    trackFrontM: number;
    trackRearM: number;
    wheelRadiusM: number;
  }[];
}

/** `local-models/manifest.json`: catalog id to file path under `local-models/`. */
export type LocalModelManifest = Record<string, string>;

export interface ModelChoice {
  url: string;
  /** The model of that very car, which keeps its own dimensions. */
  exact: boolean;
}

export function chooseVehicleModel(
  specs: Pick<ResolvedVehicleSpecs, 'id' | 'bodyStyle'>,
  publicManifest: PublicModelManifest | null,
  localManifest: LocalModelManifest | null,
  urls: { models: string; localModels?: string },
): ModelChoice | null {
  const localFile = specs.id === undefined ? undefined : localManifest?.[String(specs.id)];
  if (urls.localModels !== undefined && typeof localFile === 'string') {
    return { url: urls.localModels + encodeURI(localFile), exact: true };
  }

  const style = specs.bodyStyle ?? '';
  const models = Array.isArray(publicManifest?.models) ? publicManifest.models : [];
  const model =
    models.find((entry) => entry.bodyStyles.includes(style)) ??
    models.find((entry) => entry.id === publicManifest?.fallback);
  return model ? { url: urls.models + encodeURI(model.file), exact: false } : null;
}

export interface VehicleRigFactoryOptions {
  /** `import.meta.env.BASE_URL`. */
  baseUrl: string;
  /** Where the local models are. Set it in development only: a build has none. */
  localModelsUrl?: string;
  fetchJson?: (url: string) => Promise<unknown>;
  loadScene?: (url: string) => Promise<THREE.Object3D>;
}

export interface VehicleRigFactory {
  /** `ghost`: translucent, in its own color, which `setLook` does not change. */
  (
    specs: ResolvedVehicleSpecs,
    onModelLoaded?: () => void,
    look?: { ghost?: boolean },
  ): VehicleRig;
  /** Frees the cached models. */
  dispose(): void;
}

async function fetchJsonFile(url: string): Promise<unknown> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response.json();
}

async function loadGlbScene(url: string): Promise<THREE.Object3D> {
  return (await new GLTFLoader().loadAsync(url)).scene;
}

/** Loads each key once. A failure is forgotten, so that a later rig tries again. */
function loadOnce<T>(
  cache: Map<string, Promise<T>>,
  key: string,
  load: () => Promise<T>,
): Promise<T> {
  let cached = cache.get(key);
  if (!cached) {
    cached = load();
    cache.set(key, cached);
    cached.catch(() => cache.delete(key));
  }
  return cached;
}

export function createVehicleRigFactory(options: VehicleRigFactoryOptions): VehicleRigFactory {
  const fetchJson = options.fetchJson ?? fetchJsonFile;
  const loadScene = options.loadScene ?? loadGlbScene;
  const urls = {
    models: `${options.baseUrl}models/`,
    localModels: options.localModelsUrl,
  };
  const manifests = new Map<string, Promise<unknown>>();
  const models = new Map<string, Promise<VehicleModel>>();

  const loadManifest = (url: string | undefined): Promise<unknown> =>
    url === undefined
      ? Promise.resolve(null)
      : loadOnce(manifests, `${url}manifest.json`, () => fetchJson(`${url}manifest.json`)).catch(
          () => null,
        );

  async function loadChoice(specs: ResolvedVehicleSpecs) {
    const [publicManifest, localManifest] = await Promise.all([
      loadManifest(urls.models),
      loadManifest(urls.localModels),
    ]);
    const choice = chooseVehicleModel(
      specs,
      publicManifest as PublicModelManifest | null,
      localManifest as LocalModelManifest | null,
      urls,
    );
    if (!choice) return null;

    const model = await loadOnce(models, choice.url, async () =>
      readVehicleModel(await loadScene(choice.url)),
    );
    return { model, exact: choice.exact };
  }

  function createRig(
    specs: ResolvedVehicleSpecs,
    onModelLoaded?: () => void,
    { ghost = false }: { ghost?: boolean } = {},
  ): VehicleRig {
    let carLook = DEFAULT_CAR_LOOK;
    const withLook = (rig: VehicleRig): VehicleRig => {
      if (!ghost) {
        const car = rig.getObject3D();
        const control = applyCarLook(car, car.getObjectByName('chassis') ?? car);
        control.set(carLook);
        return {
          ...rig,
          setLook: (look) => control.set(look),
          dispose() {
            control.dispose();
            rig.dispose();
          },
        };
      }
      const freeLook = applyGhostLook(rig.getObject3D());
      return {
        ...rig,
        dispose() {
          rig.dispose();
          freeLook();
        },
      };
    };

    const root = new THREE.Group();
    root.name = 'vehicle_rig';
    let shown = withLook(createProceduralVehicleRig(specs));
    root.add(shown.getObject3D());

    let lastPose:
      | [SampleFrame, ResolvedVehicleSpecs, VehicleRigUpdateOptions | undefined]
      | undefined;
    let requested = false;
    let disposed = false;

    async function swapInModel(): Promise<void> {
      const loaded = await loadChoice(specs);
      // A rig that was replaced while loading must never show its car
      if (!loaded || disposed) return;

      const next = withLook(createGltfVehicleRig(loaded.model, specs, { exact: loaded.exact }));
      if (lastPose) {
        const [frame, poseSpecs, opts] = lastPose;
        next.updatePose(frame, poseSpecs, { ...opts, dtSec: 0 });
      }
      root.remove(shown.getObject3D());
      shown.dispose();
      shown = next;
      root.add(shown.getObject3D());
      onModelLoaded?.();
    }

    return {
      getObject3D: () => root,
      updatePose(frame, poseSpecs, opts) {
        lastPose = [frame, poseSpecs, opts];
        shown.updatePose(frame, poseSpecs, opts);
        // Loading starts with the first pose: before it, no car is on the map
        if (!requested) {
          requested = true;
          swapInModel().catch((error: unknown) => {
            console.warn('The simple car stays, the 3D model did not load:', error);
          });
        }
      },
      getWheelSpinRad: () => shown.getWheelSpinRad(),
      setLook(look) {
        carLook = look;
        shown.setLook?.(look);
      },
      dispose() {
        disposed = true;
        shown.dispose();
      },
    };
  }

  return Object.assign(createRig, {
    dispose() {
      for (const model of models.values()) {
        model.then(disposeVehicleModel, () => {});
      }
      models.clear();
      manifests.clear();
    },
  });
}
