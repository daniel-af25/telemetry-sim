/**
 * Telemetry processing Web Worker (`telemetry.worker.ts`).
 * - `LOAD_CATALOG`: lazy-loads `data/vehicles.index.json` (~480 KB gzip) with search index.
 *   A CSV sent while it loads waits for it, at most 8 s, so that its car can be identified.
 * - `SEARCH_VEHICLES`: instant token search (< 5 ms across 25k entries), once the catalog is there.
 * - `PROCESS_PRIMARY_CSV` / `PROCESS_GHOST_CSV`: runs `pipeline.ts` + `kinematics.ts` + `packToSoA()`
 *   and returns `TelemetryTrackSoA` via `postMessage(msg, getTransferables(track))` (zero-copy).
 * - `PROCESS_COMPARISON_CSV`: the same for one trip of a comparison, on requests of its own.
 * - `SIMULATE_LIMIT`: the highest speed the car could hold along the trip on screen.
 * - `COMPARE_TRIPS`: compares trips that were graded before.
 *   A ghost also needs the route of the main trip, and is refused when they share no road.
 * - `SCORE_UNCERTAINTY`: the margin of the grade, sent by itself after the main trip.
 *   A trip that was replaced while it waited for the catalog is skipped.
 *
 * Typecheck & build:
 *   npm run typecheck && npm run build
 */
import { assessDataQuality } from '../core/dataQuality.ts';
import { alignTrips, extractRoute, MIN_SHARED_M, type RouteTrack } from '../core/ghostSync.ts';
import { computeKammIndex } from '../core/kamm.ts';
import { reconstructKinematics, type KinematicPoint } from '../core/kinematics.ts';
import { simulateLimitSpeed } from '../core/limitSpeed.ts';
import {
  runTelemetryPipeline,
  type PipelineOptions,
  type TelemetryPipelineResult,
} from '../core/pipeline.ts';
import { evaluateIncidentSlip, type Incident } from '../core/scoring.ts';
import {
  createUncertaintyJob,
  type UncertaintyInput,
  type UncertaintyJob,
} from '../core/scoreUncertainty.ts';
import { compareTrips } from '../core/sessionComparison.ts';
import {
  getTransferables,
  packToSoA,
  type ProcessedFrameInput,
} from '../core/soa.ts';
import type { VehicleCatalogEntry } from '../core/vehicleCatalog.ts';
import {
  createVehicleMatcher,
  decodeVehicleIndex,
  vehicleSummaryToEntry,
  type VehicleMatcher,
} from '../core/vehicleIndex.ts';
import type {
  ProcessedGhostPayload,
  ProcessedTrackPayload,
  ProcessComparisonCsvRequest,
  ProcessedComparisonPayload,
  ProcessGhostCsvRequest,
  ProcessPrimaryCsvRequest,
  ScoreUncertaintyResponse,
  VehicleIndexFile,
  VehicleSummary,
  WorkerPipelineOptions,
  WorkerProgressStage,
  WorkerRequest,
  WorkerResponse,
} from './protocol.ts';

const GRAVITY_MS2 = 9.80665;
const DEFAULT_CATALOG_URL = `${import.meta.env.BASE_URL}data/vehicles.index.json`;
const DEFAULT_SEARCH_LIMIT = 30;
/** Longest a trip waits for the catalog before it is processed without identifying its car. */
const CATALOG_WAIT_MS = 8000;
/** Longest that the margin of the grade keeps other messages waiting. */
const UNCERTAINTY_SLICE_MS = 20;

export interface IndexedCatalog {
  byId: Map<number, VehicleSummary>;
  items: VehicleSummary[];
  searchKeys: string[];
  makesCount: number;
  match: VehicleMatcher;
}

/**
 * Expands the compact tabular `VehicleIndexFile` into an in-memory lookup map
 * and pre-lowercased search keys for < 5 ms token search across 25k+ vehicles.
 */
export function buildCatalogIndex(file: VehicleIndexFile): IndexedCatalog {
  const items = decodeVehicleIndex(file);
  const byId = new Map<number, VehicleSummary>();
  const searchKeys: string[] = new Array(items.length);

  items.forEach((car, i) => {
    byId.set(car.id, car);
    searchKeys[i] =
      `${car.make} ${car.model} ${car.years} ${car.cylinders ?? ''} ${car.powerHp ?? ''}`.toLowerCase();
  });

  return {
    byId,
    items,
    searchKeys,
    makesCount: file.makes.length,
    match: createVehicleMatcher(items),
  };
}

/**
 * Fast token-based substring search over `IndexedCatalog` (< 5 ms for 25k entries).
 */
export function searchCatalogIndex(
  index: IndexedCatalog,
  query: string,
  limit: number = DEFAULT_SEARCH_LIMIT,
): VehicleSummary[] {
  const tokens = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length > 0);

  if (tokens.length === 0) {
    return index.items.slice(0, limit);
  }

  const results: VehicleSummary[] = [];
  const maxResults = Math.max(1, limit);

  for (let i = 0; i < index.searchKeys.length; i++) {
    const key = index.searchKeys[i];
    if (!key) continue;

    let matched = true;
    for (let t = 0; t < tokens.length; t++) {
      const tok = tokens[t];
      if (tok !== undefined && !key.includes(tok)) {
        matched = false;
        break;
      }
    }

    if (matched) {
      const item = index.items[i];
      if (item) {
        results.push(item);
        if (results.length >= maxResults) break;
      }
    }
  }

  return results;
}

/**
 * Gives an incident without a GPS fix the reconstructed position of its sample. A measured
 * position is kept, and a trip without a single fix has no place on the map to give.
 */
function placeIncidents(incidents: Incident[], points: readonly KinematicPoint[]): Incident[] {
  if (!points.some((p) => p.gpsValid)) return incidents;

  const reconstructed = new Map(points.filter((p) => !p.gpsValid).map((p) => [p.elapsedSec, p]));
  return incidents.map((inc) => {
    if (inc.lat !== null && inc.lon !== null) return inc;
    const point = reconstructed.get(inc.elapsedSec);
    return point ? { ...inc, lat: point.lat, lon: point.lon } : inc;
  });
}

/**
 * Runs the full headless pipeline (`pipeline.ts` + `kinematics.ts` + `packToSoA`),
 * reporting progress stages.
 */
export function processCsvToTrack(
  csvText: string,
  options: Omit<PipelineOptions, 'catalogEntry'> | undefined,
  catalogEntry: Partial<VehicleCatalogEntry> | undefined,
  onProgress?: (stage: WorkerProgressStage, progress: number, message?: string) => void,
  onGraded?: (pipeline: TelemetryPipelineResult) => void,
): ProcessedTrackPayload {
  onProgress?.('parsing', 0.1, 'Parsing telemetry CSV');

  onProgress?.('calibrating', 0.3, 'Calibrating IMU & resolving vehicle specs');
  const pipeline = runTelemetryPipeline(csvText, {
    ...options,
    catalogEntry: catalogEntry ?? null,
  });

  onGraded?.(pipeline);

  onProgress?.('kinematics', 0.65, 'Reconstructing ENU trajectory & tunnels');
  const kinematics = reconstructKinematics(pipeline.samplesIso);

  onProgress?.('scoring', 0.85, 'Packing zero-copy SoA telemetry buffers');
  const n = Math.min(
    pipeline.samplesIso.length,
    pipeline.loadTransfers.length,
    kinematics.points.length,
  );
  const frames: ProcessedFrameInput[] = new Array(n);

  for (let i = 0; i < n; i++) {
    const s = pipeline.samplesIso[i];
    const lt = pipeline.loadTransfers[i];
    const kp = kinematics.points[i];
    if (!s || !lt || !kp) continue;

    const axG = s.ax / GRAVITY_MS2;
    const ayG = s.ay / GRAVITY_MS2;
    const kammIndex = computeKammIndex(axG, ayG, pipeline.kammLimits);
    const slip = evaluateIncidentSlip(s.ay, s.speedEstimated ? 0 : s.speedMs, s.omegaZ);

    frames[i] = {
      t: s.elapsedSec,
      lat: kp.lat,
      lon: kp.lon,
      x: kp.x,
      y: kp.y,
      speedMs: s.speedMs,
      ax: s.ax,
      ay: s.ay,
      az: s.az,
      omegaZ: s.omegaZ,
      yaw: kp.yawRad,
      steerRad: lt.steerRad,
      rollRad: lt.rollRad,
      pitchRad: lt.pitchRad,
      fzFL: lt.fzFL,
      fzFR: lt.fzFR,
      fzRL: lt.fzRL,
      fzRR: lt.fzRR,
      kammIndex,
      roadGradePct: s.roadGradePct,
      distM: kp.distM,
      gpsValid: kp.gpsValid,
      isGap: s.isGap,
      isTunnelDr: kp.isTunnelDr,
      isSlip: slip.isSlip,
      isSpeedEstimated: s.speedEstimated === true,
    };
  }

  const track = packToSoA(frames);

  onProgress?.('ready', 1.0, 'Telemetry ready');

  return {
    track,
    origin: kinematics.origin,
    profile: pipeline.profile,
    metadata: pipeline.metadata,
    ...(pipeline.sessionVehicleMeta ? { sessionVehicleMeta: pipeline.sessionVehicleMeta } : {}),
    scalingFactor: pipeline.scalingFactor,
    extraChannels: pipeline.extraChannels,
    ...(pipeline.extraChannelSeries ? { extraChannelSeries: pipeline.extraChannelSeries } : {}),
    vehicleSpecs: pipeline.vehicleSpecs,
    kammLimits: pipeline.kammLimits,
    calibrationStats: pipeline.calibrationStats,
    incidents: placeIncidents(pipeline.incidents, kinematics.points),
    pillars: pipeline.pillars,
    summary: pipeline.summary,
    dataQuality: assessDataQuality(pipeline, track),
  };
}

/** Processes a second trip and compares it with the main one. Throws when they share no road. */
export function processGhostCsv(
  csvText: string,
  options: Omit<PipelineOptions, 'catalogEntry'> | undefined,
  mainRoute: RouteTrack,
  catalogEntry?: Partial<VehicleCatalogEntry>,
): ProcessedGhostPayload {
  const { track, sessionVehicleMeta, vehicleSpecs, summary, dataQuality } = processCsvToTrack(
    csvText,
    options,
    catalogEntry,
  );
  const alignment = alignTrips(mainRoute, extractRoute(track));
  if (alignment.stretches.length === 0) {
    throw new Error(
      'As duas viagens não partilham estrada: é preciso um troço comum de pelo menos ' +
        `${MIN_SHARED_M} m, no mesmo sentido.`,
    );
  }
  return {
    track,
    ...(sessionVehicleMeta ? { sessionVehicleMeta } : {}),
    vehicleSpecs,
    summary,
    dataQuality,
    alignment,
  };
}

export interface UncertaintyRunner {
  /** Replaces the calculation that is running, whose answer is then never sent. */
  start(requestId: string, input: UncertaintyInput): void;
}

/** Calculates the margin of a grade in short slices, with room for other messages in between. */
export function createUncertaintyRunner(
  post: (message: ScoreUncertaintyResponse) => void,
  schedule: (slice: () => void) => void = (slice) => void setTimeout(slice, 0),
  sliceMs = UNCERTAINTY_SLICE_MS,
): UncertaintyRunner {
  let active: { requestId: string } | null = null;

  return {
    start(requestId, input) {
      const run = { requestId };
      active = run;
      if (!input.summary.isSufficientData) return;
      let job: UncertaintyJob | null = null;

      const slice = (): void => {
        if (active !== run) return;
        try {
          job ??= createUncertaintyJob(input);
          const until = performance.now() + sliceMs;
          while (job && !job.step()) {
            if (performance.now() < until) continue;
            schedule(slice);
            return;
          }
          post({ type: 'SCORE_UNCERTAINTY', requestId, uncertainty: job?.result() ?? null });
        } catch {
          post({ type: 'SCORE_UNCERTAINTY', requestId, uncertainty: null });
        }
        active = null;
      };
      schedule(slice);
    },
  };
}

// ---------------------------------------------------------------------------
// Dedicated Web Worker Runtime Loop
// ---------------------------------------------------------------------------

interface WorkerScopeLike {
  postMessage(message: WorkerResponse, transfer?: Transferable[]): void;
  addEventListener(type: 'message', listener: (ev: MessageEvent<WorkerRequest>) => void): void;
}

let cachedCatalog: IndexedCatalog | null = null;
/** Settles, successfully or not, when the catalog that is loading is done. */
let catalogLoad: Promise<unknown> | null = null;
type CsvRequest =
  | ProcessPrimaryCsvRequest
  | ProcessGhostCsvRequest
  | ProcessComparisonCsvRequest;

/** The wait of the latest CSV that needed one. Sending that CSV again does not start it over. */
const catalogWaits = new Map<CsvRequest['type'], { csvText: string; timeout: Promise<void> }>();
const latestRequestIds = new Map<CsvRequest['type'], string>();

function getWorkerScope(): WorkerScopeLike | null {
  if (typeof self !== 'undefined' && typeof (self as unknown as WorkerScopeLike).postMessage === 'function') {
    return self as unknown as WorkerScopeLike;
  }
  return null;
}

const workerScope = getWorkerScope();

function send(msg: WorkerResponse, transfer?: Transferable[]): void {
  if (!workerScope) return;
  if (transfer && transfer.length > 0) {
    workerScope.postMessage(msg, transfer);
  } else {
    workerScope.postMessage(msg);
  }
}

const uncertaintyRunner = createUncertaintyRunner(send);

async function fetchCatalog(url: string): Promise<IndexedCatalog> {
  let indexFile: VehicleIndexFile;
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
    indexFile = (await response.json()) as VehicleIndexFile;
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`Não foi possível carregar o catálogo de veículos (${reason}).`);
  }
  return buildCatalogIndex(indexFile);
}

async function handleLoadCatalog(requestId: string, url: string): Promise<void> {
  if (cachedCatalog) {
    send({
      type: 'CATALOG_LOADED',
      requestId,
      count: cachedCatalog.items.length,
      makesCount: cachedCatalog.makesCount,
    });
    return;
  }

  // The catalog is cached before anything waiting on `catalogLoad` resumes
  const load = fetchCatalog(url).then((catalog) => (cachedCatalog = catalog));
  catalogLoad = load.catch(() => undefined);
  const catalog = await load;

  send({
    type: 'CATALOG_LOADED',
    requestId,
    count: catalog.items.length,
    makesCount: catalog.makesCount,
  });
}

function waitForCatalog({ type, csvText }: CsvRequest): Promise<unknown> {
  let wait = catalogWaits.get(type);
  if (wait?.csvText !== csvText) {
    wait = { csvText, timeout: new Promise((done) => setTimeout(done, CATALOG_WAIT_MS)) };
    catalogWaits.set(type, wait);
  }
  return Promise.race([catalogLoad, wait.timeout]);
}

async function handleSearchVehicles(
  requestId: string,
  query: string,
  limit?: number,
): Promise<void> {
  if (!cachedCatalog) await catalogLoad;
  if (!cachedCatalog) {
    send({
      type: 'ERROR',
      requestId,
      code: 'CATALOG_NOT_LOADED',
      message: 'Catálogo de veículos indisponível. Recarrega a página para tentar de novo.',
    });
    return;
  }

  const t0 = performance.now();
  const results = searchCatalogIndex(cachedCatalog, query, limit);
  const elapsedMs = performance.now() - t0;

  send({
    type: 'SEARCH_RESULTS',
    requestId,
    query,
    results,
    elapsedMs,
  });
}

function withCatalog(options?: WorkerPipelineOptions): Omit<PipelineOptions, 'catalogEntry'> {
  return { ...options, ...(cachedCatalog ? { findCatalogVehicle: cachedCatalog.match } : {}) };
}

/** The car the user selected, once the catalog is there. */
function selectedEntry(vehicleId?: number): Partial<VehicleCatalogEntry> | undefined {
  const selected = vehicleId !== undefined ? cachedCatalog?.byId.get(vehicleId) : undefined;
  return selected && vehicleSummaryToEntry(selected);
}

function handleProcessGhost(request: ProcessGhostCsvRequest): void {
  const { requestId, csvText, vehicleId, options, mainRoute } = request;
  const payload = processGhostCsv(
    csvText,
    withCatalog(options),
    mainRoute,
    selectedEntry(vehicleId),
  );
  send({ type: 'PROCESSED_GHOST', requestId, payload }, getTransferables(payload.track));
}

function handleProcessComparison(request: ProcessComparisonCsvRequest): void {
  const { requestId, csvText, vehicleId, options } = request;
  const { extraChannels, extraChannelSeries, metadata, origin, profile, scalingFactor, ...payload } =
    processCsvToTrack(csvText, withCatalog(options), selectedEntry(vehicleId));
  send(
    { type: 'PROCESSED_COMPARISON', requestId, payload: payload satisfies ProcessedComparisonPayload },
    getTransferables(payload.track),
  );
}

function handleProcessPrimary({
  requestId,
  csvText,
  vehicleId,
  options,
}: ProcessPrimaryCsvRequest): void {
  let graded: TelemetryPipelineResult | undefined;
  const payload = processCsvToTrack(
    csvText,
    withCatalog(options),
    selectedEntry(vehicleId),
    (stage, progress, message) => {
      send({ type: 'PROGRESS', requestId, stage, progress, ...(message ? { message } : {}) });
    },
    (pipeline) => {
      graded = pipeline;
    },
  );

  const transferables = getTransferables(payload.track);
  if (payload.extraChannelSeries) {
    for (const arr of Object.values(payload.extraChannelSeries)) {
      transferables.push(arr.buffer as ArrayBuffer);
    }
  }
  send(
    {
      type: 'PROCESSED_TRACK',
      requestId,
      payload,
    },
    transferables,
  );
  // A refused file never gets here, so the trip that stays on screen still gets its margin
  if (graded) {
    uncertaintyRunner.start(requestId, { ...graded, tripMode: options?.tripMode ?? 'road' });
  }
}

if (workerScope) {
  workerScope.addEventListener('message', (event: MessageEvent<WorkerRequest>) => {
    const req = event.data;
    if (!req || typeof req !== 'object') return;

    const run = async () => {
      try {
        switch (req.type) {
          case 'LOAD_CATALOG':
            await handleLoadCatalog(req.requestId, req.url ?? DEFAULT_CATALOG_URL);
            break;
          case 'SEARCH_VEHICLES':
            await handleSearchVehicles(req.requestId, req.query, req.limit);
            break;
          case 'COMPARE_TRIPS':
            send({
              type: 'TRIPS_COMPARED',
              requestId: req.requestId,
              comparison: compareTrips(req.trips, req.settings),
            });
            break;
          case 'SIMULATE_LIMIT':
            send({
              type: 'LIMIT_SIMULATED',
              requestId: req.requestId,
              result: simulateLimitSpeed(req.input),
            });
            break;
          case 'PROCESS_PRIMARY_CSV':
          case 'PROCESS_GHOST_CSV':
          case 'PROCESS_COMPARISON_CSV': {
            latestRequestIds.set(req.type, req.requestId);
            // A trip sent before the catalog arrives still gets its car; if loading fails or takes
            // too long it goes on without one
            if (!cachedCatalog && catalogLoad) {
              send({
                type: 'PROGRESS',
                requestId: req.requestId,
                stage: 'parsing',
                progress: 0.05,
                message: 'A aguardar o catálogo de veículos',
              });
              await waitForCatalog(req);
              if (req.requestId !== latestRequestIds.get(req.type)) return;
            }
            if (req.type === 'PROCESS_GHOST_CSV') handleProcessGhost(req);
            else if (req.type === 'PROCESS_COMPARISON_CSV') handleProcessComparison(req);
            else handleProcessPrimary(req);
            break;
          }
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        send({
          type: 'ERROR',
          requestId: req.requestId,
          code: 'WORKER_EXECUTION_ERROR',
          message,
        });
      }
    };

    void run();
  });
}
