/**
 * Issue #92: the keys and the grade in presentation mode (`src/ui/presentationMode.ts`).
 *
 * Run:
 *   npx vitest run test/ui/presentationMode.test.ts
 */
import { describe, expect, it } from 'vitest';
import { presentationAction, presentationGrade } from '../../src/ui/presentationMode.ts';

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

describe('the grade in large', () => {
  const summary = {
    isSufficientData: true,
    finalScore: 37,
    grade: 'D',
    scoringVersion: 'v2.3',
  } as const;

  it('has its interval, also when the grades have no reliable probabilities', () => {
    const result = {
      score: 37,
      interval: { low: 20, high: 41 },
      pillars: [],
      gradeProbabilities: [],
      mainSource: null,
      repetitions: 400,
    };
    expect(presentationGrade(summary, { status: 'ready', result })).toEqual({
      label: 'Score · v2.3 · provisional',
      number: '37',
      detail: 'D · 20 to 41',
    });
  });

  it('stands alone without an interval, and is missing without a grade', () => {
    for (const status of ['calculating', 'failed'] as const) {
      expect(presentationGrade(summary, { status }).detail).toBe('D');
    }
    const none = presentationGrade({ ...summary, isSufficientData: false }, { status: 'none' });
    expect(none).toEqual({ label: 'Score', number: '—', detail: 'no score' });
  });
});
