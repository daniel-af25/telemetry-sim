/**
 * Application entry point for the 2D/3D telemetry simulator (`telemetry-sim`):
 * wires the Web Worker (`telemetry.worker.ts`), reactive store (`AppStore`),
 * master 60 FPS clock (`PlaybackClock`), MapLibre 3D DEM map (`mapView.ts`),
 * native video recorder (`videoRecorder.ts`), and controls bar (`controlsBar.ts`).
 */
import './style.css';
import './ui/comparisonPanel.css';
import { longestStretch } from './core/dataQuality.ts';
import { createInterpolator, type SampleFrame } from './core/interpolator.ts';
import type { SlopeCheck } from './core/slopeValidation.ts';
import type { TelemetryTrackSoA } from './core/soa.ts';
import {
  formatVehicleName,
  resolveVehicleSpecs,
  type ResolvedVehicleSpecs,
} from './core/vehicleSpecs.ts';
import { createAppStore } from './state/appStore.ts';
import { createPlaybackClock } from './state/playbackClock.ts';
import { createScoreMargin } from './state/scoreMargin.ts';
import { createBrowserTripStorage } from './state/sessionStorage.ts';
import { createSlopeChecker } from './state/slopeChecker.ts';
import { createTripRequests, type AcceptedTrip, type TripChoices } from './state/tripRequests.ts';
import {
  createBlackboxPanel,
  type BlackboxPanelController,
} from './ui/blackboxPanel.ts';
import { createCarLookPanel, loadCarLook, saveCarLook } from './ui/carLookPanel.ts';
import { createComparisonPanel } from './ui/comparisonPanel.ts';
import { createControlsBar } from './ui/controlsBar.ts';
import { createDataQualityPanel } from './ui/dataQualityPanel.ts';
import {
  createDemoSection,
  DEMO_FILES,
  demoDriver,
  isMadeUp,
  loadDemoTrip,
  madeUpNote,
  type DemoDriver,
} from './ui/demoTrip.ts';
import { createGhostCar } from './ui/ghostCar.ts';
import { createGhostPanel } from './ui/ghostPanel.ts';
import { createGhostRoute } from './ui/ghostRoute.ts';
import { gradeOverlayLine } from './ui/gradeLabel.ts';
import { createHudCanvas } from './ui/hudCanvas.ts';
import { createLabOverlay } from './ui/labOverlay.ts';
import { createLimitSpeed } from './ui/limitSpeed.ts';
import { createLimitSpeedPanel } from './ui/limitSpeedPanel.ts';
import { createMapArea, type MapArea } from './ui/mapArea.ts';
import { createMapView, type BasemapMode, type RibbonTrack } from './ui/mapView.ts';
import { createPresentationMode } from './ui/presentationMode.ts';
import { buildHighlight, createQualityHighlight, stretchBounds } from './ui/qualityHighlight.ts';
import { createReportView } from './ui/reportView.ts';
import { createSavedTrips, findRecordedAtMs } from './ui/savedTrips.ts';
import { createSessionsPanel } from './ui/sessionsPanel.ts';
import { createTerrainHeights, mayRequestTerrain } from './ui/terrainHeights.ts';
import { createThreeVehicleLayer, placeCarOnTop } from './ui/threeLayer.ts';
import { createTripComparison } from './ui/tripComparison.ts';
import { createVehicleRigFactory } from './ui/vehicleRigFactory.ts';
import {
  createTripVideoRecorder,
  type VideoOverlaySnapshot,
} from './ui/videoRecorder.ts';
import type {
  ProcessedTrackPayload,
  VehicleSummary,
  WorkerRequest,
  WorkerResponse,
} from './workers/protocol.ts';

const GRAVITY_MS2 = 9.80665;

const appRoot = document.getElementById('app');
if (!appRoot) {
  throw new Error('Root element #app not found');
}

const mapContainer = document.createElement('div');
mapContainer.className = 'map-viewport';
appRoot.append(mapContainer);

// 1. Core reactive state & master 60 FPS clock
const store = createAppStore({
  tripMode: 'road',
  surfaceGrip: 0.95,
  ribbonMetric: 'kammIndex',
  cameraMode: 'chase',
  is3D: true,
});

const clock = createPlaybackClock(0);
const defaultVehicleSpecs: ResolvedVehicleSpecs = resolveVehicleSpecs(null, null, null);
let showForceVectors = false;
let lastTickSec = 0;

/** Set once all the panels exist. */
let mapArea: MapArea | null = null;
const getPadding = () => mapArea?.getEdges() ?? { top: 0, bottom: 0, left: 0, right: 0 };

// 2. Three.js 3D Vehicle Custom Layer (Phase 4)
const rigFactory = createVehicleRigFactory({
  baseUrl: import.meta.env.BASE_URL,
  // A build has no local models and never asks for them. Only the personal Windows program does
  // (`scripts/buildDesktop.ts --personal`)
  ...(import.meta.env.DEV || import.meta.env.MODE === 'desktop-personal'
    ? { localModelsUrl: `${import.meta.env.BASE_URL}local-models/` }
    : {}),
});
const initialLook = loadCarLook(() => localStorage);
const threeLayer = createThreeVehicleLayer({
  initialSpecs: defaultVehicleSpecs,
  initialLook,
  rigFactory,
  initialCameraMode: store.getState().cameraMode,
  initial3D: store.getState().is3D,
  onCameraModeChange: (mode) => {
    store.setState({ cameraMode: mode });
  },
  getPadding,
});

/** The second trip. In the free camera mode it never moves the map. */
const ghostLayer = createThreeVehicleLayer({
  id: 'three-ghost-layer',
  initialSpecs: defaultVehicleSpecs,
  rigFactory: (specs, onModelLoaded) => rigFactory(specs, onModelLoaded, { ghost: true }),
  initialCameraMode: 'free',
});

// 3. MapLibre GL 2D/3D view (hosts the Three.js 3D vehicle layer across basemap switches)
let blackboxPanel: BlackboxPanelController | null = null;

const mapView = createMapView(mapContainer, {
  initial3D: store.getState().is3D,
  initialBasemap: 'dark',
  externalCameraControl: true,
  getPadding,
  onStyleLoad: (map) => {
    placeCarOnTop(map, threeLayer.layer);
    // After the main car, which must be visible through the ghost
    placeCarOnTop(map, ghostLayer.layer);
    ghostRoute.syncMapLayers();
    qualityHighlight.syncMapLayers();
    blackboxPanel?.syncMapLayers(map);
  },
  onStatusChange: (status) => {
    controls.setMapStatus(status);
    if (status === 'offline') controls.setBasemap('offline');
  },
});
const ghostRoute = createGhostRoute(mapView.getMap());
const qualityHighlight = createQualityHighlight(mapView.getMap());
mapView.setVehicleMarkerVisible(false);
mapView.setCameraMode(store.getState().cameraMode);

// 3. Dedicated telemetry Web Worker (Vite ESM)
const worker = new Worker(
  new URL('./workers/telemetry.worker.ts', import.meta.url),
  { type: 'module' },
);

let requestCounter = 0;
function nextRequestId(prefix: string): string {
  requestCounter += 1;
  return `${prefix}-${requestCounter}`;
}

function postWorker(req: WorkerRequest): void {
  worker.postMessage(req);
}

const catalogRequestId = nextRequestId('catalog');

let searchRequestId: string | null = null;
/** The trip on screen, a file being checked and the user's car and payload. */
const trips = createTripRequests(() => {
  const { tripMode, surfaceGrip, calibrationMode } = store.getState();
  return { tripMode, surfaceGrip, calibrationMode };
});
let currentTrack: TelemetryTrackSoA | null = null;
let latestFrame: SampleFrame | null = null;
let tripIsMadeUp = false;
const scoreMargin = createScoreMargin(store);

// The road slope is checked against the terrain after the trip is on screen
const slopeChecker = createSlopeChecker({
  loadHeights: createTerrainHeights().load,
  mayLoad: () => mayRequestTerrain(mapView.getBasemap()),
  onChange(check) {
    if (!currentTrack) return;
    currentTrack = withSlope(currentTrack, check);
    clock.setInterpolator(createInterpolator(currentTrack));
    const { dataQuality } = store.getState();
    store.setState({
      slope: check,
      dataQuality: dataQuality && { ...dataQuality, slope: check.status },
    });
    if (store.getState().ribbonMetric === 'roadGradePct') renderRibbon();
    limitSpeed.slopeChanged();
    hudCanvas.setSlope(currentTrack, check);
    clock.seek(clock.getTimeSec());
  },
});
window.addEventListener('online', () => slopeChecker.refresh());

/** The slope is only shown: physics, incidents and grades come from the worker. */
function withSlope(track: TelemetryTrackSoA, check: SlopeCheck): TelemetryTrackSoA {
  return { ...track, roadGradePct: check.gradePct };
}

function renderRibbon(fitToTrack = false): void {
  if (!currentTrack) return;
  const { ribbonMetric, slope } = store.getState();
  let track: RibbonTrack = currentTrack;
  // A slope that is no fact gets no colour
  if (ribbonMetric === 'roadGradePct' && slope && !slope.trusted) {
    track = { ...currentTrack, roadGradePct: currentTrack.roadGradePct.map(() => Number.NaN) };
  } else if (ribbonMetric === 'limitUse') {
    const limitUsePct = limitSpeed.usePct();
    if (limitUsePct) track = { ...currentTrack, limitUsePct };
  }
  mapView.renderTelemetryRibbon(track, ribbonMetric, fitToTrack);
}

function stopRecording(): void {
  if (videoRecorder.isRecording()) {
    void videoRecorder.stopAndDownload(store.getState().sessionId ?? undefined);
  }
}

/**
 * Processes the file being loaded, or else grades the trip on screen again. Playback and a recording
 * go on meanwhile. A request that is still running is replaced, and its answer ignored.
 */
function processTrip(errorMessage: string | null = null): void {
  const requestId = nextRequestId('primary');
  const request = trips.start(requestId);
  if (!request) return;

  store.setState({
    isLoading: true,
    loadingMessage: 'Processing CSV...',
    errorMessage,
  });

  postWorker({
    type: 'PROCESS_PRIMARY_CSV',
    requestId,
    csvText: request.csvText,
    ...(request.vehicleId !== undefined ? { vehicleId: request.vehicleId } : {}),
    options: {
      tripMode: request.tripMode,
      calibrationMode: request.calibrationMode,
      vehicleOverrides: {
        surfaceGrip: request.surfaceGrip,
        ...(request.payloadKg !== null ? { payloadKg: request.payloadKg } : {}),
      },
    },
  });
}

/** The one way in for a main trip, from a file, saved in the browser or an example. */
function openTrip(csvText: string, fileName: string, choices?: TripChoices): void {
  tripsOpened += 1;
  trips.openFile(csvText, fileName, choices);
  processTrip();
}

/** Any trip opened meanwhile, main or ghost, wins over an example that is still loading. */
let tripsOpened = 0;
async function openDemo(
  driver: DemoDriver,
  open: (csvText: string, fileName: string) => void,
): Promise<void> {
  const before = tripsOpened;
  store.setState({ errorMessage: null });
  try {
    const csvText = await loadDemoTrip(import.meta.env.BASE_URL, driver);
    if (tripsOpened === before) open(csvText, DEMO_FILES[driver]);
  } catch (error) {
    if (tripsOpened !== before) return;
    store.setState({ errorMessage: error instanceof Error ? error.message : String(error) });
  }
}

// 4. Native WebM Video Recorder (2D & 3D)
const videoRecorder = createTripVideoRecorder({
  getSourceCanvas: () => mapView.getMap().getCanvas(),
  getOverlayData: (): VideoOverlaySnapshot => {
    const state = store.getState();
    const f = latestFrame;
    return {
      sessionLabel: state.sessionId ?? 'trip',
      vehicleName: `${tripIsMadeUp ? 'MADE-UP TRIP · ' : ''}${state.vehicleSpecs?.name ?? 'Unknown Vehicle'}`,
      is3D: state.is3D,
      speedKmh: f ? f.speedMs * 3.6 : 0,
      kammIndex: f ? f.kammIndex : 0,
      latG: f ? f.ay / GRAVITY_MS2 : 0,
      lonG: f ? f.ax / GRAVITY_MS2 : 0,
      roadGradePct: f ? f.roadGradePct : 0,
      slope: state.slope,
      timeSec: clock.getTimeSec(),
      durationSec: clock.getDurationSec(),
      gradeLine: state.summary ? gradeOverlayLine(state.summary) : '',
      ghostLine: ghostCar.overlayLine(),
    };
  },
  onStateChange: (recording, elapsedSec) => {
    controls.setRecordingState(recording, elapsedSec);
  },
  onError: (message) => {
    store.setState({ errorMessage: message });
  },
});

// 5. UI Controls Bar & Event Wiring
const controls = createControlsBar(appRoot, store.getState(), {
  onCsvFileLoaded(csvText, fileName) {
    savedTrips.cancelOpening('main');
    openTrip(csvText, fileName);
  },

  onTryExample() {
    savedTrips.cancelOpening('main');
    return openDemo('brisk', openTrip);
  },

  onSearchVehicles(query) {
    searchRequestId = nextRequestId('search');
    postWorker({
      type: 'SEARCH_VEHICLES',
      requestId: searchRequestId,
      query,
      limit: 25,
    });
  },

  onSelectVehicle(vehicle: VehicleSummary | null) {
    trips.selectVehicle(
      vehicle?.id,
      vehicle ? formatVehicleName(vehicle.make, vehicle.model) : undefined,
    );
    processTrip();
  },

  onTripModeChange(mode) {
    if (store.getState().tripMode === mode) return;
    store.setState({ tripMode: mode });
    processTrip();
  },

  onSurfaceGripChange(grip) {
    if (Math.abs(store.getState().surfaceGrip - grip) < 1e-4) return;
    store.setState({ surfaceGrip: grip });
    processTrip();
  },

  onPayloadChange(payloadKg) {
    trips.setPayload(payloadKg);
    processTrip();
  },

  onCalibrationModeChange(mode) {
    if (store.getState().calibrationMode === mode) return;
    store.setState({ calibrationMode: mode });
    processTrip();
  },

  onExaggerateChange(exaggerate) {
    store.setState({ exaggerate });
    labOverlay.setExaggerate(exaggerate);
    if (latestFrame) {
      const specs = store.getState().vehicleSpecs ?? defaultVehicleSpecs;
      threeLayer.updateFrame(latestFrame, specs, {
        dtSec: 0,
        exaggerate,
        showForceVectors,
      });
    }
  },

  onToggleForceVectors(enabled) {
    showForceVectors = enabled;
    if (latestFrame) {
      const specs = store.getState().vehicleSpecs ?? defaultVehicleSpecs;
      threeLayer.updateFrame(latestFrame, specs, {
        dtSec: 0,
        exaggerate: store.getState().exaggerate,
        showForceVectors,
      });
    }
  },

  onRibbonMetricChange(metric) {
    store.setState({ ribbonMetric: metric });
    renderRibbon();
  },

  onBasemapChange(mode: BasemapMode) {
    mapView.setBasemap(mode);
    slopeChecker.refresh();
  },

  onToggle3D(enabled) {
    store.setState({ is3D: enabled });
    threeLayer.set3DMode(enabled);
    mapView.set3DMode(enabled);
    // The map alone would turn to north. At once, because the relief moves the car during an animation
    threeLayer.recenter({ animate: false });
    labOverlay.setMode3D(enabled);
  },

  onToggleLabView(open) {
    if (clock.getDurationSec() <= 0) return;
    if (open) setComparisonOpen(false);
    store.setState({ labViewOpen: open });
    labOverlay.setOpen(open);
  },

  onCameraModeChange(mode) {
    store.setState({ cameraMode: mode });
    mapView.setCameraMode(mode);
    threeLayer.setCameraMode(mode);
  },

  onFitTrack() {
    store.setState({ cameraMode: 'free' });
    threeLayer.setCameraMode('free');
    mapView.fitToCurrentTrack();
  },

  onTogglePlay() {
    clock.toggle();
    controls.setPlaybackState(clock.isPlaying(), clock.getRate(), clock.getDurationSec());
  },

  onSeek(tSec) {
    clock.seek(tSec);
  },

  onRateChange(rate) {
    clock.setRate(rate);
    controls.setPlaybackState(clock.isPlaying(), clock.getRate(), clock.getDurationSec());
  },

  onToggleRecord() {
    if (videoRecorder.isRecording()) {
      void videoRecorder.stopAndDownload(store.getState().sessionId ?? undefined);
      return;
    }

    if (clock.getDurationSec() <= 0) return;

    store.setState({ errorMessage: null });
    if (!clock.isPlaying()) {
      clock.play();
      controls.setPlaybackState(clock.isPlaying(), clock.getRate(), clock.getDurationSec());
    }
    const started = videoRecorder.start();
    if (!started) {
      controls.setRecordingState(false, 0);
    }
  },

  onPresent() {
    presentation.setPresenting(true);
  },
});

// Sync cold UI state whenever AppStore changes
store.subscribe((state) => {
  controls.syncState(state);
  // The lab and the comparison cover the map, so Tab skips it
  mapContainer.inert = (state.labViewOpen || state.comparisonOpen) && !state.presenting;
});
controls.syncState(store.getState());

// A trip that is graded again keeps its marks
store.subscribe(({ dataQuality, showDoubtful }, previous) => {
  if (
    dataQuality?.stretches === previous.dataQuality?.stretches &&
    showDoubtful === previous.showDoubtful
  ) {
    return;
  }
  qualityHighlight.show(
    showDoubtful && currentTrack && dataQuality
      ? buildHighlight(currentTrack, dataQuality.stretches)
      : [],
  );
});
controls.setBasemap(mapView.getBasemap());
controls.setMapStatus(mapView.getBasemap() === 'offline' ? 'offline' : 'ok');

// 5b. Black Box Incident Replay Panel (0.25x Chase Jump + MapLibre numbered markers)
blackboxPanel = createBlackboxPanel({
  container: appRoot,
  clock,
  store,
  map: mapView.getMap(),
  onBlackBoxJump: (_incident, win) => {
    // A camera that already follows the car keeps the user's zoom
    if (threeLayer.getCameraMode() !== 'chase') threeLayer.setCameraMode('chase');
    controls.setPlaybackState(clock.isPlaying(), clock.getRate(), clock.getDurationSec());
    controls.setBlackBoxWindow(win);
  },
  onSelectionRegraded: (win) => {
    controls.setBlackBoxWindow(win);
  },
});

// 5c. 60 FPS HiDPI Canvas Telemetry HUD (Dual Asymmetric G-G, 4-wheel Fz, 5 Pillars, Extra Sparkline)
const hudCanvas = createHudCanvas({
  container: appRoot,
  initialCollapsed: true,
});

// 5d. Live Engineering Lab Overlay (2D Top-Down Canvas / 3D Three.js Isometric)
const labOverlay = createLabOverlay({
  container: appRoot,
  initial3D: store.getState().is3D,
  initialExaggerate: store.getState().exaggerate,
  onClose: () => {
    store.setState({ labViewOpen: false });
    labOverlay.setOpen(false);
  },
  onSeek: (tSec) => {
    clock.seek(tSec);
  },
  onExaggerateChange: (exaggerate) => {
    store.setState({ exaggerate });
    labOverlay.setExaggerate(exaggerate);
    if (latestFrame) {
      const specs = store.getState().vehicleSpecs ?? defaultVehicleSpecs;
      threeLayer.updateFrame(latestFrame, specs, {
        dtSec: 0,
        exaggerate,
        showForceVectors,
      });
    }
  },
});

// Paint color, shadow and reflections of the main car
const carLookPanel = createCarLookPanel({
  initial: initialLook,
  onChange(look) {
    saveCarLook(() => localStorage, look);
    threeLayer.setLook(look);
  },
});

// 5e. Ghost: a second trip on the same road
const ghostPanel = createGhostPanel({
  onFile: (csvText, fileName) => openGhostFile(csvText, fileName),
  onVisibleChange: (visible) => ghostCar.setVisible(visible),
  onRemove: () => {
    savedTrips.cancelOpening('ghost');
    ghostCar.remove();
  },
  onSeek: (tSec) => clock.seek(tSec),
});
function openGhostFile(csvText: string, fileName: string, choices?: TripChoices): void {
  tripsOpened += 1;
  savedTrips.cancelOpening('ghost');
  ghostCar.openFile(csvText, fileName, choices);
}
hudCanvas.addRow(ghostPanel.hudRow);
const ghostCar = createGhostCar({
  store,
  getTimeSec: () => clock.getTimeSec(),
  post: postWorker,
  nextRequestId: () => nextRequestId('ghost'),
  car: ghostLayer,
  route: ghostRoute,
  panel: ghostPanel,
});

// 5e2. The highest speed the car could hold along the trip on screen
const limitSpeed = createLimitSpeed({
  store,
  post: postWorker,
  nextRequestId: () => nextRequestId('limit'),
  ghost: ghostCar,
});
const limitSpeedPanel = createLimitSpeedPanel(appRoot, {
  onLevelChange: (level) => limitSpeed.setLevel(level),
  onPlayingChange: (playing) => limitSpeed.setPlaying(playing),
  onSeek: (sec) => clock.seek(sec),
  onShowOnMap() {
    controls.setRibbonMetric('limitUse');
    store.setState({ ribbonMetric: 'limitUse' });
    renderRibbon();
  },
});
store.subscribe((state, previous) => {
  limitSpeedPanel.syncState(state, previous);
  const { result, level } = state.limitSpeed;
  const isNew = result !== previous.limitSpeed.result || level !== previous.limitSpeed.level;
  if (isNew && state.ribbonMetric === 'limitUse') renderRibbon();
});
limitSpeedPanel.syncState(store.getState());

// 5f. Several trips compared, in total and per part of the road
const tripStorage = createBrowserTripStorage();
const comparisonPanel = createComparisonPanel(appRoot, {
  onOpenChange(open) {
    controls.flushEdits();
    setComparisonOpen(open);
  },
  onToggleTrip: (id) => comparison.toggleTrip(id),
  onReplay(id, sec) {
    savedTrips.cancelOpening('main');
    void comparison.replay(id, sec);
  },
});
const comparison = createTripComparison({
  store,
  storage: tripStorage,
  panel: comparisonPanel,
  post: postWorker,
  nextRequestId: () => nextRequestId('comparison'),
  getScreenChoices: () => trips.shownChoices(),
  openMain: openTrip,
  showAt(sec) {
    setComparisonOpen(false);
    store.setState({ cameraMode: 'chase' });
    mapView.setCameraMode('chase');
    threeLayer.setCameraMode('chase');
    clock.seek(sec);
  },
});

function setComparisonOpen(open: boolean): void {
  if (open && store.getState().labViewOpen) {
    store.setState({ labViewOpen: false });
    labOverlay.setOpen(false);
  }
  store.setState({ comparisonOpen: open });
  comparison.setOpen(open);
}

// 5g. Trips saved in the browser
const sessionsPanel = createSessionsPanel({
  onSave: () => {
    controls.flushEdits();
    void savedTrips.save();
  },
  onOpen: (id, target) => {
    controls.flushEdits();
    void savedTrips.open(id, target);
  },
  onRename: (id, name) => void savedTrips.rename(id, name),
  onRemove: (id) => void savedTrips.remove(id),
});
const savedTrips = createSavedTrips({
  storage: tripStorage,
  store,
  panel: {
    render(view) {
      sessionsPanel.render(view);
      comparison.setSavedTrips(view);
    },
  },
  getChoices: () => trips.shownChoices(),
  openMain: openTrip,
  openGhost: openGhostFile,
});

// 5h. How far the trip on screen can be trusted
const dataQualityPanel = createDataQualityPanel({
  onHighlightChange: (showDoubtful) => store.setState({ showDoubtful }),
  onJumpToLongest() {
    const { dataQuality } = store.getState();
    const longest = longestStretch(dataQuality?.stretches ?? []);
    if (!currentTrack || !dataQuality || !longest) return;
    clock.seek(longest.startSec);
    if (dataQuality.gps.firstFixSec === null) return; // Nothing on the map to show
    store.setState({ showDoubtful: true, cameraMode: 'free' });
    threeLayer.setCameraMode('free');
    mapView.fitBounds(stretchBounds(currentTrack, longest));
  },
});
store.subscribe((state) => dataQualityPanel.syncState(state));

// 5i. Report of the trip on screen, to print or share
const reportView = createReportView(appRoot);

// 5i2. The example trips
const demoSection = createDemoSection({
  onLoadGhost: (driver) => openDemo(driver, openGhostFile),
  onOpen(driver) {
    controls.flushEdits();
    savedTrips.cancelOpening('main');
    return openDemo(driver, openTrip);
  },
});

// 5j. The side panel, tab by tab
controls.addSection(demoSection.section, 'trip');
controls.addSection(sessionsPanel.section, 'trip');
controls.addSection(reportView.section, 'trip');
controls.addSection(dataQualityPanel.section, 'trip');
controls.addSection(limitSpeedPanel.section, 'analysis');
controls.addSection(ghostPanel.section, 'analysis');
controls.addSection(comparisonPanel.section, 'analysis');
controls.addSection(carLookPanel.section, 'car');

// 5k. Presentation mode, for a projector
const presentation = createPresentationMode({
  root: appRoot,
  canEnter: () => store.getState().summary !== null,
  getTime: () => ({ tSec: clock.getTimeSec(), durationSec: clock.getDurationSec() }),
  onSeek: (tSec) => clock.seek(tSec),
  onChange(presenting) {
    store.setState({ presenting });
    if (presenting) presentation.updateFrame(latestFrame);
  },
});
store.subscribe((state, previous) => {
  presentation.syncState(state);
  // The message is in the side panel
  if (state.presenting && state.errorMessage && state.errorMessage !== previous.errorMessage) {
    presentation.setPresenting(false);
  }
});

mapArea = createMapArea(appRoot, () => threeLayer.recenter());

store.subscribe(({ scoreUncertainty }, previous) => {
  if (scoreUncertainty === previous.scoreUncertainty) return;
  hudCanvas.setScoreUncertainty(scoreUncertainty);
  reportView.setScoreUncertainty(scoreUncertainty);
});

// Single 60 FPS hot path driven by master PlaybackClock
clock.onTick((tSec, frame) => {
  const rawDt = tSec - lastTickSec;
  const dtSec = rawDt > 0 && rawDt < 0.5 ? rawDt : 0;
  lastTickSec = tSec;
  latestFrame = frame;

  if (frame) {
    const state = store.getState();
    const activeSpecs = state.vehicleSpecs ?? defaultVehicleSpecs;
    threeLayer.updateFrame(frame, activeSpecs, {
      dtSec,
      exaggerate: state.exaggerate,
      showForceVectors,
    });
    mapView.updateVehiclePose(frame);
  }
  ghostCar.update(tSec, dtSec);
  controls.updatePlaybackFrame(tSec);
  hudCanvas.updateFrame(tSec, frame);
  presentation.updateFrame(frame);
  labOverlay.updateFrame(tSec, frame, dtSec);

  // Sync play button icon and auto-finalize recording when track reaches the end
  if (!clock.isPlaying() && tSec >= clock.getDurationSec() && clock.getDurationSec() > 0) {
    controls.setPlaybackState(false, clock.getRate(), clock.getDurationSec());
    if (videoRecorder.isRecording()) {
      void videoRecorder.stopAndDownload(store.getState().sessionId ?? undefined);
    }
  }
});

// 6. Handle Worker responses
function hasPosition(frame: SampleFrame | null): boolean {
  if (!frame) return false;
  const farFromZero = Math.abs(frame.lat) > 1e-5 || Math.abs(frame.lon) > 1e-5;
  return Number.isFinite(frame.lat) && Number.isFinite(frame.lon) && farFromZero;
}

function applyPrimaryTrack(
  payload: ProcessedTrackPayload,
  accepted: AcceptedTrip,
  requestId: string,
): void {
  const { newTrip, vehicle, vehicleReplaced, payloadKg, calibrationMode } = accepted;
  // The same trip graded again leaves playback, a recording and the panels as they are
  const regraded = newTrip === null;

  if (newTrip) {
    stopRecording();
    clock.pause();
    controls.setLoadedFileName(newTrip.fileName);
    // Otherwise the search field may hold something the user is typing
    if (vehicleReplaced || newTrip.vehicleDropped) {
      controls.setSelectedVehicleLabel(vehicle?.name ?? null);
    }
  }
  tripIsMadeUp = isMadeUp(payload.metadata);
  appRoot?.classList.toggle('is-made-up', tripIsMadeUp);
  demoSection.show(demoDriver(payload.metadata));
  const slope = slopeChecker.start(payload.track);
  const track = withSlope(payload.track, slope);
  currentTrack = track;

  const interpolator = createInterpolator(track);
  clock.setInterpolator(interpolator);
  threeLayer.setSpecs(payload.vehicleSpecs);
  threeLayer.setVisible(true);

  store.setState({
    sessionId: payload.sessionVehicleMeta?.sessionId ?? null,
    driverName: payload.sessionVehicleMeta?.driver ?? null,
    vehicleSpecs: payload.vehicleSpecs,
    kammLimits: payload.kammLimits,
    incidents: payload.incidents,
    pillars: payload.pillars,
    summary: payload.summary,
    scoreUncertainty: scoreMargin.gradeShown(requestId, payload.summary.isSufficientData),
    dataQuality: { ...payload.dataQuality, slope: slope.status },
    ...(newTrip ? { showDoubtful: false } : {}),
    shownCalibrationMode: calibrationMode,
    calibrationMethod: payload.calibrationStats.method,
    calibrationWarning: payload.calibrationStats.warning ?? null,
    slope,
    isLoading: false,
    loadingMessage: null,
  });

  if (newTrip || payloadKg === null) {
    controls.setPayloadInputValue(payload.vehicleSpecs.payloadKg);
  }

  renderRibbon();

  // Before the first frame, which shows the duration
  controls.setPlaybackState(clock.isPlaying(), clock.getRate(), clock.getDurationSec());
  blackboxPanel?.setIncidents(payload.incidents, { regraded });
  if (newTrip) controls.setBlackBoxWindow(null);
  hudCanvas.setSessionData({
    sessionId: payload.sessionVehicleMeta?.sessionId ?? null,
    driverName: payload.sessionVehicleMeta?.driver ?? null,
    vehicleName: payload.vehicleSpecs.name,
    metadata: payload.metadata,
    vehicleSpecs: payload.vehicleSpecs,
    kammLimits: payload.kammLimits,
    pillars: payload.pillars,
    summary: payload.summary,
    track,
    extraChannels: payload.extraChannels,
    ...(payload.extraChannelSeries ? { extraChannelSeries: payload.extraChannelSeries } : {}),
  }, { regraded });
  hudCanvas.setSlope(track, slope);

  labOverlay.setSessionData({
    sessionLabel: payload.sessionVehicleMeta?.sessionId ?? 'Trip',
    vehicleSpecs: payload.vehicleSpecs,
    kammLimits: payload.kammLimits,
    track,
  });

  ghostCar.mainTripShown(payload.track, { isNew: newTrip !== null, calibrationMode });
  limitSpeedPanel.setTimes(payload.track.t);
  limitSpeed.mainTripShown(payload, { isNew: newTrip !== null });
  savedTrips.mainTripShown(payload, accepted);
  reportView.mainTripShown(
    {
      track,
      incidents: payload.incidents,
      pillars: payload.pillars,
      summary: payload.summary,
      dataQuality: payload.dataQuality,
      kammLimits: payload.kammLimits,
      vehicleSpecs: payload.vehicleSpecs,
      driverName: payload.sessionVehicleMeta?.driver ?? null,
      madeUpNote: madeUpNote(payload.metadata),
      // Every change of it starts another request, so it is the one of this answer
      tripMode: store.getState().tripMode,
      recordedAtMs: findRecordedAtMs(accepted.csvText),
    },
    { isNew: newTrip !== null },
  );
  clock.seek(newTrip ? 0 : clock.getTimeSec());
  if (newTrip) {
    // Only now, because the camera turns to where this trip's car is heading
    store.setState({ cameraMode: 'chase' });
    threeLayer.setCameraMode('chase');
    // Without a position yet there is no car to look at, so the route is shown until there is one
    if (!hasPosition(latestFrame)) mapView.fitToCurrentTrack();
  }
  // Last, because it may show another time
  comparison.mainTripShown(accepted);
}

worker.addEventListener('message', (event: MessageEvent<WorkerResponse>) => {
  const msg = event.data;
  if (!msg || typeof msg !== 'object') return;
  if (
    ghostCar.handleResponse(msg) ||
    comparison.handleResponse(msg) ||
    limitSpeed.handleResponse(msg) ||
    scoreMargin.handleResponse(msg)
  ) {
    return;
  }

  switch (msg.type) {
    case 'CATALOG_LOADED':
      controls.setCatalogLoadedCount(msg.count);
      break;

    case 'SEARCH_RESULTS':
      if (msg.requestId === searchRequestId) controls.setSearchResults(msg.results, msg.elapsedMs);
      break;

    case 'PROGRESS':
      if (trips.isActive(msg.requestId)) {
        controls.setProgress(msg.stage, msg.progress, msg.message);
      }
      break;

    case 'PROCESSED_TRACK': {
      const accepted = trips.accept(msg.requestId);
      if (accepted) {
        controls.setProgress(null, 1);
        applyPrimaryTrack(msg.payload, accepted, msg.requestId);
      }
      break;
    }

    // An error changes only the state of the request that caused it
    case 'ERROR': {
      if (msg.requestId === catalogRequestId) {
        controls.setCatalogError(msg.message);
        break;
      }
      if (msg.requestId === searchRequestId) {
        controls.setSearchError(msg.message);
        break;
      }
      const refused = trips.refuse(msg.requestId);
      if (!refused) break;
      controls.setProgress(null, 0);
      const needsMargin = scoreMargin.fileRefused();
      if (refused.regrade || needsMargin) {
        processTrip(msg.message);
        break;
      }
      store.setState({
        isLoading: false,
        loadingMessage: null,
        errorMessage: msg.message,
      });
      break;
    }
  }
});

worker.addEventListener('error', (err) => {
  trips.abort();
  ghostCar.workerFailed();
  comparison.workerFailed();
  limitSpeed.workerFailed();
  scoreMargin.workerFailed();
  controls.setProgress(null, 0);
  store.setState({
    isLoading: false,
    loadingMessage: null,
    errorMessage: err.message || 'Unexpected error in the telemetry Web Worker.',
  });
});

// 7. Boot: lazy-load 25k vehicle index in the background Worker
postWorker({
  type: 'LOAD_CATALOG',
  requestId: catalogRequestId,
});
