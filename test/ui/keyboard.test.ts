/**
 * Keyboard rules of the controls (`src/ui/keyboard.ts`, issue #50).
 *
 * Run:
 *   npx vitest run test/ui/keyboard.test.ts
 */
import { describe, expect, it } from 'vitest';
import {
  isControl,
  isTextEntry,
  nextOptionIndex,
  tabKeyIndex,
  timelineKeyTarget,
} from '../../src/ui/keyboard.ts';

const element = (tagName: string, extra: { type?: string; role?: string } = {}) =>
  ({
    tagName,
    type: extra.type,
    getAttribute: (name: string) => (name === 'role' ? (extra.role ?? null) : null),
  }) as unknown as EventTarget;

describe('Space', () => {
  it('belongs to the focused control', () => {
    for (const tag of ['BUTTON', 'A', 'INPUT', 'SELECT', 'TEXTAREA', 'SUMMARY']) {
      expect(isControl(element(tag))).toBe(true);
    }
    expect(isControl(element('LABEL', { role: 'button' }))).toBe(true);
  });

  it('controls playback when the page or the map has the focus', () => {
    expect(isControl(element('BODY'))).toBe(false);
    expect(isControl(element('CANVAS', { role: 'region' }))).toBe(false);
    expect(isControl(null)).toBe(false);
  });
});

describe('lab shortcuts', () => {
  it('stay off while typing, but work from the timeline', () => {
    expect(isTextEntry(element('INPUT', { type: 'search' }))).toBe(true);
    expect(isTextEntry(element('INPUT', { type: 'number' }))).toBe(true);
    expect(isTextEntry(element('SELECT'))).toBe(true);
    expect(isTextEntry(element('INPUT', { type: 'range' }))).toBe(false);
    expect(isTextEntry(element('BUTTON'))).toBe(false);
  });
});

describe('car search', () => {
  it('moves through the results with the arrows and goes around', () => {
    expect(nextOptionIndex('ArrowDown', -1, 3)).toBe(0);
    expect(nextOptionIndex('ArrowDown', 0, 3)).toBe(1);
    expect(nextOptionIndex('ArrowDown', 2, 3)).toBe(0);
    expect(nextOptionIndex('ArrowUp', -1, 3)).toBe(2);
    expect(nextOptionIndex('ArrowUp', 0, 3)).toBe(2);
    expect(nextOptionIndex('ArrowUp', 2, 3)).toBe(1);
  });

  it('selects nothing without results or with another key', () => {
    expect(nextOptionIndex('ArrowDown', -1, 0)).toBeNull();
    expect(nextOptionIndex('a', 0, 3)).toBeNull();
  });
});

describe('timeline', () => {
  it('moves by 1 s with the arrows and 10 s with the page keys, inside the trip', () => {
    expect(timelineKeyTarget('ArrowRight', 20, 100)).toBe(21);
    expect(timelineKeyTarget('ArrowLeft', 20, 100)).toBe(19);
    expect(timelineKeyTarget('PageUp', 95, 100)).toBe(100);
    expect(timelineKeyTarget('PageDown', 4, 100)).toBe(0);
    expect(timelineKeyTarget('Home', 20, 100)).toBe(0);
    expect(timelineKeyTarget('End', 20, 100)).toBe(100);
    expect(timelineKeyTarget('Tab', 20, 100)).toBeNull();
  });
});

it('moves between tabs with the arrows, around both ends', () => {
  expect(tabKeyIndex('ArrowRight', 2, 3)).toBe(0);
  expect(tabKeyIndex('ArrowLeft', 0, 3)).toBe(2);
  expect(tabKeyIndex('Home', 2, 3)).toBe(0);
  expect(tabKeyIndex('End', 0, 3)).toBe(2);
  expect(tabKeyIndex('ArrowDown', 0, 3)).toBeNull();
  expect(tabKeyIndex('ArrowRight', -1, 3)).toBeNull();
});
