/** Drives with a known truth, to give them errors and look for the truth in the margin of the grade. */
import type { ScoredSample } from '../../src/core/scoring.ts';
import { createRandom } from '../../src/core/scoreUncertainty.ts';

const G = 9.80665;
const DT = 0.2;

/**
 * Legs of speeding up, corners and a stop, with smooth accelerations. `vigour` is the typical peak in
 * g, and each peak differs from it by about 25 %.
 */
export function makeDrive(seed: number, vigour: number, rows = 1800): ScoredSample[] {
  const random = createRandom(seed, 0);
  const samples: ScoredSample[] = [];
  let speed = 0;
  const push = (ax: number, ay: number): void => {
    speed = Math.max(0, speed + ax * DT);
    samples.push({
      ax: speed > 0 ? ax : 0,
      ay: speed > 0 ? ay : 0,
      az: G,
      omegaY: 0,
      omegaZ: speed > 1 ? ay / speed : 0,
      speedMs: speed,
      roadGradePct: 0,
      elapsedSec: samples.length * DT,
      dtSec: DT,
      isGap: false,
      lat: null,
      lon: null,
      gpsValid: false,
    });
  };
  const wave = (k: number, count: number): number => Math.sin((Math.PI * (k + 0.5)) / count) ** 2;
  const peak = (): number => vigour * G * Math.exp(0.25 * random.normal());
  const changeSpeed = (to: number): void => {
    const change = to - speed;
    const count = Math.max(8, Math.round(Math.abs(change) / (0.4 * peak()) / DT));
    for (let k = 0; k < count; k++) push((change / (count * DT)) * 2 * wave(k, count), 0);
  };

  while (samples.length < rows) {
    changeSpeed(8 + 12 * random.uniform());
    const corners = 2 + Math.floor(4 * random.uniform());
    for (let corner = 0; corner < corners; corner++) {
      const ay = peak() * (random.uniform() < 0.5 ? -1 : 1);
      const count = 10 + Math.floor(20 * random.uniform());
      for (let k = 0; k < count; k++) push(0, ay * wave(k, count));
      for (let k = 0; k < 15; k++) push(0, 0);
    }
    changeSpeed(0);
    speed = 0;
    for (let k = 0; k < 20; k++) push(0, 0);
  }
  return samples.slice(0, rows);
}
