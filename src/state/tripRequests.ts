/**
 * Keeps track of which trip is on screen, which file is still being checked, and which request the
 * worker is answering, so that a late or unrelated answer never changes the state of another one.
 * The ghost, a second trip compared with the main one, has requests of its own under the same rules.
 *
 * Tests:
 *   npx vitest run test/ui/tripRequests.test.ts
 */
import type { CalibrationMode } from '../core/calibration.ts';
import type { TripMode } from '../core/types.ts';

/** Settings that apply to the loaded trip and to the next ones. */
export interface GradingSettings {
  tripMode: TripMode;
  surfaceGrip: number;
  calibrationMode: CalibrationMode;
}

/** A car picked from the catalog. */
export interface SelectedVehicle {
  id: number;
  name: string;
}

/** What the user set for one trip. A saved trip brings it along. */
export interface TripChoices {
  /** `null` takes the car of the CSV. */
  vehicle: SelectedVehicle | null;
  /** `null` takes the payload of the CSV. */
  payloadKg: number | null;
}

export interface TripRequest extends GradingSettings {
  csvText: string;
  vehicleId: number | undefined;
  /** `null` takes the payload of the CSV. */
  payloadKg: number | null;
}

export interface AcceptedTrip {
  /** `null` when the trip on screen was graded again. */
  newTrip: { fileName: string; vehicleDropped: boolean } | null;
  csvText: string;
  /** The car the user selected, or `null` when it came from the CSV. */
  vehicle: SelectedVehicle | null;
  /** A saved trip brought another car than the one selected before. */
  vehicleReplaced: boolean;
  /** The payload the user typed, or `null` when it came from the CSV. */
  payloadKg: number | null;
  /** The calibration that was asked for. The choice of the user may have changed since. */
  calibrationMode: CalibrationMode;
}

export interface TripRequests {
  /**
   * A file replaces the trip on screen only once the worker accepts it. `choices` are those of a
   * saved trip, and replace any car or payload set before.
   */
  openFile(csvText: string, fileName: string, choices?: TripChoices): void;
  selectVehicle(vehicleId: number | undefined, name?: string): void;
  setPayload(payloadKg: number): void;
  /** The latest car and payload for the trip on screen, also while another one loads. */
  shownChoices(): TripChoices;
  /** What to send to the worker, or `null` without a trip. It replaces the previous request. */
  start(requestId: string): TripRequest | null;
  isActive(requestId: string): boolean;
  /** `null` when the answer is not for the active request. */
  accept(requestId: string): AcceptedTrip | null;
  /**
   * `null` when the error is not from the active request. `regrade` says that the trip on screen
   * lacks a change that the refused file cancelled.
   */
  refuse(requestId: string): { regrade: boolean } | null;
  /** Gives up on the active request and its file. */
  abort(): void;
}

export function createTripRequests(getSettings: () => GradingSettings): TripRequests {
  let shownCsvText: string | null = null;
  let pendingFile: {
    csvText: string;
    fileName: string;
    previousPayloadKg: number | null;
    previousVehicle: SelectedVehicle | null;
  } | null = null;
  let vehicle: SelectedVehicle | null = null;
  let payloadKg: number | null = null;
  let activeRequestId: string | null = null;
  /** Settings of the latest request, and of the request that produced the trip on screen. */
  let requestedSettings = '';
  let requestedCalibration: CalibrationMode = 'auto';
  let shownSettings = '';

  function settingsKey(): string {
    const { tripMode, surfaceGrip, calibrationMode } = getSettings();
    return JSON.stringify([tripMode, surfaceGrip, calibrationMode, vehicle?.id ?? null, payloadKg]);
  }

  function abort(): void {
    activeRequestId = null;
    if (!pendingFile) return;
    payloadKg = pendingFile.previousPayloadKg;
    vehicle = pendingFile.previousVehicle;
    pendingFile = null;
  }

  return {
    openFile(csvText, fileName, choices) {
      pendingFile = {
        csvText,
        fileName,
        previousPayloadKg: pendingFile ? pendingFile.previousPayloadKg : payloadKg,
        previousVehicle: pendingFile ? pendingFile.previousVehicle : vehicle,
      };
      // The payload of the new CSV counts until the user edits it
      payloadKg = choices?.payloadKg ?? null;
      // A car selected for the trip on screen does not carry over to another one
      if (choices) vehicle = choices.vehicle;
      // Before the first trip there is none, and the car of a saved trip that never showed is gone
      else vehicle = shownCsvText === null ? pendingFile.previousVehicle : null;
    },

    // A choice made while a file loads also stands if that file is refused
    selectVehicle(vehicleId, name = '') {
      vehicle = vehicleId === undefined ? null : { id: vehicleId, name };
      if (pendingFile) pendingFile.previousVehicle = vehicle;
    },

    setPayload(nextPayloadKg) {
      payloadKg = nextPayloadKg;
      if (pendingFile) pendingFile.previousPayloadKg = nextPayloadKg;
    },

    shownChoices: () =>
      pendingFile
        ? { vehicle: pendingFile.previousVehicle, payloadKg: pendingFile.previousPayloadKg }
        : { vehicle, payloadKg },

    start(requestId) {
      const csvText = pendingFile?.csvText ?? shownCsvText;
      // An empty file is sent too: the worker refuses it with a message
      if (csvText === null) return null;
      activeRequestId = requestId;
      requestedSettings = settingsKey();
      const { tripMode, surfaceGrip, calibrationMode } = getSettings();
      requestedCalibration = calibrationMode;
      return {
        csvText,
        vehicleId: vehicle?.id,
        payloadKg,
        tripMode,
        surfaceGrip,
        calibrationMode,
      };
    },

    isActive: (requestId) => requestId === activeRequestId,

    accept(requestId) {
      if (requestId !== activeRequestId) return null;
      activeRequestId = null;
      shownSettings = requestedSettings;
      const calibrationMode = requestedCalibration;
      if (!pendingFile) {
        return {
          newTrip: null,
          csvText: shownCsvText ?? '',
          vehicle,
          vehicleReplaced: false,
          payloadKg,
          calibrationMode,
        };
      }

      const { csvText, fileName, previousVehicle } = pendingFile;
      shownCsvText = csvText;
      pendingFile = null;
      const vehicleDropped = previousVehicle !== null && vehicle === null;
      const newTrip = { fileName, vehicleDropped };
      const vehicleReplaced = vehicle !== null && vehicle.id !== previousVehicle?.id;
      return { newTrip, csvText, vehicle, vehicleReplaced, payloadKg, calibrationMode };
    },

    refuse(requestId) {
      if (requestId !== activeRequestId) return null;
      const refusedFile = pendingFile !== null;
      abort();
      return {
        regrade: refusedFile && shownCsvText !== null && settingsKey() !== shownSettings,
      };
    },

    abort,
  };
}

export interface GhostRequest extends GradingSettings {
  csvText: string;
  vehicleId: number | undefined;
  /** `null` takes the payload of the CSV. */
  payloadKg: number | null;
}

export interface GhostRequests {
  /**
   * A file replaces the ghost on screen only once the worker accepts it. Without the `choices` of a
   * saved trip it takes the car and payload of its CSV.
   */
  openFile(csvText: string, fileName: string, choices?: TripChoices): void;
  /** The main trip has other positions now, so the ghost must be compared with it again. */
  mainTripChanged(): void;
  /**
   * What to send to the worker, which replaces the previous request, or `null` when there is no
   * ghost, no main trip, or nothing that the ghost on screen or the active request lacks.
   */
  start(requestId: string): GhostRequest | null;
  isActive(requestId: string): boolean;
  /** `null` when the answer is not for the active request. */
  accept(
    requestId: string,
  ): { fileName: string; vehicle: SelectedVehicle | null; isNew: boolean } | null;
  /**
   * `null` when the error is not from the active request. `removed`: it was about the ghost on
   * screen, which is gone. Otherwise a new file was refused, and the ghost on screen stays.
   */
  refuse(requestId: string): { removed: boolean } | null;
  remove(): void;
  /** Gives up on the active request and its file. */
  abort(): void;
}

interface GhostFile extends TripChoices {
  csvText: string;
  fileName: string;
}

export function createGhostRequests(getSettings: () => GradingSettings): GhostRequests {
  let shown: GhostFile | null = null;
  let pending: GhostFile | null = null;
  /** Counts the main trips. 0: none yet. */
  let mainTrip = 0;
  let active: { requestId: string; key: string } | null = null;
  /** What the ghost on screen was graded and compared with. */
  let shownKey = '';

  function currentKey(): string {
    const { tripMode, surfaceGrip, calibrationMode } = getSettings();
    return JSON.stringify([mainTrip, tripMode, surfaceGrip, calibrationMode]);
  }

  function abort(): void {
    active = null;
    pending = null;
  }

  return {
    openFile(csvText, fileName, choices = { vehicle: null, payloadKg: null }) {
      pending = { csvText, fileName, ...choices };
      active = null;
    },

    mainTripChanged() {
      mainTrip += 1;
    },

    start(requestId) {
      const file = pending ?? shown;
      if (!file || mainTrip === 0) return null;
      const key = currentKey();
      if (active ? active.key === key : !pending && shownKey === key) return null;
      active = { requestId, key };
      const { tripMode, surfaceGrip, calibrationMode } = getSettings();
      return {
        csvText: file.csvText,
        vehicleId: file.vehicle?.id,
        payloadKg: file.payloadKg,
        tripMode,
        surfaceGrip,
        calibrationMode,
      };
    },

    isActive: (requestId) => requestId === active?.requestId,

    accept(requestId) {
      if (!active || requestId !== active.requestId) return null;
      const isNew = pending !== null;
      shown = pending ?? shown;
      shownKey = active.key;
      abort();
      return shown && { fileName: shown.fileName, vehicle: shown.vehicle, isNew };
    },

    refuse(requestId) {
      if (!active || requestId !== active.requestId) return null;
      const removed = pending === null;
      if (removed) shown = null;
      abort();
      return { removed };
    },

    remove() {
      shown = null;
      abort();
    },

    abort,
  };
}
