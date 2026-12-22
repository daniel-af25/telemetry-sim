/**
 * Shared data contracts across the headless core (`src/core/`).
 * All modules downstream of `calibration.ts` operate in SI / ISO 8855 (m, m/s, m/s², rad, rad/s, N).
 *
 * Typecheck:
 *   npm run typecheck
 */
export type TripMode = 'road' | 'competition';

export type IncidentCategory =
  | 'braking'
  | 'lateral'
  | 'acceleration'
  | 'combined_brake'
  | 'combined_traction'
  | 'bump'
  | 'slip';

export interface IncidentCandidate {
  category: IncidentCategory;
  points: number;
  excessRatio: number;
  timestamp?: string | number;
}

export interface Incident extends IncidentCandidate {
  timeStr: string;
  elapsedSec: number;
  timestamp: string | number;
  lat: number | null;
  lon: number | null;
  reason: string;
  intensity: string;
}

export interface TelemetryPointRaw {
  timestamp: string | number;
  lat: number | null;
  lon: number | null;
  gpsValid?: boolean;
  speed: number;          // km/h
  accelX: number;         // g (bruto do sensor)
  accelY: number;         // g (bruto do sensor)
  accelZ: number;         // g (bruto do sensor)
  accelLatCompG?: number; // g (lateral compensada LABSIS v2.2)
  accelLonCompG?: number; // g (longitudinal compensada LABSIS v2.2)
  gyroZ: number;          // °/s
  gyroX?: number;
  gyroY?: number;
  alt?: number;
  roadGradePct?: number;
  kammIndex?: number;
  timestampMs?: number;
  elapsedSec?: number;
  dtSec?: number;
  isGap?: boolean;
  /** `speed` was filled in for a row without a reading. */
  speedEstimated?: boolean;
  extras?: Record<string, number>;
}

export interface VehicleSpecs {
  id?: number;
  name: string;
  grossMassKg: number;
  curbMassKg: number;
  payloadKg: number;
  powerHp: number;
  wheelbaseL: number;       // m
  trackF: number;           // m
  trackR: number;           // m
  cgHeight: number;         // m
  frontWeightRatio: number; // lr / L
  frontRollShare: number;   // lambda_roll,f
  maxSteerRad?: number;     // rad (default ~35° = 0.6109 rad)
  tireSize: string;
  tireRadiusM: number;
  surfaceGrip: number;
  /** Estimated body lean, only for display. See `estimateBodyLean`. */
  rollRadPerG?: number;
  pitchRadPerG?: number;
}

export interface LoadTransferResult {
  fzFL: number;
  fzFR: number;
  fzRL: number;
  fzRR: number;
  fxFL: number;
  fxFR: number;
  fxRL: number;
  fxRR: number;
  fyFL: number;
  fyFR: number;
  fyRL: number;
  fyRR: number;
  yawMoment: number;
  steerRad: number;
  rollRad: number;
  pitchRad: number;
}

export interface KammLimits {
  accelLimit: number;
  brakeLimit: number;
  latLimit: number;
  gripLimitG: number;
}

export interface CalibratedSampleIso {
  sampleIndex?: number;
  timestamp?: string | number;
  timestampMs?: number;
  ax: number;
  ay: number;
  az: number;
  omegaX?: number;
  omegaY?: number;
  omegaZ: number;
  speedMs: number;
  roadGradePct: number;
  pitchSlopeRad?: number;
  elapsedSec: number;
  dtSec: number;
  isGap: boolean;
  lat: number | null;
  lon: number | null;
  gpsValid: boolean;
}
