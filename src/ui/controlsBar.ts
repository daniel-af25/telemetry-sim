/**
 * Top bar with the map tools, collapsible left panel (session summary, then the tabs Viagem, Análise
 * and Carro), and bottom 60 FPS timeline dock.
 * All dynamic strings use `textContent` or `escapeHtml()` exclusively.
 */
import type { CalibrationMode } from '../core/calibration.ts';
import type { TripMode } from '../core/types.ts';
import {
  formatVehicleName,
  isPlausibleCurbMassKg,
  isPlausiblePowerHp,
} from '../core/vehicleSpecs.ts';
import type { AppState, CameraMode, RibbonMetric } from '../state/appStore.ts';
import type { PlaybackRate } from '../state/playbackClock.ts';
import type { VehicleSummary, WorkerProgressStage } from '../workers/protocol.ts';
import type { BlackBoxWindow } from './blackboxPanel.ts';
import { PILLAR_LABELS } from './comparisonLabels.ts';
import { createDebouncedEdit } from './debouncedEdit.ts';
import { runOnce } from './demoTrip.ts';
import {
  describeMargin,
  formatInterval,
  gradeText,
  gradeVersionTag,
  missingGradeReason,
} from './gradeLabel.ts';
import { isControl, nextOptionIndex, tabKeyIndex, timelineKeyTarget } from './keyboard.ts';
import {
  getRibbonMetricMeta,
  RDYLGN_R_PALETTE,
  type BasemapMode,
  type MapStatus,
} from './mapView.ts';
import { bindPayloadField, MAX_PAYLOAD_KG } from './payloadField.ts';
import { escapeHtml } from './sanitize.ts';
import { describeSlope } from './slopeLabel.ts';
import { describeVehicleSources } from './vehicleSources.ts';

const PLAYBACK_RATES: readonly PlaybackRate[] = [0.25, 0.5, 1, 2, 4];
const GRIP_PRESETS: ReadonlyArray<{ label: string; value: number }> = [
  { label: 'Seco 0.95', value: 0.95 },
  { label: 'Chuva 0.55', value: 0.55 },
  { label: 'Gelo 0.25', value: 0.25 },
];
const CALIBRATION_OPTIONS: ReadonlyArray<{ value: CalibrationMode; label: string }> = [
  { value: 'auto', label: 'LABSIS' },
  { value: 'recalibrate_raw', label: 'Recalibração bruta' },
];
const RIBBON_OPTIONS: ReadonlyArray<{ value: RibbonMetric; label: string }> = [
  { value: 'kammIndex', label: 'Kamm Index' },
  { value: 'speed', label: 'Velocidade (km/h)' },
  { value: 'ay', label: 'Lateral |ay| (G)' },
  { value: 'ax', label: 'Longitudinal |ax| (G)' },
  { value: 'roadGradePct', label: 'Declive (%)' },
  { value: 'limitUse', label: 'Uso do limite (%)' },
];
const CAMERA_OPTIONS: ReadonlyArray<{
  value: CameraMode;
  label: string;
  title: string;
}> = [
  { value: 'chase', label: 'Chase', title: 'Atrás do carro' },
  { value: 'topdown', label: 'Top', title: 'Por cima do carro' },
  { value: 'free', label: 'Livre', title: 'O mapa só se move contigo' },
];
const BASEMAP_OPTIONS: ReadonlyArray<{ value: BasemapMode; label: string }> = [
  { value: 'dark', label: 'Escuro 3D' },
  { value: 'satellite', label: 'Satélite' },
  { value: 'liberty', label: 'Vetorial' },
  { value: 'offline', label: 'Offline' },
];
const BASEMAP_PRIVACY_NOTE =
  'The CSV stays on this device. Online maps show their providers the area you are viewing; ' +
  'the Offline map sends them no requests.';
const MAP_STATUS_NOTES: Record<MapStatus, string> = {
  ok: '',
  slow: 'Mapa online sem resposta',
  offline: 'Sem mapa online. Escolha um para tentar.',
};
/** The tabs of the side panel, in order. */
export type SideTab = 'trip' | 'analysis' | 'car';
const SIDE_TABS: ReadonlyArray<{ value: SideTab; label: string }> = [
  { value: 'trip', label: 'Viagem' },
  { value: 'analysis', label: 'Análise' },
  { value: 'car', label: 'Carro' },
];
/** What in a tab needs attention, unless it or its section is hidden. */
const ATTENTION_SELECTOR = '.alert-banner, .quality-badge--insufficient';

const VEHICLE_LIST_ID = 'vehicle-search-list';

export interface ControlsBarCallbacks {
  onCsvFileLoaded(csvText: string, fileName: string): void;
  /** Ends once the example was loaded, or the error is on screen. */
  onTryExample(): Promise<void>;
  onSearchVehicles(query: string): void;
  onSelectVehicle(vehicle: VehicleSummary | null): void;
  onTripModeChange(mode: TripMode): void;
  onSurfaceGripChange(grip: number): void;
  onPayloadChange(payloadKg: number): void;
  onCalibrationModeChange(mode: CalibrationMode): void;
  onExaggerateChange(exaggerate: number): void;
  onToggleForceVectors(enabled: boolean): void;
  onRibbonMetricChange(metric: RibbonMetric): void;
  onBasemapChange(mode: BasemapMode): void;
  onToggle3D(enabled: boolean): void;
  onToggleLabView(open: boolean): void;
  onCameraModeChange(mode: CameraMode): void;
  onFitTrack(): void;
  onTogglePlay(): void;
  onSeek(tSec: number): void;
  onRateChange(rate: PlaybackRate): void;
  onToggleRecord(): void;
  onPresent(): void;
}

export interface ControlsBarController {
  syncState(state: Readonly<AppState>): void;
  /** Adds a section to a tab of the side panel, in the order of the calls. */
  addSection(section: HTMLElement, tab: SideTab): void;
  setSearchResults(results: readonly VehicleSummary[], elapsedMs: number): void;
  /** Shows a colour of the route that was chosen elsewhere. */
  setRibbonMetric(metric: RibbonMetric): void;
  setSearchError(message: string): void;
  setProgress(stage: WorkerProgressStage | null, progress: number, message?: string): void;
  setPlaybackState(isPlaying: boolean, rate: PlaybackRate, durationSec: number): void;
  setBlackBoxWindow(window: BlackBoxWindow | null): void;
  setRecordingState(recording: boolean, elapsedSec: number): void;
  setBasemap(mode: BasemapMode): void;
  updatePlaybackFrame(tSec: number): void;
  setSelectedVehicleLabel(label: string | null): void;
  setPayloadInputValue(payloadKg: number): void;
  setCatalogLoadedCount(count: number): void;
  setCatalogError(message: string): void;
  setLoadedFileName(fileName: string): void;
  setMapStatus(status: MapStatus): void;
  /** Applies a grip or payload that is still being typed. */
  flushEdits(): void;
  dispose(): void;
}

function formatTimeMMSS(sec: number): string {
  const safe = Number.isFinite(sec) && sec > 0 ? sec : 0;
  const mins = Math.floor(safe / 60);
  const rem = safe - mins * 60;
  const wholeSec = Math.floor(rem);
  const tenths = Math.floor((rem - wholeSec) * 10);
  return `${String(mins).padStart(2, '0')}:${String(wholeSec).padStart(2, '0')}.${tenths}`;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * Builds and manages the Dark Motorsport Telemetry UI overlays (top HUD bar,
 * collapsible left controls panel, bottom 60 FPS timeline dock, progress pill,
 * and drag-and-drop empty state).
 */
export function createControlsBar(
  root: HTMLElement,
  initialState: Readonly<AppState>,
  callbacks: ControlsBarCallbacks,
): ControlsBarController {
  let durationSec = 0;
  let isScrubbing = false;
  let searchDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  let hasTrackLoaded = false;
  let shownMargin: AppState['scoreUncertainty'] | null = null;
  let catalogReady = false;
  let catalogFailed = false;

  // -------------------------------------------------------------------------
  // 1. TOP TELEMETRY BAR
  // -------------------------------------------------------------------------
  const topBar = el('header', 'top-bar glass-panel');

  const brandGroup = el('div', 'top-bar__brand');
  const brandTitle = el('span', 'brand-title', 'TELEMETRY-SIM');
  const sessionLabel = el('span', 'session-badge', 'Sem sessão carregada');
  brandGroup.append(brandTitle, sessionLabel);

  // Under the bar, which has no room for it on a small screen
  const mapNotice = el('div', 'map-notice status-pill status-pill--offline is-hidden');
  const mapNoticeText = el('span');
  mapNoticeText.setAttribute('role', 'status');
  const useOfflineBtn = el('button', 'preset-btn', 'Usar Offline');
  useOfflineBtn.type = 'button';
  useOfflineBtn.addEventListener('click', () => {
    setBasemap('offline');
    basemapSelect.focus(); // The focused button is gone
    callbacks.onBasemapChange('offline');
  });
  mapNotice.append(mapNoticeText, useOfflineBtn);

  const mapTools = el('div', 'top-bar__tools');

  // Ribbon metric selector + gradient legend
  const ribbonWrap = el('div', 'ribbon-tool needs-trip');
  const ribbonSelect = el('select', 'telemetry-select');
  ribbonSelect.setAttribute('aria-label', 'Métrica do Telemetry Ribbon');
  ribbonSelect.title = 'O que a cor do percurso mostra';
  for (const opt of RIBBON_OPTIONS) {
    const option = document.createElement('option');
    option.value = opt.value;
    option.textContent = opt.label;
    if (opt.value === initialState.ribbonMetric) option.selected = true;
    ribbonSelect.append(option);
  }

  const legendWrap = el('div', 'ribbon-legend');
  const legendMin = el('span', 'ribbon-legend__bound tabular-nums', '0');
  const legendBar = el('div', 'ribbon-legend__bar');
  legendBar.style.background = `linear-gradient(90deg, ${RDYLGN_R_PALETTE.join(', ')})`;
  const legendMax = el('span', 'ribbon-legend__bound tabular-nums', '1.2×');
  legendWrap.append(legendMin, legendBar, legendMax);
  ribbonWrap.append(ribbonSelect, legendWrap);

  // Basemap selector (Dark 3D | Satellite | Vector | Offline)
  const basemapSelect = el('select', 'telemetry-select');
  basemapSelect.setAttribute('aria-label', 'Mapa base');
  basemapSelect.title = BASEMAP_PRIVACY_NOTE;
  for (const { value, label } of BASEMAP_OPTIONS) {
    const option = el('option', undefined, label);
    option.value = value;
    basemapSelect.append(option);
  }
  basemapSelect.addEventListener('change', () => {
    callbacks.onBasemapChange(basemapSelect.value as BasemapMode);
  });

  // Camera segmented buttons
  const cameraGroup = el('div', 'segmented-group needs-trip');
  cameraGroup.setAttribute('role', 'group');
  cameraGroup.setAttribute('aria-label', 'Modo de câmara');
  const cameraButtons = new Map<CameraMode, HTMLButtonElement>();
  for (const cam of CAMERA_OPTIONS) {
    const btn = el('button', 'seg-btn', cam.label);
    btn.type = 'button';
    if (cam.value === initialState.cameraMode) btn.classList.add('is-active');
    btn.title = cam.title;
    btn.setAttribute('aria-pressed', String(cam.value === initialState.cameraMode));
    btn.addEventListener('click', () => callbacks.onCameraModeChange(cam.value));
    cameraButtons.set(cam.value, btn);
    cameraGroup.append(btn);
  }

  // Quick toggle 3D Force Vectors, Fit-track & 2D/3D toggle
  const forceVectorsQuickBtn = el('button', 'icon-btn needs-trip', 'Fz 3D');
  forceVectorsQuickBtn.type = 'button';
  forceVectorsQuickBtn.title = 'Mostrar ou ocultar as forças e a aderência nos 4 pneus';
  forceVectorsQuickBtn.setAttribute('aria-pressed', 'false');

  const fitBtn = el('button', 'icon-btn needs-trip', 'Enquadrar');
  fitBtn.type = 'button';
  fitBtn.title = 'Mostrar o percurso inteiro no mapa';
  fitBtn.addEventListener('click', () => callbacks.onFitTrack());

  const toggle3DBtn = el('button', 'mode-3d-btn', initialState.is3D ? '3D' : '2D');
  toggle3DBtn.type = 'button';
  toggle3DBtn.title = 'Mudar entre 2D e 3D com relevo';
  toggle3DBtn.setAttribute('aria-pressed', String(initialState.is3D));
  if (initialState.is3D) toggle3DBtn.classList.add('is-active');
  toggle3DBtn.addEventListener('click', () => {
    const next = !toggle3DBtn.classList.contains('is-active');
    callbacks.onToggle3D(next);
  });

  const labViewBtn = el('button', 'icon-btn needs-trip', 'Lab 2D/3D');
  labViewBtn.type = 'button';
  labViewBtn.disabled = true;
  labViewBtn.setAttribute('aria-pressed', String(initialState.labViewOpen));
  labViewBtn.title = initialState.is3D
    ? 'Abrir o laboratório 3D'
    : 'Abrir o laboratório 2D';
  labViewBtn.addEventListener('click', () => {
    const next = !labViewBtn.classList.contains('is-active');
    callbacks.onToggleLabView(next);
  });

  const presentBtn = el('button', 'icon-btn needs-trip', 'Apresentar');
  presentBtn.type = 'button';
  presentBtn.title = 'Só o mapa e os valores principais, em grande (A)';
  presentBtn.addEventListener('click', () => callbacks.onPresent());

  mapTools.append(
    ribbonWrap,
    basemapSelect,
    cameraGroup,
    forceVectorsQuickBtn,
    fitBtn,
    toggle3DBtn,
    labViewBtn,
    presentBtn,
  );
  topBar.append(brandGroup, mapTools);

  // -------------------------------------------------------------------------
  // 2. COLLAPSIBLE LEFT CONTROL PANEL
  // -------------------------------------------------------------------------
  const sideShell = el('div', 'side-shell');
  const collapseBtn = el('button', 'collapse-toggle glass-panel', '◀');
  collapseBtn.type = 'button';
  collapseBtn.title = 'Recolher / expandir painel lateral';
  collapseBtn.setAttribute('aria-label', 'Painel lateral');
  collapseBtn.setAttribute('aria-expanded', 'true');

  const sidePanel = el('aside', 'side-panel glass-panel');
  sidePanel.setAttribute('aria-label', 'Sessão');

  const tabList = el('div', 'side-tabs');
  tabList.setAttribute('role', 'tablist');
  tabList.setAttribute('aria-label', 'Painel lateral');
  const tabs = SIDE_TABS.map(({ value, label }) => {
    const button = el('button', 'side-tab', label);
    button.type = 'button';
    button.id = `side-tab-${value}`;
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-controls', `side-tabpanel-${value}`);
    const mark = el('span', 'side-tab__mark is-hidden', '!');
    mark.setAttribute('role', 'img');
    mark.setAttribute('aria-label', 'com avisos');
    mark.title = 'Este separador tem avisos';
    button.append(mark);
    const panel = el('div', 'side-tabpanel');
    panel.id = `side-tabpanel-${value}`;
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-labelledby', button.id);
    panel.tabIndex = 0;
    button.addEventListener('click', () => selectTab(value));
    tabList.append(button);
    return { value, button, panel, mark };
  });
  const panelOf = (tab: SideTab): HTMLElement =>
    (tabs.find(({ value }) => value === tab) ?? tabs[0]!).panel;

  function selectTab(tab: SideTab): void {
    for (const { value, button, panel } of tabs) {
      const isSelected = value === tab;
      button.setAttribute('aria-selected', String(isSelected));
      // Tab enters the list once; the arrows move inside it
      button.tabIndex = isSelected ? 0 : -1;
      panel.classList.toggle('is-hidden', !isSelected);
    }
  }
  selectTab('trip');

  tabList.addEventListener('keydown', (e) => {
    const next = tabs[tabKeyIndex(e.key, tabs.findIndex(({ button }) => button === e.target), tabs.length) ?? -1];
    if (!next) return;
    e.preventDefault();
    selectTab(next.value);
    next.button.focus();
  });

  // The sections show their warnings themselves, each in its own time
  const attention = new MutationObserver(() => {
    for (const { panel, mark } of tabs) {
      const needsAttention = [...panel.querySelectorAll(ATTENTION_SELECTOR)].some(
        // The tab itself is hidden too, by the same class
        (node) => node.closest('.is-hidden') === (panel.classList.contains('is-hidden') ? panel : null),
      );
      mark.classList.toggle('is-hidden', !needsAttention);
    }
  });
  for (const { panel } of tabs) {
    attention.observe(panel, { subtree: true, childList: true, attributeFilter: ['class'] });
  }

  collapseBtn.addEventListener('click', () => {
    const collapsed = sideShell.classList.toggle('is-collapsed');
    collapseBtn.textContent = collapsed ? '▶' : '◀';
    collapseBtn.setAttribute('aria-expanded', String(!collapsed));
  });

  // Section A: CSV Upload & Drag-and-Drop
  const uploadSection = el('section', 'panel-section');
  uploadSection.append(el('h2', 'panel-heading', 'ABRIR VIAGEM'));

  const dropZone = el('label', 'drop-zone');
  dropZone.tabIndex = 0;
  dropZone.setAttribute('role', 'button');
  const fileInput = document.createElement('input');
  fileInput.type = 'file';
  fileInput.accept = '.csv,text/csv';
  fileInput.className = 'sr-only';
  fileInput.tabIndex = -1; // The box around it takes the focus

  const dropTitle = el('span', 'drop-zone__title', 'Arrastar CSV ou clicar para escolher');
  const dropHint = el('span', 'drop-zone__hint', 'Apenas CSV LABSIS v2.2 a 5 Hz');
  const fileBadge = el('span', 'drop-zone__file is-hidden');
  dropZone.append(fileInput, dropTitle, dropHint, fileBadge);
  // In the top layer: a rejected file must be visible whatever is open or closed
  const errorNotice = el('div', 'error-notice');
  errorNotice.popover = 'manual';
  const errorBanner = el('div', 'alert-banner alert-banner--error');
  errorBanner.setAttribute('role', 'alert');
  const errorClose = el('button', 'preset-btn', 'Fechar');
  errorClose.type = 'button';
  errorClose.addEventListener('click', () => errorNotice.hidePopover());
  errorNotice.append(errorBanner, errorClose);
  let shownError: string | null = null;
  uploadSection.append(dropZone);

  /** An edit still held back belongs to the trip on screen, not to one that is opened next. */
  function flushEdits(): void {
    gripEdit.flush();
    payloadField.flush();
  }

  const handleFile = (file: File | undefined) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        flushEdits();
        callbacks.onCsvFileLoaded(reader.result, file.name);
      }
    };
    reader.readAsText(file, 'utf-8');
  };

  fileInput.addEventListener('change', () => {
    handleFile(fileInput.files?.[0]);
    fileInput.value = '';
  });

  dropZone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fileInput.click();
    }
  });

  // Section B: Vehicle Autocomplete (25k catalog)
  const vehicleSection = el('section', 'panel-section');
  const vehicleHeader = el('div', 'section-row');
  vehicleHeader.append(el('h2', 'panel-heading', 'CARRO'));
  const catalogBadge = el('span', 'micro-badge tabular-nums', 'A carregar...');
  vehicleHeader.append(catalogBadge);

  const searchWrap = el('div', 'autocomplete-wrap');
  const searchInput = document.createElement('input');
  searchInput.type = 'search';
  searchInput.className = 'telemetry-input';
  searchInput.placeholder = 'Pesquisar marca, modelo, HP...';
  searchInput.autocomplete = 'off';
  searchInput.setAttribute('aria-label', 'Pesquisar veículo no catálogo');
  searchInput.setAttribute('role', 'combobox');
  searchInput.setAttribute('aria-autocomplete', 'list');
  searchInput.setAttribute('aria-controls', VEHICLE_LIST_ID);
  searchInput.setAttribute('aria-expanded', 'false');

  const clearVehicleBtn = el('button', 'clear-btn is-hidden', '×');
  clearVehicleBtn.type = 'button';
  clearVehicleBtn.title = 'Voltar ao carro do CSV';
  clearVehicleBtn.setAttribute('aria-label', 'Usar o veículo do CSV');

  const dropdown = el('ul', 'autocomplete-list is-hidden');
  dropdown.id = VEHICLE_LIST_ID;
  dropdown.setAttribute('role', 'listbox');
  dropdown.setAttribute('aria-label', 'Veículos encontrados');

  const searchMeta = el('div', 'field-hint', 'Opcional: substitui o carro do CSV');
  searchMeta.setAttribute('role', 'status');

  // Defaults and ignored values of the car on screen. The data-quality section lists every source
  const sourcesWarning = el('div', 'alert-banner alert-banner--warn is-hidden');
  sourcesWarning.style.whiteSpace = 'pre-line';

  searchWrap.append(searchInput, clearVehicleBtn, dropdown);
  vehicleSection.append(vehicleHeader, searchWrap, searchMeta, sourcesWarning);

  /** The options on screen, and what choosing each one does. */
  let vehicleOptions: Array<{ item: HTMLLIElement; choose: () => void }> = [];
  let activeOption = -1;
  /** False once the list was closed, so the answer to an earlier search does not open it again. */
  let listWanted = false;

  function setActiveOption(index: number): void {
    activeOption = index;
    for (const [i, { item }] of vehicleOptions.entries()) {
      item.classList.toggle('is-active', i === index);
      item.setAttribute('aria-selected', String(i === index));
    }
    const active = vehicleOptions[index]?.item;
    if (active) {
      searchInput.setAttribute('aria-activedescendant', active.id);
      active.scrollIntoView({ block: 'nearest' });
    } else {
      searchInput.removeAttribute('aria-activedescendant');
    }
  }

  function setListOpen(open: boolean): void {
    dropdown.classList.toggle('is-hidden', !open);
    searchInput.setAttribute('aria-expanded', String(open));
    if (!open) setActiveOption(-1);
  }

  function closeList(): void {
    if (searchDebounceTimer !== null) clearTimeout(searchDebounceTimer);
    listWanted = false;
    setListOpen(false);
  }

  function searchVehicles(query: string): void {
    listWanted = true;
    if (!catalogReady) searchMeta.textContent = 'À espera do catálogo para pesquisar...';
    callbacks.onSearchVehicles(query);
  }

  searchInput.addEventListener('input', () => {
    if (searchDebounceTimer !== null) clearTimeout(searchDebounceTimer);
    const q = searchInput.value;
    searchDebounceTimer = setTimeout(() => searchVehicles(q), 120);
  });

  searchInput.addEventListener('focus', () => {
    if (searchInput.value.trim().length > 0) searchVehicles(searchInput.value);
  });

  searchInput.addEventListener('keydown', (e) => {
    const isOpen = !dropdown.classList.contains('is-hidden');
    if (e.key === 'Escape') {
      // The browser would also clear the text, which still names the selected car
      e.preventDefault();
      closeList();
    } else if (e.key === 'Enter') {
      vehicleOptions[activeOption]?.choose();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (isOpen) setActiveOption(nextOptionIndex(e.key, activeOption, vehicleOptions.length) ?? -1);
      else searchVehicles(searchInput.value);
    }
  });

  // A click on an option must not take the focus away, because losing it closes the list
  dropdown.addEventListener('mousedown', (e) => e.preventDefault());
  searchInput.addEventListener('blur', closeList);

  clearVehicleBtn.addEventListener('click', () => {
    searchInput.value = '';
    clearVehicleBtn.classList.add('is-hidden');
    closeList();
    searchInput.focus(); // The focused button is gone
    searchMeta.textContent = 'Veículo automático a partir do CSV';
    callbacks.onSelectVehicle(null);
  });

  // Section C: the same drive judged with other limits
  const physicsSection = el('section', 'panel-section');
  physicsSection.append(
    el('h2', 'panel-heading', 'OUTROS LIMITES'),
    el('div', 'field-hint', 'A mesma condução, avaliada com outros limites. Nada é simulado.'),
  );

  // TripMode toggle
  const modeRow = el('div', 'control-block');
  modeRow.append(el('span', 'control-label', 'Modo de condução'));
  const tripModeGroup = el('div', 'segmented-group segmented-group--full');
  const roadBtn = el('button', 'seg-btn', 'Estrada (Road)');
  roadBtn.type = 'button';
  const compBtn = el('button', 'seg-btn', 'Competição');
  compBtn.type = 'button';
  if (initialState.tripMode === 'road') roadBtn.classList.add('is-active');
  else compBtn.classList.add('is-active');

  roadBtn.addEventListener('click', () => callbacks.onTripModeChange('road'));
  compBtn.addEventListener('click', () => callbacks.onTripModeChange('competition'));
  tripModeGroup.append(roadBtn, compBtn);
  modeRow.append(tripModeGroup);

  // SurfaceGrip slider + presets
  const gripBlock = el('div', 'control-block');
  const gripHeader = el('div', 'section-row');
  gripHeader.append(el('span', 'control-label', 'Aderência do piso (μ)'));
  const gripValLabel = el('span', 'control-value tabular-nums', initialState.surfaceGrip.toFixed(2));
  gripHeader.append(gripValLabel);

  const gripSlider = document.createElement('input');
  gripSlider.type = 'range';
  gripSlider.className = 'telemetry-slider';
  gripSlider.min = '0.20';
  gripSlider.max = '1.10';
  gripSlider.step = '0.01';
  gripSlider.value = initialState.surfaceGrip.toFixed(2);
  gripSlider.setAttribute('aria-label', 'Aderência do piso');

  const gripEdit = createDebouncedEdit<number>(150, (grip) => callbacks.onSurfaceGripChange(grip));

  const presetRow = el('div', 'preset-row');
  const presetBtns: Array<{ btn: HTMLButtonElement; value: number }> = [];
  for (const preset of GRIP_PRESETS) {
    const pBtn = el('button', 'preset-btn', preset.label);
    pBtn.type = 'button';
    pBtn.addEventListener('click', () => {
      gripSlider.value = preset.value.toFixed(2);
      gripValLabel.textContent = preset.value.toFixed(2);
      updateGripPresetHighlight(preset.value);
      gripEdit.cancel();
      callbacks.onSurfaceGripChange(preset.value);
    });
    presetBtns.push({ btn: pBtn, value: preset.value });
    presetRow.append(pBtn);
  }

  function updateGripPresetHighlight(val: number): void {
    for (const p of presetBtns) {
      p.btn.classList.toggle('is-active', Math.abs(p.value - val) < 0.015);
    }
  }
  updateGripPresetHighlight(initialState.surfaceGrip);

  gripSlider.addEventListener('input', () => {
    const val = Number(gripSlider.value);
    gripValLabel.textContent = val.toFixed(2);
    updateGripPresetHighlight(val);
    gripEdit.set(val);
  });

  gripBlock.append(gripHeader, gripSlider, presetRow);

  // PayloadKg numeric input
  const loadSection = el('section', 'panel-section');
  loadSection.append(el('h2', 'panel-heading', 'CARGA'));
  const payloadBlock = el('div', 'control-block');
  const payloadRow = el('div', 'section-row');
  payloadRow.append(el('label', 'control-label', 'Passageiros e carga (kg)'));
  const payloadInput = document.createElement('input');
  payloadInput.type = 'number';
  payloadInput.className = 'telemetry-input telemetry-input--compact tabular-nums';
  payloadInput.min = '0';
  payloadInput.max = String(MAX_PAYLOAD_KG);
  payloadInput.step = '5';
  payloadInput.value = '75';
  payloadInput.setAttribute('aria-label', 'Carga útil em quilogramas');
  payloadRow.append(payloadInput);
  payloadBlock.append(payloadRow);
  loadSection.append(payloadBlock);

  const payloadField = bindPayloadField(payloadInput, (payloadKg) =>
    callbacks.onPayloadChange(payloadKg),
  );

  // Section C0: 3D Visualization (1x..6x suspension exaggeration + Fz/grip 3D vectors)
  const visual3DSection = el('section', 'panel-section');
  visual3DSection.append(el('h2', 'panel-heading', 'VISTA 3D'));

  const exagBlock = el('div', 'control-block');
  const exagHeader = el('div', 'section-row');
  exagHeader.append(el('span', 'control-label', 'Exagero Suspensão (Roll/Pitch)'));
  const exagValLabel = el(
    'span',
    'control-value tabular-nums',
    `${initialState.exaggerate.toFixed(1)}×`,
  );
  exagHeader.append(exagValLabel);

  const exagSlider = document.createElement('input');
  exagSlider.type = 'range';
  exagSlider.className = 'telemetry-slider';
  exagSlider.min = '1.0';
  exagSlider.max = '6.0';
  exagSlider.step = '0.5';
  exagSlider.value = initialState.exaggerate.toFixed(1);
  exagSlider.setAttribute('aria-label', 'Exagero da suspensão 3D');
  exagSlider.addEventListener('input', () => {
    const val = Number(exagSlider.value);
    exagValLabel.textContent = `${val.toFixed(1)}×`;
    callbacks.onExaggerateChange(val);
  });
  exagBlock.append(exagHeader, exagSlider);

  const vectorsRow = el('div', 'section-row');
  vectorsRow.append(el('span', 'control-label', 'Vetores Fz & Aderência 3D'));
  const forceVectorsBtn = el('button', 'preset-btn', 'OFF');
  forceVectorsBtn.setAttribute('aria-label', 'Vetores Fz e aderência 3D');
  forceVectorsBtn.type = 'button';
  forceVectorsBtn.style.minWidth = '64px';
  forceVectorsBtn.setAttribute('aria-pressed', 'false');

  // Floating 3D Force Vectors mini-legend (hidden by default, synced with toggle)
  const forceVectorsLegend = el('aside', 'force-vectors-legend glass-panel is-hidden');
  forceVectorsLegend.setAttribute('aria-label', 'Legenda dos vetores físicos 3D');
  forceVectorsLegend.append(el('div', 'force-vectors-legend__title', 'VETORES 3D (ISO 8855)'));

  const forceLegendList = el('ul', 'force-vectors-legend__list');
  const forceLegendItems: ReadonlyArray<{ swatch: string; label: string; isGradient?: boolean }> = [
    { swatch: '#38bdf8', label: 'Fz vertical · Carga/roda' },
    { swatch: '#10b981', label: '+ax · Aceleração' },
    { swatch: '#f43f5e', label: '-ax · Travagem' },
    { swatch: '#f59e0b', label: '±ay · Lateral (curva)' },
    { swatch: '#fb923c', label: 'Resultante · Kamm' },
    {
      swatch: `linear-gradient(90deg, ${RDYLGN_R_PALETTE.join(', ')})`,
      label: 'Discos · Aderência usada (est.)',
      isGradient: true,
    },
  ];
  for (const item of forceLegendItems) {
    const li = el('li', 'force-vectors-legend__item');
    const swatch = el(
      'span',
      item.isGradient
        ? 'force-vectors-legend__swatch force-vectors-legend__swatch--gradient'
        : 'force-vectors-legend__swatch',
    );
    swatch.style.background = item.swatch;
    const label = el('span', 'force-vectors-legend__label', item.label);
    li.append(swatch, label);
    forceLegendList.append(li);
  }
  forceVectorsLegend.append(forceLegendList);

  let forceVectorsOn = false;
  function setForceVectorsUI(enabled: boolean): void {
    forceVectorsOn = enabled;
    forceVectorsBtn.textContent = enabled ? 'ON' : 'OFF';
    forceVectorsBtn.classList.toggle('is-active', enabled);
    forceVectorsBtn.setAttribute('aria-pressed', String(enabled));
    forceVectorsQuickBtn.classList.toggle('is-active', enabled);
    forceVectorsQuickBtn.setAttribute('aria-pressed', String(enabled));
    forceVectorsLegend.classList.toggle('is-hidden', !enabled);
  }
  const toggleForceVectors = () => {
    const next = !forceVectorsOn;
    setForceVectorsUI(next);
    callbacks.onToggleForceVectors(next);
  };
  forceVectorsBtn.addEventListener('click', toggleForceVectors);
  forceVectorsQuickBtn.addEventListener('click', toggleForceVectors);
  vectorsRow.append(forceVectorsBtn);
  visual3DSection.append(exagBlock, vectorsRow);

  physicsSection.append(modeRow, gripBlock);

  // Section D: Session Diagnostics & Alerts
  const summarySection = el('section', 'side-summary');
  summarySection.setAttribute('aria-label', 'Resumo da sessão');
  const summaryGrid = el('div', 'summary-grid');
  const statScore = createSummaryCard('Score', '—');
  statScore.root.classList.add('summary-card--score');
  const statScoreVersion = el('span', 'summary-card__note is-hidden');
  statScore.root.append(statScoreVersion);
  const statLimits = createSummaryCard('Limites Kamm: acelerar / travar / curva', '—');
  statLimits.root.classList.add('summary-card--wide');
  const statDist = createSummaryCard('Distância', '—');
  const statIncidents = createSummaryCard('Incidentes', '—');
  summaryGrid.append(statScore.root, statDist.root, statIncidents.root, statLimits.root);

  // The margin of the grade, on demand
  const marginDetails = el('details', 'quality-details is-hidden');
  const marginText = el('div', 'field-hint');
  marginDetails.append(el('summary', undefined, 'Margem de erro da nota'), marginText);

  const warningBanner = el('div', 'alert-banner alert-banner--warn is-hidden');
  const slopeWarning = el('div', 'alert-banner alert-banner--warn is-hidden');

  // Calibration method, right under the calibration warning
  const calibrationSection = el('section', 'panel-section');
  const calibrationBlock = el('div', 'control-block');
  const calibrationGroup = el('div', 'segmented-group segmented-group--full');
  calibrationGroup.setAttribute('role', 'group');
  calibrationGroup.setAttribute('aria-label', 'Método de calibração');
  const calibrationButtons = new Map<CalibrationMode, HTMLButtonElement>();
  for (const option of CALIBRATION_OPTIONS) {
    const btn = el('button', 'seg-btn', option.label);
    btn.type = 'button';
    btn.addEventListener('click', () => callbacks.onCalibrationModeChange(option.value));
    calibrationButtons.set(option.value, btn);
    calibrationGroup.append(btn);
  }
  calibrationBlock.append(
    calibrationGroup,
    el(
      'div',
      'field-hint',
      'A recalibração bruta volta a calcular a inclinação do sensor a partir dos valores originais, ' +
        'sem usar a compensação do LABSIS.',
    ),
  );

  calibrationSection.append(
    el('h2', 'panel-heading', 'CALIBRAÇÃO'),
    warningBanner,
    calibrationBlock,
  );

  summarySection.append(summaryGrid, marginDetails);

  panelOf('trip').append(uploadSection, slopeWarning);
  panelOf('analysis').append(physicsSection, calibrationSection);
  panelOf('car').append(vehicleSection, visual3DSection, loadSection);
  /** The sections of other files go before these. */
  const addBefore: Record<SideTab, HTMLElement> = {
    trip: slopeWarning,
    analysis: physicsSection,
    car: visual3DSection,
  };
  sidePanel.append(summarySection, tabList, ...tabs.map(({ panel }) => panel));
  sideShell.append(sidePanel, collapseBtn);

  // -------------------------------------------------------------------------
  // 3. BOTTOM TIMELINE DOCK (60 FPS)
  // -------------------------------------------------------------------------
  const timelineDock = el('footer', 'timeline-dock glass-panel');

  const playBtn = el('button', 'play-btn', '▶');
  playBtn.type = 'button';
  playBtn.title = 'Reproduzir / Pausar (Espaço)';
  playBtn.setAttribute('aria-label', 'Reproduzir ou pausar');
  playBtn.disabled = true;
  playBtn.addEventListener('click', () => callbacks.onTogglePlay());

  const scrubberWrap = el('div', 'scrubber-wrap');
  const blackboxWindowEl = el('div', 'timeline-blackbox-window is-hidden');
  const blackboxTickEl = el('span', 'timeline-blackbox-window__tick');
  blackboxWindowEl.append(blackboxTickEl);

  const scrubber = document.createElement('input');
  scrubber.type = 'range';
  scrubber.className = 'telemetry-slider telemetry-slider--timeline';
  scrubber.min = '0';
  scrubber.max = '100';
  scrubber.step = '0.01';
  scrubber.value = '0';
  scrubber.disabled = true;
  scrubber.setAttribute('aria-label', 'Linha temporal da viagem');

  scrubber.addEventListener('pointerdown', () => {
    isScrubbing = true;
  });
  const endScrub = () => {
    isScrubbing = false;
  };
  scrubber.addEventListener('pointerup', endScrub);
  scrubber.addEventListener('pointercancel', endScrub);
  scrubber.addEventListener('input', () => {
    const nextT = Number(scrubber.value);
    if (Number.isFinite(nextT)) {
      callbacks.onSeek(nextT);
    }
  });
  scrubber.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    const nextT = timelineKeyTarget(e.key, Number(scrubber.value), durationSec);
    if (nextT === null) return;
    e.preventDefault();
    callbacks.onSeek(nextT);
  });
  scrubberWrap.append(blackboxWindowEl, scrubber);

  const timeDisplay = el('div', 'time-display tabular-nums', '00:00.0 / 00:00.0');

  const rateGroup = el('div', 'segmented-group');
  rateGroup.setAttribute('role', 'group');
  rateGroup.setAttribute('aria-label', 'Velocidade de reprodução');
  const rateButtons = new Map<PlaybackRate, HTMLButtonElement>();
  for (const r of PLAYBACK_RATES) {
    const rBtn = el('button', 'seg-btn tabular-nums', `${r}×`);
    rBtn.type = 'button';
    if (r === 1) rBtn.classList.add('is-active');
    rBtn.addEventListener('click', () => callbacks.onRateChange(r));
    rateButtons.set(r, rBtn);
    rateGroup.append(rBtn);
  }

  const recordBtn = el('button', 'rec-btn');
  recordBtn.type = 'button';
  recordBtn.disabled = true;
  recordBtn.title = 'Gravar um vídeo do mapa e guardá-lo (WebM)';
  const recordDot = el('span', 'rec-btn__dot');
  const recordLabel = el('span', 'rec-btn__label tabular-nums', 'Gravar vídeo');
  recordBtn.append(recordDot, recordLabel);
  recordBtn.addEventListener('click', () => callbacks.onToggleRecord());

  timelineDock.append(playBtn, scrubberWrap, timeDisplay, rateGroup, recordBtn);

  // -------------------------------------------------------------------------
  // 4. PROGRESS OVERLAY, EMPTY STATE & GLOBAL DRAG-AND-DROP
  // -------------------------------------------------------------------------
  const progressOverlay = el('div', 'progress-pill glass-panel is-hidden');
  const progressBarTrack = el('div', 'progress-pill__track');
  const progressBarFill = el('div', 'progress-pill__fill');
  progressBarTrack.append(progressBarFill);
  const progressText = el('span', 'progress-pill__text', 'A processar...');
  progressOverlay.append(progressText, progressBarTrack);

  const emptyState = el('div', 'empty-state glass-panel');
  const emptyTitle = el('h1', 'empty-state__title', 'Replay and grade a drive');
  const emptyDesc = el(
    'p',
    'empty-state__desc',
    'This app replays a car trip on a 3D map and grades the driving, from a LABSIS v2.2 CSV file ' +
      'recorded at 5 Hz, and your trips stay on your computer.',
  );
  const emptyActions = el('div', 'empty-state__actions');
  const exampleAction = el('button', 'primary-btn', 'Try an example');
  exampleAction.type = 'button';
  exampleAction.addEventListener('click', () => runOnce(exampleAction, callbacks.onTryExample));
  const emptyAction = el('button', 'primary-btn', 'Choose CSV file');
  emptyAction.type = 'button';
  emptyAction.addEventListener('click', () => fileInput.click());
  const emptyPrivacy = el('p', 'field-hint', BASEMAP_PRIVACY_NOTE);
  emptyActions.append(exampleAction, emptyAction);
  const exampleHint = el(
    'p',
    'field-hint',
    'The example is a made-up trip on the Algarve race track. You can also drop a file here.',
  );
  const smallScreenNote = el(
    'p',
    'empty-state__small-screen',
    'This app is made for a computer. Open this page there, or in a larger window.',
  );
  emptyState.append(emptyTitle, emptyDesc, smallScreenNote, emptyActions, exampleHint, emptyPrivacy);

  const dragOverlay = el('div', 'drag-overlay is-hidden');
  dragOverlay.append(el('div', 'drag-overlay__card', 'Largar o ficheiro CSV para o abrir'));

  // Global window drag-and-drop
  let dragCounter = 0;
  const onDragEnter = (e: DragEvent) => {
    e.preventDefault();
    dragCounter += 1;
    dragOverlay.classList.remove('is-hidden');
  };
  const onDragOver = (e: DragEvent) => {
    e.preventDefault();
  };
  const onDragLeave = (e: DragEvent) => {
    e.preventDefault();
    dragCounter = Math.max(0, dragCounter - 1);
    if (dragCounter === 0) {
      dragOverlay.classList.add('is-hidden');
    }
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    dragCounter = 0;
    dragOverlay.classList.add('is-hidden');
    const file = e.dataTransfer?.files[0];
    handleFile(file);
  };

  window.addEventListener('dragenter', onDragEnter);
  window.addEventListener('dragover', onDragOver);
  window.addEventListener('dragleave', onDragLeave);
  window.addEventListener('drop', onDrop);

  // Spacebar Play/Pause shortcut, unless the focused control uses the key itself
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.code === 'Space' && !isControl(e.target) && hasTrackLoaded) {
      e.preventDefault();
      callbacks.onTogglePlay();
    }
  };
  window.addEventListener('keydown', onKeyDown);

  // Ribbon select listener
  ribbonSelect.addEventListener('change', () => {
    const val = ribbonSelect.value as RibbonMetric;
    updateLegend(val);
    callbacks.onRibbonMetricChange(val);
  });

  function updateLegend(metricKey: RibbonMetric): void {
    const meta = getRibbonMetricMeta(metricKey);
    legendMin.textContent = `${meta.min}`;
    legendMax.textContent = `${meta.max}${meta.unit}`;
  }
  updateLegend(initialState.ribbonMetric);

  root.append(
    topBar,
    mapNotice,
    sideShell,
    timelineDock,
    forceVectorsLegend,
    progressOverlay,
    emptyState,
    dragOverlay,
    errorNotice,
  );

  // -------------------------------------------------------------------------
  // CONTROLLER METHODS
  // -------------------------------------------------------------------------

  function syncSlope({ slope, ribbonMetric }: Readonly<AppState>): void {
    const untrusted = slope !== null && !slope.trusted;
    const description = describeSlope(slope);
    legendWrap.title =
      ribbonMetric === 'roadGradePct'
        ? description
        : ribbonMetric === 'limitUse'
          ? 'Velocidade gravada em % da velocidade limite. Verde: muita margem. Vermelho: no limite ou acima. Cinzento: limite desconhecido.'
          : '';
    slopeWarning.textContent = untrusted ? description : '';
    slopeWarning.classList.toggle('is-hidden', !untrusted);
  }

  function showMargin({ scoreUncertainty, pillars }: Readonly<AppState>): void {
    if (scoreUncertainty === shownMargin) return;
    shownMargin = scoreUncertainty;
    const lines = describeMargin(scoreUncertainty);
    if (scoreUncertainty.status === 'ready') {
      const intervals = scoreUncertainty.result.pillars.map(
        (interval, k) => `${PILLAR_LABELS[k] ?? ''} ${formatInterval(interval)}`,
      );
      if (pillars.length > 0) lines.splice(1, 0, `Pilares: ${intervals.join(', ')}.`);
    }
    marginText.replaceChildren(...lines.map((line) => el('p', undefined, line)));
    marginDetails.classList.toggle('is-hidden', lines.length === 0);
  }

  function syncState(state: Readonly<AppState>): void {
    syncSlope(state);
    hasTrackLoaded = state.summary !== null;
    root.classList.toggle('has-trip', hasTrackLoaded);
    summarySection.classList.toggle('is-hidden', !hasTrackLoaded);
    emptyState.classList.toggle('is-hidden', hasTrackLoaded || state.isLoading);

    // Session badge (strictly sanitized via textContent)
    if (state.vehicleSpecs) {
      const parts: string[] = [];
      if (state.sessionId) parts.push(state.sessionId);
      if (state.driverName) parts.push(state.driverName);
      parts.push(
        `${state.vehicleSpecs.name} (${Math.round(state.vehicleSpecs.grossMassKg)} kg)`,
      );
      sessionLabel.textContent = parts.join(' • ');
    } else {
      sessionLabel.textContent = 'Sem sessão carregada';
    }

    // Mode buttons & ribbon
    roadBtn.classList.toggle('is-active', state.tripMode === 'road');
    compBtn.classList.toggle('is-active', state.tripMode === 'competition');
    ribbonSelect.value = state.ribbonMetric;
    updateLegend(state.ribbonMetric);

    toggle3DBtn.classList.toggle('is-active', state.is3D);
    toggle3DBtn.setAttribute('aria-pressed', String(state.is3D));
    toggle3DBtn.textContent = state.is3D ? '3D' : '2D';

    labViewBtn.classList.toggle('is-active', state.labViewOpen);
    labViewBtn.setAttribute('aria-pressed', String(state.labViewOpen));
    labViewBtn.title = state.is3D
      ? 'Abrir ou fechar o laboratório 3D'
      : 'Abrir ou fechar o laboratório 2D';

    exagSlider.value = state.exaggerate.toFixed(1);
    exagValLabel.textContent = `${state.exaggerate.toFixed(1)}×`;

    for (const [mode, btn] of cameraButtons.entries()) {
      btn.classList.toggle('is-active', mode === state.cameraMode);
      btn.setAttribute('aria-pressed', String(mode === state.cameraMode));
    }

    // While the slider moves, it is ahead of the state
    if (!gripEdit.isPending()) {
      gripSlider.value = state.surfaceGrip.toFixed(2);
      gripValLabel.textContent = state.surfaceGrip.toFixed(2);
      updateGripPresetHighlight(state.surfaceGrip);
    }

    const carWarnings = state.vehicleSpecs
      ? describeVehicleSources(state.vehicleSpecs, !catalogFailed).warnings
      : [];
    sourcesWarning.textContent = carWarnings.join('\n');
    sourcesWarning.classList.toggle('is-hidden', carWarnings.length === 0);

    // Summary KPIs
    if (state.summary) {
      statScore.val.textContent = gradeText(state.summary, state.scoreUncertainty);
      statScoreVersion.textContent =
        gradeVersionTag(state.summary) || missingGradeReason(state.summary);
      statDist.val.textContent = `${state.summary.totalDistanceKm.toFixed(2)} km`;
      statIncidents.val.textContent = String(state.summary.incidentCount);
    } else {
      statScore.val.textContent = '—';
      statScoreVersion.textContent = '';
      statDist.val.textContent = '—';
      statIncidents.val.textContent = '—';
    }

    statScoreVersion.classList.toggle('is-hidden', statScoreVersion.textContent === '');

    showMargin(state);

    if (state.kammLimits) {
      statLimits.val.textContent =
        `${state.kammLimits.accelLimit.toFixed(2)} / ${state.kammLimits.brakeLimit.toFixed(2)} / ${state.kammLimits.latLimit.toFixed(2)} G`;
    } else {
      statLimits.val.textContent = '—';
    }

    // Alerts (sanitized via textContent / escapeHtml)
    if (state.calibrationWarning) {
      warningBanner.textContent = `Calibração: ${state.calibrationWarning}`;
      warningBanner.classList.remove('is-hidden');
    } else {
      warningBanner.textContent = '';
      warningBanner.classList.add('is-hidden');
    }

    for (const [mode, btn] of calibrationButtons.entries()) {
      btn.classList.toggle('is-active', mode === state.calibrationMode);
      btn.setAttribute('aria-pressed', String(mode === state.calibrationMode));
    }

    if (state.errorMessage !== shownError) {
      shownError = state.errorMessage;
      errorBanner.textContent = shownError ? `Erro: ${shownError}` : '';
      if (shownError) errorNotice.showPopover();
      else errorNotice.hidePopover();
    }
  }

  function setSearchResults(results: readonly VehicleSummary[], elapsedMs: number): void {
    dropdown.replaceChildren();
    vehicleOptions = [];
    setActiveOption(-1);
    // A search that waited for the catalog can end after the user has moved on
    const isSearching = listWanted && document.activeElement === searchInput;
    if (results.length === 0) {
      const emptyItem = el('li', 'autocomplete-empty', 'Nenhum veículo encontrado');
      emptyItem.setAttribute('role', 'option');
      emptyItem.setAttribute('aria-disabled', 'true');
      dropdown.append(emptyItem);
      setListOpen(isSearching);
      searchMeta.textContent = `0 resultados (${elapsedMs.toFixed(1)} ms)`;
      return;
    }

    for (const v of results) {
      const item = el('li', 'autocomplete-item');
      item.id = `${VEHICLE_LIST_ID}-${vehicleOptions.length}`;
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', 'false');
      const title = el('span', 'autocomplete-item__title');
      // Escape via textContent (never unescaped HTML)
      const name = formatVehicleName(v.make, v.model);
      title.textContent = name;

      const metaParts: string[] = [];
      if (v.years) metaParts.push(v.years);
      if (v.powerHp !== undefined) {
        metaParts.push(isPlausiblePowerHp(v.powerHp) ? `${v.powerHp} HP` : 'potência inválida');
      }
      if (v.curbMassKg !== undefined) {
        metaParts.push(
          isPlausibleCurbMassKg(v.curbMassKg) ? `${v.curbMassKg} kg` : 'massa inválida',
        );
      }
      if (v.drivetrain) metaParts.push(v.drivetrain);
      const sub = el('span', 'autocomplete-item__sub tabular-nums', metaParts.join(' • '));

      item.append(title, sub);
      const choose = () => {
        searchInput.value = name;
        clearVehicleBtn.classList.remove('is-hidden');
        closeList();
        searchMeta.textContent = `Selecionado: #${v.id} (${metaParts.join(' • ')})`;
        callbacks.onSelectVehicle(v);
      };
      item.addEventListener('click', choose);
      vehicleOptions.push({ item, choose });
      dropdown.append(item);
    }

    setListOpen(isSearching);
    searchMeta.textContent = `${results.length} resultados em ${elapsedMs.toFixed(1)} ms`;
  }

  function setSearchError(message: string): void {
    closeList();
    searchMeta.textContent = message;
  }

  function setProgress(
    stage: WorkerProgressStage | null,
    progress: number,
    message?: string,
  ): void {
    if (!stage || stage === 'ready') {
      progressOverlay.classList.add('is-hidden');
      return;
    }
    const pct = Math.max(0, Math.min(100, Math.round(progress * 100)));
    progressBarFill.style.width = `${pct}%`;
    // Use escapeHtml defensively even though textContent is already safe
    progressText.textContent = message
      ? `${message} (${pct}%)`
      : `${escapeHtml(stage)} (${pct}%)`;
    progressOverlay.classList.remove('is-hidden');
  }

  function setPlaybackState(
    isPlaying: boolean,
    rate: PlaybackRate,
    nextDurationSec: number,
  ): void {
    durationSec = Math.max(0, nextDurationSec);
    const enabled = durationSec > 0;
    playBtn.disabled = !enabled;
    scrubber.disabled = !enabled;
    recordBtn.disabled = !enabled;
    labViewBtn.disabled = !enabled;
    scrubber.max = String(durationSec > 0 ? durationSec : 100);
    playBtn.textContent = isPlaying ? '❚❚' : '▶';
    playBtn.classList.toggle('is-playing', isPlaying);

    for (const [r, btn] of rateButtons.entries()) {
      btn.classList.toggle('is-active', r === rate);
    }
  }

  function setBlackBoxWindow(win: BlackBoxWindow | null): void {
    if (!win || durationSec <= 0) {
      blackboxWindowEl.classList.add('is-hidden');
      return;
    }
    const startPct = Math.max(0, Math.min(100, (win.startSec / durationSec) * 100));
    const endPct = Math.max(startPct, Math.min(100, (win.endSec / durationSec) * 100));
    const widthPct = Math.max(0.8, endPct - startPct);
    const span = Math.max(1e-3, win.endSec - win.startSec);
    const tickPct = Math.max(0, Math.min(100, ((win.incidentSec - win.startSec) / span) * 100));

    blackboxWindowEl.style.left = `${startPct}%`;
    blackboxWindowEl.style.width = `${widthPct}%`;
    blackboxTickEl.style.left = `${tickPct}%`;
    blackboxWindowEl.classList.remove('is-hidden');
  }

  function setRecordingState(recording: boolean, elapsedSec: number): void {
    recordBtn.classList.toggle('is-recording', recording);
    if (recording) {
      const mins = Math.floor(Math.max(0, elapsedSec) / 60);
      const secs = Math.floor(Math.max(0, elapsedSec) % 60);
      const recTime = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
      recordLabel.textContent = `Parar (REC ${recTime})`;
    } else {
      recordLabel.textContent = 'Gravar vídeo';
    }
  }

  function setBasemap(mode: BasemapMode): void {
    basemapSelect.value = mode;
  }

  function updatePlaybackFrame(tSec: number): void {
    if (!isScrubbing) {
      scrubber.value = String(tSec);
    }
    timeDisplay.textContent = `${formatTimeMMSS(tSec)} / ${formatTimeMMSS(durationSec)}`;
  }

  function setSelectedVehicleLabel(label: string | null): void {
    if (label) {
      searchMeta.textContent = 'Carro da viagem guardada';
      searchInput.value = label;
      clearVehicleBtn.classList.remove('is-hidden');
    } else {
      searchInput.value = '';
      clearVehicleBtn.classList.add('is-hidden');
      searchMeta.textContent = 'Veículo automático a partir do CSV';
    }
  }

  function setPayloadInputValue(payloadKg: number): void {
    payloadField.show(payloadKg);
  }

  function setCatalogLoadedCount(count: number): void {
    catalogReady = true;
    catalogBadge.textContent = `${count.toLocaleString('pt-PT')} veículos`;
  }

  function setCatalogError(message: string): void {
    catalogFailed = true;
    catalogBadge.textContent = 'Indisponível';
    searchInput.disabled = true;
    searchMeta.textContent = message;
  }

  // Called once the file was processed, so a rejected file never takes the current one's name
  function setLoadedFileName(fileName: string): void {
    fileBadge.textContent = fileName;
    fileBadge.classList.remove('is-hidden');
  }

  function setMapStatus(status: MapStatus): void {
    mapNoticeText.textContent = MAP_STATUS_NOTES[status];
    useOfflineBtn.classList.toggle('is-hidden', status !== 'slow');
    mapNotice.classList.toggle('is-hidden', status === 'ok');
  }

  function dispose(): void {
    if (searchDebounceTimer !== null) clearTimeout(searchDebounceTimer);
    gripEdit.cancel();
    payloadField.dispose();
    attention.disconnect();
    window.removeEventListener('dragenter', onDragEnter);
    window.removeEventListener('dragover', onDragOver);
    window.removeEventListener('dragleave', onDragLeave);
    window.removeEventListener('drop', onDrop);
    window.removeEventListener('keydown', onKeyDown);
  }

  return {
    syncState,
    addSection: (section, tab) => addBefore[tab].before(section),
    setSearchResults,
    setRibbonMetric(metric) {
      ribbonSelect.value = metric;
      updateLegend(metric);
    },
    setSearchError,
    setProgress,
    setPlaybackState,
    setBlackBoxWindow,
    setRecordingState,
    setBasemap,
    updatePlaybackFrame,
    setSelectedVehicleLabel,
    setPayloadInputValue,
    setCatalogLoadedCount,
    setCatalogError,
    setLoadedFileName,
    setMapStatus,
    flushEdits,
    dispose,
  };
}

function createSummaryCard(
  label: string,
  initialVal: string,
): { root: HTMLElement; val: HTMLElement } {
  const root = el('div', 'summary-card');
  const lbl = el('span', 'summary-card__label', label);
  const val = el('span', 'summary-card__val tabular-nums', initialVal);
  root.append(lbl, val);
  return { root, val };
}
