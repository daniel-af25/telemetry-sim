/**
 * Keyboard rules shared by the controls, without any DOM access of their own.
 *
 * Tests:
 *   npx vitest run test/ui/keyboard.test.ts
 */

const CONTROL_TAGS = new Set(['A', 'BUTTON', 'INPUT', 'SELECT', 'SUMMARY', 'TEXTAREA']);
/** Inputs without text, where a letter or Escape means nothing to the browser. */
const TEXTLESS_INPUTS = new Set(['button', 'checkbox', 'file', 'radio', 'range']);

/** The part of an element that these rules look at. */
interface FocusedElement {
  tagName?: string;
  type?: string;
  isContentEditable?: boolean;
  getAttribute?(name: string): string | null;
}

/** The focused element acts on Space itself. The map canvas can have focus too, but is no control. */
export function isControl(target: EventTarget | null): boolean {
  const element = target as FocusedElement | null;
  if (!element?.tagName) return false;
  return (
    CONTROL_TAGS.has(element.tagName) ||
    element.isContentEditable === true ||
    element.getAttribute?.('role') === 'button'
  );
}

/** The focused element uses letters and Escape itself. */
export function isTextEntry(target: EventTarget | null): boolean {
  const element = target as FocusedElement | null;
  if (!element?.tagName) return false;
  if (element.tagName === 'INPUT') return !TEXTLESS_INPUTS.has(element.type ?? 'text');
  return (
    element.tagName === 'TEXTAREA' ||
    element.tagName === 'SELECT' ||
    element.isContentEditable === true
  );
}

/** The option an arrow key moves to, going around at both ends. `active` is -1 without a selection. */
export function nextOptionIndex(key: string, active: number, count: number): number | null {
  if (count <= 0) return null;
  if (key === 'ArrowDown') return active < count - 1 ? active + 1 : 0;
  if (key === 'ArrowUp') return active > 0 ? active - 1 : count - 1;
  return null;
}

/** The tab a key moves to, going around at both ends. */
export function tabKeyIndex(key: string, active: number, count: number): number | null {
  if (active < 0 || count <= 0) return null;
  if (key === 'ArrowRight') return (active + 1) % count;
  if (key === 'ArrowLeft') return (active + count - 1) % count;
  if (key === 'Home') return 0;
  return key === 'End' ? count - 1 : null;
}

/** The time a key moves the timeline to. The slider's own step, 0.01 s, is too small to notice. */
export function timelineKeyTarget(key: string, tSec: number, durationSec: number): number | null {
  const target = {
    ArrowLeft: tSec - 1,
    ArrowDown: tSec - 1,
    ArrowRight: tSec + 1,
    ArrowUp: tSec + 1,
    PageDown: tSec - 10,
    PageUp: tSec + 10,
    Home: 0,
    End: durationSec,
  }[key];
  return target === undefined ? null : Math.max(0, Math.min(durationSec, target));
}
