/**
 * The interface of the simulated speed limit: a short section of the side panel, and a dialog with
 * the chart along the route, every corner and what the simulation assumes. It is always called a
 * safety margin, never a speed to drive at.
 *
 * Tests:
 *   npx vitest run test/ui/limitSpeed.test.ts
 */
import type {
  LimitCorner,
  LimitEstimate,
  LimitLevel,
  LimitSpeedResult,
} from '../core/limitSpeed.ts';
import type { AppState } from '../state/appStore.ts';
import { formatShare } from './dataQualityPanel.ts';
import { formatSeconds } from './ghostLabels.ts';
import { slopeTag } from './slopeLabel.ts';

/** Checked against the surface of the dialog with a validator for colour blindness. */
const COLORS = { recorded: '#0284c7', mode: '#d97706', physical: '#e11d48' } as const;
const GRID_COLOR = 'rgba(148, 163, 184, 0.18)';
const TEXT_COLOR = '#94a3b8';
const CHART_HEIGHT = 230;
const PAD = { left: 34, right: 8, top: 10, bottom: 20 };

export const SAFETY_NOTE =
  'É uma margem de segurança, nunca uma velocidade recomendada. Não considera trânsito, limites ' +
  'legais, visibilidade nem largura da estrada.';

/** The asterisk of a corner in the table. */
export const CORNER_NOTE =
  '* Há uma paragem ou um troço desconhecido na curva ou perto dela, onde a simulação passa à ' +
  'velocidade gravada, no máximo. Pode ser isso, e não a curva, a decidir a velocidade mínima. ' +
  'Os tempos são sem paragens.';

const LEVELS: ReadonlyArray<{ value: LimitLevel; label: string; title: string }> = [
  { value: 'mode', label: 'Limite do modo', title: 'Os limites mais baixos do modo escolhido, os mesmos da nota.' },
  { value: 'physical', label: 'Limite físico', title: 'Toda a aderência do piso: acima disto o carro não segue a estrada.' },
];

const ESTIMATE_LABELS: Record<LimitEstimate['value'], string> = {
  dragCoefficient: 'Coeficiente de arrasto',
  frontalArea: 'Área frontal (m²)',
  drivelineEfficiency: 'Rendimento da transmissão',
  rollingResistance: 'Resistência ao rolamento',
  drivetrain: 'Tração',
  geometry: 'Centro de gravidade, distância entre eixos e peso por eixo',
};

const kmh = (ms: number): string => String(Math.round(ms * 3.6));
const decimal = (value: number): string => String(value).replace('.', ',');

export function describeEstimate({ value, amount, source }: LimitEstimate): string {
  const shown = amount === null ? '' : `: ${decimal(amount)}`;
  return `${ESTIMATE_LABELS[value]}${shown} (estimado, ${source})`;
}

/** The result in one or two sentences. */
export function describeLimit(result: LimitSpeedResult, level: LimitLevel): string {
  const { road, levels, recordedKnownSec } = result;
  const { knownSec, exceededM, impassableM } = levels[level];
  if (road.knownM <= 0) return 'Não há nenhum troço com dados suficientes para simular.';
  const parts = [`Limite conhecido em ${formatShare(road.knownM / Math.max(road.totalM, road.knownM))} do percurso.`];
  const share = exceededM / road.knownM;
  parts.push(
    exceededM > 0
      ? `Passaste o limite em ${share < 0.001 ? 'menos de 0,1%' : formatShare(share)} dele.`
      : 'Ficaste sempre abaixo dele.',
  );
  if (impassableM > 0) {
    parts.push(
      level === 'physical'
        ? `Em ${Math.ceil(impassableM)} m o carro não conseguiria subir ou travar, por isso não há tempo total.`
        : `Em ${Math.ceil(impassableM)} m a inclinação pede mais do que os limites do modo permitem, por isso não há tempo total.`,
    );
  } else {
    parts.push(
      `Em movimento: ${formatSeconds(recordedKnownSec)} gravados, ${formatSeconds(knownSec)} no limite.`,
    );
  }
  return parts.join(' ');
}

/** The cells of a corner in the table. */
export function describeCorner(corner: LimitCorner, level: LimitLevel): string[] {
  const { kind, number, recorded, simulated, isPartial, isHeldBack } = corner;
  const pass = simulated[level];
  return [
    `${number} ${kind === 'left' ? '↰ esquerda' : '↱ direita'}${isPartial || isHeldBack[level] ? ' *' : ''}`,
    `${kmh(recorded.lowestMs)} km/h`,
    `${kmh(pass.lowestMs)} km/h`,
    formatSeconds(recorded.sec),
    formatSeconds(pass.sec),
  ];
}

/** Trip time when the car passed a point of the road, for a jump. */
export function rowAtDistance(rowDistM: Float64Array, distM: number): number {
  let lo = 0;
  let hi = rowDistM.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((rowDistM[mid] ?? 0) >= distM) hi = mid;
    else lo = mid + 1;
  }
  return lo;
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

function button(className: string, text: string, onClick: () => void): HTMLButtonElement {
  const node = el('button', className, text);
  node.type = 'button';
  node.addEventListener('click', onClick);
  return node;
}

function drawChart(canvas: HTMLCanvasElement, width: number, { road, levels }: LimitSpeedResult): void {
  const ratio = Math.min(2.5, Math.max(1, window.devicePixelRatio || 1));
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(CHART_HEIGHT * ratio);
  const ctx = canvas.getContext('2d');
  if (!ctx || road.totalM <= 0) return;
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.font = '10px Inter, "Segoe UI", sans-serif';
  ctx.fillStyle = TEXT_COLOR;

  const top = levels.physical.speedMs.reduce((max, v) => Math.max(max, v), 10) * 3.6;
  const stepKmh = top > 120 ? 40 : 20;
  const maxKmh = Math.ceil(top / stepKmh) * stepKmh;
  const plotW = width - PAD.left - PAD.right;
  const plotH = CHART_HEIGHT - PAD.top - PAD.bottom;
  const xOf = (m: number): number => PAD.left + (m / road.totalM) * plotW;
  const yOf = (ms: number): number => PAD.top + plotH * (1 - (ms * 3.6) / maxKmh);

  ctx.strokeStyle = GRID_COLOR;
  ctx.lineWidth = 1;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (let v = 0; v <= maxKmh; v += stepKmh) {
    const y = yOf(v / 3.6);
    ctx.beginPath();
    ctx.moveTo(PAD.left, y);
    ctx.lineTo(width - PAD.right, y);
    ctx.stroke();
    ctx.fillText(String(v), PAD.left - 5, y);
  }
  const stepKm = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100].find((s) => (road.totalM / 1000 / s) <= 8) ?? 200;
  ctx.textBaseline = 'top';
  ctx.textAlign = 'center';
  for (let km = stepKm; km * 1000 < road.totalM * 0.97; km += stepKm) {
    ctx.fillText(`${decimal(Number(km.toFixed(1)))} km`, xOf(km * 1000), CHART_HEIGHT - PAD.bottom + 6);
  }

  const line = (speeds: Float64Array, color: string, dash: number[]): void => {
    ctx.beginPath();
    let start = 0;
    speeds.forEach((v, i) => {
      // An unknown part leaves a hole
      if (i === road.starts[start]) {
        ctx.moveTo(xOf(road.distM[i] ?? 0), yOf(v));
        start++;
      } else ctx.lineTo(xOf(road.distM[i] ?? 0), yOf(v));
    });
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';
    ctx.setLineDash(dash);
    ctx.stroke();
    ctx.setLineDash([]);
  };
  line(levels.physical.speedMs, COLORS.physical, [5, 3]);
  line(levels.mode.speedMs, COLORS.mode, []);
  line(road.recordedMs, COLORS.recorded, []);
}

export interface LimitSpeedPanelCallbacks {
  onLevelChange(level: LimitLevel): void;
  onPlayingChange(playing: boolean): void;
  onSeek(sec: number): void;
  /** Colours the route on the map by the margin. */
  onShowOnMap(): void;
}

export interface LimitSpeedPanel {
  readonly section: HTMLElement;
  syncState(state: Readonly<AppState>, previous?: Readonly<AppState>): void;
  /** Times of the rows of the trip, for a jump. */
  setTimes(sec: Float64Array): void;
}

export function createLimitSpeedPanel(
  container: HTMLElement,
  callbacks: LimitSpeedPanelCallbacks,
): LimitSpeedPanel {
  let shown: Readonly<AppState> | null = null;
  let times: Float64Array = new Float64Array(0);

  const levelButtons = (): { group: HTMLElement; sync(level: LimitLevel): void } => {
    const group = el('div', 'segmented-group limit-levels');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', 'Limite usado');
    const buttons = LEVELS.map(({ value, label, title }) => {
      const node = button('seg-btn', label, () => callbacks.onLevelChange(value));
      node.title = title;
      group.append(node);
      return { value, node };
    });
    return {
      group,
      sync(level) {
        for (const { value, node } of buttons) {
          node.classList.toggle('is-active', value === level);
          node.setAttribute('aria-pressed', String(value === level));
        }
      },
    };
  };

  // Section of the side panel
  const section = el('section', 'panel-section limit-section is-hidden');
  const panelLevels = levelButtons();
  const text = el('div', 'field-hint limit-section__text');
  text.setAttribute('aria-live', 'polite');
  const playBtn = button('preset-btn', '', () => callbacks.onPlayingChange(!shown?.simulationPlaying));
  const detailsBtn = button('preset-btn', 'Ver detalhes…', open);
  const row = el('div', 'preset-row');
  row.append(playBtn, detailsBtn);
  const message = el('div', 'alert-banner alert-banner--error');
  message.setAttribute('role', 'alert');
  section.append(
    el('h2', 'panel-heading', 'MARGEM ATÉ AO LIMITE'),
    panelLevels.group,
    text,
    row,
    message,
    el('div', 'field-hint', SAFETY_NOTE),
  );

  // Dialog
  const dialog = el('dialog', 'limit-dialog');
  dialog.setAttribute('aria-label', 'Margem até ao limite');
  const head = el('div', 'limit-dialog__head');
  const dialogLevels = levelButtons();
  head.append(
    el('h2', 'panel-heading', 'MARGEM ATÉ AO LIMITE'),
    dialogLevels.group,
    button('preset-btn', 'Ver no mapa', () => {
      dialog.close();
      callbacks.onShowOnMap();
    }),
    button('preset-btn', 'Fechar', () => dialog.close()),
  );
  const summary = el('p', 'limit-dialog__text');
  const chart = el('div', 'limit-chart');
  const canvas = el('canvas', 'limit-chart__canvas');
  canvas.setAttribute('role', 'img');
  const crosshair = el('div', 'limit-chart__line is-hidden');
  const legend = el('div', 'ghost-chart__legend limit-chart__legend');
  const legendItem = (color: string, label: string): HTMLElement => {
    const item = el('span', 'ghost-chart__key', label);
    item.style.setProperty('--key-color', color);
    return item;
  };
  const pointed = el('span', 'ghost-chart__pointed tabular-nums');
  legend.append(
    legendItem(COLORS.recorded, 'gravada'),
    legendItem(COLORS.mode, 'limite do modo'),
    legendItem(COLORS.physical, 'limite físico (tracejado)'),
    pointed,
  );
  chart.append(canvas, crosshair);
  const cornerHead = el('tr');
  for (const label of ['Curva', 'Mínima gravada', 'Mínima no limite', 'Tempo gravado', 'Tempo no limite']) {
    const cell = el('th', undefined, label);
    cell.scope = 'col';
    cornerHead.append(cell);
  }
  const thead = el('thead');
  thead.append(cornerHead);
  const tbody = el('tbody');
  const table = el('table', 'limit-corners tabular-nums');
  table.append(thead, tbody);
  const cornerNote = el(
    'p',
    'field-hint',
    CORNER_NOTE,
  );
  const assumptions = el('ul', 'quality-reasons');
  const body = el('div', 'limit-dialog__body');
  body.append(
    summary,
    chart,
    legend,
    el('h3', 'panel-heading', 'CURVAS'),
    table,
    cornerNote,
    el('h3', 'panel-heading', 'O QUE A SIMULAÇÃO ASSUME'),
    assumptions,
  );
  dialog.append(head, body);
  // The shortcuts of the app belong to what is behind the dialog
  dialog.addEventListener('keydown', (event) => event.stopPropagation());
  container.append(dialog);

  function seek(sec: number): void {
    dialog.close();
    callbacks.onSeek(sec);
  }

  const distanceAt = (event: MouseEvent): number | null => {
    const road = shown?.limitSpeed.result?.road;
    const box = chart.getBoundingClientRect();
    const share = (event.clientX - box.left - PAD.left) / (box.width - PAD.left - PAD.right);
    return road && share >= 0 && share <= 1 ? share * road.totalM : null;
  };
  chart.addEventListener('click', (event) => {
    const road = shown?.limitSpeed.result?.road;
    const at = distanceAt(event);
    const sec = road && at !== null ? times[rowAtDistance(road.rowDistM, at)] : undefined;
    if (sec !== undefined) seek(sec);
  });
  chart.addEventListener('pointermove', (event) => {
    const result = shown?.limitSpeed.result;
    const at = distanceAt(event);
    if (!result || at === null) {
      leaveChart();
      return;
    }
    crosshair.classList.remove('is-hidden');
    crosshair.style.left = `${event.clientX - chart.getBoundingClientRect().left}px`;
    const { road, levels } = result;
    const row = rowAtDistance(road.rowDistM, at);
    const limit = (level: LimitLevel): number => levels[level].rowLimitMs[row] ?? Number.NaN;
    const point = rowAtDistance(road.distM, at);
    const place = `${decimal(Number((at / 1000).toFixed(2)))} km: `;
    pointed.textContent = Number.isFinite(limit('mode'))
      ? `${place}gravada ${kmh(road.recordedMs[point] ?? 0)}, modo ${kmh(limit('mode'))}, físico ${kmh(limit('physical'))} km/h`
      : `${place}limite desconhecido`;
  });
  chart.addEventListener('pointerleave', leaveChart);
  function leaveChart(): void {
    crosshair.classList.add('is-hidden');
    pointed.textContent = '';
  }

  let drawnWidth = 0;
  function redraw(): void {
    const result = shown?.limitSpeed.result;
    drawnWidth = Math.round(chart.clientWidth);
    if (result && drawnWidth > 0) drawChart(canvas, drawnWidth, result);
  }
  new ResizeObserver(() => {
    if (Math.round(chart.clientWidth) !== drawnWidth) redraw();
  }).observe(chart);

  function renderDialog(): void {
    const { limitSpeed, slope } = shown ?? {};
    const result = limitSpeed?.result;
    if (!limitSpeed || !result) return;
    const { level } = limitSpeed;
    leaveChart();
    dialogLevels.sync(level);
    summary.textContent = describeLimit(result, level);
    canvas.setAttribute(
      'aria-label',
      `Velocidade gravada e limites ao longo do percurso. ${summary.textContent}`,
    );
    const { corners, road, estimates } = result;
    tbody.replaceChildren(
      ...corners.map((corner) => {
        const row = el('tr');
        describeCorner(corner, level).forEach((cell, i) => {
          const node = el('td', undefined, i === 0 ? undefined : cell);
          if (i === 0) {
            const jump = button('limit-corners__jump', cell, () => seek(corner.startSec));
            jump.title = 'Saltar para esta curva';
            node.append(jump);
          }
          row.append(node);
        });
        return row;
      }),
    );
    if (corners.length === 0) {
      const cell = el('td', undefined, 'Nenhuma curva encontrada nos troços conhecidos.');
      cell.colSpan = 5;
      const row = el('tr');
      row.append(cell);
      tbody.append(row);
    }
    cornerNote.classList.toggle(
      'is-hidden',
      !corners.some(({ isPartial, isHeldBack }) => isPartial || isHeldBack[level]),
    );
    assumptions.replaceChildren(
      ...[
        SAFETY_NOTE,
        'O carro segue a linha gravada, não a melhor linha, com pneus e travões ideais e sem tempo para mudar de velocidade.',
        'Lacunas, túneis e paragens não têm limite. A simulação entra e sai deles à velocidade gravada, ou mais devagar se for preciso, e para onde paraste.',
        road.usesSlope
          ? `Declive incluído (${slopeTag(slope ?? null).toLowerCase()}).`
          : 'Declive não incluído: ainda não foi verificado, não é fiável ou não existe.',
        ...estimates.map(describeEstimate),
        'A nota, os pilares e os incidentes não mudam.',
      ].map((item) => el('li', undefined, item)),
    );
    redraw();
  }

  function open(): void {
    if (!shown?.limitSpeed.result) return;
    dialog.showModal();
    renderDialog();
  }

  function syncState(state: Readonly<AppState>, previous?: Readonly<AppState>): void {
    shown = state;
    if (
      previous &&
      state.limitSpeed === previous.limitSpeed &&
      state.simulationPlaying === previous.simulationPlaying &&
      state.ghostCar === previous.ghostCar &&
      state.summary === previous.summary
    ) {
      return;
    }
    const { limitSpeed, simulationPlaying, ghostCar, summary: trip } = state;
    const { result, isLoading, level } = limitSpeed;
    section.classList.toggle('is-hidden', trip === null);
    panelLevels.sync(level);
    text.textContent = isLoading ? 'A calcular…' : result ? describeLimit(result, level) : '';
    const hasTrip = ghostCar.trip !== null || (ghostCar.isLoading && !simulationPlaying);
    playBtn.textContent = simulationPlaying ? 'Parar simulação' : 'Ver como fantasma';
    playBtn.disabled = !simulationPlaying && (hasTrip || !result || result.road.knownM <= 0);
    playBtn.title = hasTrip
      ? 'Há uma segunda viagem como fantasma. Remove-a primeiro.'
      : 'O carro simulado parte a teu lado em cada paragem ou troço desconhecido.';
    detailsBtn.disabled = !result;
    message.textContent = limitSpeed.message ?? '';
    message.classList.toggle('is-hidden', !limitSpeed.message);
    if (dialog.open) {
      if (result) renderDialog();
      else dialog.close();
    }
  }

  return {
    section,
    syncState,
    setTimes(sec) {
      times = sec;
    },
  };
}
