/**
 * Issue #90: the margin of error stays with the grade it belongs to (`src/state/scoreMargin.ts`).
 *
 * Run:
 *   npx vitest run test/ui/scoreMargin.test.ts
 */
import { describe, expect, it } from 'vitest';
import type { ScoreUncertainty } from '../../src/core/scoreUncertainty.ts';
import { createAppStore } from '../../src/state/appStore.ts';
import { createScoreMargin } from '../../src/state/scoreMargin.ts';

const result = { score: 100, interval: { low: 97, high: 100 } } as ScoreUncertainty;
const answer = (requestId: string, uncertainty: ScoreUncertainty | null = result) =>
  ({ type: 'SCORE_UNCERTAINTY', requestId, uncertainty }) as const;

function setup() {
  const store = createAppStore();
  const margin = createScoreMargin(store);
  return {
    margin,
    status: () => store.getState().scoreUncertainty,
    show: (requestId: string, hasGrade = true) =>
      store.setState({ scoreUncertainty: margin.gradeShown(requestId, hasGrade) }),
  };
}

describe('createScoreMargin', () => {
  it('shows the answer for the grade on screen', () => {
    const { margin, show, status } = setup();
    show('primary-1');
    expect(status()).toEqual({ status: 'calculating' });
    expect(margin.handleResponse(answer('primary-1'))).toBe(true);
    expect(status()).toEqual({ status: 'ready', result });
  });

  it('never shows an old answer beside a newer grade', () => {
    const { margin, show, status } = setup();
    show('primary-1');
    margin.handleResponse(answer('primary-1'));
    show('primary-2');
    expect(status()).toEqual({ status: 'calculating' });
    expect(margin.handleResponse(answer('primary-1'))).toBe(true);
    expect(status()).toEqual({ status: 'calculating' });
    show('primary-3', false);
    margin.handleResponse(answer('primary-2'));
    expect(status()).toEqual({ status: 'none' });
  });

  it('leaves other messages alone, and says when the calculation failed', () => {
    const { margin, show, status } = setup();
    show('primary-1');
    const other = { type: 'ERROR', requestId: 'primary-1', code: '', message: '' } as const;
    expect(margin.handleResponse(other)).toBe(false);
    margin.handleResponse(answer('primary-1', null));
    expect(status()).toEqual({ status: 'failed' });
  });

  it('asks once for a new grade when a file is refused before the answer came', () => {
    const { margin, show, status } = setup();
    show('primary-1');
    expect(margin.fileRefused()).toBe(true);
    expect(margin.fileRefused()).toBe(false);
    show('primary-4');
    margin.handleResponse(answer('primary-4'));
    expect(margin.fileRefused()).toBe(false);
    expect(status()).toEqual({ status: 'ready', result });
  });

  it('does not wait for a worker that stopped', () => {
    const { margin, show, status } = setup();
    show('primary-1');
    margin.workerFailed();
    expect(status()).toEqual({ status: 'failed' });
  });
});
