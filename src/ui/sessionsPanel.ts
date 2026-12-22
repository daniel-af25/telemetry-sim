/**
 * The section of the side panel with the trips saved in the browser. Names and other strings from a
 * CSV are only assigned as `textContent` or as the value of a field.
 *
 * Tests of what it shows and does:
 *   npx vitest run test/ui/savedTrips.test.ts
 */
import { MAX_NAME_LENGTH, type SavedTripEntry } from '../state/sessionStorage.ts';
import { describeEntry, PRIVACY_NOTE } from './savedTripLabels.ts';
import type { OpenTarget, SavedTripsView } from './savedTrips.ts';

export interface SessionsPanelCallbacks {
  onSave(): void;
  onOpen(id: string, target: OpenTarget): void;
  onRename(id: string, name: string): void;
  onRemove(id: string): void;
}

export interface SessionsPanel {
  readonly section: HTMLElement;
  render(view: Readonly<SavedTripsView>): void;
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

function button(text: string, onClick: () => void, className = ''): HTMLButtonElement {
  const node = el('button', `preset-btn ${className}`.trim(), text);
  node.type = 'button';
  node.addEventListener('click', onClick);
  return node;
}

export function createSessionsPanel(callbacks: SessionsPanelCallbacks): SessionsPanel {
  let view: Readonly<SavedTripsView> | null = null;
  /** The one trip that is being renamed, or whose deletion waits for a confirmation. */
  let editing: { id: string; action: 'rename' | 'remove'; name: string } | null = null;

  const section = el('section', 'panel-section sessions-section');
  const heading = el('h2', 'panel-heading', 'VIAGENS GUARDADAS');
  const saveBtn = button('', () => callbacks.onSave());
  saveBtn.dataset['focus'] = 'save';
  const message = el('div', 'field-hint');
  message.setAttribute('role', 'status');
  const warning = el('div', 'alert-banner alert-banner--warn');
  const list = el('ul', 'sessions-list');
  section.append(heading, saveBtn, message, warning, list, el('div', 'field-hint', PRIVACY_NOTE));

  function edit(next: typeof editing, focus: string): void {
    editing = next;
    renderList();
    focusOn(focus);
  }

  function focusOn(key: string): boolean {
    const target = [...section.querySelectorAll<HTMLElement>('[data-focus]')].find(
      (node) => node.dataset['focus'] === key,
    );
    target?.focus();
    return target !== undefined;
  }

  /** Escape leaves the edit, and must not close anything else. */
  function cancelOnEscape(row: HTMLElement, focus: string): void {
    row.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      edit(null, focus);
    });
  }

  function renameForm(id: string, name: string): HTMLElement {
    const form = el('form', 'sessions-item__form');
    const input = el('input', 'telemetry-input');
    input.type = 'text';
    input.value = name;
    input.maxLength = MAX_NAME_LENGTH;
    input.required = true;
    input.setAttribute('aria-label', 'Nome da viagem');
    input.dataset['focus'] = `name-${id}`;
    input.addEventListener('input', () => {
      if (editing) editing.name = input.value;
    });
    const submit = el('button', 'preset-btn', 'Guardar nome');
    submit.type = 'submit';
    submit.dataset['focus'] = `submit-${id}`;
    const cancel = button('Cancelar', () => edit(null, `rename-${id}`));
    cancel.dataset['focus'] = `cancel-${id}`;
    const buttons = el('div', 'preset-row');
    buttons.append(submit, cancel);
    form.append(input, buttons);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      edit(null, `rename-${id}`);
      callbacks.onRename(id, input.value);
    });
    cancelOnEscape(form, `rename-${id}`);
    return form;
  }

  function removeQuestion(id: string, name: string): HTMLElement {
    const question = el('div', 'sessions-item__form');
    question.setAttribute('role', 'group');
    question.setAttribute('aria-label', `Apagar ${name}?`);
    const confirm = button(
      'Apagar',
      () => {
        edit(null, `remove-${id}`);
        callbacks.onRemove(id);
      },
      'sessions-danger',
    );
    confirm.dataset['focus'] = `confirm-${id}`;
    const cancel = button('Cancelar', () => edit(null, `remove-${id}`));
    cancel.dataset['focus'] = `cancel-${id}`;
    const buttons = el('div', 'preset-row');
    buttons.append(confirm, cancel);
    question.append(el('div', undefined, 'Apagar esta viagem e todos os seus dados?'), buttons);
    cancelOnEscape(question, `remove-${id}`);
    return question;
  }

  function item(entry: SavedTripEntry): HTMLElement {
    const { id } = entry;
    const { name, lines } = describeEntry(entry);
    const row = el('li', 'sessions-item');
    const title = el('div', 'sessions-item__name', name);
    if (view?.shownId === id) title.append(el('span', 'micro-badge', ' · no ecrã'));
    row.append(title, ...lines.map((line) => el('div', 'field-hint', line)));

    if (editing?.id === id) {
      row.append(
        editing.action === 'rename' ? renameForm(id, editing.name) : removeQuestion(id, name),
      );
      return row;
    }

    const buttons = el('div', 'preset-row');
    const add = (key: string, text: string, label: string, onClick: () => void) => {
      const node = button(text, onClick);
      node.dataset['focus'] = `${key}-${id}`;
      node.setAttribute('aria-label', `${label}: ${name}`);
      buttons.append(node);
      return node;
    };
    if (entry.info) {
      add('open', 'Abrir', 'Abrir', () => callbacks.onOpen(id, 'main'));
      const ghost = add('ghost', 'Fantasma', 'Fantasma: abrir', () =>
        callbacks.onOpen(id, 'ghost'),
      );
      ghost.disabled = !view?.hasTrip;
      ghost.title = view?.hasTrip
        ? 'Comparar com a viagem principal'
        : 'Abrir primeiro a viagem principal';
      add('rename', 'Renomear', 'Renomear', () =>
        edit({ id, action: 'rename', name }, `name-${id}`),
      );
    }
    add('remove', 'Apagar', 'Apagar', () => edit({ id, action: 'remove', name }, `cancel-${id}`));
    row.append(buttons);
    return row;
  }

  function renderList(): void {
    const trips = view?.trips ?? [];
    if (editing && !trips.some(({ id }) => id === editing?.id)) editing = null;
    list.replaceChildren(...trips.map(item));
    list.classList.toggle('is-hidden', trips.length === 0);
  }

  function render(next: Readonly<SavedTripsView>): void {
    const previous = view;
    view = next;
    const { trips, available, hasTrip, shownId, saving } = next;

    const isSaved = shownId !== null && (trips?.some(({ id }) => id === shownId) ?? false);
    heading.textContent = trips?.length
      ? `VIAGENS GUARDADAS (${trips.length})`
      : 'VIAGENS GUARDADAS';
    saveBtn.textContent = saving
      ? 'A guardar...'
      : isSaved
        ? 'Atualizar viagem guardada'
        : 'Guardar esta viagem';
    saveBtn.disabled = !available || !hasTrip;
    saveBtn.title = isSaved
      ? 'Guarda o carro, a carga e a nota atuais'
      : hasTrip
        ? ''
        : 'Carregar primeiro uma viagem';
    message.textContent = next.message?.text ?? '';
    message.className = next.message?.isError ? 'alert-banner alert-banner--error' : 'field-hint';
    message.classList.toggle('is-hidden', next.message === null);
    warning.textContent = next.warning ?? '';
    warning.classList.toggle('is-hidden', next.warning === null);

    if (previous?.trips === trips && previous.hasTrip === hasTrip && previous.shownId === shownId) {
      return;
    }
    // The rows are new elements: the keyboard stays where it was, or goes to the first control
    const focused = section.contains(document.activeElement)
      ? (document.activeElement as HTMLElement).dataset['focus']
      : undefined;
    renderList();
    if (focused !== undefined && focused !== 'save' && !focusOn(focused)) {
      if (saveBtn.disabled) section.querySelector<HTMLElement>('.sessions-item button')?.focus();
      else saveBtn.focus();
    }
  }

  return { section, render };
}
