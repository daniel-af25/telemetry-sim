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
  'As distâncias a esconder dizem onde o desenho do percurso começa e acaba, não a precisão com que ' +
    'alguém pode adivinhar o local. Numa viagem de ida e volta ao mesmo sítio, um só relatório com ' +
    '200 a 500 m coloca-o a cerca de 150 m, no máximo, do centro da zona escondida. Para essas ' +
    'viagens, esconde 500 m ou mais.',
  'Com vários relatórios de viagens com o mesmo início ou fim, o local pode ser encontrado a poucas ' +
    'dezenas de metros, mesmo escondendo mais: partilha só um.',
  'A forma do percurso pode ser reconhecida por quem conhece a zona, mesmo sem mapa nem ' +
    'coordenadas. Paragens a meio continuam visíveis.',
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
    el('h2', 'panel-heading', 'RELATÓRIO'),
    button('preset-btn', 'Criar relatório…', open),
    el('div', 'field-hint', 'Para imprimir, guardar em PDF ou partilhar, sem o início e o fim.'),
  );

  const dialog = el('dialog', 'report-dialog');
  dialog.setAttribute('aria-label', 'Relatório de viagem');

  const rangeSelect = el('select', 'telemetry-select');
  rangeSelect.append(
    ...RANGES.map((range, i) => {
      const option = el(
        'option',
        undefined,
        range ? `Esconder ${describeRange(range)}` : 'Não esconder (percurso completo)',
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
  rangeField.append(el('span', 'control-label', 'Início e fim do percurso'), rangeSelect);

  const driverBox = el('input');
  driverBox.type = 'checkbox';
  driverBox.addEventListener('change', () => {
    options = { ...options, showDriver: driverBox.checked };
    render();
  });
  const driverField = el('label', 'report-dialog__check control-label');
  driverField.append(driverBox, 'Mostrar o nome do condutor');

  const warning = el('div', 'alert-banner alert-banner--error');
  warning.setAttribute('role', 'alert');
  const printBtn = button('primary-btn', '', () => frame.contentWindow?.print());
  const saveBtn = button('primary-btn', '', () => download(html));
  const side = el('div', 'report-dialog__side');
  side.append(
    el('h2', 'panel-heading', 'RELATÓRIO DE VIAGEM'),
    rangeField,
    driverField,
    warning,
    printBtn,
    saveBtn,
    button('preset-btn', 'Fechar', () => dialog.close()),
    ...PRIVACY_NOTES.map((note) => el('p', 'field-hint', note)),
    el('p', 'field-hint', 'Para um PDF, escolhe "Guardar como PDF" ao imprimir.'),
  );

  const frame = el('iframe', 'report-dialog__preview');
  frame.title = 'Pré-visualização do relatório';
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
      options.hidden ? null : 'onde a viagem começa e acaba',
      options.showDriver ? 'o nome do condutor' : null,
    ].filter((part) => part !== null);
    warning.textContent = `Atenção: o relatório vai mostrar ${revealed.join(' e ')}.`;
    warning.classList.toggle('is-hidden', revealed.length === 0);
    const suffix = options.hidden ? '' : ' sem proteção';
    printBtn.textContent = `Imprimir${suffix}`;
    saveBtn.textContent = `Guardar ficheiro${suffix}`;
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
