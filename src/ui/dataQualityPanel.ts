/**
 * The section of the side panel that says how far the trip on screen can be trusted: a conclusion
 * with its reasons, and every number behind it on demand. It also marks the stretches with
 * estimated or missing data on the map. Strings from the CSV are only assigned as `textContent`.
 *
 * Tests:
 *   npx vitest run test/ui/dataQualityPanel.test.ts
 */
import {
  longestStretch,
  MAX_DOUBTFUL_STRETCH_SEC,
  stretchSec,
  type DataQualityReport,
  type QualityLevel,
  type QualityReason,
  type StretchTotal,
  type VehicleValue,
} from '../core/dataQuality.ts';
import { DEFAULT_DT_SEC } from '../core/timestamps.ts';
import type { AppState } from '../state/appStore.ts';
import { describeCalibration } from './calibrationLabel.ts';
import { formatSeconds } from './ghostLabels.ts';
import { describeBlocker } from './gradeLabel.ts';
import { DOUBTFUL_COLOR } from './qualityHighlight.ts';
import { describeSlope, slopeTag } from './slopeLabel.ts';
import { describeVehicleSources } from './vehicleSources.ts';

/** More reasons than this are only in the details. */
const MAX_VISIBLE_REASONS = 3;

export const LEVEL_LABELS: Record<QualityLevel, string> = {
  good: 'Boa',
  reservations: 'Utilizável com reservas',
  insufficient: 'Insuficiente para comparar',
};

const VALUE_LABELS: Record<VehicleValue, string> = {
  curbMass: 'massa em vazio',
  power: 'potência',
  payload: 'carga',
  tireSize: 'pneus',
};

function count(n: number, singular: string, plural: string): string {
  return `${n} ${n === 1 ? singular : plural}`;
}

const rowCount = (n: number): string => count(n, 'linha', 'linhas');

/** Rounded down, so that only a complete trip reads 100%. */
export function formatShare(share: number): string {
  return `${String(Math.floor(share * 1000 + 1e-9) / 10).replace('.', ',')}%`;
}

function rowsWithTime(rows: number): string {
  return `${rowCount(rows)} (${formatSeconds(rows * DEFAULT_DT_SEC)})`;
}

function describeStretches(total: StretchTotal, singular: string, plural: string): string {
  const { longest } = total;
  if (!longest) return '';
  const start = longest.startSec < 0.05 ? 'no início' : `aos ${formatSeconds(longest.startSec)}`;
  if (total.count === 1) return `1 ${singular}, de ${formatSeconds(total.totalSec)}, ${start}`;
  return (
    `${total.count} ${plural}, ${formatSeconds(total.totalSec)} no total; ` +
    `a maior de ${formatSeconds(stretchSec(longest))}, ${start}`
  );
}

export function describeReason(reason: QualityReason, report: DataQualityReport): string {
  const { rows, gps, speed, gaps, unmeasured, imu, needs, vehicle } = report;
  switch (reason) {
    case 'some_imu_faults': {
      const { missing, dead, frozen, invalid } = imu.rows;
      return `Sensor de movimento (IMU) sem leituras fiáveis em ${rowsWithTime(missing + dead + frozen + invalid)}.`;
    }
    case 'calibration_warning':
      return 'A calibração tem um aviso: as acelerações podem estar desviadas.';
    case 'default_vehicle_values':
      return `Limites calculados com valores por defeito: ${vehicle.defaults.map((value) => VALUE_LABELS[value]).join(', ')}.`;
    case 'no_gps':
      return 'Nenhuma posição de GPS medida.';
    case 'low_gps_coverage':
      return `Só ${formatShare(gps.coverage)} das linhas têm posição de GPS medida.`;
    case 'long_gps_outage': {
      const outageSec = gps.outages.longest ? stretchSec(gps.outages.longest) : 0;
      const unmeasuredSec = unmeasured.longest ? stretchSec(unmeasured.longest) : 0;
      return outageSec > MAX_DOUBTFUL_STRETCH_SEC
        ? `Falha de GPS de ${formatSeconds(outageSec)} seguidos.`
        : `Sem GPS ou sem gravação durante ${formatSeconds(unmeasuredSec)} seguidos.`;
    }
    case 'recording_gaps':
      return `Faltam ${formatSeconds(gaps.totalSec)} de gravação.`;
    case 'estimated_speed':
      return `Velocidade estimada em ${rowsWithTime(speed.estimatedRows)}.`;
    case 'rejected_rows':
      return `${count(rows.rejectedTotal, 'linha rejeitada', 'linhas rejeitadas')} em ${rows.read}.`;
    case 'repaired_times':
      return `Hora reparada em ${rowCount(rows.repairedTimes)}.`;
    default:
      return `Sem nota: ${describeBlocker(reason, needs.movingSec)}.`;
  }
}

function joinParts(parts: ReadonlyArray<string | false>): string {
  return parts.filter((part) => part !== false && part !== '').join(', ');
}

/** The numbers of the report. What is about the car, calibration and slope comes from the state. */
export function describeMeasurements(report: DataQualityReport): Array<[label: string, text: string]> {
  const { rows, gps, speed, gaps, imu, needs } = report;
  const { incompleteRow, invalidValue, spike } = rows.rejected;
  const { missing, dead, frozen, invalid } = imu.rows;

  const rejected = joinParts([
    incompleteRow > 0 && count(incompleteRow, 'incompleta', 'incompletas'),
    invalidValue > 0 && `${invalidValue} com valores inválidos`,
    spike > 0 && `${spike} com picos`,
  ]);
  const imuFaults = joinParts([
    missing > 0 && `sem leituras em ${rowsWithTime(missing)}`,
    dead > 0 && `a 0 g em ${rowsWithTime(dead)}`,
    frozen > 0 && `bloqueado em ${rowsWithTime(frozen)}`,
    invalid > 0 && `leituras inválidas em ${rowCount(invalid)} (rejeitadas)`,
  ]);
  const longestImu = imu.faults.count > 1 && imu.faults.longest;

  const details: Array<[string, string]> = [
    ['Linhas', `${rows.read} lidas, ${rows.used} usadas`],
    ['Rejeitadas', rejected === '' ? 'nenhuma' : rejected],
    ['Horas reparadas', rows.repairedTimes === 0 ? 'nenhuma' : rowCount(rows.repairedTimes)],
    ['Posição GPS', `medida em ${formatShare(gps.coverage)} das linhas`],
    [
      'Falhas de GPS',
      gps.outages.count === 0 ? 'nenhuma' : describeStretches(gps.outages, 'falha', 'falhas'),
    ],
  ];
  if (gps.firstFixSec === null) details.push(['Primeira posição', 'nunca']);
  else if (gps.firstFixSec > 0) {
    details.push(['Primeira posição', `aos ${formatSeconds(gps.firstFixSec)}`]);
  }
  details.push(
    [
      'Posições descartadas',
      gps.droppedRows === 0 ? 'nenhuma' : `${rowCount(gps.droppedRows)} com saltos impossíveis`,
    ],
    [
      'Velocidade',
      speed.estimatedRows === 0
        ? 'medida em todas as linhas'
        : `estimada em ${rowCount(speed.estimatedRows)}: ` +
          describeStretches(speed.estimated, 'troço', 'troços').replace('a maior', 'o maior'),
    ],
    [
      'Lacunas de gravação',
      gaps.count === 0 ? 'nenhuma' : describeStretches(gaps, 'lacuna', 'lacunas'),
    ],
    [
      'IMU',
      (imuFaults === '' ? 'sem falhas' : imuFaults) +
        (longestImu ? `; a falha maior de ${formatSeconds(stretchSec(longestImu))}` : ''),
    ],
    [
      'Em movimento',
      `${Math.floor(needs.measuredMovingSec + 1e-6)} s com velocidade medida ` +
        `(mínimo ${needs.minMovingSec} s)`,
    ],
    ['Amostras', `${needs.samples} (mínimo ${needs.minSamples})`],
  );
  return details;
}

/** The conclusion in one line, for the ghost. */
export function describeQuality(report: DataQualityReport): string {
  const [first] = report.reasons;
  const more = report.reasons.length - 1;
  return (
    `Dados: ${LEVEL_LABELS[report.level]}.` +
    (first ? ` ${describeReason(first, report)}` : '') +
    (more > 0 ? ` E mais ${count(more, 'motivo', 'motivos')}.` : '')
  );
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

export interface DataQualityPanelCallbacks {
  onHighlightChange(enabled: boolean): void;
  onJumpToLongest(): void;
}

export interface DataQualityPanel {
  readonly section: HTMLElement;
  syncState(state: Readonly<AppState>): void;
}

export function createDataQualityPanel(callbacks: DataQualityPanelCallbacks): DataQualityPanel {
  let highlighted = false;
  let shown: Partial<AppState> = {};

  const section = el('section', 'panel-section quality-section is-hidden');
  const badge = el('span', 'quality-badge');
  badge.setAttribute('role', 'status');
  const header = el('div', 'section-row');
  header.append(el('h2', 'panel-heading', 'QUALIDADE DOS DADOS'), badge);
  const reasonList = el('ul', 'quality-reasons');

  const highlightBtn = el('button', 'preset-btn', 'Destacar no mapa');
  highlightBtn.type = 'button';
  highlightBtn.style.setProperty('--highlight-color', DOUBTFUL_COLOR);
  highlightBtn.addEventListener('click', () => callbacks.onHighlightChange(!highlighted));
  const jumpBtn = el('button', 'preset-btn');
  jumpBtn.type = 'button';
  jumpBtn.addEventListener('click', () => callbacks.onJumpToLongest());
  const buttons = el('div', 'preset-row');
  buttons.append(highlightBtn, jumpBtn);
  const legend = el(
    'div',
    'field-hint',
    'Faixa rosa: dados estimados. Tracejado: sem gravação. O ponto marca o início.',
  );

  const details = el('details', 'quality-details');
  const facts = el('dl', 'quality-facts');
  details.append(el('summary', undefined, 'Detalhes'), facts);
  section.append(header, reasonList, buttons, legend, details);

  function addFact(label: string, lines: readonly string[]): void {
    facts.append(el('dt', undefined, label), ...lines.map((line) => el('dd', undefined, line)));
  }

  function syncState(state: Readonly<AppState>): void {
    const { dataQuality: report, showDoubtful, slope, vehicleSpecs } = state;
    section.classList.toggle('is-hidden', report === null);
    if (!report) return;

    highlighted = showDoubtful;
    highlightBtn.classList.toggle('is-active', highlighted);
    highlightBtn.setAttribute('aria-pressed', String(highlighted));
    legend.classList.toggle('is-hidden', !highlighted);

    if (report === shown.dataQuality && slope === shown.slope && vehicleSpecs === shown.vehicleSpecs) {
      return;
    }
    shown = { dataQuality: report, slope, vehicleSpecs };

    badge.textContent = LEVEL_LABELS[report.level];
    badge.className = `quality-badge quality-badge--${report.level}`;
    const reasons = report.reasons.map((reason) => describeReason(reason, report));
    reasonList.replaceChildren(
      ...reasons.slice(0, MAX_VISIBLE_REASONS).map((text) => el('li', undefined, text)),
    );
    reasonList.classList.toggle('is-hidden', reasons.length === 0);

    const longest = longestStretch(report.stretches);
    const onMap = report.gps.firstFixSec !== null;
    buttons.classList.toggle('is-hidden', !longest);
    highlightBtn.disabled = !onMap;
    highlightBtn.title = onMap
      ? 'Marca os troços com dados estimados ou em falta'
      : 'A viagem não tem posições para mostrar no mapa';
    jumpBtn.textContent = longest ? `Ir para o maior (${formatSeconds(stretchSec(longest))})` : '';

    facts.replaceChildren();
    if (reasons.length > MAX_VISIBLE_REASONS) {
      addFact('Outros motivos', reasons.slice(MAX_VISIBLE_REASONS));
    }
    for (const [label, text] of describeMeasurements(report)) addFact(label, [text]);
    addFact('Calibração', [describeCalibration(state.shownCalibrationMode, report.calibration.method)]);
    // A slope that is no fact has its own warning, with the whole explanation
    addFact('Declive', [slope?.trusted ? describeSlope(slope) : slopeTag(slope).toLowerCase()]);
    // The warnings about the car stay next to its search
    if (vehicleSpecs) addFact('Carro', describeVehicleSources(vehicleSpecs, true).info);
  }

  return { section, syncState };
}
