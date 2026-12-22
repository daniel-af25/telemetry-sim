/**
 * End-to-end headless orchestrator (`runTelemetryPipeline`):
 * `parseCsv -> resolveVehicleSpecs -> calibrateSamples -> computeDynamicKammLimits
 *  -> computeLoadTransfer -> detectIncidents -> computeDrivingSkillPillars -> summary`.
 *
 * Tests & CLI execution:
 *   npx vitest run test/integration/pipeline.test.ts
 *   node scripts/runPipeline.ts
 */
import {
  calibrateSamples,
  type CalibrationMode,
  type CalibrationStats,
} from './calibration.ts';
import {
  computeDynamicKammLimits,
  type DynamicKammLimitsResult,
} from './kamm.ts';
import { computeLoadTransfer } from './loadTransfer.ts';
import {
  parseCsv,
  type CsvProfile,
  type ImuRowCounts,
  type ParseCsvResult,
  type ParsedSessionVehicleMeta,
  type RejectedRowCounts,
} from './parser.ts';
import { DEFAULT_DT_SEC, DEFAULT_GAP_THRESHOLD_SEC } from './timestamps.ts';
import {
  computeDrivingSkillPillars,
  computeEffectiveDistanceKm,
  computeOverallScore,
  detectIncidents,
  hasSufficientTelemetry,
  SCORING_VERSION,
  type DrivingSkillPillar,
  type Incident,
  type ScoredSample,
} from './scoring.ts';
import type {
  LoadTransferResult,
  TripMode,
} from './types.ts';
import type { VehicleCatalogEntry } from './vehicleCatalog.ts';
import type { VehicleMatcher } from './vehicleIndex.ts';
import {
  resolveVehicleSpecs,
  type ResolvedVehicleSpecs,
  type VehicleSpecsOverrides,
} from './vehicleSpecs.ts';

const GRAVITY_MS2 = 9.80665;
const EARTH_RADIUS_KM = 6371.0;
const MAX_PLAUSIBLE_GPS_KMH = 260;
/** Share of rows that may lack a trustworthy IMU reading before the grade is withheld. */
const MAX_IMU_FAULT_SHARE = 0.01;
/** Columns of the LABSIS v2.2 export that the physics cannot do without. */
const REQUIRED_COLUMNS = [
  'timestamp_ms',
  'lat',
  'lon',
  'speed_kmh',
  'accel_x_raw_g',
  'accel_y_raw_g',
  'accel_z_raw_g',
  'gyro_z_dps',
];
/** The filters are tuned for 5 Hz: a median interval further than this from 0.2 s is refused. */
const RATE_TOLERANCE_SEC = 0.05;
/** Fewer intervals than this say too little about the sample rate (and can never be graded). */
const MIN_RATE_INTERVALS = 10;

export interface PipelineOptions {
  tripMode?: TripMode;
  calibrationMode?: CalibrationMode;
  /** The car the user picked. It replaces the CSV car completely. */
  catalogEntry?: Partial<VehicleCatalogEntry> | null;
  /** Looks the CSV car up in the catalog. */
  findCatalogVehicle?: VehicleMatcher;
  /** Values the user typed. */
  vehicleOverrides?: VehicleSpecsOverrides | null;
}

export type GradeWithheldReason =
  | 'imu_missing'
  | 'imu_dead'
  | 'imu_frozen'
  | 'imu_invalid'
  | 'gps_time_frozen';

export interface TelemetryDataQuality {
  imuRows: ImuRowCounts;
  estimatedSpeedRows: number;
  rejectedRows: RejectedRowCounts;
  repairedTimestampCount: number;
  /** Empty when the data supports a grade. */
  gradeWithheldReasons: GradeWithheldReason[];
}

export interface TelemetryPipelineSummary {
  sampleCount: number;
  movingDurationSec: number;
  totalElapsedSec: number;
  totalDistanceKm: number;
  effectiveDistanceKm: number;
  peakSpeedKmh: number;
  peakLatG: number;
  peakAccelG: number;
  peakBrakeG: number;
  maxMassConservationErrorN: number;
  incidentCount: number;
  isSufficientData: boolean;
  finalScore: number;
  grade: 'A+' | 'A' | 'B' | 'C' | 'D' | 'N/A';
  tierLabel: string;
  /** Scoring rules behind the incidents, pillars and grade. */
  scoringVersion: string;
  dataQuality: TelemetryDataQuality;
}

export interface TelemetryPipelineResult {
  profile: CsvProfile;
  metadata: Record<string, string>;
  sessionVehicleMeta?: ParsedSessionVehicleMeta;
  scalingFactor: number;
  extraChannels: string[];
  extraChannelSeries?: Record<string, Float32Array>;
  vehicleSpecs: ResolvedVehicleSpecs;
  kammLimits: DynamicKammLimitsResult;
  calibrationStats: CalibrationStats;
  samplesIso: ScoredSample[];
  loadTransfers: LoadTransferResult[];
  incidents: Incident[];
  pillars: DrivingSkillPillar[];
  summary: TelemetryPipelineSummary;
}

/**
 * End-to-end headless telemetry pipeline:
 * `parseCsv -> resolveVehicleSpecs -> calibrateSamples -> computeDynamicKammLimits
 *  -> computeLoadTransfer -> detectIncidents -> computeDrivingSkillPillars -> summary`
 */
export function runTelemetryPipeline(
  csvText: string,
  options: PipelineOptions = {},
): TelemetryPipelineResult {
  const tripMode: TripMode = options.tripMode ?? 'road';
  const calibrationMode: CalibrationMode = options.calibrationMode ?? 'auto';

  // 1. Parse raw CSV
  const parsed = parseCsv(csvText);
  assertSupportedInput(parsed);

  // 2. Resolve vehicle specs (curbMassKg + payloadKg; never GVWR)
  const sessionMeta = {
    ...parsed.metadata,
    ...(parsed.sessionVehicleMeta?.pilotWeightKg !== undefined
      ? { pilotWeightKg: parsed.sessionVehicleMeta.pilotWeightKg }
      : {}),
    ...(parsed.sessionVehicleMeta?.passengerWeightKg !== undefined
      ? { passengerWeightKg: parsed.sessionVehicleMeta.passengerWeightKg }
      : {}),
    ...(parsed.sessionVehicleMeta?.payloadKg !== undefined
      ? { payloadKg: parsed.sessionVehicleMeta.payloadKg }
      : {}),
  };

  const meta = parsed.sessionVehicleMeta;
  const find = options.catalogEntry ? undefined : options.findCatalogVehicle;
  const lookup = find?.({ catalogId: meta?.catalogId, vehicle: meta?.vehicle });
  const vehicleSpecs = resolveVehicleSpecs(
    options.catalogEntry,
    sessionMeta,
    options.vehicleOverrides,
    {
      name: meta?.vehicle,
      curbMassKg: meta?.curbWeightKg,
      powerHp: meta?.powerHp,
      match: lookup?.entry,
      unmatched: !lookup ? 'not_searched' : lookup.status === 'conflict' ? 'conflict' : 'not_found',
    },
  );

  // 3. Calibrate to ISO 8855 / SI
  const calibration = calibrateSamples(parsed.data, {
    profile: parsed.profile,
    mode: calibrationMode,
  });
  const samplesIso: ScoredSample[] = calibration.samples.map((s, i) =>
    parsed.speedEstimated[i] ? { ...s, speedEstimated: true } : s,
  );

  // 4. Compute dynamic Kamm v2.2 limits
  const kammLimits = computeDynamicKammLimits(vehicleSpecs, tripMode);

  // 5. Per-sample 4-wheel load transfer, kinematics, and summary metrics
  const theoreticalWeightN = vehicleSpecs.grossMassKg * GRAVITY_MS2;
  const loadTransfers: LoadTransferResult[] = [];
  let maxMassConservationErrorN = 0;
  let movingDurationSec = 0;
  /** Part of the moving time with a speed reading; only this counts towards a grade. */
  let measuredMovingSec = 0;
  let totalDistanceKm = 0;
  let peakSpeedKmh = 0;
  let peakLatG = 0;
  let peakAccelG = 0;
  let peakBrakeG = 0;

  let lastGpsLat: number | null = null;
  let lastGpsLon: number | null = null;
  let lastGpsElapsedSec = 0;

  for (let i = 0; i < samplesIso.length; i++) {
    const s = samplesIso[i];
    if (!s) continue;

    const lt = computeLoadTransfer(s.ax, s.ay, s.speedMs, s.omegaZ, vehicleSpecs);
    loadTransfers.push(lt);

    const totalFz = lt.fzFL + lt.fzFR + lt.fzRL + lt.fzRR;
    const massErr = Math.abs(totalFz - theoreticalWeightN);
    if (massErr > maxMassConservationErrorN) {
      maxMassConservationErrorN = massErr;
    }

    const speedKmh = s.speedMs * 3.6;
    if (speedKmh > peakSpeedKmh) peakSpeedKmh = speedKmh;
    // A stale speed (frozen GPS time) or one held from a single side proves no movement
    const provesMovement = !parsed.speedOneSided[i];
    if (!s.isGap && !parsed.gpsTimeFrozen[i] && provesMovement && speedKmh > 2.0) {
      const stepSec = s.dtSec > 0 ? s.dtSec : 0.2;
      movingDurationSec += stepSec;
      if (!s.speedEstimated) measuredMovingSec += stepSec;
    }

    if (speedKmh > 5.0) {
      const axG = s.ax / GRAVITY_MS2;
      const ayG = Math.abs(s.ay / GRAVITY_MS2);
      if (ayG > peakLatG) peakLatG = ayG;
      if (axG > peakAccelG) peakAccelG = axG;
      if (axG < 0 && Math.abs(axG) > peakBrakeG) peakBrakeG = Math.abs(axG);
    }

    if (s.gpsValid && s.lat !== null && s.lon !== null) {
      if (lastGpsLat !== null && lastGpsLon !== null && speedKmh >= 2.0) {
        const dKm = haversineKm(lastGpsLat, lastGpsLon, s.lat, s.lon);
        const dtGps = s.elapsedSec - lastGpsElapsedSec;
        const impliedKmh = dtGps > 0 ? dKm / (dtGps / 3600) : 0;
        if (provesMovement && impliedKmh <= MAX_PLAUSIBLE_GPS_KMH) {
          totalDistanceKm += dKm;
        }
      }
      lastGpsLat = s.lat;
      lastGpsLon = s.lon;
      lastGpsElapsedSec = s.elapsedSec;
    }
  }

  // 6. Detect & cluster 7-category incidents
  const incidents = detectIncidents(samplesIso, kammLimits);

  // 7. Compute 5 Driving Skill Pillars & global summary
  const effectiveDistanceKm = computeEffectiveDistanceKm(totalDistanceKm, movingDurationSec);
  const gradeWithheldReasons: GradeWithheldReason[] = [];
  const { missing, dead, frozen, invalid } = parsed.imuRows;
  if (missing + dead + frozen + invalid > (samplesIso.length + invalid) * MAX_IMU_FAULT_SHARE) {
    if (missing > 0) gradeWithheldReasons.push('imu_missing');
    if (dead > 0) gradeWithheldReasons.push('imu_dead');
    if (frozen > 0) gradeWithheldReasons.push('imu_frozen');
    if (invalid > 0) gradeWithheldReasons.push('imu_invalid');
  }
  if (parsed.gpsTimeFrozen.includes(true)) gradeWithheldReasons.push('gps_time_frozen');
  const isSufficientData =
    gradeWithheldReasons.length === 0 &&
    hasSufficientTelemetry(samplesIso.length, measuredMovingSec);
  const pillars = computeDrivingSkillPillars(samplesIso, incidents, effectiveDistanceKm);
  const overall = computeOverallScore(pillars);

  const totalElapsedSec =
    samplesIso.length > 0 ? (samplesIso[samplesIso.length - 1]?.elapsedSec ?? 0) : 0;

  let extraChannelSeries: Record<string, Float32Array> | undefined;
  if (parsed.extraChannels.length > 0 && parsed.data.length > 0) {
    extraChannelSeries = {};
    const sampleCount = parsed.data.length;
    for (const ch of parsed.extraChannels) {
      const arr = new Float32Array(sampleCount);
      for (let i = 0; i < sampleCount; i++) {
        const val = parsed.data[i]?.extras?.[ch];
        arr[i] = val !== undefined && Number.isFinite(val) ? val : Number.NaN;
      }
      extraChannelSeries[ch] = arr;
    }
  }

  return {
    profile: parsed.profile,
    metadata: parsed.metadata,
    ...(parsed.sessionVehicleMeta ? { sessionVehicleMeta: parsed.sessionVehicleMeta } : {}),
    scalingFactor: parsed.scalingFactor,
    extraChannels: parsed.extraChannels,
    ...(extraChannelSeries ? { extraChannelSeries } : {}),
    vehicleSpecs,
    kammLimits,
    calibrationStats: calibration.stats,
    samplesIso,
    loadTransfers,
    incidents,
    pillars,
    summary: {
      sampleCount: samplesIso.length,
      movingDurationSec,
      totalElapsedSec,
      totalDistanceKm,
      effectiveDistanceKm,
      peakSpeedKmh,
      peakLatG,
      peakAccelG,
      peakBrakeG,
      maxMassConservationErrorN,
      incidentCount: incidents.length,
      isSufficientData,
      finalScore: isSufficientData ? overall.score : 0,
      grade: isSufficientData ? overall.grade : 'N/A',
      tierLabel: isSufficientData ? overall.tierLabel : 'INSUFFICIENT DATA',
      scoringVersion: SCORING_VERSION,
      dataQuality: {
        imuRows: parsed.imuRows,
        estimatedSpeedRows: parsed.speedEstimated.filter(Boolean).length,
        rejectedRows: parsed.rejectedRows,
        repairedTimestampCount: parsed.repairedTimestampCount,
        gradeWithheldReasons,
      },
    },
  };
}

/** Rejects, with a message for the user, input that the physics core cannot process. */
function assertSupportedInput(parsed: ParseCsvResult): void {
  if (parsed.columns.length === 0) {
    throw new Error('O ficheiro está vazio.');
  }
  if (parsed.delimiter === ';') {
    throw new Error(
      'O CSV está separado por ";", como o grava o Excel em português. Carrega o ficheiro ' +
        'original exportado pelo LABSIS v2.2, sem o abrir nem gravar no Excel.',
    );
  }
  if (parsed.profile !== 'labsis_v22_export') {
    throw new Error(
      'Formato não suportado. Só é aceite o CSV exportado pelo LABSIS v2.2, com registo a 5 Hz.',
    );
  }

  const absent = REQUIRED_COLUMNS.filter((name) => !parsed.columns.includes(name));
  if (absent.length > 0) {
    throw new Error(
      `Faltam colunas obrigatórias do LABSIS v2.2: ${absent.join(', ')}. ` +
        'Exporta a sessão novamente no LABSIS v2.2.',
    );
  }

  if (parsed.data.length === 0) {
    const { incompleteRow, invalidValue, spike } = parsed.rejectedRows;
    const rejected = incompleteRow + invalidValue + spike;
    throw new Error(
      'O CSV não tem nenhuma linha válida' +
        (rejected > 0 ? ` (${rejected} linhas rejeitadas)` : '') +
        '. Exporta a sessão novamente no LABSIS v2.2.',
    );
  }

  const intervalSec = medianIntervalSec(parsed.data);
  if (intervalSec !== null && Math.abs(intervalSec - DEFAULT_DT_SEC) > RATE_TOLERANCE_SEC) {
    throw new Error(
      `Taxa de amostragem não suportada: detetados ${Number((1 / intervalSec).toFixed(2))} Hz. ` +
        'Só é suportado o LABSIS v2.2 a 5 Hz.',
    );
  }
}

/** Median time between rows, ignoring recording gaps unless every interval is one. */
function medianIntervalSec(data: ParseCsvResult['data']): number | null {
  const all = data.slice(1).map((p, i) => (p.elapsedSec ?? 0) - (data[i]?.elapsedSec ?? 0));
  if (all.length < MIN_RATE_INTERVALS) return null;
  const gapFree = all.filter((dt) => dt <= DEFAULT_GAP_THRESHOLD_SEC);
  const intervals = (gapFree.length > 0 ? gapFree : all).sort((a, b) => a - b);
  return intervals[intervals.length >> 1] ?? null;
}

function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLon = (lon2 - lon1) * toRad;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * toRad) *
      Math.cos(lat2 * toRad) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  return 2 * EARTH_RADIUS_KM * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}
