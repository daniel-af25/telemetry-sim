/**
 * Runs the comparison of several trips: keeps which ones the user chose, grades them one after the
 * other with the current settings, and compares them. The trip on screen, its playback and a
 * recording are never touched, except when the user opens a part in the replay.
 *
 * Whatever changes a grade (settings, car, payload, a deleted trip) makes the result out of date. It
 * is worked out again while the panel is open, or when it opens.
 *
 * Tests:
 *   npx vitest run test/ui/tripComparison.test.ts
 */
import { SCORING_VERSION } from '../core/scoring.ts';
import {
  MAX_COMPARED_TRIPS,
  MIN_COMPARED_TRIPS,
  type ComparableTrip,
  type ComparisonSettings,
  type TripComparison,
} from '../core/sessionComparison.ts';
import type { AppStore } from '../state/appStore.ts';
import { describeStorageError, type TripStorage } from '../state/sessionStorage.ts';
import type { AcceptedTrip, TripChoices } from '../state/tripRequests.ts';
import type {
  CompareTripsRequest,
  ProcessComparisonCsvRequest,
  ProcessedComparisonPayload,
  WorkerResponse,
} from '../workers/protocol.ts';
import { describeEntry } from './savedTripLabels.ts';
import type { SavedTripsView } from './savedTrips.ts';
import { describeMissingCar } from './vehicleSources.ts';

/** A trip that can be chosen. */
export interface TripChoice {
  id: string;
  name: string;
  details: string[];
  isOnScreen: boolean;
  /** `false` for a saved trip that cannot be read. */
  isReadable: boolean;
}

export interface GradedTrip extends ComparableTrip, Omit<ProcessedComparisonPayload, keyof ComparableTrip> {
  summary: ProcessedComparisonPayload['summary'];
  dataQuality: ProcessedComparisonPayload['dataQuality'];
  /** The car chosen for the trip was not found. */
  warning: string | null;
}

export interface ComparisonResult {
  settings: ComparisonSettings;
  trips: GradedTrip[];
  comparison: TripComparison;
}

export interface ComparisonView {
  isOpen: boolean;
  /** The trip on screen first. */
  choices: TripChoice[];
  selected: ReadonlySet<string>;
  progress: { done: number; total: number } | null;
  /** The latest one, also while another is worked out. */
  result: ComparisonResult | null;
  /** Chosen trips that could not be graded. */
  failures: { id: string; message: string }[];
  /** Why the last action failed. */
  message: string | null;
}

export interface TripComparisonOptions {
  store: AppStore;
  storage: Pick<TripStorage, 'load'> | null;
  panel: { render(view: Readonly<ComparisonView>): void };
  post(request: ProcessComparisonCsvRequest | CompareTripsRequest): void;
  nextRequestId(): string;
  /** The latest car and payload for the trip on screen. */
  getScreenChoices(): TripChoices;
  openMain(csvText: string, name: string, choices: TripChoices): void;
  /** Shows the trip on screen at a time. */
  showAt(sec: number): void;
}

export interface TripComparisonController {
  setOpen(open: boolean): void;
  toggleTrip(id: string): void;
  /** Shows a trip at a time in the replay, and opens it first when it is not on screen. */
  replay(id: string, sec: number): Promise<void>;
  /** After the worker's answer for the main trip was put on screen. */
  mainTripShown(accepted: Pick<AcceptedTrip, 'newTrip' | 'csvText'>): void;
  setSavedTrips(view: Pick<SavedTripsView, 'trips' | 'shownId'>): void;
  /** Whether the message was for a trip of the comparison. */
  handleResponse(message: WorkerResponse): boolean;
  workerFailed(): void;
}

type ComparisonResponse = Extract<
  WorkerResponse,
  { type: 'PROCESSED_COMPARISON' | 'TRIPS_COMPARED' }
>;

/** Only what the comparison reads, because all of it is copied to the worker. */
function forWorker({
  id,
  settings,
  track: { length, t, lat, lon, speedMs, flags, ax, ay, kammIndex },
  summary: { finalScore, scoringVersion },
  incidents,
  vehicleSpecs,
  kammLimits,
  dataQuality: { level, reasons, calibration },
}: GradedTrip): ComparableTrip {
  return {
    id,
    settings,
    track: { length, t, lat, lon, speedMs, flags, ax, ay, kammIndex },
    summary: { finalScore, scoringVersion },
    incidents,
    vehicleSpecs,
    kammLimits,
    dataQuality: { level, reasons, calibration },
  };
}

export function createTripComparison(options: TripComparisonOptions): TripComparisonController {
  const { store, storage, panel } = options;
  let view: ComparisonView = {
    isOpen: false,
    choices: [],
    selected: new Set(),
    progress: null,
    result: null,
    failures: [],
    message: storage ? null : 'Este browser não permite guardar viagens, por isso não há outras para comparar.',
  };
  let saved: SavedTripsView['trips'] = null;
  let screen: { csvText: string; name: string; id: string | null } | null = null;
  /** The trips graded so far, with what they were graded with. */
  const graded = new Map<string, { key: string; trip: GradedTrip }>();
  /** Counts the runs, so that one that was replaced stops. */
  let run = 0;
  /** What the current run, or else the result, is about. */
  let wantedKey = '';
  let waiting: {
    requestId: string;
    resolve(message: ComparisonResponse): void;
    reject(error: Error): void;
  } | null = null;
  /** A trip that is being opened for the replay. */
  let opening: { csvText: string; sec: number } | null = null;
  let replays = 0;

  function show(partial: Partial<ComparisonView>): void {
    view = { ...view, ...partial };
    panel.render(view);
  }

  function getSettings(): ComparisonSettings {
    const { tripMode, surfaceGrip, calibrationMode } = store.getState();
    return { tripMode, surfaceGrip, calibrationMode, scoringVersion: SCORING_VERSION };
  }

  function choicesOf(id: string): TripChoices {
    if (id === screen?.id) return options.getScreenChoices();
    const info = saved?.find((entry) => entry.id === id)?.info;
    return { vehicle: info?.vehicle ?? null, payloadKg: info?.payloadKg ?? null };
  }

  function gradeKey(id: string, { vehicle, payloadKg }: TripChoices): string {
    return JSON.stringify([id, vehicle?.id ?? null, payloadKg, getSettings()]);
  }

  /** In the order of the list, so that a trip keeps its letter when others are added after it. */
  function selectedIds(): string[] {
    return view.choices.filter(({ id }) => view.selected.has(id)).map(({ id }) => id);
  }

  /** Sends one request and waits for its answer. */
  function ask(
    toRequest: (requestId: string) => ProcessComparisonCsvRequest | CompareTripsRequest,
  ): Promise<ComparisonResponse> {
    const requestId = options.nextRequestId();
    return new Promise((resolve, reject) => {
      waiting = { requestId, resolve, reject };
      options.post(toRequest(requestId));
    });
  }

  async function grade(
    csvText: string,
    { vehicle, payloadKg }: TripChoices,
  ): Promise<ProcessedComparisonPayload> {
    const { tripMode, surfaceGrip, calibrationMode } = getSettings();
    const answer = await ask((requestId) => ({
      type: 'PROCESS_COMPARISON_CSV',
      requestId,
      csvText,
      ...(vehicle ? { vehicleId: vehicle.id } : {}),
      options: {
        tripMode,
        calibrationMode,
        vehicleOverrides: { surfaceGrip, ...(payloadKg !== null ? { payloadKg } : {}) },
      },
    }));
    if (answer.type !== 'PROCESSED_COMPARISON') throw new Error('Resposta inesperada.');
    return answer.payload;
  }

  async function compare(
    trips: readonly GradedTrip[],
    settings: ComparisonSettings,
  ): Promise<TripComparison> {
    const answer = await ask((requestId) => ({
      type: 'COMPARE_TRIPS',
      requestId,
      trips: trips.map(forWorker),
      settings,
    }));
    if (answer.type !== 'TRIPS_COMPARED') throw new Error('Resposta inesperada.');
    return answer.comparison;
  }

  /** `null` when the run was replaced while the trip was read. */
  async function gradeTrip(
    id: string,
    choices: TripChoices,
    thisRun: number,
  ): Promise<GradedTrip | null> {
    const csvText = id === screen?.id ? screen.csvText : (await storage?.load(id))?.csvText;
    if (thisRun !== run) return null;
    const settings = getSettings();
    const payload = await grade(csvText ?? '', choices);
    const warning = describeMissingCar(choices.vehicle, payload.vehicleSpecs);
    return { ...payload, id, settings, warning };
  }

  /** Works the result out again, unless it is up to date. */
  async function refresh(): Promise<void> {
    if (!view.isOpen) return;
    const wanted = selectedIds().map((id) => {
      const choices = choicesOf(id);
      return { id, choices, key: gradeKey(id, choices) };
    });
    const key = JSON.stringify(wanted.map((trip) => trip.key));
    if (key === wantedKey) return;
    wantedKey = key;
    const thisRun = ++run;
    waiting = null;
    for (const id of graded.keys()) if (!view.selected.has(id)) graded.delete(id);

    if (wanted.length < MIN_COMPARED_TRIPS) {
      show({ result: null, progress: null, failures: [] });
      return;
    }

    const trips: GradedTrip[] = [];
    const failures: ComparisonView['failures'] = [];
    const settings = getSettings();
    for (const [done, trip] of wanted.entries()) {
      const known = graded.get(trip.id);
      if (known?.key === trip.key) {
        trips.push(known.trip);
        continue;
      }
      show({ progress: { done, total: wanted.length } });
      try {
        const result = await gradeTrip(trip.id, trip.choices, thisRun);
        if (!result || thisRun !== run) return;
        graded.set(trip.id, { key: trip.key, trip: result });
        trips.push(result);
      } catch (error) {
        if (thisRun !== run) return;
        failures.push({ id: trip.id, message: describeFailure(error) });
      }
    }
    show({ progress: { done: wanted.length, total: wanted.length } });
    try {
      const comparison = await compare(trips, settings);
      if (thisRun === run) show({ progress: null, failures, result: { settings, trips, comparison } });
    } catch (error) {
      if (thisRun !== run) return;
      show({ progress: null, failures, result: null, message: describeFailure(error) });
      wantedKey = '';
    }
  }

  /** The trips to choose from. A trip that is gone leaves the comparison. */
  function updateChoices(): void {
    const choices: TripChoice[] = [];
    if (screen?.id) {
      const { id, name } = screen;
      const entry = saved?.find((trip) => trip.id === id);
      choices.push({
        id,
        name: entry?.info?.name ?? name,
        details: entry?.info ? describeEntry(entry).lines.slice(0, 1) : ['Não guardada'],
        isOnScreen: true,
        isReadable: true,
      });
    }
    for (const entry of saved ?? []) {
      if (entry.id === screen?.id) continue;
      const { name, lines } = describeEntry(entry);
      choices.push({
        id: entry.id,
        name,
        details: entry.info ? lines.slice(0, 2) : lines,
        isOnScreen: false,
        isReadable: entry.info !== null,
      });
    }
    const readable = new Set(choices.filter((trip) => trip.isReadable).map(({ id }) => id));
    show({ choices, selected: new Set([...view.selected].filter((id) => readable.has(id))) });
    selectScreenTrip();
    void refresh();
  }

  /** The trip on screen is the first choice, as long as the user has made none. */
  function selectScreenTrip(): void {
    if (view.isOpen && view.selected.size === 0 && screen?.id) {
      show({ selected: new Set([screen.id]) });
    }
  }

  store.subscribe((state, previous) => {
    if (
      state.tripMode !== previous.tripMode ||
      state.surfaceGrip !== previous.surfaceGrip ||
      state.calibrationMode !== previous.calibrationMode
    ) {
      void refresh();
    }
  });
  panel.render(view);

  return {
    setOpen(open) {
      if (open === view.isOpen) return;
      if (!open) {
        // What is not done, or failed, is tried again next time, from the trips graded so far
        if (view.progress || view.failures.length > 0) {
          run++;
          waiting = null;
          wantedKey = '';
        }
        show({ isOpen: false, progress: null });
        return;
      }
      show({ isOpen: true, message: storage ? null : view.message });
      selectScreenTrip();
      void refresh();
    },

    toggleTrip(id) {
      const selected = new Set(view.selected);
      const isKnown = view.choices.some((trip) => trip.id === id && trip.isReadable);
      if (!selected.delete(id) && isKnown && selected.size < MAX_COMPARED_TRIPS) selected.add(id);
      show({ selected, message: storage ? null : view.message });
      void refresh();
    },

    async replay(id, sec) {
      const thisReplay = ++replays;
      if (id === screen?.id) {
        options.showAt(sec);
        return;
      }
      try {
        const trip = await storage?.load(id);
        if (!trip || thisReplay !== replays) return;
        const { csvText, name, vehicle, payloadKg } = trip;
        opening = { csvText, sec };
        options.openMain(csvText, name, { vehicle, payloadKg });
      } catch (error) {
        if (thisReplay === replays) show({ message: describeFailure(error) });
      }
    },

    mainTripShown({ newTrip, csvText }) {
      if (newTrip) {
        // The id follows from the saved trips
        screen = { csvText, name: newTrip.fileName.replace(/\.csv$/i, ''), id: null };
        replays++;
        const wanted = opening?.csvText === csvText ? opening : null;
        opening = null;
        if (wanted) options.showAt(wanted.sec);
      }
      void refresh();
    },

    setSavedTrips({ trips, shownId }) {
      if (trips === saved && shownId === (screen?.id ?? null)) return;
      saved = trips;
      if (screen) screen = { ...screen, id: shownId };
      updateChoices();
    },

    handleResponse(message) {
      if (message.type === 'PROCESSED_COMPARISON' || message.type === 'TRIPS_COMPARED') {
        if (message.requestId !== waiting?.requestId) return true;
        const { resolve } = waiting;
        waiting = null;
        resolve(message);
        return true;
      }
      if (message.type !== 'ERROR' || message.requestId !== waiting?.requestId) return false;
      const { reject } = waiting;
      waiting = null;
      reject(new Error(message.message));
      return true;
    },

    workerFailed() {
      waiting?.reject(new Error('O processamento falhou. Tenta de novo.'));
      waiting = null;
    },
  };
}

/** The worker explains its own errors. The others come from the storage. */
function describeFailure(error: unknown): string {
  return error instanceof Error && error.constructor === Error
    ? error.message
    : describeStorageError(error);
}
