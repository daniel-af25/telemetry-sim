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
  good: 'Good',
  reservations: 'Usable with reservations',
  insufficient: 'Not enough to compare',
};

const VALUE_LABELS: Record<VehicleValue, string> = {
  curbMass: 'curb mass',
  power: 'power',
  payload: 'payload',
  tireSize: 'tyres',
};

function count(n: number, singular: string, plural: string): string {
  return `${n} ${n === 1 ? singular : plural}`;
}

const rowCount = (n: number): string => count(n, 'row', 'rows');

/** Rounded down, so that only a complete trip reads 100%. */
export function formatShare(share: number): string {
  return `${String(Math.floor(share * 1000 + 1e-9) / 10)}%`;
}

function rowsWithTime(rows: number): string {
  return `${rowCount(rows)} (${formatSeconds(rows * DEFAULT_DT_SEC)})`;
}

function describeStretches(total: StretchTotal, singular: string, plural: string): string {
  const { longest } = total;
  if (!longest) return '';
  const start = longest.startSec < 0.05 ? 'at the start' : `at ${formatSeconds(longest.startSec)}`;
  if (total.count === 1) return `1 ${singular}, of ${formatSeconds(total.totalSec)}, ${start}`;
  return (
    `${total.count} ${plural}, ${formatSeconds(total.totalSec)} in total; ` +
    `the longest ${formatSeconds(stretchSec(longest))}, ${start}`
  );
}

export function describeReason(reason: QualityReason, report: DataQualityReport): string {
  const { rows, gps, speed, gaps, unmeasured, imu, needs, vehicle } = report;
  switch (reason) {
    case 'some_imu_faults': {
      const { missing, dead, frozen, invalid } = imu.rows;
      return `Motion sensor (IMU) without reliable readings in ${rowsWithTime(missing + dead + frozen + invalid)}.`;
    }
    case 'calibration_warning':
      return 'The calibration has a warning: the accelerations may be offset.';
    case 'default_vehicle_values':
      return `Limits calculated with default values: ${vehicle.defaults.map((value) => VALUE_LABELS[value]).join(', ')}.`;
    case 'no_gps':
      return 'No measured GPS position.';
    case 'low_gps_coverage':
      return `Only ${formatShare(gps.coverage)} of the rows have a measured GPS position.`;
    case 'long_gps_outage': {
      const outageSec = gps.outages.longest ? stretchSec(gps.outages.longest) : 0;
      const unmeasuredSec = unmeasured.longest ? stretchSec(unmeasured.longest) : 0;
      return outageSec > MAX_DOUBTFUL_STRETCH_SEC
        ? `GPS outage of ${formatSeconds(outageSec)} in a row.`
        : `No GPS or no recording for ${formatSeconds(unmeasuredSec)} in a row.`;
    }
    case 'recording_gaps':
      return `${formatSeconds(gaps.totalSec)} of recording are missing.`;
    case 'estimated_speed':
      return `Speed estimated in ${rowsWithTime(speed.estimatedRows)}.`;
    case 'rejected_rows':
      return `${count(rows.rejectedTotal, 'rejected row', 'rejected rows')} of ${rows.read}.`;
    case 'repaired_times':
      return `Time repaired in ${rowCount(rows.repairedTimes)}.`;
    default:
      return `No score: ${describeBlocker(reason, needs.movingSec)}.`;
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
    incompleteRow > 0 && count(incompleteRow, 'incomplete', 'incomplete'),
    invalidValue > 0 && `${invalidValue} with invalid values`,
    spike > 0 && `${spike} with spikes`,
  ]);
  const imuFaults = joinParts([
    missing > 0 && `no readings in ${rowsWithTime(missing)}`,
    dead > 0 && `at 0 g in ${rowsWithTime(dead)}`,
    frozen > 0 && `stuck in ${rowsWithTime(frozen)}`,
    invalid > 0 && `invalid readings in ${rowCount(invalid)} (rejected)`,
  ]);
  const longestImu = imu.faults.count > 1 && imu.faults.longest;

  const details: Array<[string, string]> = [
    ['Rows', `${rows.read} read, ${rows.used} used`],
    ['Rejected', rejected === '' ? 'none' : rejected],
    ['Repaired times', rows.repairedTimes === 0 ? 'none' : rowCount(rows.repairedTimes)],
    ['GPS position', `measured in ${formatShare(gps.coverage)} of the rows`],
    [
      'GPS outages',
      gps.outages.count === 0 ? 'none' : describeStretches(gps.outages, 'outage', 'outages'),
    ],
  ];
  if (gps.firstFixSec === null) details.push(['First position', 'never']);
  else if (gps.firstFixSec > 0) {
    details.push(['First position', `at ${formatSeconds(gps.firstFixSec)}`]);
  }
  details.push(
    [
      'Dropped positions',
      gps.droppedRows === 0 ? 'none' : `${rowCount(gps.droppedRows)} with impossible jumps`,
    ],
    [
      'Speed',
      speed.estimatedRows === 0
        ? 'measured in all rows'
        : `estimated in ${rowCount(speed.estimatedRows)}: ` +
          describeStretches(speed.estimated, 'section', 'sections'),
    ],
    [
      'Recording gaps',
      gaps.count === 0 ? 'none' : describeStretches(gaps, 'gap', 'gaps'),
    ],
    [
      'IMU',
      (imuFaults === '' ? 'no faults' : imuFaults) +
        (longestImu ? `; the longest fault ${formatSeconds(stretchSec(longestImu))}` : ''),
    ],
    [
      'Moving',
      `${Math.floor(needs.measuredMovingSec + 1e-6)} s with measured speed ` +
        `(minimum ${needs.minMovingSec} s)`,
    ],
    ['Samples', `${needs.samples} (minimum ${needs.minSamples})`],
  );
  return details;
}

/** The conclusion in one line, for the ghost. */
export function describeQuality(report: DataQualityReport): string {
  const [first] = report.reasons;
  const more = report.reasons.length - 1;
  return (
    `Data: ${LEVEL_LABELS[report.level]}.` +
    (first ? ` ${describeReason(first, report)}` : '') +
    (more > 0 ? ` And ${count(more, 'more reason', 'more reasons')}.` : '')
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
  header.append(el('h2', 'panel-heading', 'DATA QUALITY'), badge);
  const reasonList = el('ul', 'quality-reasons');

  const highlightBtn = el('button', 'preset-btn', 'Highlight on map');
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
    'Pink band: estimated data. Dashed: no recording. The dot marks the start.',
  );

  const details = el('details', 'quality-details');
  const facts = el('dl', 'quality-facts');
  details.append(el('summary', undefined, 'Details'), facts);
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
      ? 'Marks the sections with estimated or missing data'
      : 'The trip has no positions to show on the map';
    jumpBtn.textContent = longest ? `Go to longest (${formatSeconds(stretchSec(longest))})` : '';

    facts.replaceChildren();
    if (reasons.length > MAX_VISIBLE_REASONS) {
      addFact('Other reasons', reasons.slice(MAX_VISIBLE_REASONS));
    }
    for (const [label, text] of describeMeasurements(report)) addFact(label, [text]);
    addFact('Calibration', [describeCalibration(state.shownCalibrationMode, report.calibration.method)]);
    // A slope that is no fact has its own warning, with the whole explanation
    addFact('Slope', [slope?.trusted ? describeSlope(slope) : slopeTag(slope).toLowerCase()]);
    // The warnings about the car stay next to its search
    if (vehicleSpecs) addFact('Car', describeVehicleSources(vehicleSpecs, true).info);
  }

  return { section, syncState };
}
