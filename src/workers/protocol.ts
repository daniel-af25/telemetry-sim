/**
 * Typed message protocol between the main thread and `src/workers/telemetry.worker.ts`.
 * Supports lazy-loading the vehicle catalog, < 5 ms search over 25k entries,
 * zero-copy processing (`TelemetryTrackSoA`) for primary trip and Ghost Car,
 * and per-stage progress reporting. A new trip request replaces the previous one.
 *
 * Typecheck:
 *   npm run typecheck
 */
import type { CalibrationStats } from '../core/calibration.ts';
import type { DataQualityReport } from '../core/dataQuality.ts';
import type { GhostAlignment, RouteTrack } from '../core/ghostSync.ts';
import type { DynamicKammLimitsResult } from '../core/kamm.ts';
import type { Wgs84Coord } from '../core/kinematics.ts';
import type { LimitSpeedInput, LimitSpeedResult } from '../core/limitSpeed.ts';
import type { CsvProfile, ParsedSessionVehicleMeta } from '../core/parser.ts';
import type { PipelineOptions, TelemetryPipelineSummary } from '../core/pipeline.ts';
import type { DrivingSkillPillar, Incident } from '../core/scoring.ts';
import type { ScoreUncertainty } from '../core/scoreUncertainty.ts';
import type { ComparableTrip, ComparisonSettings, TripComparison } from '../core/sessionComparison.ts';
import type { TelemetryTrackSoA } from '../core/soa.ts';
import type {
  VehicleIndexFile,
  VehicleIndexRow,
  VehicleSummary,
} from '../core/vehicleIndex.ts';
import type { ResolvedVehicleSpecs } from '../core/vehicleSpecs.ts';

export type WorkerProgressStage =
  | 'parsing'
  | 'calibrating'
  | 'kinematics'
  | 'scoring'
  | 'ready';

export type { VehicleIndexFile, VehicleIndexRow, VehicleSummary };

export type WorkerPipelineOptions = Omit<PipelineOptions, 'catalogEntry' | 'findCatalogVehicle'>;

// ---------------------------------------------------------------------------
// Requests (Main Thread -> Worker)
// ---------------------------------------------------------------------------

export interface LoadCatalogRequest {
  type: 'LOAD_CATALOG';
  requestId: string;
  url?: string;
}

export interface SearchVehiclesRequest {
  type: 'SEARCH_VEHICLES';
  requestId: string;
  query: string;
  limit?: number;
}

export interface ProcessPrimaryCsvRequest {
  type: 'PROCESS_PRIMARY_CSV';
  requestId: string;
  csvText: string;
  vehicleId?: number;
  options?: WorkerPipelineOptions;
}

/** A second trip, graded with its own car and compared with the main trip. */
export interface ProcessGhostCsvRequest {
  type: 'PROCESS_GHOST_CSV';
  requestId: string;
  csvText: string;
  /** The car a saved trip was saved with. */
  vehicleId?: number;
  mainRoute: RouteTrack;
  options?: WorkerPipelineOptions;
}

/** One of the trips of a comparison. They are sent one after the other. */
export interface ProcessComparisonCsvRequest {
  type: 'PROCESS_COMPARISON_CSV';
  requestId: string;
  csvText: string;
  vehicleId?: number;
  options?: WorkerPipelineOptions;
}

/** Compares trips that were graded before. Many long ones would freeze the page. */
export interface CompareTripsRequest {
  type: 'COMPARE_TRIPS';
  requestId: string;
  trips: ComparableTrip[];
  settings: ComparisonSettings;
}

/** The highest speed the car could hold along the trip on screen. It grades nothing. */
export interface SimulateLimitRequest {
  type: 'SIMULATE_LIMIT';
  requestId: string;
  input: LimitSpeedInput;
}

export type WorkerRequest =
  | LoadCatalogRequest
  | SearchVehiclesRequest
  | ProcessPrimaryCsvRequest
  | ProcessGhostCsvRequest
  | ProcessComparisonCsvRequest
  | CompareTripsRequest
  | SimulateLimitRequest;

// ---------------------------------------------------------------------------
// Responses (Worker -> Main Thread)
// ---------------------------------------------------------------------------

export interface CatalogLoadedResponse {
  type: 'CATALOG_LOADED';
  requestId: string;
  count: number;
  makesCount: number;
}

export interface SearchResultsResponse {
  type: 'SEARCH_RESULTS';
  requestId: string;
  query: string;
  results: VehicleSummary[];
  elapsedMs: number;
}

export interface ProgressResponse {
  type: 'PROGRESS';
  requestId: string;
  stage: WorkerProgressStage;
  progress: number;
  message?: string;
}

export interface ProcessedTrackPayload {
  track: TelemetryTrackSoA;
  origin: Wgs84Coord;
  profile: CsvProfile;
  metadata: Record<string, string>;
  sessionVehicleMeta?: ParsedSessionVehicleMeta;
  scalingFactor: number;
  extraChannels: string[];
  extraChannelSeries?: Record<string, Float32Array>;
  vehicleSpecs: ResolvedVehicleSpecs;
  kammLimits: DynamicKammLimitsResult;
  calibrationStats: CalibrationStats;
  incidents: Incident[];
  pillars: DrivingSkillPillar[];
  summary: TelemetryPipelineSummary;
  dataQuality: DataQualityReport;
}

export interface ProcessedTrackResponse {
  type: 'PROCESSED_TRACK';
  requestId: string;
  payload: ProcessedTrackPayload;
}

export type ProcessedGhostPayload = Pick<
  ProcessedTrackPayload,
  'track' | 'sessionVehicleMeta' | 'vehicleSpecs' | 'summary' | 'dataQuality'
> & { alignment: GhostAlignment };

export interface ProcessedGhostResponse {
  type: 'PROCESSED_GHOST';
  requestId: string;
  payload: ProcessedGhostPayload;
}

export type ProcessedComparisonPayload = Omit<
  ProcessedTrackPayload,
  'extraChannels' | 'extraChannelSeries' | 'metadata' | 'origin' | 'profile' | 'scalingFactor'
>;

export interface ProcessedComparisonResponse {
  type: 'PROCESSED_COMPARISON';
  requestId: string;
  payload: ProcessedComparisonPayload;
}

export interface TripsComparedResponse {
  type: 'TRIPS_COMPARED';
  requestId: string;
  comparison: TripComparison;
}

export interface LimitSimulatedResponse {
  type: 'LIMIT_SIMULATED';
  requestId: string;
  result: LimitSpeedResult;
}

/**
 * Follows `PROCESSED_TRACK` with the same `requestId`, for a trip with a grade. It never comes when
 * another trip or another setting replaced that answer.
 */
export interface ScoreUncertaintyResponse {
  type: 'SCORE_UNCERTAINTY';
  requestId: string;
  /** `null` when the calculation failed. */
  uncertainty: ScoreUncertainty | null;
}

export interface ErrorResponse {
  type: 'ERROR';
  requestId: string;
  code: string;
  message: string;
}

export type WorkerResponse =
  | CatalogLoadedResponse
  | SearchResultsResponse
  | ProgressResponse
  | ProcessedTrackResponse
  | ProcessedGhostResponse
  | ProcessedComparisonResponse
  | TripsComparedResponse
  | LimitSimulatedResponse
  | ScoreUncertaintyResponse
  | ErrorResponse;
