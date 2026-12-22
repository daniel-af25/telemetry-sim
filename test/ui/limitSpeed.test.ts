/**
 * Issue #89: when the limit is worked out again, which answer counts, how the simulated car shares
 * the ghost with a second trip (`src/ui/limitSpeed.ts`, `src/ui/ghostCar.ts`), and what the user
 * reads (`src/ui/limitSpeedPanel.ts`).
 *
 * Run:
 *   npx vitest run test/ui/limitSpeed.test.ts
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DataQualityReport } from '../../src/core/dataQuality.ts';
import { alignTrips } from '../../src/core/ghostSync.ts';
import { computeDynamicKammLimits } from '../../src/core/kamm.ts';
import { simulateLimitSpeed, type LimitSpeedResult } from '../../src/core/limitSpeed.ts';
import type { TelemetryPipelineSummary } from '../../src/core/pipeline.ts';
import type { SlopeCheck } from '../../src/core/slopeValidation.ts';
import { resolveVehicleSpecs } from '../../src/core/vehicleSpecs.ts';
import { createAppStore, type AppStore } from '../../src/state/appStore.ts';
import { createGhostCar, type GhostCar } from '../../src/ui/ghostCar.ts';
import { createGhostPanel } from '../../src/ui/ghostPanel.ts';
import { describeSpeedDifference, describeTimeDifference } from '../../src/ui/ghostLabels.ts';
import { createLimitSpeed, type LimitSpeed } from '../../src/ui/limitSpeed.ts';
import {
  CORNER_NOTE,
  describeCorner,
  describeEstimate,
  describeLimit,
  rowAtDistance,
  SAFETY_NOTE,
} from '../../src/ui/limitSpeedPanel.ts';
import { buildTelemetryRibbonGeoJson, UNKNOWN_COLOR } from '../../src/ui/mapView.ts';
import type { ProcessGhostCsvRequest, SimulateLimitRequest } from '../../src/workers/protocol.ts';
import { driveRoad, roadWithCorners } from '../fixtures/limitTrips.ts';

vi.mock('maplibre-gl', () => ({}));

const DRIVE = driveRoad(roadWithCorners([25, 60, 15]), { stop: { atM: 200, sec: 10 } });
const SPECS = resolveVehicleSpecs(null, null, null);

const trip = (surfaceGrip = 0.95) => ({
  track: DRIVE.track,
  vehicleSpecs: { ...SPECS, surfaceGrip },
  kammLimits: computeDynamicKammLimits({ ...SPECS, surfaceGrip }, 'road'),
  dataQuality: { stretches: [] as unknown } as DataQualityReport,
});

let store: AppStore;
let sent: SimulateLimitRequest[];
let ghostSent: ProcessGhostCsvRequest[];
let ghost: GhostCar;
let limit: LimitSpeed;
const car = { setSpecs: vi.fn(), setVisible: vi.fn(), updateFrame: vi.fn() };
const route = { show: vi.fn() };
const panel = { syncState: vi.fn(), setComparison: vi.fn(), update: vi.fn() };

const state = () => store.getState().limitSpeed;
const show = (grip: number, isNew: boolean): void => {
  ghost.mainTripShown(DRIVE.track, { isNew, calibrationMode: 'auto' });
  limit.mainTripShown(trip(grip), { isNew });
};
/** What the worker does. */
const answer = (request: SimulateLimitRequest = sent.at(-1)!): LimitSpeedResult => {
  const result = simulateLimitSpeed(request.input);
  expect(limit.handleResponse({ type: 'LIMIT_SIMULATED', requestId: request.requestId, result })).toBe(true);
  return result;
};
const answerGhost = (): void => {
  ghost.handleResponse({
    type: 'PROCESSED_GHOST',
    requestId: ghostSent.at(-1)!.requestId,
    payload: {
      track: DRIVE.track,
      vehicleSpecs: SPECS,
      summary: { finalScore: 70 } as TelemetryPipelineSummary,
      dataQuality: { level: 'good' } as DataQualityReport,
      alignment: alignTrips(DRIVE.track, DRIVE.track),
    },
  });
};

beforeEach(() => {
  vi.clearAllMocks();
  store = createAppStore({ summary: { finalScore: 88 } as TelemetryPipelineSummary });
  sent = [];
  ghostSent = [];
  let id = 0;
  const nextRequestId = () => `r-${++id}`;
  ghost = createGhostCar({
    store,
    getTimeSec: () => 0,
    post: (request) => ghostSent.push(request),
    nextRequestId,
    car,
    route,
    panel,
  });
  limit = createLimitSpeed({ store, post: (request) => sent.push(request), nextRequestId, ghost });
});

describe('requests', () => {
  it('asks again when the trip is graded with other limits, and keeps only the latest answer', () => {
    show(0.95, true);
    show(0.55, false);
    show(0.25, false);
    expect(sent.map(({ input }) => input.kammLimits.gripLimitG)).toEqual([0.95, 0.55, 0.25]);

    answer(sent[1]);
    expect(state()).toMatchObject({ result: null, isLoading: true });
    const latest = answer(sent[2]);
    expect(state()).toMatchObject({ result: latest, isLoading: false });
    answer(sent[0]);
    expect(state().result).toBe(latest);
  });

  it('forgets the result of another trip at once', () => {
    show(0.95, true);
    answer();
    expect(limit.usePct()).toBeDefined();
    show(0.95, true);
    expect(state().result).toBeNull();
    expect(limit.usePct()).toBeUndefined();
  });

  it('uses a slope only once it is checked and trusted', () => {
    const gradePct = new Float32Array(DRIVE.track.length).fill(3);
    const slope = { status: 'checking', trusted: true, gradePct } as SlopeCheck;
    store.setState({ slope });
    show(0.95, true);
    limit.slopeChanged();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.input.gradePct).toBeNull();
    store.setState({ slope: { ...slope, status: 'corrected' } });
    limit.slopeChanged();
    limit.slopeChanged();
    expect(sent).toHaveLength(2);
    expect(sent[1]!.input.gradePct).toBe(gradePct);
    store.setState({ slope: { ...slope, status: 'unreliable', trusted: false } });
    limit.slopeChanged();
    expect(sent[2]!.input.gradePct).toBeNull();
  });

  it('shows an error of its own request only, and touches no grade', () => {
    const { summary, pillars, incidents } = store.getState();
    show(0.95, true);
    show(0.55, false);
    const error = { type: 'ERROR', code: 'X', message: 'Motivo.' } as const;
    expect(limit.handleResponse({ ...error, requestId: sent[0]!.requestId })).toBe(false);
    expect(limit.handleResponse({ ...error, requestId: sent[1]!.requestId })).toBe(true);
    expect(state()).toMatchObject({ result: null, isLoading: false });
    expect(state().message).toContain('Motivo.');
    expect(store.getState()).toMatchObject({ summary, pillars, incidents });
  });
});

describe('the simulated car as the ghost', () => {
  it('plays, follows new limits and the other level, and stops', () => {
    show(0.95, true);
    answer();
    limit.setPlaying(true);
    expect(store.getState().simulationPlaying).toBe(true);
    ghost.update(DRIVE.track.t[20]!, 0.02);
    expect(car.updateFrame).toHaveBeenCalled();
    expect(ghost.overlayLine()).toMatch(/^Simulação .* à frente$/);

    show(0.25, false);
    const before = panel.setComparison.mock.calls.length;
    answer();
    limit.setLevel('physical');
    expect(panel.setComparison.mock.calls.length).toBe(before + 2);
    expect(store.getState().simulationPlaying).toBe(true);

    limit.setPlaying(false);
    expect(store.getState().simulationPlaying).toBe(false);
    expect(panel.setComparison).toHaveBeenLastCalledWith(null);
    expect(ghost.overlayLine()).toBe('');
  });

  it('never replaces a second trip, also one that is still loading', () => {
    show(0.95, true);
    answer();
    ghost.openFile('csv', 'b.csv');
    limit.setPlaying(true);
    expect(store.getState().simulationPlaying).toBe(false);
    expect(state().message).toContain('Remove primeiro');
    answerGhost();
    limit.setPlaying(true);
    expect(store.getState()).toMatchObject({ simulationPlaying: false, ghostCar: { trip: { fileName: 'b.csv' } } });
  });

  it('gives its place to a second trip only when that is accepted', () => {
    show(0.95, true);
    answer();
    limit.setPlaying(true);
    ghost.openFile('bad', 'bad.csv');
    ghost.handleResponse({ type: 'ERROR', requestId: ghostSent.at(-1)!.requestId, code: 'X', message: 'Não.' });
    expect(store.getState().simulationPlaying).toBe(true);
    ghost.openFile('late', 'late.csv');
    ghost.remove();
    expect(store.getState().simulationPlaying).toBe(true);
    ghost.openFile('csv', 'b.csv');
    answerGhost();
    expect(store.getState()).toMatchObject({ simulationPlaying: false, ghostCar: { trip: { fileName: 'b.csv' } } });
    // A new result does not bring it back
    show(0.55, false);
    answer();
    expect(store.getState().simulationPlaying).toBe(false);
  });

  it('is gone with another main trip', () => {
    show(0.95, true);
    answer();
    limit.setPlaying(true);
    show(0.95, true);
    expect(store.getState().simulationPlaying).toBe(false);
    answer();
    expect(store.getState().simulationPlaying).toBe(false);
  });
});

describe('the chart of the ghost', () => {
  /** Just enough of an element: it has a width only while nothing around it is hidden. */
  class FakeElement extends EventTarget {
    parent: FakeElement | null = null;
    names = new Set<string>();
    style = { setProperty() {} };
    textContent = '';
    strokes = 0;
    classList = {
      toggle: (name: string, on: boolean) => void (on ? this.names.add(name) : this.names.delete(name)),
      add: (name: string) => void this.names.add(name),
      remove: (name: string) => void this.names.delete(name),
    };
    set className(value: string) {
      this.names = new Set(value.split(' '));
    }
    get isShown(): boolean {
      return !this.names.has('is-hidden') && (this.parent?.isShown ?? true);
    }
    get clientWidth(): number {
      return this.isShown ? 300 : 0;
    }
    append(...nodes: (FakeElement | string)[]): void {
      for (const node of nodes) if (typeof node !== 'string') node.parent = this;
    }
    replaceChildren(): void {}
    setAttribute(): void {}
    getAttribute(): null {
      return null;
    }
    getContext() {
      const none = () => {};
      return {
        setTransform: none, beginPath: none, moveTo: none, lineTo: none, setLineDash: none,
        stroke: () => void this.strokes++,
      };
    }
  }
  afterEach(() => void vi.unstubAllGlobals());

  it('is drawn again when a second trip takes the place of the simulation', () => {
    let canvas = new FakeElement();
    vi.stubGlobal('document', {
      createElement: (tag: string) => {
        const node = new FakeElement();
        if (tag === 'canvas') canvas = node;
        return node;
      },
    });
    vi.stubGlobal('window', { devicePixelRatio: 1 });
    // The row is hidden and shown again before the browser looks at sizes, so this never fires
    vi.stubGlobal('ResizeObserver', class { observe() {} });
    const real = createGhostPanel({ onFile() {}, onVisibleChange() {}, onRemove() {}, onSeek() {} });
    store.setState({
      vehicleSpecs: SPECS,
      summary: { finalScore: 88, isSufficientData: true } as TelemetryPipelineSummary,
    });
    ghost = createGhostCar({
      store, getTimeSec: () => 0, post: (request) => ghostSent.push(request),
      nextRequestId: () => `g-${ghostSent.length}`, car, route, panel: real,
    });
    limit = createLimitSpeed({
      store, post: (request) => sent.push(request), nextRequestId: () => 'limit', ghost,
    });
    show(0.95, true);
    answer();
    limit.setPlaying(true);
    const drawn = canvas.strokes;
    expect(drawn).toBeGreaterThan(0);
    ghost.openFile('csv', 'b.csv');
    ghost.handleResponse({
      type: 'PROCESSED_GHOST',
      requestId: ghostSent.at(-1)!.requestId,
      payload: {
        track: DRIVE.track,
        vehicleSpecs: SPECS,
        summary: { finalScore: 70, isSufficientData: true } as TelemetryPipelineSummary,
        dataQuality: { level: 'good', reasons: [], calibration: { method: 'csv_compensated' } } as unknown as DataQualityReport,
        alignment: alignTrips(DRIVE.track, DRIVE.track),
      },
    });
    expect(canvas.isShown).toBe(true);
    expect(canvas.strokes).toBeGreaterThan(drawn);
  });
});

describe('what the user reads', () => {
  const result = simulateLimitSpeed({
    track: DRIVE.track,
    gradePct: null,
    unknownRows: [],
    vehicleSpecs: SPECS,
    kammLimits: trip().kammLimits,
  });

  it('calls it a safety margin, and says what it ignores', () => {
    expect(SAFETY_NOTE).toMatch(/margem de segurança, nunca uma velocidade recomendada/);
    for (const word of ['trânsito', 'legais', 'visibilidade', 'largura']) expect(SAFETY_NOTE).toContain(word);
  });

  it('sums up the result, also when the road cannot be held or nothing is known', () => {
    expect(describeLimit(result, 'physical')).toMatch(/^Limite conhecido em 100% do percurso\. Ficaste sempre abaixo dele\. Em movimento: .* no limite\.$/);
    const { road, levels } = result;
    const stuck = { ...result, levels: { ...levels, mode: { ...levels.mode, exceededM: 0.01, impassableM: 12 } } };
    expect(describeLimit(stuck, 'mode')).toMatch(/menos de 0,1%.*12 m.*limites do modo.*não há tempo total/);
    // Only the physical limit says what the car could not do
    expect(describeLimit(stuck, 'mode')).not.toContain('o carro não conseguiria');
    const stuckOnIce = { ...result, levels: { ...levels, physical: { ...levels.physical, impassableM: 12 } } };
    expect(describeLimit(stuckOnIce, 'physical')).toContain('o carro não conseguiria subir ou travar');
    expect(describeLimit({ ...result, road: { ...road, knownM: 0 } }, 'mode')).toContain('Não há nenhum troço');
  });

  it('marks a corner with a stop, and names estimates', () => {
    const [first] = result.corners;
    expect(describeCorner({ ...first!, isPartial: true }, 'physical')[0]).toBe('1 ↰ esquerda *');
    expect(describeCorner(first!, 'mode')).toHaveLength(5);
    const held = { ...first!, isPartial: false, isHeldBack: { physical: false, mode: true } };
    expect(describeCorner(held, 'mode')[0]).toContain('*');
    expect(describeCorner(held, 'physical')[0]).not.toContain('*');
    // A corner that is partly unknown may still set its own speed
    expect(CORNER_NOTE).toContain('Pode ser isso, e não a curva');
    expect(result.estimates.map(describeEstimate).every((text) => text.includes('estimado'))).toBe(true);
  });

  it('names the simulation in the comparison', () => {
    expect(describeTimeDifference(2.31, 'Simulação')).toBe('Simulação 2,3 s à frente');
    expect(describeSpeedDifference(-5 / 3.6, 'Simulação')).toBe('Simulação 5 km/h mais rápida neste ponto');
  });

  it('finds the row at a distance', () => {
    const dist = Float64Array.from([0, 0, 5, 5, 9]);
    expect([0, 4, 5, 8, 20].map((m) => rowAtDistance(dist, m))).toEqual([0, 2, 2, 4, 4]);
  });

  it('colours the route by the margin, and gives an unknown limit no colour', () => {
    const limitUsePct = new Float32Array(DRIVE.track.length).fill(50);
    limitUsePct.fill(Number.NaN, 0, 40);
    const { features } = buildTelemetryRibbonGeoJson({ ...DRIVE.track, limitUsePct }, 'limitUse').ribbon;
    expect(features).toHaveLength(2);
    expect(features[0]!.properties.color).toBe(UNKNOWN_COLOR);
    const none = buildTelemetryRibbonGeoJson(DRIVE.track, 'limitUse').ribbon.features;
    expect(none.every(({ properties }) => properties.color === UNKNOWN_COLOR)).toBe(true);
  });
});
