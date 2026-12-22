/**
 * Issue #73 — which slope is shown while trips, calibrations and the network change
 * (src/state/slopeChecker.ts).
 */
import { describe, expect, it } from 'vitest';
import type { SlopeCheck } from '../../src/core/slopeValidation.ts';
import { packToSoA, type TelemetryTrackSoA } from '../../src/core/soa.ts';
import { createSlopeChecker } from '../../src/state/slopeChecker.ts';

/** 3 km of flat road at 12 m/s, recorded with a slope of `gradePct`. */
function trip(gradePct: number, lon = 20): TelemetryTrackSoA {
  return packToSoA(
    Array.from({ length: 1250 }, (_, i) => ({
      t: i * 0.2,
      lat: 10 + i * 2.158e-5,
      lon,
      x: 0,
      y: 0,
      speedMs: 12,
      ax: 0,
      ay: 0,
      az: 9.8,
      omegaZ: 0,
      yaw: 0,
      steerRad: 0,
      rollRad: 0,
      pitchRad: 0,
      fzFL: 0,
      fzFR: 0,
      fzRL: 0,
      fzRR: 0,
      kammIndex: 0,
      roadGradePct: gradePct * (1 - 0.975 ** i),
      distM: i * 2.4,
      gpsValid: true,
      isGap: false,
      isTunnelDr: false,
      isSlip: false,
    })),
  );
}

function setup(online = true) {
  const loads: Array<{ signal: AbortSignal; arrive: () => void; fail: () => void }> = [];
  const shown: SlopeCheck[] = [];
  const network = { online };
  const checker = createSlopeChecker({
    loadHeights: (route, signal) =>
      new Promise((resolve, reject) => {
        loads.push({
          signal,
          arrive: () => resolve(new Float64Array(route.distM.length).fill(100)),
          fail: () => reject(new Error('no network')),
        });
      }),
    mayLoad: () => network.online,
    onChange: (check) => shown.push(check),
  });
  return { checker, loads, shown, network };
}

const settle = (): Promise<void> => new Promise((done) => setTimeout(done, 0));

describe('createSlopeChecker', () => {
  it('shows no impossible slope as a fact while the terrain loads, then the corrected one', async () => {
    const { checker, loads, shown } = setup();
    expect(checker.start(trip(14))).toMatchObject({ status: 'checking', trusted: false });
    loads[0]?.arrive();
    await settle();
    expect(shown).toHaveLength(1);
    expect(shown[0]).toMatchObject({ status: 'corrected', trusted: true });
    expect(shown[0]?.gradePct.at(-1)).toBeCloseTo(0, 1);
  });

  it('ignores the terrain of a trip that was replaced', async () => {
    const { checker, loads, shown } = setup();
    checker.start(trip(14));
    checker.start(trip(5, 21));
    expect(loads[0]?.signal.aborted).toBe(true);
    loads[0]?.arrive();
    await settle();
    expect(shown).toHaveLength(0);
    loads[1]?.arrive();
    await settle();
    expect(shown[0]?.comparison?.shiftPct).toBeCloseTo(5, 1);
  });

  it('keeps loading when the same trip is graded again, and keeps the result afterwards', async () => {
    const { checker, loads, shown } = setup();
    checker.start(trip(14));
    expect(checker.start(trip(14)).status).toBe('checking');
    expect(loads).toHaveLength(1);
    expect(loads[0]?.signal.aborted).toBe(false);
    loads[0]?.arrive();
    await settle();
    expect(checker.start(trip(14))).toBe(shown[0]);
    expect(loads).toHaveLength(1);
  });

  it('checks again after another calibration', () => {
    const { checker, loads } = setup();
    checker.start(trip(14));
    checker.start(trip(6));
    expect(loads).toHaveLength(2);
  });

  it('requests nothing offline and catches up once online', async () => {
    const { checker, loads, shown, network } = setup(false);
    expect(checker.start(trip(14))).toMatchObject({ status: 'unreliable', trusted: false });
    checker.refresh();
    expect(loads).toHaveLength(0);

    network.online = true;
    checker.refresh();
    expect(shown.at(-1)?.status).toBe('checking');
    loads[0]?.arrive();
    await settle();
    expect(shown.at(-1)?.status).toBe('corrected');
    checker.refresh();
    expect(loads).toHaveLength(1);
  });

  it('stops loading when the user chooses the offline map', async () => {
    const { checker, loads, shown, network } = setup();
    checker.start(trip(14));
    network.online = false;
    checker.refresh();
    expect(loads[0]?.signal.aborted).toBe(true);
    expect(shown.map((c) => c.status)).toEqual(['unreliable']);
    loads[0]?.arrive();
    await settle();
    expect(shown).toHaveLength(1);
  });

  it('falls back to the check without terrain when loading fails', async () => {
    const { checker, loads, shown } = setup();
    checker.start(trip(14));
    loads[0]?.fail();
    await settle();
    expect(shown[0]).toMatchObject({ status: 'unreliable', trusted: false });
  });

  it('needs no terrain for a trip without a slope or without a position', () => {
    const { checker, loads } = setup();
    expect(checker.start(trip(0)).status).toBe('missing');
    const lost = trip(14);
    lost.flags.fill(0);
    expect(checker.start(lost).status).toBe('unreliable');
    expect(loads).toHaveLength(0);
  });

  it('does nothing before the first trip', () => {
    const { checker, shown } = setup();
    checker.refresh();
    expect(shown).toHaveLength(0);
  });
});
