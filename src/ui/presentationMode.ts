/**
 * Presentation mode: the map with the car, the grade and a few large values, for a projector. The
 * other panels are only hidden by CSS, so they come back exactly as they were.
 *
 * Tests:
 *   npx vitest run test/ui/presentationMode.test.ts
 */
import type { SampleFrame } from '../core/interpolator.ts';
import type { AppState, ScoreUncertaintyState } from '../state/appStore.ts';
import { formatInterval, gradeVersionTag } from './gradeLabel.ts';
import { isControl, isTextEntry, timelineKeyTarget } from './keyboard.ts';

const GRAVITY_MS2 = 9.80665;
export const PRESENTATION_KEY = 'a';

export type PresentationAction = { type: 'enter' | 'exit' | 'pass' | 'block' } | { type: 'seek'; sec: number };

/**
 * What a key does. While presenting, only playback, leaving and the browser's own keys work: the
 * shortcuts of a hidden panel must not.
 */
export function presentationAction(
  event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'altKey' | 'metaKey' | 'target'>,
  state: { presenting: boolean; canEnter: boolean; tSec: number; durationSec: number },
): PresentationAction {
  if (event.ctrlKey || event.altKey || event.metaKey) return { type: 'pass' };
  const isToggle = event.key.toLowerCase() === PRESENTATION_KEY;
  if (!state.presenting) {
    return { type: isToggle && state.canEnter && !isTextEntry(event.target) ? 'enter' : 'pass' };
  }
  if (isToggle || event.key === 'Escape') return { type: 'exit' };
  if (event.key === ' ' || event.key === 'Tab') return { type: 'pass' };
  if (event.key === 'Enter' && isControl(event.target)) return { type: 'pass' };
  const sec = timelineKeyTarget(event.key, state.tSec, state.durationSec);
  return sec === null ? { type: 'block' } : { type: 'seek', sec };
}

/** The grade in large, with its version, letter and interval. Without an interval it stands alone. */
export function presentationGrade(
  summary: Parameters<typeof gradeVersionTag>[0],
  margin: ScoreUncertaintyState,
): { label: string; number: string; detail: string } {
  if (!summary.isSufficientData) return { label: 'Score', number: '—', detail: 'sem nota' };
  const interval = margin.status === 'ready' ? ` · ${formatInterval(margin.result.interval)}` : '';
  return {
    label: `Score · ${gradeVersionTag(summary)}`,
    number: String(summary.finalScore),
    detail: `${summary.grade}${interval}`,
  };
}

export interface PresentationModeOptions {
  root: HTMLElement;
  /** A trip is on screen. */
  canEnter(): boolean;
  getTime(): { tSec: number; durationSec: number };
  onSeek(tSec: number): void;
  onChange(presenting: boolean): void;
}

export interface PresentationMode {
  setPresenting(presenting: boolean): void;
  syncState(state: Readonly<AppState>): void;
  updateFrame(frame: SampleFrame | null): void;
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

export function createPresentationMode(options: PresentationModeOptions): PresentationMode {
  const { root } = options;
  let presenting = false;
  let focusBefore: Element | null = null;

  const overlay = el('section', 'presentation is-hidden');
  overlay.setAttribute('aria-label', 'Modo de apresentação');
  // It takes the focus itself, so that Space plays and does not press a button
  overlay.tabIndex = -1;

  const top = el('div', 'presentation__top');
  const exitBtn = el('button', 'icon-btn presentation__exit', 'Sair (Esc)');
  exitBtn.type = 'button';
  exitBtn.addEventListener('click', () => setPresenting(false));
  top.append(el('div', 'presentation__title glass-panel', 'TELEMETRY-SIM'), exitBtn);

  const values = el('div', 'presentation__values glass-panel');
  const add = (name: string, unit: string, widthCh: number) => {
    const box = el('div', 'presentation__value');
    const label = el('div', 'presentation__label', name);
    const number = el('span', 'presentation__number tabular-nums', '—');
    number.style.display = 'inline-block';
    number.style.minWidth = `${widthCh}ch`;
    const unitText = el('span', 'presentation__unit', unit);
    box.append(label, number, unitText);
    values.append(box);
    return { box, label, number, unitText };
  };
  const speed = add('Velocidade', 'km/h', 1.9);
  const kamm = add('Kamm Index', '×', 3.4);
  const force = add('Força total', 'G', 3.4);
  const grade = add('Score', '', 2);
  overlay.append(top, values);
  root.append(overlay);

  function setPresenting(next: boolean): void {
    if (next === presenting || (next && !options.canEnter())) return;
    presenting = next;
    if (next) focusBefore = document.activeElement;
    root.classList.toggle('is-presenting', next);
    overlay.classList.toggle('is-hidden', !next);
    if (next) overlay.focus({ preventScroll: true });
    else if (focusBefore instanceof HTMLElement) focusBefore.focus({ preventScroll: true });
    options.onChange(next);
  }

  // Before the shortcuts of the panels, which listen on the same window
  window.addEventListener(
    'keydown',
    (event) => {
      if (document.querySelector('dialog[open]')) return;
      const action = presentationAction(event, {
        presenting,
        canEnter: options.canEnter(),
        ...options.getTime(),
      });
      if (action.type === 'pass') return;
      event.stopImmediatePropagation();
      if (action.type === 'block') return;
      event.preventDefault();
      if (action.type === 'seek') options.onSeek(action.sec);
      else setPresenting(action.type === 'enter');
    },
    { capture: true },
  );

  return {
    setPresenting,

    syncState({ summary, scoreUncertainty }) {
      if (!summary) return;
      const { label, number, detail } = presentationGrade(summary, scoreUncertainty);
      grade.label.textContent = label;
      grade.number.textContent = number;
      grade.unitText.textContent = detail;
    },

    updateFrame(frame) {
      if (!presenting || !frame) return;
      const { kammIndex } = frame;
      speed.label.textContent = frame.isSpeedEstimated ? 'Velocidade (est.)' : 'Velocidade';
      speed.number.textContent = (frame.speedMs * 3.6).toFixed(0);
      kamm.number.textContent = kammIndex.toFixed(2);
      kamm.box.classList.toggle('is-danger', kammIndex > 1);
      kamm.box.classList.toggle('is-warn', kammIndex >= 0.75 && kammIndex <= 1);
      force.number.textContent = (Math.hypot(frame.ax, frame.ay) / GRAVITY_MS2).toFixed(2);
    },
  };
}
