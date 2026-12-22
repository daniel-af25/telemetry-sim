/**
 * Runs the simulation of the speed limit of the car: asks the worker again whenever the trip on
 * screen, its limits or its slope change, and puts the answer in the state and on the ghost car.
 * Only the answer to the latest request counts. No grade, pillar or incident is ever touched.
 *
 * Tests:
 *   npx vitest run test/ui/limitSpeed.test.ts
 */
import {
  compareWithSimulation,
  limitUsePct,
  simulatedTrack,
  type LimitLevel,
  type LimitSpeedInput,
} from '../core/limitSpeed.ts';
import type { SlopeCheck } from '../core/slopeValidation.ts';
import type { TelemetryTrackSoA } from '../core/soa.ts';
import type { AppStore, LimitSpeedState } from '../state/appStore.ts';
import type {
  ProcessedTrackPayload,
  SimulateLimitRequest,
  WorkerResponse,
} from '../workers/protocol.ts';
import type { GhostCar } from './ghostCar.ts';

type LimitTrip = Pick<
  ProcessedTrackPayload,
  'track' | 'vehicleSpecs' | 'kammLimits' | 'dataQuality'
>;

export interface LimitSpeedOptions {
  store: AppStore;
  post(request: SimulateLimitRequest): void;
  nextRequestId(): string;
  ghost: Pick<GhostCar, 'showSimulation'>;
}

export interface LimitSpeed {
  /** After a trip, or the same one graded again, was put on screen. */
  mainTripShown(trip: LimitTrip, options: { isNew: boolean }): void;
  /** After the check of the slope against the terrain gave another result. */
  slopeChanged(): void;
  setLevel(level: LimitLevel): void;
  /** Shows the simulated car as the ghost, or takes it away. */
  setPlaying(playing: boolean): void;
  /** For the colour of the route: `undefined` until there is a result. */
  usePct(): Float32Array | undefined;
  /** Whether the message was for this. */
  handleResponse(message: WorkerResponse): boolean;
  workerFailed(): void;
}

/** The slope to calculate with: only one that the app shows as a fact, and not before it is checked. */
export function usableGrade(slope: SlopeCheck | null): Float32Array | null {
  return slope && slope.trusted && slope.status !== 'checking' ? slope.gradePct : null;
}

export function createLimitSpeed({ store, post, nextRequestId, ghost }: LimitSpeedOptions): LimitSpeed {
  let trip: LimitTrip | null = null;
  /** The trip that the result in the state belongs to. */
  let resultTrip: LimitTrip | null = null;
  let active: { requestId: string; trip: LimitTrip } | null = null;
  let sentGrade: Float32Array | null = null;

  function setState(partial: Partial<LimitSpeedState>): void {
    store.setState({ limitSpeed: { ...store.getState().limitSpeed, ...partial } });
  }

  function request(): void {
    if (!trip) return;
    const { track, vehicleSpecs, kammLimits, dataQuality } = trip;
    const { length, t, lat, lon, speedMs, omegaZ, flags } = track;
    sentGrade = usableGrade(store.getState().slope);
    const input: LimitSpeedInput = {
      track: { length, t, lat, lon, speedMs, omegaZ, flags },
      gradePct: sentGrade,
      unknownRows: dataQuality.stretches,
      vehicleSpecs,
      kammLimits,
    };
    active = { requestId: nextRequestId(), trip };
    setState({ isLoading: true, message: null });
    post({ type: 'SIMULATE_LIMIT', requestId: active.requestId, input });
  }

  function showGhost(): boolean {
    const { result, level } = store.getState().limitSpeed;
    if (!result || !resultTrip) return false;
    const { track, vehicleSpecs } = resultTrip;
    const simulated: TelemetryTrackSoA = simulatedTrack(track, result.levels[level], vehicleSpecs);
    return ghost.showSimulation({
      track: simulated,
      comparison: compareWithSimulation(track, simulated, result.road),
      vehicleSpecs,
    });
  }

  return {
    mainTripShown(next, { isNew }) {
      trip = next;
      if (isNew) {
        resultTrip = null;
        setState({ result: null });
      }
      request();
    },

    slopeChanged() {
      if (trip && usableGrade(store.getState().slope) !== sentGrade) request();
    },

    setLevel(level) {
      if (level === store.getState().limitSpeed.level) return;
      setState({ level });
      if (store.getState().simulationPlaying) showGhost();
    },

    setPlaying(playing) {
      if (!playing) ghost.showSimulation(null);
      else if (!showGhost()) {
        setState({ message: 'Remove the ghost trip first: the simulation does not replace it.' });
        return;
      }
      setState({ message: null });
    },

    usePct() {
      const { result, level } = store.getState().limitSpeed;
      return result && resultTrip ? limitUsePct(resultTrip.track, result, level) : undefined;
    },

    handleResponse(message) {
      if (message.type === 'LIMIT_SIMULATED') {
        if (message.requestId !== active?.requestId) return true;
        resultTrip = active.trip;
        active = null;
        setState({ result: message.result, isLoading: false, message: null });
        if (store.getState().simulationPlaying) showGhost();
        return true;
      }
      if (message.type !== 'ERROR' || message.requestId !== active?.requestId) return false;
      active = null;
      // The old result was for other limits
      resultTrip = null;
      ghost.showSimulation(null);
      setState({
        result: null,
        isLoading: false,
        message: `Simulation error: ${message.message}`,
      });
      return true;
    },

    workerFailed() {
      active = null;
      setState({ isLoading: false });
    },
  };
}
