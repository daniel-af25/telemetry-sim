/**
 * Three.js 3D CustomLayer integrated with MapLibre GL v4/v5/v6 (`CustomLayerInterface`).
 * - Uses `render(gl, options)` with `options.defaultProjectionData.mainMatrix` and
 *   `MercatorCoordinate.fromLngLat([lon, lat], elevation)`.
 * - Mandatory `null`/`NaN` guard on `map.queryTerrainElevation()` via `resolveTerrainElevation`.
 * - Camera modes: `chase` (smoothed yaw bearing + 62° pitch, or 0° in 2D), `topdown` (0° pitch, north-up or heading-up),
 *   and `free` (auto-switches on real user drag/rotate during Chase).
 *
 * Tests:
 *   npx vitest run test/ui/vehicleRig.test.ts test/ui/threeLayer.test.ts
 */
import * as maplibregl from 'maplibre-gl';
import * as THREE from 'three';
import type { SampleFrame } from '../core/interpolator.ts';
import type { ResolvedVehicleSpecs } from '../core/vehicleSpecs.ts';
import type { CameraMode } from '../state/appStore.ts';
import type { Edges } from './mapArea.ts';
import { createSkyTexture, DEFAULT_CAR_LOOK, type CarLook } from './carLook.ts';
import {
  createProceduralVehicleRig,
  type VehicleRig,
  type VehicleRigUpdateOptions,
} from './vehicleRig.ts';

const RAD_TO_DEG = 180 / Math.PI;
const DEG_TO_RAD = Math.PI / 180;
const WGS84_A = 6378137.0;
const CHASE_PITCH_DEG = 62;
/** Close enough to tell the car and its wheels apart. */
const CAR_ZOOM = 20.5;
const CHASE_BEARING_ALPHA = 0.18;
const MAX_TERRAIN_SLOPE_RAD = 0.45;
const GROUND_CLEARANCE_M = 0.03;

export interface WheelTerrainElevations {
  fl: number;
  fr: number;
  rl: number;
  rr: number;
}

export interface TerrainPlanePose {
  elevation: number;
  terrainPitchRad: number;
  terrainRollRad: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Pure interaction guard: releases `'chase'` only when a MapLibre movement event
 * comes from real user input (`originalEvent` present), ignoring programmatic `jumpTo`/`easeTo`.
 */
export function shouldReleaseChaseOnInteraction(
  cameraMode: CameraMode,
  event?: { originalEvent?: unknown },
): boolean {
  return cameraMode === 'chase' && Boolean(event?.originalEvent);
}

/**
 * Computes ISO 8855 terrain slope (`terrainPitchRad`, `terrainRollRad`) and safe base Z
 * elevation across all 4 tire contact patches so neither side sinks into sloped DEM tiles.
 */
export function computeTerrainPlanePose(
  centerElev: number,
  wheelElevs: WheelTerrainElevations | null,
  specs: Pick<ResolvedVehicleSpecs, 'wheelbaseL' | 'trackF' | 'trackR' | 'frontWeightRatio'>,
): TerrainPlanePose {
  const safeCenter = Number.isFinite(centerElev) ? centerElev : 0;
  if (
    !wheelElevs ||
    !Number.isFinite(wheelElevs.fl) ||
    !Number.isFinite(wheelElevs.fr) ||
    !Number.isFinite(wheelElevs.rl) ||
    !Number.isFinite(wheelElevs.rr)
  ) {
    return {
      elevation: safeCenter + GROUND_CLEARANCE_M,
      terrainPitchRad: 0,
      terrainRollRad: 0,
    };
  }

  const L = Math.max(1.5, specs.wheelbaseL || 2.65);
  const tf = Math.max(1.0, specs.trackF || 1.55);
  const tr = Math.max(1.0, specs.trackR || 1.55);
  const lr = L * specs.frontWeightRatio;
  const lf = L - lr;
  const avgTrack = 0.5 * (tf + tr);

  const zFront = 0.5 * (wheelElevs.fl + wheelElevs.fr);
  const zRear = 0.5 * (wheelElevs.rl + wheelElevs.rr);
  const zLeft = 0.5 * (wheelElevs.fl + wheelElevs.rl);
  const zRight = 0.5 * (wheelElevs.fr + wheelElevs.rr);

  // ISO 8855: +pitch (+Y) = nose down => uphill (zFront > zRear) is negative pitch
  const terrainPitchRad = clamp(
    -Math.atan2(zFront - zRear, L),
    -MAX_TERRAIN_SLOPE_RAD,
    MAX_TERRAIN_SLOPE_RAD,
  );
  // ISO 8855: +roll (+X) = right side down / left side up => zLeft > zRight is positive roll
  const terrainRollRad = clamp(
    Math.atan2(zLeft - zRight, avgTrack),
    -MAX_TERRAIN_SLOPE_RAD,
    MAX_TERRAIN_SLOPE_RAD,
  );

  // Rotate (wx, wy, 0) by Ry(pitch) * Rx(roll) => zOffset = -wx * sinP + wy * sinR * cosP
  const sinP = Math.sin(terrainPitchRad);
  const cosP = Math.cos(terrainPitchRad);
  const sinR = Math.sin(terrainRollRad);

  const reqFL = wheelElevs.fl - (-lf * sinP + tf * 0.5 * sinR * cosP);
  const reqFR = wheelElevs.fr - (-lf * sinP - tf * 0.5 * sinR * cosP);
  const reqRL = wheelElevs.rl - (lr * sinP + tr * 0.5 * sinR * cosP);
  const reqRR = wheelElevs.rr - (lr * sinP - tr * 0.5 * sinR * cosP);

  return {
    elevation: Math.max(safeCenter, reqFL, reqFR, reqRL, reqRR) + GROUND_CLEARANCE_M,
    terrainPitchRad,
    terrainRollRad,
  };
}

/**
 * Safe DEM elevation guard: returns `queried` when finite, otherwise falls back
 * to `lastValid` (if finite) or `0`, guaranteeing zero `NaN` propagation while
 * terrain tiles load or in offline mode.
 */
export function resolveTerrainElevation(
  queried: number | null | undefined,
  lastValid: number = 0,
): number {
  if (typeof queried === 'number' && Number.isFinite(queried)) {
    return queried;
  }
  return Number.isFinite(lastValid) ? lastValid : 0;
}

const EYE_CLIP = new THREE.Vector4();

/**
 * Splits a map matrix into a camera at the eye and what is left of the projection. Reflections need
 * to know where the eye is, and the map only gives the product.
 */
export function placeCameraAtEye(camera: THREE.Camera, mvp: THREE.Matrix4): void {
  // The eye is the only point that every line of sight goes through: x = y = w = 0 on the screen
  EYE_CLIP.set(0, 0, 1, 0).applyMatrix4(camera.projectionMatrixInverse.copy(mvp).invert());
  camera.position.set(EYE_CLIP.x, EYE_CLIP.y, EYE_CLIP.z).divideScalar(EYE_CLIP.w);
  if (!Number.isFinite(camera.position.lengthSq())) camera.position.set(0, 0, 0);

  camera.updateMatrixWorld();
  camera.projectionMatrix.multiplyMatrices(mvp, camera.matrixWorld);
  camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
}

function smoothBearingDeg(currentDeg: number, targetDeg: number, alpha: number): number {
  const delta = (((targetDeg - currentDeg + 540) % 360) - 180);
  return (((currentDeg + delta * alpha) % 360) + 360) % 360;
}

/**
 * Puts a car above the layers that the map has now. A style change keeps the car, but below all the
 * layers of the new map, where a flat background hides it.
 */
export function placeCarOnTop(
  map: Pick<maplibregl.Map, 'getLayer' | 'addLayer' | 'moveLayer'>,
  layer: maplibregl.CustomLayerInterface,
): void {
  if (map.getLayer(layer.id)) map.moveLayer(layer.id);
  else map.addLayer(layer);
}

export interface ThreeVehicleLayerOptions {
  id?: string;
  initialSpecs: ResolvedVehicleSpecs;
  /** `onModelLoaded` is called when the rig changes what it draws after being created. */
  rigFactory?: (specs: ResolvedVehicleSpecs, onModelLoaded?: () => void) => VehicleRig;
  initialCameraMode?: CameraMode;
  initial3D?: boolean;
  topDownHeadingUp?: boolean;
  /** Paint color, shadow and reflections. Without it the car is drawn plain, as the ghost is. */
  initialLook?: CarLook;
  onCameraModeChange?: (mode: CameraMode) => void;
  /** The edges of the map that panels cover: Chase and Top center the car between them. */
  getPadding?: () => Edges;
}

export interface ThreeVehicleLayerController {
  readonly layer: maplibregl.CustomLayerInterface;
  updateFrame(
    frame: SampleFrame,
    specs: ResolvedVehicleSpecs,
    opts?: VehicleRigUpdateOptions,
  ): void;
  setSpecs(specs: ResolvedVehicleSpecs): void;
  /** Chase and Top also zoom in until the car is easy to see. */
  setCameraMode(mode: CameraMode, topDownHeadingUp?: boolean): void;
  /** Puts the car back in the free part of the map after a panel opened or closed. */
  recenter(options?: { animate: boolean }): void;
  getCameraMode(): CameraMode;
  /** In 2D every camera looks straight down. */
  set3DMode(enabled: boolean): void;
  setLook(look: CarLook): void;
  setVisible(visible: boolean): void;
  getLastElevation(): number;
  dispose(): void;
}

/**
 * Creates a MapLibre `CustomLayerInterface` rendering a `VehicleRig` in Three.js
 * directly anchored to the terrain DEM elevation with smooth Chase/Top-Down/Free cameras.
 */
export function createThreeVehicleLayer(
  options: ThreeVehicleLayerOptions,
): ThreeVehicleLayerController {
  const layerId = options.id ?? 'three-vehicle-layer';
  const rigFactory = options.rigFactory ?? createProceduralVehicleRig;

  let mapRef: maplibregl.Map | null = null;
  let renderer: THREE.WebGLRenderer | null = null;
  const scene = new THREE.Scene();
  const camera = new THREE.Camera();

  // Motorsport lighting rig (+Z up in ISO 8855)
  const ambientLight = new THREE.AmbientLight(0xffffff, 0.75);
  const hemiLight = new THREE.HemisphereLight(0xe0f2fe, 0x1e293b, 0.7);
  hemiLight.position.set(0, 0, 1);
  const dirLight = new THREE.DirectionalLight(0xffffff, 1.15);
  dirLight.position.set(18, -14, 30);
  scene.add(ambientLight, hemiLight, dirLight);

  let look: CarLook = options.initialLook ?? { ...DEFAULT_CAR_LOOK, effects: false };
  let sky: THREE.WebGLRenderTarget | null = null;

  /** The sky replaces part of the even light, so that the car does not get brighter. */
  function updateReflections(activeRenderer: THREE.WebGLRenderer, yaw: number): void {
    ambientLight.intensity = look.effects ? 0.05 : 0.75;
    hemiLight.intensity = look.effects ? 0.15 : 0.7;
    dirLight.intensity = look.effects ? 0.95 : 1.15;
    if (!look.effects) {
      scene.environment = null;
      return;
    }
    if (!sky) {
      const texture = createSkyTexture();
      const generator = new THREE.PMREMGenerator(activeRenderer);
      activeRenderer.resetState();
      sky = generator.fromEquirectangular(texture);
      generator.dispose();
      texture.dispose();
    }
    scene.environment = sky.texture;
    // The image has its up along +Y and stays still while the car turns
    scene.environmentRotation.set(Math.PI / 2, 0, -yaw, 'ZYX');
  }

  function freeRenderer(): void {
    scene.environment = null;
    sky?.dispose();
    sky = null;
    renderer?.dispose();
    renderer = null;
  }

  const createRig = (specs: ResolvedVehicleSpecs): VehicleRig => {
    const created = rigFactory(specs, () => mapRef?.triggerRepaint());
    created.setLook?.(look);
    return created;
  };

  let currentSpecs = options.initialSpecs;
  let rig: VehicleRig = createRig(currentSpecs);
  scene.add(rig.getObject3D());

  let visible = false;
  let hasPose = false;
  let lon = 0;
  let lat = 0;
  let yawRad = 0;
  let lastValidElevation = 0;

  let cameraMode: CameraMode = options.initialCameraMode ?? 'chase';
  let topDownHeadingUp = options.topDownHeadingUp ?? false;
  let is3D = options.initial3D ?? true;
  let smoothedBearingDeg: number | null = null;
  /** The camera still has to come close to the car. Only once, so that the user's own zoom stays. */
  let mustApproach = false;

  // Pre-allocated matrices to avoid GC churn inside 60 FPS render()
  const mvpMatrix = new THREE.Matrix4();
  const modelMatrix = new THREE.Matrix4();
  const translationMatrix = new THREE.Matrix4();
  const scaleMatrix = new THREE.Matrix4();
  const rotationZMatrix = new THREE.Matrix4();
  const rotationYMatrix = new THREE.Matrix4();
  const rotationXMatrix = new THREE.Matrix4();

  /** What every move of a camera that follows the car has in common. */
  function followOptions(map: maplibregl.Map): maplibregl.JumpToOptions {
    const zoom = mustApproach ? Math.max(map.getZoom(), CAR_ZOOM) : undefined;
    mustApproach = false;
    return {
      center: [lon, lat],
      ...(zoom === undefined ? {} : { zoom }),
      ...(options.getPadding ? { padding: options.getPadding() } : {}),
    };
  }

  const onUserMapInteraction = (event?: { originalEvent?: unknown }) => {
    if (!shouldReleaseChaseOnInteraction(cameraMode, event)) return;
    cameraMode = 'free';
    mustApproach = false;
    options.onCameraModeChange?.('free');
  };

  const layer: maplibregl.CustomLayerInterface = {
    id: layerId,
    type: 'custom',
    renderingMode: '3d',

    onAdd(map: maplibregl.Map, gl: WebGLRenderingContext | WebGL2RenderingContext) {
      mapRef = map;
      renderer = new THREE.WebGLRenderer({
        canvas: map.getCanvas(),
        context: gl,
        antialias: true,
      });
      renderer.autoClear = false;

      map.on('dragstart', onUserMapInteraction);
      map.on('rotatestart', onUserMapInteraction);
      // The trip was there before the map
      if (mustApproach) moveToCar();
    },

    render(_gl: WebGLRenderingContext | WebGL2RenderingContext, renderOptions: maplibregl.CustomRenderMethodInput) {
      if (!renderer || !mapRef || !visible || !hasPose) return;

      const hasTerrain =
        typeof mapRef.getTerrain === 'function' ? Boolean(mapRef.getTerrain()) : true;

      let elevation = 0;
      let terrainPitchRad = 0;
      let terrainRollRad = 0;

      if (hasTerrain) {
        let queriedCenter: number | null | undefined;
        try {
          queriedCenter = mapRef.queryTerrainElevation([lon, lat]);
        } catch {
          queriedCenter = null;
        }

        const centerElev = resolveTerrainElevation(queriedCenter, lastValidElevation);
        lastValidElevation = centerElev;

        let wheelElevs: WheelTerrainElevations | null = null;
        if (typeof queriedCenter === 'number' && Number.isFinite(queriedCenter)) {
          const L = Math.max(1.5, currentSpecs.wheelbaseL || 2.65);
          const tf = Math.max(1.0, currentSpecs.trackF || 1.55);
          const tr = Math.max(1.0, currentSpecs.trackR || 1.55);
          const lr = L * currentSpecs.frontWeightRatio;
          const lf = L - lr;
          const cosYaw = Math.cos(yawRad);
          const sinYaw = Math.sin(yawRad);
          const metersPerDegLat = WGS84_A * DEG_TO_RAD;
          const metersPerDegLon = metersPerDegLat * Math.max(0.05, Math.cos(lat * DEG_TO_RAD));

          const queryWheel = (dx: number, dy: number): number | null => {
            const eastM = dx * cosYaw - dy * sinYaw;
            const northM = dx * sinYaw + dy * cosYaw;
            const wLon = lon + eastM / metersPerDegLon;
            const wLat = lat + northM / metersPerDegLat;
            const q = mapRef?.queryTerrainElevation([wLon, wLat]);
            return typeof q === 'number' && Number.isFinite(q) ? q : null;
          };

          try {
            const fl = queryWheel(lf, tf * 0.5);
            const fr = queryWheel(lf, -tf * 0.5);
            const rl = queryWheel(-lr, tr * 0.5);
            const rr = queryWheel(-lr, -tr * 0.5);
            if (fl !== null && fr !== null && rl !== null && rr !== null) {
              wheelElevs = { fl, fr, rl, rr };
            }
          } catch {
            wheelElevs = null;
          }
        }

        const terrainPose = computeTerrainPlanePose(centerElev, wheelElevs, currentSpecs);
        elevation = terrainPose.elevation;
        terrainPitchRad = terrainPose.terrainPitchRad;
        terrainRollRad = terrainPose.terrainRollRad;
      }

      const mercator = maplibregl.MercatorCoordinate.fromLngLat([lon, lat], elevation);
      const scale = mercator.meterInMercatorCoordinateUnits();

      // Map ISO 8855 (+X East at yaw=0, +Y North, +Z Up) into MapLibre Mercator (+X East, +Y South, +Z Up)
      translationMatrix.makeTranslation(mercator.x, mercator.y, mercator.z ?? 0);
      scaleMatrix.makeScale(scale, -scale, scale);
      rotationZMatrix.makeRotationZ(yawRad);
      rotationYMatrix.makeRotationY(terrainPitchRad);
      rotationXMatrix.makeRotationX(terrainRollRad);

      modelMatrix
        .copy(translationMatrix)
        .multiply(scaleMatrix)
        .multiply(rotationZMatrix)
        .multiply(rotationYMatrix)
        .multiply(rotationXMatrix);

      mvpMatrix
        .fromArray(renderOptions.defaultProjectionData.mainMatrix)
        .multiply(modelMatrix);

      placeCameraAtEye(camera, mvpMatrix);

      updateReflections(renderer, yawRad);
      renderer.resetState();
      renderer.render(scene, camera);
    },

    onRemove(map: maplibregl.Map) {
      map.off('dragstart', onUserMapInteraction);
      map.off('rotatestart', onUserMapInteraction);
      freeRenderer();
      mapRef = null;
    },
  };

  function updateFrame(
    frame: SampleFrame,
    specs: ResolvedVehicleSpecs,
    opts?: VehicleRigUpdateOptions,
  ): void {
    if (!Number.isFinite(frame.lat) || !Number.isFinite(frame.lon)) return;
    if (Math.abs(frame.lat) < 1e-5 && Math.abs(frame.lon) < 1e-5) return;

    lon = frame.lon;
    lat = frame.lat;
    yawRad = frame.yaw;
    hasPose = true;
    visible = true;

    rig.updatePose(frame, specs, opts);

    if (mapRef) {
      const targetBearing = (((90 - frame.yaw * RAD_TO_DEG) % 360) + 360) % 360;

      if (cameraMode === 'chase') {
        smoothedBearingDeg =
          smoothedBearingDeg === null
            ? targetBearing
            : smoothBearingDeg(smoothedBearingDeg, targetBearing, CHASE_BEARING_ALPHA);

        mapRef.jumpTo({
          ...followOptions(mapRef),
          bearing: smoothedBearingDeg,
          pitch: is3D ? CHASE_PITCH_DEG : 0,
        });
      } else if (cameraMode === 'topdown') {
        mapRef.jumpTo({
          ...followOptions(mapRef),
          bearing: topDownHeadingUp ? targetBearing : 0,
          pitch: 0,
        });
      }

      mapRef.triggerRepaint();
    }
  }

  function setSpecs(specs: ResolvedVehicleSpecs): void {
    currentSpecs = specs;
    scene.remove(rig.getObject3D());
    rig.dispose();
    rig = createRig(currentSpecs);
    scene.add(rig.getObject3D());
    mapRef?.triggerRepaint();
  }

  function setCameraMode(mode: CameraMode, nextTopDownHeadingUp?: boolean): void {
    cameraMode = mode;
    if (nextTopDownHeadingUp !== undefined) {
      topDownHeadingUp = nextTopDownHeadingUp;
    }
    // Without a car yet, this waits for its first position
    mustApproach = mode !== 'free';
    moveToCar();
  }

  function moveToCar({ animate } = { animate: true }): void {
    if (!mapRef || !hasPose || cameraMode === 'free') return;
    // From far away the camera goes straight there: the frames of a playback would stop an animation
    const duration = !animate || (mustApproach && mapRef.getZoom() < CAR_ZOOM) ? 0 : 350;
    const targetBearing = (((90 - yawRad * RAD_TO_DEG) % 360) + 360) % 360;
    if (cameraMode === 'topdown') {
      mapRef.easeTo({
        ...followOptions(mapRef),
        pitch: 0,
        bearing: topDownHeadingUp ? targetBearing : 0,
        duration,
      });
    } else {
      smoothedBearingDeg = targetBearing;
      mapRef.easeTo({
        ...followOptions(mapRef),
        bearing: targetBearing,
        pitch: is3D ? CHASE_PITCH_DEG : 0,
        duration,
      });
    }
  }

  function setLook(nextLook: CarLook): void {
    look = nextLook;
    rig.setLook?.(look);
    mapRef?.triggerRepaint();
  }

  function setVisible(nextVisible: boolean): void {
    visible = nextVisible;
    mapRef?.triggerRepaint();
  }

  function dispose(): void {
    if (mapRef) {
      mapRef.off('dragstart', onUserMapInteraction);
      mapRef.off('rotatestart', onUserMapInteraction);
      if (mapRef.getLayer(layerId)) {
        mapRef.removeLayer(layerId);
      }
    }
    scene.remove(rig.getObject3D());
    rig.dispose();
    freeRenderer();
    mapRef = null;
  }

  return {
    layer,
    updateFrame,
    setSpecs,
    setCameraMode,
    recenter: moveToCar,
    getCameraMode: () => cameraMode,
    set3DMode: (enabled) => {
      is3D = enabled;
    },
    setLook,
    setVisible,
    getLastElevation: () => lastValidElevation,
    dispose,
  };
}
