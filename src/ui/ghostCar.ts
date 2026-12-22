/**
 * Runs the ghost: asks the worker for the second trip, keeps it compared with the main one, and
 * moves its car, route and panel. It never touches the main trip, its playback or a recording.
 *
 * The simulated car of the speed limit can take the place of the second trip, but never replaces one
 * that is loaded or loading.
 *
 * On a shared stretch the ghost car is where the second trip was after the same time since the
 * stretch began. Elsewhere there is nothing to compare, and the car is hidden.
 *
 * Tests:
 *   npx vitest run test/ui/ghostCar.test.ts
 */
import type { CalibrationMode } from '../core/calibration.ts';
import {
  createGhostComparison,
  extractRoute,
  type GhostComparison,
  type GhostDifference,
} from '../core/ghostSync.ts';
import {
  createInterpolator,
  type SampleFrame,
  type TelemetryInterpolator,
} from '../core/interpolator.ts';
import type { TelemetryTrackSoA } from '../core/soa.ts';
import type { ResolvedVehicleSpecs } from '../core/vehicleSpecs.ts';
import type { AppStore, GhostCarState } from '../state/appStore.ts';
import { createGhostRequests, type TripChoices } from '../state/tripRequests.ts';
import type { ProcessGhostCsvRequest, WorkerResponse } from '../workers/protocol.ts';
import { describeTimeDifference, NO_KNOWN_LIMIT, NO_SHARED_ROAD } from './ghostLabels.ts';
import type { GhostPanel } from './ghostPanel.ts';
import type { GhostRoute } from './ghostRoute.ts';
import type { ThreeVehicleLayerController } from './threeLayer.ts';
import { describeMissingCar } from './vehicleSources.ts';

export interface GhostCarOptions {
  store: AppStore;
  getTimeSec(): number;
  post(request: ProcessGhostCsvRequest): void;
  nextRequestId(): string;
  car: Pick<ThreeVehicleLayerController, 'setSpecs' | 'updateFrame' | 'setVisible'>;
  route: Pick<GhostRoute, 'show'>;
  panel: Pick<GhostPanel, 'syncState' | 'setComparison' | 'update'>;
}

/** The recorded trip driven at the limit. */
export interface SimulatedGhost {
  track: TelemetryTrackSoA;
  comparison: GhostComparison;
  vehicleSpecs: ResolvedVehicleSpecs;
}

export interface GhostCar {
  /** `choices` are the car and payload of a saved trip. */
  openFile(csvText: string, fileName: string, choices?: TripChoices): void;
  remove(): void;
  setVisible(visible: boolean): void;
  /** `false` when a second trip is loaded or loading, which stays. `null` removes the simulation. */
  showSimulation(simulation: SimulatedGhost | null): boolean;
  /** After the worker's answer for the main trip was put on screen. */
  mainTripShown(
    track: TelemetryTrackSoA,
    trip: { isNew: boolean; calibrationMode: CalibrationMode },
  ): void;
  /** Whether the message was for the ghost. */
  handleResponse(message: WorkerResponse): boolean;
  workerFailed(): void;
  /** Runs in every frame. */
  update(mainSec: number, dtSec: number): void;
  /** For the video. Empty without a visible ghost. */
  overlayLine(): string;
}

export function createGhostCar(options: GhostCarOptions): GhostCar {
  const { store, car, route, panel } = options;
  const requests = createGhostRequests(() => store.getState());
  let mainTrack: TelemetryTrackSoA | null = null;
  let mainCalibration: CalibrationMode | null = null;
  let shown: {
    track: TelemetryTrackSoA;
    comparison: GhostComparison;
    interpolator: TelemetryInterpolator;
  } | null = null;
  /** The car of the simulation, while that is the ghost. */
  let simulatedSpecs: ResolvedVehicleSpecs | null = null;
  let lastGhostSec = Number.NaN;
  let carVisible = false;
  let frame: SampleFrame | undefined;
  const difference: GhostDifference = {
    stretch: -1,
    ghostSec: 0,
    timeSec: 0,
    movingTimeSec: 0,
    speedMs: 0,
  };

  function setState(partial: Partial<GhostCarState>): void {
    store.setState({ ghostCar: { ...store.getState().ghostCar, ...partial } });
  }

  /** Sends the ghost to the worker if what is on screen is out of date. Keeps the message. */
  function process(): void {
    const requestId = options.nextRequestId();
    const request = mainTrack && requests.start(requestId);
    if (!mainTrack || !request) return;
    const { csvText, vehicleId, payloadKg, tripMode, calibrationMode, surfaceGrip } = request;
    setState({ isLoading: true });
    // The car and the payload are its own, never those of the main trip
    options.post({
      type: 'PROCESS_GHOST_CSV',
      requestId,
      csvText,
      ...(vehicleId !== undefined ? { vehicleId } : {}),
      mainRoute: extractRoute(mainTrack),
      options: {
        tripMode,
        calibrationMode,
        vehicleOverrides: { surfaceGrip, ...(payloadKg !== null ? { payloadKg } : {}) },
      },
    });
  }

  function hideCar(): void {
    if (carVisible) car.setVisible(false);
    carVisible = false;
  }

  function clearComparison(): void {
    shown = null;
    simulatedSpecs = null;
    if (store.getState().simulationPlaying) store.setState({ simulationPlaying: false });
    hideCar();
    route.show(null);
    panel.setComparison(null);
  }

  function update(mainSec: number, dtSec: number): void {
    const { ghostCar, exaggerate } = store.getState();
    const specs = simulatedSpecs ?? (ghostCar.visible ? ghostCar.trip?.vehicleSpecs : undefined);
    if (!shown || !specs) return;
    const { comparison, interpolator } = shown;
    comparison.at(mainSec, difference);
    panel.update(mainSec, difference);
    if (difference.stretch < 0) {
      hideCar();
      return;
    }

    frame = interpolator.sampleAt(difference.ghostSec, frame);
    const { startSec, endSec } = interpolator;
    const isDriving =
      difference.ghostSec >= startSec &&
      difference.ghostSec < endSec &&
      // The simulated car waits at the end of a stretch
      !(simulatedSpecs && difference.ghostSec === lastGhostSec);
    lastGhostSec = difference.ghostSec;
    car.updateFrame(frame, specs, {
      dtSec: isDriving ? dtSec : 0,
      exaggerate,
      showForceVectors: false,
    });
    carVisible = true;
  }

  function redraw(): void {
    update(options.getTimeSec(), 0);
  }

  store.subscribe((state, previous) => {
    panel.syncState(state);
    if (state.exaggerate !== previous.exaggerate) redraw();
  });
  panel.syncState(store.getState());
  panel.setComparison(null);

  return {
    openFile(csvText, fileName, choices) {
      requests.openFile(csvText, fileName, choices);
      setState({ message: null });
      process();
    },

    remove() {
      requests.remove();
      // Without a trip on screen this only cancels one that is loading
      if (!simulatedSpecs) clearComparison();
      setState({ trip: null, visible: true, isLoading: false, message: null });
    },

    setVisible(visible) {
      setState({ visible });
      if (!visible) hideCar();
      route.show(visible && shown ? shown.track : null);
      redraw();
    },

    showSimulation(simulation) {
      if (!simulation) {
        if (simulatedSpecs) clearComparison();
        return true;
      }
      const { trip, isLoading } = store.getState().ghostCar;
      if (trip || (isLoading && !simulatedSpecs)) return false;
      const { track, comparison, vehicleSpecs } = simulation;
      shown = { track, comparison, interpolator: createInterpolator(track) };
      simulatedSpecs = vehicleSpecs;
      car.setSpecs(vehicleSpecs);
      store.setState({ simulationPlaying: true });
      panel.setComparison(comparison);
      panel.syncState(store.getState());
      redraw();
      return true;
    },

    mainTripShown(track, { isNew, calibrationMode }) {
      // Another calibration can move the path through a tunnel
      if (isNew || calibrationMode !== mainCalibration) requests.mainTripChanged();
      mainTrack = track;
      mainCalibration = calibrationMode;
      if (isNew) {
        clearComparison();
        setState({ message: null });
      }
      process();
    },

    handleResponse(message) {
      if (message.type === 'PROCESSED_GHOST') {
        const accepted = requests.accept(message.requestId);
        if (!accepted || !mainTrack) return true;
        const { track, alignment, vehicleSpecs, summary, dataQuality, sessionVehicleMeta } =
          message.payload;
        const comparison = createGhostComparison(mainTrack, track, alignment);
        if (simulatedSpecs) clearComparison();
        shown = { track, comparison, interpolator: createInterpolator(track) };
        const visible = accepted.isNew || store.getState().ghostCar.visible;
        car.setSpecs(vehicleSpecs);
        panel.setComparison(comparison);
        route.show(visible ? track : null);
        setState({
          trip: {
            fileName: accepted.fileName,
            driverName: sessionVehicleMeta?.driver ?? null,
            vehicleSpecs,
            summary,
            dataQuality,
          },
          visible,
          isLoading: false,
          // A regrade does not answer the file that was refused before it
          ...(accepted.isNew
            ? { message: describeMissingCar(accepted.vehicle, vehicleSpecs) }
            : {}),
        });
        redraw();
        return true;
      }

      if (message.type !== 'ERROR') return false;
      const refused = requests.refuse(message.requestId);
      if (!refused) return false;
      if (refused.removed) {
        clearComparison();
        setState({
          trip: null,
          visible: true,
          isLoading: false,
          message: `Fantasma removido. ${message.message}`,
        });
      } else {
        setState({ isLoading: false, message: `Erro: ${message.message}` });
        process();
      }
      return true;
    },

    workerFailed() {
      requests.abort();
      setState({ isLoading: false });
    },

    update,

    overlayLine() {
      if (shown && simulatedSpecs) {
        return difference.stretch < 0
          ? `SIMULAÇÃO: ${NO_KNOWN_LIMIT.toLowerCase()}`
          : describeTimeDifference(difference.timeSec, 'Simulação');
      }
      if (!shown || !store.getState().ghostCar.visible) return '';
      return difference.stretch < 0
        ? `FANTASMA: ${NO_SHARED_ROAD.toLowerCase()}`
        : describeTimeDifference(difference.timeSec);
    },
  };
}
