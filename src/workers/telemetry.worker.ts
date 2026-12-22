/**
 * Telemetry processing Web Worker (`telemetry.worker.ts`).
 * - `LOAD_CATALOG`: lazy-loads `/data/vehicles.index.json` (~480 KB gzip) with search index.
 *   A CSV sent while it loads waits for it, at most 8 s, so that its car can be identified.
 * - `SEARCH_VEHICLES`: instant token search (< 5 ms across 25k entries).
 * - `PROCESS_PRIMARY_CSV` / `PROCESS_GHOST_CSV`: runs `pipeline.ts` + `kinematics.ts` + `packToSoA()`
 *   and returns `TelemetryTrackSoA` via `postMessage(msg, getTransferables(track))` (zero-copy).
 * - `CANCEL`: cooperative cancellation between stages with clean `PROGRESS` and `ERROR` events.
 *
 * Typecheck & build:
 *   npm run typecheck && npm run build
 */
import { computeKammIndex } from '../core/kamm.ts';
import { reconstructKinematics, type KinematicPoint } from '../core/kinematics.ts';
import { runTelemetryPipeline, type PipelineOptions } from '../core/pipeline.ts';
import { evaluateIncidentSlip, type Incident } from '../core/scoring.ts';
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
  ProcessedTrackPayload,
  TrackRole,
  VehicleIndexFile,
  VehicleSummary,
  WorkerPipelineOptions,
  WorkerProgressStage,
  WorkerRequest,
  WorkerResponse,
} from './protocol.ts';

const GRAVITY_MS2 = 9.80665;
const DEFAULT_CATALOG_URL = '/data/vehicles.index.json';
const DEFAULT_SEARCH_LIMIT = 30;
/** Longest a trip waits for the catalog before it is processed without identifying its car. */
const CATALOG_WAIT_MS = 8000;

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
 * reporting progress stages and checking cancellation cooperatively.
 */
export function processCsvToTrack(
  csvText: string,
  options: Omit<PipelineOptions, 'catalogEntry'> | undefined,
  catalogEntry: Partial<VehicleCatalogEntry> | undefined,
  onProgress?: (stage: WorkerProgressStage, progress: number, message?: string) => void,
  isCancelled?: () => boolean,
): ProcessedTrackPayload | null {
  onProgress?.('parsing', 0.1, 'Parsing telemetry CSV');
  if (isCancelled?.()) return null;

  onProgress?.('calibrating', 0.3, 'Calibrating IMU & resolving vehicle specs');
  const pipeline = runTelemetryPipeline(csvText, {
    ...options,
    catalogEntry: catalogEntry ?? null,
  });
  if (isCancelled?.()) return null;

  onProgress?.('kinematics', 0.65, 'Reconstructing ENU trajectory & tunnels');
  const kinematics = reconstructKinematics(pipeline.samplesIso);
  if (isCancelled?.()) return null;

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
  if (isCancelled?.()) return null;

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
/** The wait of the latest CSV that needed one. Sending that CSV again does not start it over. */
let catalogWait: { csvText: string; timeout: Promise<void> } | null = null;
const cancelledRequestIds = new Set<string>();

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

function waitForCatalog(csvText: string): Promise<unknown> {
  if (catalogWait?.csvText !== csvText) {
    catalogWait = { csvText, timeout: new Promise((done) => setTimeout(done, CATALOG_WAIT_MS)) };
  }
  return Promise.race([catalogLoad, catalogWait.timeout]);
}

function handleSearchVehicles(requestId: string, query: string, limit?: number): void {
  if (!cachedCatalog) {
    send({
      type: 'ERROR',
      requestId,
      code: 'CATALOG_NOT_LOADED',
      message: 'Vehicle catalog must be loaded with LOAD_CATALOG before searching.',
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

function handleProcessCsv(
  requestId: string,
  role: TrackRole,
  csvText: string,
  vehicleId?: number,
  options?: WorkerPipelineOptions,
): void {
  const selected = vehicleId !== undefined ? cachedCatalog?.byId.get(vehicleId) : undefined;

  const payload = processCsvToTrack(
    csvText,
    { ...options, ...(cachedCatalog ? { findCatalogVehicle: cachedCatalog.match } : {}) },
    selected ? vehicleSummaryToEntry(selected) : undefined,
    (stage, progress, message) => {
      send({ type: 'PROGRESS', requestId, stage, progress, ...(message ? { message } : {}) });
    },
    () => cancelledRequestIds.has(requestId),
  );

  if (payload === null || cancelledRequestIds.has(requestId)) {
    cancelledRequestIds.delete(requestId);
    send({ type: 'CANCELLED', requestId, targetRequestId: requestId });
    return;
  }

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
      role,
      payload,
    },
    transferables,
  );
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
            handleSearchVehicles(req.requestId, req.query, req.limit);
            break;
          case 'PROCESS_PRIMARY_CSV':
          case 'PROCESS_GHOST_CSV': {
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
              await waitForCatalog(req.csvText);
              // Cancelled or replaced during the wait: CANCEL has already been answered
              if (cancelledRequestIds.delete(req.requestId)) return;
            }
            const role = req.type === 'PROCESS_PRIMARY_CSV' ? 'primary' : 'ghost';
            handleProcessCsv(req.requestId, role, req.csvText, req.vehicleId, req.options);
            break;
          }
          case 'CANCEL':
            if (req.targetRequestId) {
              cancelledRequestIds.add(req.targetRequestId);
            }
            send({
              type: 'CANCELLED',
              requestId: req.requestId,
              ...(req.targetRequestId ? { targetRequestId: req.targetRequestId } : {}),
            });
            break;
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
