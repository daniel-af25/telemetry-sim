/**
 * Issue #22 — Phase 1.5d: Kamm v2.2 & Robust Tire Size Parsing (src/core/kamm.ts)
 * Target in telemetry-sim: test/kamm.test.ts
 *
 * Contract locked by this test:
 *   - parseAverageTireWidthMm(tireSize?: string): number
 *   - calculateTireRadius(tireSize?: string): number
 *   - computeDynamicKammLimits(specs: ResolvedVehicleSpecs | VehicleSpecs, mode: TripMode): KammLimits
 *   - computeKammIndex(axG: number, ayG: number, limits: KammLimits): number
 *
 * Note: Include optional catalog fields on ResolvedVehicleSpecs (torqueNm, accel0100S,
 * segment, bodyStyle) for exact parity with generate_trip_debrief.js v2.2!
 */
import { describe, expect, it } from 'vitest';
import {
  calculateTireRadius,
  computeDynamicKammLimits,
  computeKammIndex,
  parseAverageTireWidthMm,
} from '../src/core/kamm.ts';
import type { VehicleSpecs } from '../src/core/types.ts';

const audiA3Base: VehicleSpecs & {
  drivetrain?: string;
  torqueNm?: number;
  accel0100S?: number;
  segment?: string;
  bodyStyle?: string;
} = {
  id: 25374,
  name: 'AUDI A3 Sportback 40 TFSI e',
  curbMassKg: 1635,
  payloadKg: 150,
  grossMassKg: 1785,
  powerHp: 204,
  torqueNm: 350,
  accel0100S: 7.6,
  drivetrain: 'FWD',
  segment: 'Compact',
  bodyStyle: 'Hatchback',
  wheelbaseL: 2.65,
  trackF: 1.54,
  trackR: 1.53,
  cgHeight: 0.53,
  frontWeightRatio: 0.6,
  frontRollShare: 0.6,
  tireSize: '',
  tireRadiusM: 0.316,
  surfaceGrip: 0.95,
};

describe('kamm — geometria e largura de pneu (formatos reais de data/vehicles.csv)', () => {
  it('calcula raio exato para especificação comercial padrão (195/55 R16 -> 0.31045 m)', () => {
    expect(calculateTireRadius('195/55 R16')).toBeCloseTo(0.31045, 4);
  });

  it('faz parse de todos os formatos problemáticos do catálogo (staggered, ZR, sem R, hífen, comercial C)', () => {
    // Staggered ZR: average of 245/40 R18 (0.3266 m) and 325/30 R18 (0.3261 m)
    const staggeredR = calculateTireRadius('245/40 ZR 18 // 325/30 ZR 18');
    expect(staggeredR).toBeCloseTo(0.32635, 3);
    expect(parseAverageTireWidthMm('245/40 ZR 18 // 325/30 ZR 18')).toBeCloseTo(285, 1);

    // Missing letter R: 185/65 15 -> rim 7.5*25.4=190.5 mm + sidewall 120.25 mm = 0.31075 m
    expect(calculateTireRadius('185/65 15')).toBeCloseTo(0.31075, 4);

    // Triple-slash staggered: 255/40/20 // 295/35/20
    expect(calculateTireRadius('255/40/20 // 295/35/20')).toBeGreaterThan(0.35);

    // Hyphenated: 215/70 - R15 -> 190.5 + 150.5 = 0.3410 m
    expect(calculateTireRadius('215/70 - R15')).toBeCloseTo(0.341, 3);

    // Commercial without aspect ratio (assumes 80%): 185 R15 C -> 190.5 + 148 = 0.3385 m
    expect(calculateTireRadius('185 R15 C')).toBeCloseTo(0.3385, 3);
    expect(parseAverageTireWidthMm('185 R15 C')).toBeCloseTo(185, 1);
  });

  it('usa defaults seguros para string vazia ou inválida', () => {
    expect(calculateTireRadius('')).toBeCloseTo(0.316, 3);
    expect(parseAverageTireWidthMm('')).toBeCloseTo(205, 1);
  });
});

describe('kamm — computeDynamicKammLimits v2.2 & invariantes físicos', () => {
  it('reproduz exatamente os limites v2.2 do Audi A3 40 TFSI e (150 kg payload -> 0.47 / 0.48 / 0.52 G)', () => {
    const limits = computeDynamicKammLimits(audiA3Base, 'road');

    expect(limits.latLimit).toBeCloseTo(0.47, 2);
    expect(limits.accelLimit).toBeCloseTo(0.48, 2);
    expect(limits.brakeLimit).toBeCloseTo(0.52, 2);
    expect(limits.brakeLimit).toBeGreaterThanOrEqual(limits.accelLimit);
  });

  it('reproduz sensibilidade à carga (payload 75 kg -> 0.47 / 0.49 / 0.53 G como em session 175207)', () => {
    const solo = { ...audiA3Base, payloadKg: 75, grossMassKg: 1710 };
    const limits = computeDynamicKammLimits(solo, 'road');

    expect(limits.latLimit).toBeCloseTo(0.47, 2);
    expect(limits.accelLimit).toBeCloseTo(0.49, 2);
    expect(limits.brakeLimit).toBeCloseTo(0.53, 2);
  });

  it('expande limites em modo competition respeitando sempre gripLimitG e brakeLimit >= accelLimit', () => {
    const road = computeDynamicKammLimits(audiA3Base, 'road');
    const comp = computeDynamicKammLimits(audiA3Base, 'competition');

    expect(comp.latLimit).toBeGreaterThan(road.latLimit);
    expect(comp.brakeLimit).toBeGreaterThanOrEqual(comp.accelLimit);
    expect(comp.latLimit).toBeLessThanOrEqual(comp.gripLimitG);
    expect(comp.brakeLimit).toBeLessThanOrEqual(comp.gripLimitG);
  });

  it('BUG FIX baixa aderência: em gelo (surfaceGrip = 0.25) NENHUM limite excede gripLimitG', () => {
    const iceCar = { ...audiA3Base, surfaceGrip: 0.25 };
    const limits = computeDynamicKammLimits(iceCar, 'road');

    expect(limits.gripLimitG).toBeCloseTo(0.25, 4);
    expect(limits.accelLimit).toBeLessThanOrEqual(0.25);
    expect(limits.brakeLimit).toBeLessThanOrEqual(0.25);
    expect(limits.latLimit).toBeLessThanOrEqual(0.25);
    expect(limits.brakeLimit).toBeGreaterThanOrEqual(limits.accelLimit);
  });
});

describe('kamm — computeKammIndex (elipse assimétrica Bloco D)', () => {
  const limits = { accelLimit: 0.4, brakeLimit: 0.6, latLimit: 0.5, gripLimitG: 0.95 };

  it('usa accelLimit para axG >= 0 e brakeLimit para axG < 0', () => {
    // Exact acceleration limit (+0.4 G)
    expect(computeKammIndex(0.4, 0, limits)).toBeCloseTo(1.0, 6);
    // Exact braking limit (-0.6 G)
    expect(computeKammIndex(-0.6, 0, limits)).toBeCloseTo(1.0, 6);
    // Exact lateral limit (±0.5 G)
    expect(computeKammIndex(0, 0.5, limits)).toBeCloseTo(1.0, 6);
    expect(computeKammIndex(0, -0.5, limits)).toBeCloseTo(1.0, 6);
    // Combined: 0.3 / 0.6 = 0.5 braking and 0.4 / 0.5 = 0.8 lateral => hypot(0.5, 0.8) ≈ 0.9434
    expect(computeKammIndex(-0.3, 0.4, limits)).toBeCloseTo(Math.hypot(0.5, 0.8), 5);
  });
});

const hatch = {
    ...audiA3Base,
    curbMassKg: 1440,
    grossMassKg: 1515,
    payloadKg: 75,
    powerHp: 260,
    torqueNm: undefined,
    accel0100S: undefined,
    drivetrain: 'RWD',
    segment: 'Compact',
    bodyStyle: undefined,
    tireSize: '225/45 R17',
  };
  const van = { ...hatch, segment: 'Large MPV', bodyStyle: 'Van', tireSize: '185/65 R15' };
  const supercar = { ...hatch, segment: 'Exotic', bodyStyle: 'Coupé', tireSize: '305/30 R20' };

describe('kamm — Wet (0.55) and Ice (0.25) presets keep their road limits (A-11)', () => {
  it.each([
    // [name, grip, car, accel, brake, lateral]
    ['Audi A3', 0.55, audiA3Base, 0.28, 0.3, 0.27],
    ['Audi A3', 0.25, audiA3Base, 0.13, 0.14, 0.12],
    ['hatchback', 0.55, hatch, 0.42, 0.42, 0.28],
    ['hatchback', 0.25, hatch, 0.19, 0.19, 0.13],
    ['van', 0.55, van, 0.42, 0.42, 0.25],
    ['van', 0.25, van, 0.19, 0.19, 0.12],
    ['supercar', 0.55, supercar, 0.42, 0.46, 0.43],
    ['supercar', 0.25, supercar, 0.19, 0.21, 0.19],
  ])('%s at grip %f', (_name, surfaceGrip, car, accel, brake, lat) => {
    const limits = computeDynamicKammLimits({ ...car, surfaceGrip }, 'road');
    expect([limits.accelLimit, limits.brakeLimit, limits.latLimit]).toEqual([accel, brake, lat]);
  });
});

describe('kamm — competition limits (A-12)', () => {
  // Widest tyres on an exotic coupe without payload: the highest road lateral limit (0.76 G)
  const hypercar = { ...supercar, payloadKg: 0, grossMassKg: 1440, tireSize: '345/30 R20' };

  it.each([
    // [name, grip, car, accel, brake, lateral]
    ['Audi A3', 0.95, audiA3Base, 0.6, 0.65, 0.59],
    ['Audi A3', 0.55, audiA3Base, 0.35, 0.38, 0.34],
    ['Audi A3', 0.25, audiA3Base, 0.16, 0.17, 0.15],
    ['van', 0.95, van, 0.91, 0.91, 0.55],
    ['van', 0.55, van, 0.53, 0.53, 0.32],
    ['van', 0.25, van, 0.24, 0.24, 0.14],
    ['supercar', 0.95, supercar, 0.91, 0.95, 0.93],
    ['supercar', 0.55, supercar, 0.53, 0.55, 0.54],
    ['supercar', 0.25, supercar, 0.24, 0.25, 0.24],
  ] as const)('%s at grip %f', (_name, surfaceGrip, car, accel, brake, lat) => {
    const limits = computeDynamicKammLimits({ ...car, surfaceGrip }, 'competition');
    expect([limits.accelLimit, limits.brakeLimit, limits.latLimit]).toEqual([accel, brake, lat]);
  });

  it.each([
    ['Audi A3', audiA3Base],
    ['van', van],
    ['supercar', supercar],
    ['hypercar', hypercar],
  ])('%s: never below road nor above grip from 0.20 to 1.10', (_name, car) => {
    // Steps of 0.005 include grips where rounding to 2 decimals would pass the grip
    for (let step = 40; step <= 220; step++) {
      const surfaceGrip = step / 200;
      const road = computeDynamicKammLimits({ ...car, surfaceGrip }, 'road');
      const comp = computeDynamicKammLimits({ ...car, surfaceGrip }, 'competition');
      for (const key of ['accelLimit', 'brakeLimit', 'latLimit'] as const) {
        expect(comp[key], `${key} at ${surfaceGrip}`).toBeGreaterThanOrEqual(road[key]);
        expect(comp[key], `${key} at ${surfaceGrip}`).toBeLessThanOrEqual(surfaceGrip);
      }
    }
  });
});

describe('kamm — pickups take no car chassis class (issue 71)', () => {
  const chassisFactor = (segment: string, bodyStyle: string) =>
    computeDynamicKammLimits({ ...audiA3Base, segment, bodyStyle }, 'road').diagnostics.kChassis;

  it.each([
    ['Small Pickup', 'Truck'],
    ['Midsize Pickup', 'Truck'],
    ['Fullsize Pickup', 'Truck'],
    ['Heavy Duty Pickup', 'Truck'],
    ['Compact', 'Truck'],
    ['Large SUV', 'Truck'],
    ['Premium SUV', 'Truck'],
    ['Coupe Cabrio', 'Truck'],
    ['Midsize Pickup', 'Wagon (station wagon, estate, combi, touring)'],
    ['Small Pickup', ''],
  ])('%s with body "%s" has a neutral chassis factor', (segment, bodyStyle) => {
    expect(chassisFactor(segment, bodyStyle)).toBe(1);
  });

  it('leaves the chassis factor of other vehicles unchanged', () => {
    expect(chassisFactor('Midsize', 'Sedan')).toBe(1.06);
    expect(chassisFactor('Large SUV', 'SUV (Sports Utility Vehicle)')).toBe(1.06);
    expect(chassisFactor('Compact', 'Hatchback')).toBe(1.02);
    expect(chassisFactor('Small', 'Hatchback')).toBe(0.94);
  });
});
