/**
 * Unit tests for pure helpers in `src/ui/hudCanvas.ts`:
 * - Visual edge clamping on the G-G Diagram (`clampPointToCircle`).
 * - Per-wheel friction utilization and wheel-lift detection (`Fz == 0`).
 * - Plain-text session summary for the HUD and its tooltip (`formatSessionMetadata`).
 */
import { describe, expect, it } from 'vitest';
import {
  clampPointToCircle,
  computeWheelFrictionUtilization,
  formatSessionMetadata,
  hudMarginTexts,
} from '../../src/ui/hudCanvas.ts';

describe('hudCanvas — G-G clamp, Fz wheel lift & resumo da sessão', () => {
  it('mantém pontos dentro da escala e aplica clamp radial à borda para picos extremos', () => {
    const inside = clampPointToCircle(0.3, -0.4, 1.2);
    expect(inside.clamped).toBe(false);
    expect(inside.x).toBeCloseTo(0.3, 6);
    expect(inside.y).toBeCloseTo(-0.4, 6);

    const extreme = clampPointToCircle(3.0, 4.0, 1.2);
    expect(extreme.clamped).toBe(true);
    expect(Math.hypot(extreme.x, extreme.y)).toBeCloseTo(1.2, 5);
    expect(extreme.x / extreme.y).toBeCloseTo(3 / 4, 5);
  });

  it('deteta levantamento de roda (Fz == 0) e calcula utilização de atrito em piso molhado/seco', () => {
    const lifted = computeWheelFrictionUtilization(0, 0, 5.0, 0.95);
    expect(lifted.isLifted).toBe(true);
    expect(lifted.ratio).toBe(0);

    const loaded = computeWheelFrictionUtilization(4200, 0, 0.55 * 9.80665, 0.55);
    expect(loaded.isLifted).toBe(false);
    expect(loaded.ratio).toBeCloseTo(1.0, 4);
  });

  it('mantém o texto original: "A & B" não aparece como "A &amp; B"', () => {
    const summary = formatSessionMetadata({
      sessionId: 'TRIP_1',
      driverName: 'A & B',
      vehicleName: 'Audi "RS3" <Sportback>',
      metadata: { track: 'Braga', weather: 'dry', ignored: 'third' },
    });

    expect(summary).toBe('TRIP_1 · A & B · Audi "RS3" <Sportback> · track=Braga · weather=dry');
  });
});

describe('hudMarginTexts', () => {
  const summary = {
    isSufficientData: true,
    finalScore: 100,
    grade: 'A+',
    scoringVersion: 'v2.3',
  } as const;

  it('puts the interval beside the grade, and the rest in the tooltips', () => {
    const texts = hudMarginTexts(summary, {
      status: 'ready',
      result: {
        score: 100,
        interval: { low: 97, high: 100 },
        pillars: [{ low: 94, high: 100 }],
        gradeProbabilities: [{ grade: 'A+', probability: 1 }],
        mainSource: 'tilt',
        repetitions: 400,
      },
    });
    expect(texts.badge).toBe('100 (97 to 100) · A+');
    expect(texts.title).toContain('score between 97 and 100');
    expect(texts.pillarTitles).toEqual(['Margin of error (90%): 94 to 100']);
  });

  it('shows the grade alone while the margin is calculated', () => {
    const texts = hudMarginTexts(summary, { status: 'calculating' });
    expect(texts).toEqual({
      badge: '100/100 (A+)',
      title: 'Calculating the margin of error…',
      pillarTitles: [],
    });
  });
});
