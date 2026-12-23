/**
 * The report of the trip on screen: a section of the side panel that opens a preview with the
 * privacy options, to print it (also to PDF) or to save it as one HTML file. The preview is that
 * same file in a frame without scripts, so nothing is exported that was not shown before.
 *
 * Protection is on again for every new trip and every time the preview opens.
 *
 * Tests of the report itself:
 *   npx vitest run test/reportData.test.ts test/ui/reportHtml.test.ts
 */
import {
  buildReportData,
  DEFAULT_REPORT_OPTIONS,
  HIDDEN_RANGES,
  type HiddenRange,
  type ReportOptions,
  type ReportSource,
} from '../core/reportData.ts';
import type { ScoreUncertaintyState } from '../state/appStore.ts';
import { describeRange, renderReportHtml, REPORT_FILE_NAME } from './reportHtml.ts';

/** `null` switches the protection off. */
const RANGES: ReadonlyArray<HiddenRange | null> = [...HIDDEN_RANGES, null];

const PRIVACY_NOTES = [
  'The distances to hide say where the drawing of the route starts and ends, not how precisely ' +
    'someone can guess the place. On a round trip to the same place, a single report with ' +
    '200 to 500 m puts it at about 150 m, at most, from the center of the hidden zone. For such ' +
    'trips, hide 500 m or more.',
  'With several reports of trips with the same start or end, the place can be found to within a ' +
    'few tens of meters, even when hiding more: share only one.',
  'Someone who knows the area can recognize the shape of the route, even without a map or ' +
    'coordinates. Stops on the way are still visible.',
];

export interface ReportView {
  readonly section: HTMLElement;
  /** `isNew` is false when the trip on screen was graded again. */
  mainTripShown(source: ReportSource, options: { isNew: boolean }): void;
  /** The margin of that trip's grade. An open report shows it at once. */
  setScoreUncertainty(margin: ScoreUncertaintyState): void;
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

function download(html: string): void {
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
  const anchor = el('a');
  anchor.href = url;
  anchor.download = REPORT_FILE_NAME;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export function createReportView(container: HTMLElement): ReportView {
  let source: ReportSource | null = null;
  let options: ReportOptions = { ...DEFAULT_REPORT_OPTIONS };
  let html = '';

  const section = el('section', 'panel-section is-hidden');
  section.append(
    el('h2', 'panel-heading', 'REPORT'),
    button('preset-btn', 'Create report…', open),
    el('div', 'field-hint', 'To print, save as PDF or share, without the start and the end.'),
  );

  const dialog = el('dialog', 'report-dialog');
  dialog.setAttribute('aria-label', 'Trip report');

  const rangeSelect = el('select', 'telemetry-select');
  rangeSelect.append(
    ...RANGES.map((range, i) => {
      const option = el(
        'option',
        undefined,
        range ? `Hide ${describeRange(range)}` : 'Do not hide (full route)',
      );
      option.value = String(i);
      return option;
    }),
  );
  rangeSelect.addEventListener('change', () => {
    options = { ...options, hidden: RANGES[Number(rangeSelect.value)] ?? null };
    render();
  });
  const rangeField = el('label', 'control-block');
  rangeField.append(el('span', 'control-label', 'Start and end of the route'), rangeSelect);

  const driverBox = el('input');
  driverBox.type = 'checkbox';
  driverBox.addEventListener('change', () => {
    options = { ...options, showDriver: driverBox.checked };
    render();
  });
  const driverField = el('label', 'report-dialog__check control-label');
  driverField.append(driverBox, 'Show the driver name');

  const warning = el('div', 'alert-banner alert-banner--error');
  warning.setAttribute('role', 'alert');
  const printBtn = button('primary-btn', '', () => frame.contentWindow?.print());
  const saveBtn = button('primary-btn', '', () => download(html));
  const side = el('div', 'report-dialog__side');
  side.append(
    el('h2', 'panel-heading', 'TRIP REPORT'),
    rangeField,
    driverField,
    warning,
    printBtn,
    saveBtn,
    button('preset-btn', 'Close', () => dialog.close()),
    ...PRIVACY_NOTES.map((note) => el('p', 'field-hint', note)),
    el('p', 'field-hint', 'For a PDF, choose "Save as PDF" when printing.'),
  );

  const frame = el('iframe', 'report-dialog__preview');
  frame.title = 'Report preview';
  // Printing needs both; scripts stay forbidden
  frame.setAttribute('sandbox', 'allow-same-origin allow-modals');
  dialog.append(side, frame);
  // The shortcuts of the app belong to what is behind the dialog
  dialog.addEventListener('keydown', (event) => event.stopPropagation());
  dialog.addEventListener('close', () => {
    if (dialog.open) return; // Opened again before this event arrived
    html = '';
    frame.srcdoc = '';
  });
  container.append(dialog);

  function resetOptions(): void {
    options = { ...DEFAULT_REPORT_OPTIONS };
    rangeSelect.value = '0';
    driverBox.checked = false;
  }

  function render(): void {
    if (!source) return;
    html = renderReportHtml(buildReportData(source, options));
    frame.srcdoc = html;

    driverBox.disabled = !source.driverName;
    const revealed = [
      options.hidden ? null : 'where the trip starts and ends',
      options.showDriver ? 'the driver name' : null,
    ].filter((part) => part !== null);
    warning.textContent = `Warning: the report will show ${revealed.join(' and ')}.`;
    warning.classList.toggle('is-hidden', revealed.length === 0);
    const suffix = options.hidden ? '' : ' without protection';
    printBtn.textContent = `Print${suffix}`;
    saveBtn.textContent = `Save file${suffix}`;
  }

  function open(): void {
    if (!source) return;
    resetOptions();
    render();
    dialog.showModal();
  }

  return {
    section,
    mainTripShown(next, { isNew }) {
      source = next;
      section.classList.remove('is-hidden');
      if (!dialog.open) return;
      if (isNew) resetOptions();
      render();
    },
    setScoreUncertainty(margin) {
      if (!source || margin.status !== 'ready') return;
      source = { ...source, uncertainty: margin.result };
      if (dialog.open) render();
    },
  };
}
