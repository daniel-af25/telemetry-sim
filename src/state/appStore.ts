/**
 * Minimalist typed pub/sub store (no external frameworks) for cold application state:
 * active session, `vehicleSpecs`, `tripMode`, `surfaceGrip`, `ribbonMetric`, `cameraMode`,
 * `exaggerate`, incidents, 5 Pillars, calibration warnings, and Ghost Car state.
 *
 * Tests:
 *   npx vitest run test/ui/appStore.test.ts
 */
import type { CalibrationMethod, CalibrationMode } from '../core/calibration.ts';
import type { DataQualityReport } from '../core/dataQuality.ts';
import type { DynamicKammLimitsResult } from '../core/kamm.ts';
import type { LimitLevel, LimitSpeedResult } from '../core/limitSpeed.ts';
import type { TelemetryPipelineSummary } from '../core/pipeline.ts';
import type { ScoreUncertainty } from '../core/scoreUncertainty.ts';
import type { DrivingSkillPillar, Incident } from '../core/scoring.ts';
import type { SlopeCheck } from '../core/slopeValidation.ts';
import type { TripMode } from '../core/types.ts';
import type { ResolvedVehicleSpecs } from '../core/vehicleSpecs.ts';

export type CameraMode = 'chase' | 'topdown' | 'free';
export type RibbonMetric = 'kammIndex' | 'speed' | 'ay' | 'ax' | 'roadGradePct' | 'limitUse';

/** The second trip, compared with the main one. */
export interface GhostCarState {
  /** `null` without a ghost. */
  trip: {
    fileName: string;
    driverName: string | null;
    vehicleSpecs: ResolvedVehicleSpecs;
    summary: TelemetryPipelineSummary;
    dataQuality: DataQualityReport;
  } | null;
  visible: boolean;
  isLoading: boolean;
  /** Why a file was refused or the ghost removed. */
  message: string | null;
}

/** The highest speed the car could hold. It never changes a grade. */
export interface LimitSpeedState {
  /** The limit that the map, the corners and the simulated car use. */
  level: LimitLevel;
  /** Of the trip on screen, also while a newer one is worked out. */
  result: LimitSpeedResult | null;
  isLoading: boolean;
  message: string | null;
}

/** The margin of the grade on screen. `none`: there is no grade. */
export type ScoreUncertaintyState =
  | { status: 'none' | 'calculating' | 'failed' }
  | { status: 'ready'; result: ScoreUncertainty };

export interface AppState {
  sessionId: string | null;
  driverName: string | null;
  vehicleSpecs: ResolvedVehicleSpecs | null;
  kammLimits: DynamicKammLimitsResult | null;
  tripMode: TripMode;
  surfaceGrip: number;
  ribbonMetric: RibbonMetric;
  cameraMode: CameraMode;
  exaggerate: number;
  is3D: boolean;
  labViewOpen: boolean;
  /** The comparison of several trips covers the map. */
  comparisonOpen: boolean;
  /** Only the map and a few large values are visible. */
  presenting: boolean;
  incidents: Incident[];
  pillars: DrivingSkillPillar[];
  summary: TelemetryPipelineSummary | null;
  /** Always of `summary`: it starts over in the same change. */
  scoreUncertainty: ScoreUncertaintyState;
  /** How far the trip on screen can be trusted. */
  dataQuality: DataQualityReport | null;
  /** The stretches with estimated or missing data are marked on the map. */
  showDoubtful: boolean;
  /** The method the user chose, for the loaded trip and the next ones. */
  calibrationMode: CalibrationMode;
  /** The choice and the method that produced the trip on screen. */
  shownCalibrationMode: CalibrationMode;
  calibrationMethod: CalibrationMethod | null;
  calibrationWarning: string | null;
  /** The road slope to show, checked against the terrain. */
  slope: SlopeCheck | null;
  ghostCar: GhostCarState;
  limitSpeed: LimitSpeedState;
  /** The ghost car is the simulated one, and not a second trip. */
  simulationPlaying: boolean;
  isLoading: boolean;
  loadingMessage: string | null;
  errorMessage: string | null;
}

export type AppStoreListener = (
  state: Readonly<AppState>,
  prevState: Readonly<AppState>,
) => void;

export interface AppStore {
  getState(): Readonly<AppState>;
  setState(partial: Partial<AppState>): void;
  subscribe(listener: AppStoreListener): () => void;
  reset(): void;
}

function createDefaultState(): AppState {
  return {
    sessionId: null,
    driverName: null,
    vehicleSpecs: null,
    kammLimits: null,
    tripMode: 'road',
    surfaceGrip: 0.95,
    ribbonMetric: 'kammIndex',
    cameraMode: 'chase',
    exaggerate: 4,
    is3D: true,
    labViewOpen: false,
    comparisonOpen: false,
    presenting: false,
    incidents: [],
    pillars: [],
    summary: null,
    scoreUncertainty: { status: 'none' },
    dataQuality: null,
    showDoubtful: false,
    calibrationMode: 'auto',
    shownCalibrationMode: 'auto',
    calibrationMethod: null,
    calibrationWarning: null,
    slope: null,
    ghostCar: { trip: null, visible: true, isLoading: false, message: null },
    // The lower limits first: they are the safer ones to look at
    limitSpeed: { level: 'mode', result: null, isLoading: false, message: null },
    simulationPlaying: false,
    isLoading: false,
    loadingMessage: null,
    errorMessage: null,
  };
}

/**
 * Creates a lightweight typed pub/sub store for cold UI and session state.
 */
export function createAppStore(initial?: Partial<AppState>): AppStore {
  const initialSnapshot: AppState = {
    ...createDefaultState(),
    ...initial,
  };
  let state: AppState = { ...initialSnapshot };
  const listeners = new Set<AppStoreListener>();

  function getState(): Readonly<AppState> {
    return state;
  }

  function setState(partial: Partial<AppState>): void {
    const prev = state;
    state = { ...state, ...partial };
    for (const listener of listeners) {
      listener(state, prev);
    }
  }

  function subscribe(listener: AppStoreListener): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  function reset(): void {
    setState({ ...initialSnapshot });
  }

  return {
    getState,
    setState,
    subscribe,
    reset,
  };
}
