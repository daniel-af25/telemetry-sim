/**
 * The comparison of several trips on screen: a full-size panel over the map with the trips to choose
 * from, a drawing of the common road, a table of totals and one of the parts of the road. A part
 * that is chosen in the table or in the drawing is marked in both, with all its numbers below.
 *
 * Names and other strings from a CSV are only assigned as `textContent` or as attributes.
 *
 * Tests of what it says and does:
 *   npx vitest run test/ui/comparisonLabels.test.ts test/ui/tripComparison.test.ts
 */
import {
  MAX_COMPARED_TRIPS,
  type CommonRoad,
  type RoadPart,
  type TripTime,
} from '../core/sessionComparison.ts';
import {
  GRADE_MARGIN_NOTE,
  describeCommonRoad,
  describeCounted,
  describeExclusion,
  describeReservations,
  describeRoadTotal,
  describeSettings,
  describeTimes,
  describeWarnings,
  PART_METRICS,
  partName,
  PILLAR_LABELS,
  tripLetter,
  type PartMetric,
} from './comparisonLabels.ts';
import { formatSeconds } from './ghostLabels.ts';
import { isTextEntry, nextOptionIndex } from './keyboard.ts';
import type { ComparisonResult, ComparisonView, GradedTrip } from './tripComparison.ts';

const SVG = 'http://www.w3.org/2000/svg';
/** The drawing in its own units. It is scaled to the panel. */
const DRAWING_WIDTH = 260;
const DRAWING_HEIGHT = 190;
const DRAWING_PAD = 14;

export interface ComparisonPanelCallbacks {
  onOpenChange(open: boolean): void;
  onToggleTrip(id: string): void;
  onReplay(id: string, sec: number): void;
}

export interface ComparisonPanel {
  /** The button for the side panel. */
  readonly section: HTMLElement;
  render(view: Readonly<ComparisonView>): void;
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

function button(text: string, className: string, onClick: () => void): HTMLButtonElement {
  const node = el('button', className, text);
  node.type = 'button';
  node.addEventListener('click', onClick);
  return node;
}

function headerRow(labels: readonly (string | HTMLElement)[]): HTMLTableSectionElement {
  const head = el('thead');
  const row = el('tr');
  for (const label of labels) {
    const cell = el('th');
    cell.scope = 'col';
    cell.append(label);
    row.append(cell);
  }
  head.append(row);
  return head;
}

/** Fits points in metres into the drawing, with north up. */
export function fitDrawing(
  parts: readonly Pick<RoadPart, 'x' | 'y'>[],
): (x: number, y: number) => [number, number] {
  let [minX, maxX, minY, maxY] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const part of parts) {
    for (const x of part.x) [minX, maxX] = [Math.min(minX, x), Math.max(maxX, x)];
    for (const y of part.y) [minY, maxY] = [Math.min(minY, y), Math.max(maxY, y)];
  }
  const scale = Math.min(
    (DRAWING_WIDTH - 2 * DRAWING_PAD) / Math.max(1, maxX - minX),
    (DRAWING_HEIGHT - 2 * DRAWING_PAD) / Math.max(1, maxY - minY),
  );
  const [midX, midY] = [(minX + maxX) / 2, (minY + maxY) / 2];
  return (x, y) => [
    DRAWING_WIDTH / 2 + (x - midX) * scale,
    DRAWING_HEIGHT / 2 - (y - midY) * scale,
  ];
}

export function createComparisonPanel(
  container: HTMLElement,
  callbacks: ComparisonPanelCallbacks,
): ComparisonPanel {
  let view: Readonly<ComparisonView> | null = null;
  let metric: PartMetric = PART_METRICS[0] as PartMetric;
  let selectedPart = -1;
  let focusBeforeOpen: Element | null = null;

  // Section of the side panel
  const section = el('section', 'panel-section');
  const openBtn = button('Comparar viagens', 'preset-btn', () => callbacks.onOpenChange(true));
  section.append(
    el('h2', 'panel-heading', 'COMPARAR VIAGENS'),
    el(
      'div',
      'field-hint',
      `Compara de 2 a ${MAX_COMPARED_TRIPS} viagens, no total e em cada curva e reta. ` +
        'Guarda primeiro as viagens.',
    ),
    openBtn,
  );

  // Panel over the map
  const overlay = el('section', 'lab-overlay glass-panel comparison is-hidden');
  overlay.setAttribute('aria-label', 'Comparação de viagens');
  const header = el('div', 'lab-header');
  const headerText = el('div', 'lab-header__left');
  const settingsText = el('span', 'lab-header__session');
  headerText.append(el('span', 'lab-mode-badge', 'COMPARAR VIAGENS'), settingsText);
  const closeBtn = button('✕ Fechar', 'icon-btn lab-close-btn', () => callbacks.onOpenChange(false));
  closeBtn.title = 'Fechar a comparação (Esc)';
  header.append(headerText, closeBtn);

  const side = el('div', 'comparison__side');
  const picker = el('fieldset', 'comparison__picker');
  const pickerTitle = el('legend', 'panel-heading');
  const choiceList = el('ul', 'comparison__choices');
  picker.append(pickerTitle, choiceList);
  const drawing = el('div', 'comparison__drawing');
  side.append(picker, drawing);

  const main = el('div', 'comparison__main');
  const status = el('div', 'comparison__status');
  status.setAttribute('role', 'status');
  const alert = el('div', 'alert-banner alert-banner--error');
  alert.setAttribute('role', 'alert');
  const results = el('div', 'comparison__results');
  main.append(status, alert, results);

  const body = el('div', 'lab-overlay__body comparison__body');
  body.append(side, main);
  overlay.append(header, body);
  container.append(overlay);

  window.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !view?.isOpen || isTextEntry(event.target)) return;
    event.preventDefault();
    callbacks.onOpenChange(false);
  });

  // ---- Choosing trips ----

  function renderChoices({ choices, selected }: Readonly<ComparisonView>): void {
    pickerTitle.textContent = `VIAGENS (${selected.size} de ${MAX_COMPARED_TRIPS})`;
    const focused = document.activeElement;
    const focusedId =
      focused instanceof HTMLInputElement && choiceList.contains(focused) ? focused.value : null;
    let letter = 0;
    choiceList.replaceChildren(
      ...choices.map(({ id, name, details, isOnScreen, isReadable }) => {
        const item = el('li');
        const label = el('label', 'comparison__choice');
        const input = el('input');
        input.type = 'checkbox';
        input.value = id;
        input.checked = selected.has(id);
        input.disabled = !isReadable || (!input.checked && selected.size >= MAX_COMPARED_TRIPS);
        input.addEventListener('change', () => callbacks.onToggleTrip(id));
        const title = el('span', 'comparison__choice-name');
        if (input.checked) title.append(letterBadge(tripLetter(letter++)), ' ');
        title.append(name);
        const text = el('span', 'comparison__choice-text');
        text.append(title);
        const lines = isOnScreen ? ['No ecrã', ...details] : details;
        text.append(...lines.map((line) => el('span', 'field-hint', line)));
        label.append(input, text);
        item.append(label);
        return item;
      }),
    );
    if (choices.length === 0) {
      choiceList.append(el('li', 'field-hint', 'Ainda não há viagens guardadas.'));
    }
    if (focusedId === null) return;
    [...choiceList.querySelectorAll('input')].find(({ value }) => value === focusedId)?.focus();
  }

  function letterBadge(letter: string): HTMLElement {
    return el('span', 'comparison__letter', letter);
  }

  const nameOf = (id: string): string =>
    view?.choices.find((choice) => choice.id === id)?.name ?? 'Viagem';

  // ---- Totals ----

  function totalsTable({ trips, comparison }: ComparisonResult): HTMLElement {
    const table = el('table', 'comparison__table');
    table.append(el('caption', undefined, 'Totais das viagens completas'));
    table.append(
      headerRow([
        'Lugar',
        'Viagem',
        'Nota',
        ...PILLAR_LABELS,
        'Incidentes',
        'Distância',
        'Em movimento',
        'Dados',
      ]),
    );
    const rows = trips.flatMap((trip, i) => {
      const verdict = comparison.trips[i];
      return verdict ? [{ trip, verdict, letter: letterOf(trip.id) }] : [];
    });
    // The excluded trips come last, without a place
    rows.sort((a, b) => (a.verdict.rank ?? Infinity) - (b.verdict.rank ?? Infinity) || 0);

    const tableBody = el('tbody');
    for (const { trip, verdict, letter } of rows) {
      const isExcluded = verdict.exclusions.length > 0;
      const row = el('tr', isExcluded ? 'is-excluded' : undefined);
      const cell = (text: string, className?: string): HTMLTableCellElement => {
        const node = el('td', className, text);
        row.append(node);
        return node;
      };
      cell(verdict.rank === null ? '–' : `${verdict.rank}.º`, 'comparison__rank');
      row.append(tripCell(trip, letter));
      if (isExcluded) {
        const reason = cell(`Fora da comparação. ${describeExclusion(verdict, trip.dataQuality)}`);
        reason.colSpan = PILLAR_LABELS.length + 5;
        tableBody.append(row);
        continue;
      }
      cell(`${trip.summary.finalScore} (${trip.summary.grade})`, 'comparison__score');
      PILLAR_LABELS.forEach((_, k) => cell(String(trip.pillars[k]?.score ?? '–')));
      cell(String(trip.summary.incidentCount));
      cell(`${trip.summary.totalDistanceKm.toFixed(1).replace('.', ',')} km`);
      cell(formatSeconds(trip.summary.movingDurationSec));
      const { label, reasons } = describeReservations(verdict, trip.dataQuality);
      const data = cell('', 'comparison__data');
      data.append(el('strong', undefined, label));
      data.append(...reasons.map((reason) => el('span', 'field-hint', reason)));
      if (trip.warning) data.append(el('span', 'field-hint', trip.warning));
      tableBody.append(row);
    }
    table.append(tableBody);
    const wrap = scroller(table);
    if (rows.some(({ verdict }) => verdict.rank !== null)) {
      wrap.append(el('p', 'field-hint', GRADE_MARGIN_NOTE));
    }
    return wrap;
  }

  function tripCell(trip: GradedTrip, letter: string): HTMLElement {
    const cell = el('th', 'comparison__trip');
    cell.scope = 'row';
    const title = el('span', 'comparison__choice-name');
    title.append(letterBadge(letter), ` ${nameOf(trip.id)}`);
    const { name, payloadKg } = trip.vehicleSpecs;
    const driver = trip.sessionVehicleMeta?.driver;
    cell.append(
      title,
      el(
        'span',
        'field-hint',
        `${driver ? `${driver} · ` : ''}${name}, carga ${Math.round(payloadKg)} kg`,
      ),
    );
    return cell;
  }

  /** The table scrolls by itself, so that the panel never does sideways. */
  function scroller(table: HTMLTableElement): HTMLElement {
    const wrap = el('div', 'comparison__scroller');
    wrap.append(table);
    return wrap;
  }

  // ---- Parts of the road ----

  let letterOf: (id: string) => string = () => '';
  let shownRoad: CommonRoad | null = null;
  let partRows: { row: HTMLTableRowElement; button: HTMLButtonElement }[] = [];
  let partLines: SVGElement[] = [];
  const partsBlock = el('div');
  const detail = el('div', 'comparison__detail');

  function timeClass({ verdict }: TripTime): string {
    return verdict === 'fastest' ? 'is-fastest' : verdict === 'slower' ? 'is-slower' : '';
  }

  function renderParts(road: CommonRoad): void {
    const metrics = el('div', 'segmented-group comparison__metrics');
    metrics.setAttribute('role', 'group');
    metrics.setAttribute('aria-label', 'Valor a comparar em cada parte');
    for (const option of PART_METRICS) {
      const isActive = option === metric;
      const node = button(option.label, `seg-btn${isActive ? ' is-active' : ''}`, () => {
        metric = option;
        renderParts(road);
        partsBlock.querySelector<HTMLElement>('.seg-btn.is-active')?.focus();
      });
      node.setAttribute('aria-pressed', String(isActive));
      metrics.append(node);
    }

    const table = el('table', 'comparison__table comparison__parts');
    table.append(el('caption', undefined, `${metric.label} em cada parte do percurso comum`));
    table.append(
      headerRow([
        'Parte',
        'Comprimento',
        ...road.tripIds.map((id) => {
          const badge = letterBadge(letterOf(id));
          badge.title = nameOf(id);
          return badge;
        }),
        'Tempo sem paragens',
      ]),
    );
    const tableBody = el('tbody');
    partRows = road.parts.map((part, index) => {
      const row = el('tr');
      const head = el('th');
      head.scope = 'row';
      const select = button(partName(part), 'comparison__part', () => selectPart(index));
      head.append(select);
      row.append(head, el('td', undefined, `${Math.round(part.lengthM)} m`));
      for (const result of part.results) {
        const cell = el('td', metric.key === 'time' ? timeClass(result) : undefined);
        cell.textContent = metric.format(result);
        row.append(cell);
      }
      row.append(el('td', part.isClear ? 'is-clear' : 'is-same', describeTimes(part.results, letterOf)));
      row.addEventListener('click', (event) => {
        if (event.target !== select) selectPart(index);
      });
      tableBody.append(row);
      return { row, button: select };
    });
    tableBody.addEventListener('keydown', (event) => {
      const active = partRows.findIndex((part) => part.button === event.target);
      const next = active < 0 ? null : nextOptionIndex(event.key, active, partRows.length);
      if (next === null) return;
      event.preventDefault();
      selectPart(next);
      partRows[next]?.button.focus();
    });
    table.append(tableBody);

    if (metric.key === 'time') {
      const foot = el('tfoot');
      const row = el('tr');
      const head = el('th', undefined, describeCounted(road));
      head.scope = 'row';
      const countedM = Math.round(road.lengthM - road.leftOut.lengthM);
      row.append(head, el('td', undefined, `${countedM} m`));
      for (const total of road.totals) {
        row.append(
          el(
            'td',
            timeClass(total),
            formatSeconds(total.movingSec) + (total.isEstimated ? ' (est.)' : ''),
          ),
        );
      }
      row.append(el('td', undefined, describeRoadTotal(road, letterOf)));
      foot.append(row);
      table.append(foot);
    }
    partsBlock.replaceChildren(metrics, scroller(table));
    markPart();
  }

  function renderDrawing(road: CommonRoad | null): void {
    drawing.replaceChildren();
    partLines = [];
    drawing.classList.toggle('is-hidden', !road);
    if (!road) return;
    const place = fitDrawing(road.parts);
    const svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('viewBox', `0 0 ${DRAWING_WIDTH} ${DRAWING_HEIGHT}`);
    // The table does the same with the keyboard, and says more
    svg.setAttribute('aria-hidden', 'true');
    road.parts.forEach((part, index) => {
      const points = part.x
        .map((x, i) => place(x, part.y[i] ?? 0).map((value) => value.toFixed(1)).join(','))
        .join(' ');
      const group = document.createElementNS(SVG, 'g');
      group.setAttribute('class', `road-part${part.isClear ? ' is-clear' : ''}`);
      const title = document.createElementNS(SVG, 'title');
      title.textContent = partName(part);
      group.append(title);
      for (const className of ['road-part__target', 'road-part__line']) {
        const line = document.createElementNS(SVG, 'polyline');
        line.setAttribute('class', className);
        line.setAttribute('points', points);
        group.append(line);
      }
      group.addEventListener('click', () => selectPart(index));
      svg.append(group);
      partLines.push(group);
    });
    const [first] = road.parts;
    if (first) {
      const [cx, cy] = place(first.x[0] ?? 0, first.y[0] ?? 0);
      const start = document.createElementNS(SVG, 'circle');
      start.setAttribute('class', 'road-start');
      start.setAttribute('cx', cx.toFixed(1));
      start.setAttribute('cy', cy.toFixed(1));
      start.setAttribute('r', '4');
      svg.append(start);
    }
    drawing.append(
      svg,
      el(
        'div',
        'field-hint',
        'Ponto: início. Laranja: diferença de tempo clara. Clicar escolhe uma parte.',
      ),
    );
  }

  function selectPart(index: number): void {
    selectedPart = index;
    markPart();
    // Its numbers may have covered it
    partRows[index]?.row.scrollIntoView({ block: 'nearest' });
  }

  /** Shows which part is chosen, everywhere, and all its numbers. */
  function markPart(): void {
    partRows.forEach(({ row, button: select }, index) => {
      row.classList.toggle('is-selected', index === selectedPart);
      select.setAttribute('aria-pressed', String(index === selectedPart));
    });
    partLines.forEach((line, index) => line.classList.toggle('is-selected', index === selectedPart));
    // Drawn last, so that it is on top
    const line = partLines[selectedPart];
    line?.parentNode?.insertBefore(line, line.parentNode.querySelector('.road-start'));

    const part = shownRoad?.parts[selectedPart];
    detail.classList.toggle('is-hidden', !part);
    if (!part) return;
    const table = el('table', 'comparison__table');
    table.append(
      el('caption', undefined, `${partName(part)}: ${describeTimes(part.results, letterOf)}`),
      headerRow(['Viagem', ...PART_METRICS.map(({ label }) => label), 'Replay']),
    );
    const tableBody = el('tbody');
    const screenTrip = view?.choices.find(({ isOnScreen }) => isOnScreen);
    for (const result of part.results) {
      const row = el('tr');
      const head = el('th');
      head.scope = 'row';
      head.append(letterBadge(letterOf(result.id)), ` ${nameOf(result.id)}`);
      row.append(head);
      for (const { key, format } of PART_METRICS) {
        row.append(el('td', key === 'time' ? timeClass(result) : undefined, format(result)));
      }
      const cell = el('td');
      const isOnScreen = result.id === screenTrip?.id;
      const open = button(isOnScreen ? 'Ver' : 'Abrir e ver', 'preset-btn', () =>
        callbacks.onReplay(result.id, result.fromSec),
      );
      open.title = isOnScreen
        ? 'Mostrar esta parte no replay'
        : 'Abrir esta viagem como principal e mostrar esta parte. ' +
          'Uma viagem no ecrã que não esteja guardada sai da comparação.';
      open.setAttribute('aria-label', `${open.textContent}: ${partName(part)}, ${nameOf(result.id)}`);
      cell.append(open);
      row.append(cell);
      tableBody.append(row);
    }
    table.append(tableBody);
    detail.replaceChildren(scroller(table));
  }

  function renderResult(result: ComparisonResult | null): void {
    const previousPart = shownRoad?.parts[selectedPart];
    shownRoad = result?.comparison.road ?? null;
    results.replaceChildren();
    if (!result) {
      renderDrawing(null);
      return;
    }
    const { trips, comparison } = result;
    // Letters follow the list of chosen trips, also when one of them could not be graded
    const chosen = view?.choices.filter(({ id }) => view?.selected.has(id)).map(({ id }) => id) ?? [];
    const letters = new Map(chosen.map((id, index) => [id, tripLetter(index)]));
    letterOf = (id) => letters.get(id) ?? '?';

    for (const text of describeWarnings(comparison, letterOf)) {
      results.append(el('div', 'alert-banner alert-banner--warn', text));
    }
    if (trips.length > 0) results.append(totalsTable(result));
    if (comparison.defaultsIgnored) {
      results.append(
        el(
          'div',
          'field-hint',
          'Alguns valores do carro são por defeito, mas iguais em todas as viagens, por isso não ' +
            'contam como reserva.',
        ),
      );
    }
    renderDrawing(shownRoad);
    if (!shownRoad) return;

    results.append(
      el(
        'div',
        'field-hint',
        `${describeCommonRoad(shownRoad)} Uma diferença de tempo só é clara quando é maior do que ` +
          'a que um erro do GPS de 4 m pode causar nessa parte. Onde uma viagem parou, a travagem ' +
          'e o arranque também custam tempo, por isso não é comparada.',
      ),
      partsBlock,
      detail,
    );
    const { parts } = shownRoad;
    // The numbers of a part cover some of the table, so none is chosen before the user does
    selectedPart = parts.findIndex(
      ({ kind, number }) => kind === previousPart?.kind && number === previousPart.number,
    );
    renderParts(shownRoad);
  }

  function setOpen(isOpen: boolean): void {
    if (isOpen) focusBeforeOpen = document.activeElement;
    const loseFocus = !isOpen && overlay.contains(document.activeElement);
    overlay.classList.toggle('is-hidden', !isOpen);
    // Both the button that opened it and the focused one get covered or hidden
    if (isOpen) closeBtn.focus();
    else if (loseFocus && focusBeforeOpen instanceof HTMLElement) focusBeforeOpen.focus();
  }

  function render(next: Readonly<ComparisonView>): void {
    const previous = view;
    view = next;
    if (next.isOpen !== (previous?.isOpen ?? false)) setOpen(next.isOpen);

    const { choices, selected, progress, result, failures, message } = next;
    const listChanged = choices !== previous?.choices || selected !== previous.selected;
    if (listChanged) renderChoices(next);
    // The names, the letters and what is on screen come from the list
    if (result !== previous?.result || choices !== previous?.choices) renderResult(result);

    settingsText.textContent = result ? describeSettings(result.settings) : '';
    results.classList.toggle('is-stale', progress !== null);
    status.textContent = progress
      ? progress.done === progress.total
        ? 'A comparar as viagens...'
        : `A avaliar a viagem ${progress.done + 1} de ${progress.total}...`
      : selected.size < 2
        ? 'Escolhe pelo menos duas viagens.'
        : '';
    status.classList.toggle('is-hidden', status.textContent === '');
    const errors = failures.map((failure) => `${nameOf(failure.id)}: ${failure.message}`);
    alert.textContent = [...(message ? [message] : []), ...errors].join(' ');
    alert.classList.toggle('is-hidden', alert.textContent === '');
  }

  return { section, render };
}
