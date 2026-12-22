/**
 * The interface of the ghost: a section of the side panel to load, hide and remove the second trip
 * and see both grades, and a row of the HUD with the current difference and its chart along the
 * shared road. CSV strings are only assigned as `textContent`.
 *
 * Tests:
 *   npx vitest run test/ui/ghostPanel.test.ts
 */
import type { GhostComparison, GhostDifference, GhostProfile } from '../core/ghostSync.ts';
import type { AppState } from '../state/appStore.ts';
import { describeQuality } from './dataQualityPanel.ts';
import {
  describeGhostWarnings,
  describeGrade,
  describeSharedRoad,
  describeSpeedDifference,
  describeTimeDifference,
  describeTotal,
  formatSeconds,
  GPS_ERROR_NOTE,
  NO_KNOWN_LIMIT,
  NO_SHARED_ROAD,
} from './ghostLabels.ts';
import { GHOST_COLOR } from './ghostRoute.ts';

const MOVING_COLOR = '#d97706';
const CHART_HEIGHT = 58;
const CHART_PAD_Y = 6;

function lastAtOrBelow(values: Float64Array, target: number): number {
  let lo = 0;
  let hi = values.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if ((values[mid] ?? 0) <= target) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** The point of the chart at a share (0 to 1) of its width, or -1 when it is empty. */
export function profileIndexAt({ distM }: GhostProfile, share: number): number {
  if (distM.length === 0) return -1;
  const target = Math.max(0, Math.min(1, share)) * (distM[distM.length - 1] ?? 0);
  const before = lastAtOrBelow(distM, target);
  const after = Math.min(distM.length - 1, before + 1);
  return target - (distM[before] ?? 0) <= (distM[after] ?? 0) - target ? before : after;
}

/** Where a time of the main trip is on the chart (0 to 1). Only valid on a shared stretch. */
export function profileShareAt({ distM, mainSec }: GhostProfile, sec: number): number {
  const total = distM[distM.length - 1] ?? 0;
  if (total <= 0) return 0;
  const i = lastAtOrBelow(mainSec, sec);
  const d0 = distM[i] ?? 0;
  const t0 = mainSec[i] ?? 0;
  if (i + 1 >= distM.length || sec <= t0) return d0 / total;
  return (
    (d0 + (((distM[i + 1] ?? 0) - d0) * (sec - t0)) / ((mainSec[i + 1] ?? 0) - t0)) / total
  );
}

/**
 * The point that a key moves to from a time of the main trip, or `null` for another key. It goes by
 * time, because two stretches meet at the same place of the chart.
 */
export function profileKeyIndex({ mainSec }: GhostProfile, key: string, sec: number): number | null {
  const last = mainSec.length - 1;
  if (last < 0) return null;
  const before = lastAtOrBelow(mainSec, sec);
  const after = Math.min(last, before + 1);
  const now = sec - (mainSec[before] ?? 0) <= (mainSec[after] ?? 0) - sec ? before : after;
  const step = Math.max(1, Math.round(last / 50));
  const target = {
    ArrowLeft: now - step,
    ArrowDown: now - step,
    ArrowRight: now + step,
    ArrowUp: now + step,
    PageDown: now - 5 * step,
    PageUp: now + 5 * step,
    Home: 0,
    End: last,
  }[key];
  return target === undefined ? null : Math.max(0, Math.min(last, target));
}

/** How far the chart goes above and below "side by side". Both sides always have some room. */
export function profileRangeSec({ timeSec, movingTimeSec }: GhostProfile): {
  up: number;
  down: number;
} {
  let up = 0;
  let down = 0;
  for (const values of [timeSec, movingTimeSec]) {
    for (const value of values) {
      up = Math.max(up, value);
      down = Math.max(down, -value);
    }
  }
  const least = Math.max(1, up, down) / 3;
  return { up: Math.max(up, least), down: Math.max(down, least) };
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

function setText(node: HTMLElement, text: string): void {
  if (node.textContent !== text) node.textContent = text;
}

function drawChart(canvas: HTMLCanvasElement, width: number, profile: GhostProfile): void {
  const ratio = Math.min(2.5, Math.max(1, window.devicePixelRatio || 1));
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(CHART_HEIGHT * ratio);
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);

  const { distM, timeSec, movingTimeSec, starts } = profile;
  const total = distM[distM.length - 1] ?? 0;
  if (total <= 0) return;
  const range = profileRangeSec(profile);
  const scaleY = (CHART_HEIGHT - 2 * CHART_PAD_Y) / (range.up + range.down);
  const zeroY = CHART_PAD_Y + range.up * scaleY;
  const xOf = (i: number): number => ((distM[i] ?? 0) / total) * width;

  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)';
  ctx.beginPath();
  ctx.moveTo(0, zeroY);
  ctx.lineTo(width, zeroY);
  // The comparison starts again at zero here
  for (const start of starts.slice(1)) {
    ctx.moveTo(xOf(start), 0);
    ctx.lineTo(xOf(start), CHART_HEIGHT);
  }
  ctx.stroke();

  const drawLine = (values: Float64Array, color: string, dash: number[]): void => {
    ctx.beginPath();
    values.forEach((value, i) => {
      // The ghost ahead is up
      const y = zeroY - value * scaleY;
      if (starts.includes(i)) ctx.moveTo(xOf(i), y);
      else ctx.lineTo(xOf(i), y);
    });
    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = color;
    ctx.setLineDash(dash);
    ctx.stroke();
    ctx.setLineDash([]);
  };
  drawLine(movingTimeSec, MOVING_COLOR, [4, 3]);
  drawLine(timeSec, GHOST_COLOR, []);
}

export interface GhostPanelCallbacks {
  onFile(csvText: string, fileName: string): void;
  onVisibleChange(visible: boolean): void;
  onRemove(): void;
  onSeek(mainSec: number): void;
}

export interface GhostPanel {
  /** For the side panel. */
  readonly section: HTMLElement;
  /** For the HUD. */
  readonly hudRow: HTMLElement;
  syncState(state: Readonly<AppState>): void;
  setComparison(comparison: GhostComparison | null): void;
  /** Runs in every frame. */
  update(mainSec: number, difference: GhostDifference): void;
}

export function createGhostPanel(callbacks: GhostPanelCallbacks): GhostPanel {
  let comparison: GhostComparison | null = null;
  let shownState: Readonly<AppState> | null = null;
  let shownSec = 0;
  /** The ghost car is the simulated one. */
  const isSimulation = (): boolean => shownState?.simulationPlaying ?? false;

  // Section of the side panel
  const section = el('section', 'panel-section ghost-section');
  const fileInput = el('input', 'is-hidden');
  fileInput.type = 'file';
  fileInput.accept = '.csv,text/csv';
  const hint = el('div', 'field-hint');
  const fileName = el('div', 'drop-zone__file ghost-section__file');
  const gradeList = el('dl', 'ghost-grades');
  const quality = el('div', 'field-hint');
  const total = el('div', 'field-hint ghost-section__total');
  const warnings = el('div', 'alert-banner alert-banner--warn is-hidden');
  const message = el('div', 'alert-banner alert-banner--error');
  message.setAttribute('role', 'alert');
  const button = (text: string, onClick: () => void): HTMLButtonElement => {
    const node = el('button', 'preset-btn', text);
    node.type = 'button';
    node.addEventListener('click', onClick);
    return node;
  };
  const loadBtn = button('Carregar segunda viagem', () => fileInput.click());
  let visible = true;
  const visibleBtn = button('Ocultar', () => callbacks.onVisibleChange(!visible));
  /** The latest file that is still being read. */
  let reading: File | null = null;
  let readError: string | null = null;
  const removeBtn = button('Remover', () => {
    // While a file is read, the ghost on screen stays
    if (reading) setReading(null);
    else callbacks.onRemove();
    loadBtn.focus(); // The focused button is gone
  });
  const buttons = el('div', 'preset-row');
  buttons.append(loadBtn, visibleBtn, removeBtn);
  section.append(
    el('h2', 'panel-heading', 'VIAGEM FANTASMA'),
    hint,
    fileName,
    gradeList,
    quality,
    total,
    warnings,
    buttons,
    message,
    fileInput,
  );

  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    // The same file can be chosen again
    fileInput.value = '';
    if (file) void readFile(file);
  });

  async function readFile(file: File): Promise<void> {
    setReading(file);
    try {
      const text = await file.text();
      // It was cancelled, or another file was chosen
      if (reading !== file) return;
      setReading(null);
      callbacks.onFile(text, file.name);
    } catch {
      if (reading !== file) return;
      setReading(null, 'Erro: não foi possível ler o ficheiro.');
    }
  }

  function setReading(file: File | null, error: string | null = null): void {
    reading = file;
    readError = error;
    if (shownState) syncState(shownState);
  }

  // Row of the HUD
  const hudRow = el('section', 'ghost-row glass-panel is-hidden');
  hudRow.setAttribute('aria-label', 'Comparação com a viagem fantasma');
  const readout = el('div', 'ghost-row__readout');
  const timeText = el('div', 'ghost-row__time tabular-nums');
  const movingText = el('div', 'ghost-row__detail tabular-nums');
  const speedText = el('div', 'ghost-row__detail tabular-nums');
  readout.append(timeText, movingText, speedText);

  const chart = el('div', 'ghost-chart');
  chart.tabIndex = 0;
  chart.setAttribute('role', 'slider');
  chart.setAttribute('aria-label', 'Posição no troço comum com a viagem fantasma');
  chart.setAttribute('aria-valuemin', '0');
  chart.setAttribute('aria-valuemax', '100');
  const canvas = el('canvas', 'ghost-chart__canvas');
  const playhead = el('div', 'ghost-chart__line ghost-chart__line--now');
  const crosshair = el('div', 'ghost-chart__line is-hidden');
  const upLabel = el('span', 'ghost-chart__label ghost-chart__label--up');
  const downLabel = el('span', 'ghost-chart__label ghost-chart__label--down');
  chart.append(canvas, playhead, crosshair, upLabel, downLabel);
  const legend = el('div', 'ghost-chart__legend');
  const legendItem = (color: string, text: string): HTMLElement => {
    const item = el('span', 'ghost-chart__key', text);
    item.style.setProperty('--key-color', color);
    return item;
  };
  const pointed = el('span', 'ghost-chart__pointed tabular-nums');
  const allKey = legendItem(GHOST_COLOR, 'com paragens');
  const movingKey = legendItem(MOVING_COLOR, 'sem paragens');
  const note = el('span', 'ghost-chart__note');
  legend.append(
    allKey,
    movingKey,
    note,
    pointed,
  );
  const upName = (): string => (isSimulation() ? 'simulação' : 'fantasma');
  const plot = el('div', 'ghost-row__plot');
  plot.append(chart, legend);
  hudRow.append(readout, plot);

  const indexAt = (event: MouseEvent): number => {
    const box = chart.getBoundingClientRect();
    if (!comparison || box.width <= 0) return -1;
    return profileIndexAt(comparison.profile, (event.clientX - box.left) / box.width);
  };
  chart.addEventListener('click', (event) => {
    const sec = comparison?.profile.mainSec[indexAt(event)];
    if (sec !== undefined) callbacks.onSeek(sec);
  });
  chart.addEventListener('keydown', (event) => {
    const profile = comparison?.profile;
    const i = profile && profileKeyIndex(profile, event.key, shownSec);
    const sec = profile?.mainSec[i ?? -1];
    if (!profile || sec === undefined) return;
    event.preventDefault();
    callbacks.onSeek(sec);
    point(profile, i ?? 0);
  });
  chart.addEventListener('blur', leaveChart);
  chart.addEventListener('pointermove', (event) => {
    const i = indexAt(event);
    if (comparison && i >= 0) point(comparison.profile, i);
  });
  chart.addEventListener('pointerleave', leaveChart);

  function point(profile: GhostProfile, i: number): void {
    const distM = profile.distM[i] ?? 0;
    crosshair.style.left = `${(distM / (profile.distM[profile.distM.length - 1] || 1)) * 100}%`;
    crosshair.classList.remove('is-hidden');
    const place = `${(distM / 1000).toFixed(1).replace('.', ',')} km: `;
    pointed.textContent = isSimulation()
      ? place + describeTimeDifference(profile.timeSec[i] ?? 0, 'Simulação')
      : `${place}${describeTimeDifference(profile.timeSec[i] ?? 0)} ` +
        `(sem paragens: ${describeTimeDifference(profile.movingTimeSec[i] ?? 0)})`;
    chart.setAttribute('aria-valuetext', pointed.textContent);
  }

  function leaveChart(): void {
    crosshair.classList.add('is-hidden');
    pointed.textContent = '';
  }

  let drawnWidth = 0;
  function redraw(): void {
    drawnWidth = Math.round(chart.clientWidth);
    if (comparison && drawnWidth > 0) drawChart(canvas, drawnWidth, comparison.profile);
  }
  new ResizeObserver(() => {
    if (Math.round(chart.clientWidth) !== drawnWidth) redraw();
  }).observe(chart);

  function syncState(state: Readonly<AppState>): void {
    shownState = state;
    const { ghostCar, summary, vehicleSpecs, dataQuality } = state;
    const { trip, isLoading } = ghostCar;
    visible = ghostCar.visible;
    const { simulationPlaying } = state;
    hint.textContent = simulationPlaying
      ? 'O carro fantasma é agora a simulação do limite. Uma segunda viagem toma o lugar dela.'
      : 'Compara esta viagem com outra no mesmo percurso.';
    hint.classList.toggle('is-hidden', trip !== null);
    fileName.textContent = trip?.fileName ?? '';
    fileName.classList.toggle('is-hidden', !trip);
    loadBtn.disabled = summary === null;
    loadBtn.title = summary === null ? 'Carregar primeiro a viagem principal' : '';
    loadBtn.textContent = reading
      ? 'A ler o ficheiro...'
      : isLoading
        ? 'A comparar...'
        : trip
          ? 'Trocar'
          : 'Carregar segunda viagem';
    visibleBtn.textContent = visible ? 'Ocultar' : 'Mostrar';
    visibleBtn.classList.toggle('is-hidden', !trip);
    removeBtn.classList.toggle('is-hidden', !trip && !isLoading && !reading);
    removeBtn.textContent = trip && !reading ? 'Remover' : 'Cancelar';
    message.textContent = reading ? '' : (readError ?? ghostCar.message ?? '');
    message.classList.toggle('is-hidden', message.textContent === '');
    hudRow.classList.toggle(
      'is-hidden',
      !comparison || !(simulationPlaying || (trip !== null && visible)),
    );
    hudRow.setAttribute(
      'aria-label',
      simulationPlaying ? 'Comparação com a simulação do limite' : 'Comparação com a viagem fantasma',
    );
    chart.title = simulationPlaying
      ? 'Diferença de tempo para a simulação do limite, desde a última paragem ou troço desconhecido. Clicar salta para esse ponto.'
      : `Diferença de tempo ao longo do troço comum. Clicar salta para esse ponto. ${GPS_ERROR_NOTE}`;
    chart.setAttribute(
      'aria-label',
      simulationPlaying
        ? 'Posição no percurso com a simulação do limite'
        : 'Posição no troço comum com a viagem fantasma',
    );
    allKey.textContent = simulationPlaying ? 'recomeça em cada paragem' : 'com paragens';
    movingKey.classList.toggle('is-hidden', simulationPlaying);
    note.textContent = simulationPlaying
      ? 'margem de segurança, não uma velocidade recomendada'
      : 'erro do GPS: cerca de 1 s';

    // The comparison may have arrived while the row was hidden, and nothing resized it since
    if (drawnWidth === 0) redraw();

    quality.textContent = trip ? `Fantasma. ${describeQuality(trip.dataQuality)}` : '';
    quality.classList.toggle('is-hidden', !trip);
    const texts = trip
      ? describeGhostWarnings(
          comparison?.unverifiedSec ?? null,
          dataQuality?.calibration.method ?? null,
          trip.dataQuality.calibration.method,
        )
      : [];
    warnings.textContent = texts.join(' ');
    warnings.classList.toggle('is-hidden', texts.length === 0);
    gradeList.replaceChildren();
    gradeList.classList.toggle('is-hidden', !trip);
    if (trip && summary && vehicleSpecs) {
      for (const [name, trips, specs] of [
        ['Principal', summary, vehicleSpecs],
        ['Fantasma', trip.summary, trip.vehicleSpecs],
      ] as const) {
        const driver = name === 'Fantasma' ? trip.driverName : null;
        const car = `${specs.name}, carga ${Math.round(specs.payloadKg)} kg`;
        gradeList.append(
          el('dt', undefined, name),
          // Until the ghost is graded with the same limits, its grade cannot be compared
          el('dd', undefined, isLoading ? 'A reavaliar...' : describeGrade(trips)),
          el('dd', 'field-hint', driver ? `${driver} · ${car}` : car),
        );
      }
    }
  }

  function setComparison(next: GhostComparison | null): void {
    comparison = next;
    pointed.textContent = '';
    crosshair.classList.add('is-hidden');
    total.classList.toggle('is-hidden', !next || isSimulation());
    if (!next) return;
    total.textContent =
      `${describeSharedRoad(next.sharedDistM, next.profile.starts.length)}: ` +
      `${describeTotal(next.totalTimeSec)}; sem paragens, ` +
      `${describeTotal(next.totalMovingTimeSec)}. ${GPS_ERROR_NOTE} ` +
      'As notas são das viagens completas.';
    const range = profileRangeSec(next.profile);
    upLabel.textContent = `▲ ${upName()} à frente (${formatSeconds(range.up)})`;
    downLabel.textContent = `▼ ${upName()} atrás (${formatSeconds(range.down)})`;
    redraw();
  }

  function update(mainSec: number, difference: GhostDifference): void {
    shownSec = mainSec;
    const shared = difference.stretch >= 0;
    hudRow.classList.toggle('is-apart', !shared);
    playhead.classList.toggle('is-hidden', !shared);
    if (!shared || !comparison) {
      setText(timeText, isSimulation() ? NO_KNOWN_LIMIT : NO_SHARED_ROAD);
      setText(movingText, '');
      setText(speedText, '');
      return;
    }
    const name = isSimulation() ? 'Simulação' : 'Fantasma';
    setText(timeText, describeTimeDifference(difference.timeSec, name));
    setText(
      movingText,
      isSimulation() ? '' : `Sem paragens: ${describeTimeDifference(difference.movingTimeSec)}`,
    );
    setText(speedText, describeSpeedDifference(difference.speedMs, name));
    const share = profileShareAt(comparison.profile, mainSec);
    playhead.style.left = `${share * 100}%`;
    const percent = String(Math.round(share * 100));
    if (chart.getAttribute('aria-valuenow') !== percent) chart.setAttribute('aria-valuenow', percent);
  }

  return { section, hudRow, syncState, setComparison, update };
}
