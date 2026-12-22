/**
 * Issue #92: what the keys do in presentation mode (`src/ui/presentationMode.ts`).
 *
 * Run:
 *   npx vitest run test/ui/presentationMode.test.ts
 */
import { describe, expect, it } from 'vitest';
import { presentationAction } from '../../src/ui/presentationMode.ts';

const press = (key: string, target: object | null = null, ctrlKey = false) => ({
  key,
  ctrlKey,
  altKey: false,
  metaKey: false,
  target: target as EventTarget | null,
});
const closed = { presenting: false, canEnter: true, tSec: 20, durationSec: 60 };
const open = { ...closed, presenting: true };

describe('outside presentation mode', () => {
  it('starts with its key, but only with a trip and not while typing', () => {
    expect(presentationAction(press('a'), closed)).toEqual({ type: 'enter' });
    expect(presentationAction(press('A'), closed)).toEqual({ type: 'enter' });
    expect(presentationAction(press('a'), { ...closed, canEnter: false }).type).toBe('pass');
    expect(presentationAction(press('a', { tagName: 'INPUT', type: 'text' }), closed).type).toBe('pass');
    expect(presentationAction(press('a', null, true), closed).type).toBe('pass');
  });

  it('leaves every other key to the panels', () => {
    for (const key of ['Escape', 'ArrowRight', 'c', ' ']) {
      expect(presentationAction(press(key), closed).type).toBe('pass');
    }
  });
});

describe('in presentation mode', () => {
  it('ends with Escape or its own key', () => {
    expect(presentationAction(press('Escape'), open)).toEqual({ type: 'exit' });
    expect(presentationAction(press('a'), open)).toEqual({ type: 'exit' });
  });

  it('keeps the playback keys', () => {
    expect(presentationAction(press(' '), open)).toEqual({ type: 'pass' });
    expect(presentationAction(press('ArrowRight'), open)).toEqual({ type: 'seek', sec: 21 });
    expect(presentationAction(press('PageUp'), open)).toEqual({ type: 'seek', sec: 30 });
    expect(presentationAction(press('End'), open)).toEqual({ type: 'seek', sec: 60 });
  });

  it('keeps the shortcuts of the hidden panels from working', () => {
    expect(presentationAction(press('c'), open)).toEqual({ type: 'block' });
    expect(presentationAction(press('p'), open)).toEqual({ type: 'block' });
  });

  it('lets the exit button be reached and pressed', () => {
    expect(presentationAction(press('Tab'), open).type).toBe('pass');
    expect(presentationAction(press('Enter', { tagName: 'BUTTON' }), open).type).toBe('pass');
  });
});
