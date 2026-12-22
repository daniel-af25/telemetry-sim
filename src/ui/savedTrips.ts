/**
 * Runs the saved trips: saves the trip on screen when the user asks, and opens a saved one as the
 * main trip or as the ghost, through the same functions as a file.
 *
 * Tests:
 *   npx vitest run test/ui/savedTrips.test.ts
 */
import { splitCsvLine } from '../core/csvUtils.ts';
import { parseTimestampMs } from '../core/timestamps.ts';
import type { AppState, AppStore } from '../state/appStore.ts';
import {
  describeStorageError,
  tripId,
  type SavedTripEntry,
  type TripPreview,
  type TripStorage,
  type TripToSave,
} from '../state/sessionStorage.ts';
import type { AcceptedTrip, TripChoices } from '../state/tripRequests.ts';
import type { ProcessedTrackPayload } from '../workers/protocol.ts';
import { describeMissingCar } from './vehicleSources.ts';

/** Earlier times count from the start of the recording instead of being a date. */
const FIRST_DATE_MS = 1e12;
/** Later times are not dates in JavaScript. */
const LAST_DATE_MS = 8.64e15;

export type OpenTarget = 'main' | 'ghost';

export interface SavedTripsView {
  /** `null` until they are read, or when they cannot be. */
  trips: readonly SavedTripEntry[] | null;
  /** Saving works in this browser. */
  available: boolean;
  /** There is a trip on screen. */
  hasTrip: boolean;
  /** The id of the trip on screen, once known. */
  shownId: string | null;
  saving: boolean;
  message: { text: string; isError: boolean } | null;
  /** The trip on screen was not graded with the car chosen for it. */
  warning: string | null;
}

export interface SavedTripsOptions {
  storage: TripStorage | null;
  store: AppStore;
  panel: { render(view: Readonly<SavedTripsView>): void };
  /** The latest car and payload for the trip on screen, graded or not. */
  getChoices(): TripChoices;
  openMain(csvText: string, fileName: string, choices: TripChoices): void;
  openGhost(csvText: string, fileName: string, choices: TripChoices): void;
}

export interface SavedTrips {
  /** After the worker's answer for the main trip was put on screen. */
  mainTripShown(
    payload: Pick<ProcessedTrackPayload, 'summary' | 'vehicleSpecs'>,
    accepted: AcceptedTrip,
  ): void;
  save(): Promise<void>;
  open(id: string, target: OpenTarget): Promise<void>;
  /** The user chose something else, so a trip that is still being read is not opened. */
  cancelOpening(target: OpenTarget): void;
  rename(id: string, name: string): Promise<void>;
  remove(id: string): Promise<void>;
}

/** The first absolute time of the CSV, or `null`. */
export function findRecordedAtMs(csvText: string): number | null {
  let column = -1;
  for (let start = 0; start < csvText.length; ) {
    const end = csvText.indexOf('\n', start);
    const line = csvText.slice(start, end < 0 ? undefined : end).trim();
    start = end < 0 ? csvText.length : end + 1;
    if (line === '' || line.startsWith('#')) continue;
    const cells = splitCsvLine(line);
    if (column < 0) {
      column = cells.findIndex((cell) => cell.trim().toLowerCase() === 'timestamp_ms');
      if (column < 0) return null;
      continue;
    }
    const ms = parseTimestampMs(cells[column], 'ms');
    if (ms >= FIRST_DATE_MS && ms <= LAST_DATE_MS) return ms;
  }
  return null;
}

export function createPreview(
  csvText: string,
  { summary, vehicleSpecs }: Pick<ProcessedTrackPayload, 'summary' | 'vehicleSpecs'>,
  settings: Pick<TripPreview, 'tripMode' | 'surfaceGrip' | 'calibrationMode'>,
): TripPreview {
  return {
    recordedAtMs: findRecordedAtMs(csvText),
    durationSec: summary.totalElapsedSec,
    distanceKm: summary.totalDistanceKm,
    carName: vehicleSpecs.name,
    grade: summary.isSufficientData
      ? {
          score: summary.finalScore,
          letter: summary.grade,
          scoringVersion: summary.scoringVersion,
        }
      : null,
    tripMode: settings.tripMode,
    surfaceGrip: settings.surfaceGrip,
    calibrationMode: settings.calibrationMode,
  };
}

function hasChoices(trip: TripToSave, { vehicle, payloadKg }: TripChoices): boolean {
  return trip.vehicle?.id === vehicle?.id && trip.payloadKg === payloadKg;
}

/** The trip with choices it was never graded with, so its last grade does not belong to them. */
function withUngradedChoices(trip: TripToSave, choices: TripChoices): TripToSave {
  const carName = choices.vehicle?.name ?? (trip.vehicle ? 'Carro do CSV' : trip.preview.carName);
  return { ...trip, ...choices, preview: { ...trip.preview, carName, grade: null } };
}

export function createSavedTrips(options: SavedTripsOptions): SavedTrips {
  const { storage, store, panel } = options;
  let view: SavedTripsView = {
    trips: null,
    available: storage !== null,
    hasTrip: false,
    shownId: null,
    saving: false,
    message: storage
      ? null
      : { text: 'Este browser não permite guardar viagens. O resto funciona.', isError: false },
    warning: null,
  };
  /** The trip on screen, as it was graded last. */
  let shown: TripToSave | null = null;
  const openings: Record<OpenTarget, number> = { main: 0, ghost: 0 };
  let refreshes = 0;

  function show(partial: Partial<SavedTripsView>): void {
    view = { ...view, ...partial };
    panel.render(view);
  }

  function showError(error: unknown): void {
    show({ message: { text: describeStorageError(error), isError: true } });
  }

  async function refresh(): Promise<void> {
    if (!storage) return;
    refreshes += 1;
    const refreshId = refreshes;
    try {
      const trips = await storage.list();
      if (refreshId === refreshes) show({ trips });
    } catch (error) {
      if (refreshId !== refreshes) return;
      show({ trips: null });
      // The reason of a failed action stays
      if (!view.message?.isError) showError(error);
    }
  }

  /** Runs one action, says how it went and reads the list again, which another tab may have changed. */
  async function act(action: (storage: TripStorage) => Promise<string | null>): Promise<void> {
    if (!storage) return;
    show({ message: null });
    try {
      const text = await action(storage);
      if (text !== null) show({ message: { text, isError: false } });
    } catch (error) {
      showError(error);
    }
    await refresh();
  }

  /** A change made right before saving is still being graded, and belongs in the saved trip. */
  function gradeSettled(): Promise<void> {
    if (!store.getState().isLoading) return Promise.resolve();
    return new Promise((resolve) => {
      const unsubscribe = store.subscribe((state: Readonly<AppState>) => {
        if (state.isLoading) return;
        unsubscribe();
        resolve();
      });
    });
  }

  storage?.onOtherTabChange(() => void refresh());
  show({});
  void refresh();

  return {
    mainTripShown({ summary, vehicleSpecs }, { newTrip, csvText, vehicle, payloadKg, calibrationMode }) {
      const { tripMode, surfaceGrip } = store.getState();
      const settings = { tripMode, surfaceGrip, calibrationMode };
      shown = {
        csvText,
        name: newTrip ? newTrip.fileName.replace(/\.csv$/i, '') : (shown?.name ?? ''),
        vehicle,
        payloadKg,
        preview: createPreview(csvText, { summary, vehicleSpecs }, settings),
      };
      show({ hasTrip: true, warning: describeMissingCar(vehicle, vehicleSpecs) });
      if (!newTrip || !storage) return;

      show({ shownId: null, message: null });
      void tripId(csvText).then((shownId) => {
        if (shown?.csvText === csvText) show({ shownId });
      });
    },

    async save() {
      const requested = shown;
      if (!storage || !requested || view.saving) return;
      const choices = options.getChoices();
      show({ saving: true, message: null });
      await gradeSettled();
      // Another trip can take its place meanwhile, and then the latest edit was never graded
      const trip =
        [shown, requested].find(
          (graded) => graded?.csvText === requested.csvText && hasChoices(graded, choices),
        ) ?? withUngradedChoices(requested, choices);
      await act(async (trips) => {
        const { isNew } = await trips.save(trip);
        return isNew
          ? 'Viagem guardada neste browser.'
          : 'Esta viagem já estava guardada. O carro, a carga e a nota foram atualizados.';
      });
      show({ saving: false });
    },

    async open(id, target) {
      if (!storage) return;
      openings[target] += 1;
      const opening = openings[target];
      show({ message: null });
      try {
        const { csvText, name, vehicle, payloadKg } = await storage.load(id);
        if (opening !== openings[target]) return;
        const open = target === 'main' ? options.openMain : options.openGhost;
        open(csvText, name, { vehicle, payloadKg });
      } catch (error) {
        if (opening !== openings[target]) return;
        showError(error);
        await refresh();
      }
    },

    cancelOpening(target) {
      openings[target] += 1;
    },

    rename: (id, name) =>
      act(async (trips) => {
        await trips.rename(id, name);
        return null;
      }),

    remove: (id) =>
      act(async (trips) => {
        await trips.remove(id);
        return 'Viagem apagada.';
      }),
  };
}
