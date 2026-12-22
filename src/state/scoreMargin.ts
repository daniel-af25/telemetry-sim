/**
 * Keeps the margin of error with the grade it belongs to. The worker sends it by itself after a trip,
 * under the same request, so an answer to any other request is about a grade that is not on screen.
 *
 * Tests:
 *   npx vitest run test/ui/scoreMargin.test.ts
 */
import type { WorkerResponse } from '../workers/protocol.ts';
import type { AppStore, ScoreUncertaintyState } from './appStore.ts';

export interface ScoreMargin {
  /**
   * For the change of the state that shows a new grade, so that the old margin goes with the old one.
   */
  gradeShown(requestId: string, hasGrade: boolean): ScoreUncertaintyState;
  /** Whether the message was for this. */
  handleResponse(message: WorkerResponse): boolean;
  /**
   * After a file was refused. `true`: the grade on screen has to be calculated again. A valid file
   * sent just before may have ended its calculation in the worker, without ever being shown.
   */
  fileRefused(): boolean;
  workerFailed(): void;
}

export function createScoreMargin(store: Pick<AppStore, 'getState' | 'setState'>): ScoreMargin {
  let shownRequestId: string | null = null;

  /** Whether an answer was still to come. */
  function giveUp(): boolean {
    if (store.getState().scoreUncertainty.status !== 'calculating') return false;
    store.setState({ scoreUncertainty: { status: 'failed' } });
    return true;
  }

  return {
    gradeShown(requestId, hasGrade) {
      shownRequestId = requestId;
      return { status: hasGrade ? 'calculating' : 'none' };
    },

    handleResponse(message) {
      if (message.type !== 'SCORE_UNCERTAINTY') return false;
      if (message.requestId === shownRequestId) {
        store.setState({
          scoreUncertainty: message.uncertainty
            ? { status: 'ready', result: message.uncertainty }
            : { status: 'failed' },
        });
      }
      return true;
    },

    // Marked as failed first, so that a refusal of the new request does not start another one
    fileRefused: giveUp,

    workerFailed: () => void giveUp(),
  };
}
