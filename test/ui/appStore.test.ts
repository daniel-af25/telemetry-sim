/**
 * Issue #12 — Phase 3.1: Reactive Typed AppStore (src/state/appStore.ts)
 * Target in telemetry-sim: test/ui/appStore.test.ts
 *
 * Contract locked by this test:
 *   - createAppStore(initial?: Partial<AppState>): AppStore
 *       Methods: getState(), setState(partial), subscribe(listener) => unsubscribe
 *       Minimum fields in AppState: tripMode ('road' | 'competition'), cameraMode ('chase' | 'topdown' | 'free'),
 *       ribbonMetric ('kammIndex' | 'speed' | 'ay' | 'ax' | 'roadGradePct'), surfaceGrip, exaggerate.
 */
import { describe, expect, it, vi } from 'vitest';
import { createAppStore } from '../../src/state/appStore.ts';

describe('appStore — estado frio tipado e pub/sub', () => {
  it('inicializa com defaults seguros e notifica subscritores em setState', () => {
    const store = createAppStore();
    expect(store.getState().tripMode).toBe('road');
    expect(store.getState().cameraMode).toBe('chase');
    expect(store.getState().exaggerate).toBe(4);

    const listener = vi.fn();
    const unsub = store.subscribe(listener);

    store.setState({ cameraMode: 'free', ribbonMetric: 'speed' });
    expect(store.getState().cameraMode).toBe('free');
    expect(store.getState().ribbonMetric).toBe('speed');
    expect(listener).toHaveBeenCalledTimes(1);

    // After unsubscribe, receives no further notifications
    unsub();
    store.setState({ tripMode: 'competition' });
    expect(store.getState().tripMode).toBe('competition');
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
