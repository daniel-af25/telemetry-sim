/**
 * Issue #78: the exported report (`src/ui/reportHtml.ts`).
 *
 * Run:
 *   npx vitest run test/ui/reportHtml.test.ts
 */
import { describe, expect, it } from 'vitest';
import {
  buildReportData,
  DEFAULT_HIDDEN_RANGE,
  DEFAULT_REPORT_OPTIONS,
  findShownPieces,
  type ReportOptions,
  type ReportSource,
} from '../../src/core/reportData.ts';
import { renderReportHtml, REPORT_FILE_NAME } from '../../src/ui/reportHtml.ts';
import { BASE_MS } from '../audit/helpers.ts';
import { DRIVER, HOME, makeReportSource, SESSION } from '../fixtures/reportTrips.ts';

function render(source: ReportSource, options: ReportOptions = DEFAULT_REPORT_OPTIONS): string {
  return renderReportHtml(buildReportData(source, options, 'UTC'));
}

const OPEN: ReportOptions = { hidden: null, showDriver: true };
const source = makeReportSource();
const file = render(source);

/** The coordinate cut off and rounded to 3 to 7 decimals, with a point or a comma. */
function coordinateForms(value: number): string[] {
  const forms = [3, 4, 5, 6, 7].flatMap((digits) => {
    const cut = Math.trunc(Math.abs(value) * 10 ** digits) / 10 ** digits;
    return [Math.abs(value).toFixed(digits), cut.toFixed(digits)];
  });
  return forms.flatMap((form) => [form, form.replace('.', ','), form.replace('.', '')]);
}

describe('a protected file', () => {
  it('has no coordinate of the trip in any form', () => {
    const { lat, lon, length } = source.track;
    const forms = new Set([HOME.lat, HOME.lon].flatMap(coordinateForms));
    for (let row = 0; row < length; row++) {
      for (const form of [...coordinateForms(lat[row]!), ...coordinateForms(lon[row]!)]) {
        forms.add(form);
      }
    }
    expect([...forms].filter((form) => file.includes(form))).toEqual([]);
  });

  it('has no number that is precise enough for a coordinate, also with an added offset', () => {
    const page = file.replace(/<style>.*<\/style>/, '').replace(/#[0-9a-f]{3,6}\b/g, '');
    const numbers = page.match(/\d+(?:[.,]\d+)?/g) ?? [];
    expect(numbers.length).toBeGreaterThan(1000);
    expect(numbers.filter((number) => /[.,]\d{3}|\d{5}/.test(number))).toEqual([]);
    // One decimal of a degree is 11 km
    const drawings = page.match(/<svg.*?<\/svg>/g)!.join('').replace(/>[^<]*</g, '><');
    expect(drawings.match(/\d\.\d{2}/g)).toBeNull();
  });

  it('has no local metres of the hidden places', () => {
    const { track } = source;
    const pieces = findShownPieces(track, DEFAULT_HIDDEN_RANGE);
    const isShown = (row: number) => pieces.some(({ start, end }) => row >= start && row <= end);
    const numbers = new Set(file.match(/\d+(?:[.,]\d+)?/g)?.map((text) => text.replace(',', '.')));
    // Only the far end has metres that no drawing of 700 by 300 units has by chance
    const hiddenMetres = Array.from({ length: track.length }, (_, row) => row)
      .filter((row) => !isShown(row))
      .flatMap((row) => [track.x[row]!, track.y[row]!, track.distM[row]!])
      .filter((metres) => Math.abs(metres) > 1000);
    expect(hiddenMetres.length).toBeGreaterThan(100);
    const found = hiddenMetres
      .flatMap((metres) => [0, 1, 2, 3].map((digits) => Math.abs(metres).toFixed(digits)))
      .filter((form) => numbers.has(form));
    expect(found).toEqual([]);
  });

  it('has no name, session, time of day, or value from near the ends', () => {
    for (const secret of ['Zulmira', 'Marcador', 'Filhos', SESSION, '172131', String(BASE_MS)]) {
      expect(file).not.toContain(secret);
    }
    // 17:21 UTC
    expect(file).not.toMatch(/17:21|17h21/);
    // As a value: a drawing may have a 97 among its positions
    expect(file).not.toMatch(/>97<|0,91/);
    // The exact totals of the whole trip
    expect(file).not.toContain(source.summary.totalDistanceKm.toFixed(2).replace('.', ','));
    // Without protection they are there, so the checks above can fail
    const open = render(source, OPEN);
    for (const shown of ['Zulmira', '17:21', '0,91']) expect(open).toContain(shown);
    expect(REPORT_FILE_NAME).toBe('relatorio-viagem.html');
  });

  it('has nothing hidden in it: no comments, scripts, tooltips, data or requests', () => {
    expect(file).not.toMatch(/<!--|<script|<title>[^<]*<\/title>.*<title|data-|\shidden|display:none/);
    expect(file).not.toMatch(/<desc|<metadata|<a |<img|<link|<iframe|url\(|@import|https?:|\son\w+=/);
    expect(file).toContain(`content="default-src 'none'; style-src 'unsafe-inline'"`);
  });

  it('says what is hidden and that the values are of the shown part', () => {
    expect(file).toContain('O percurso desenhado fica a pelo menos 200 m');
    expect(file).toContain('são só da parte mostrada');
    expect(file).toContain('cerca de ');
  });
});

describe('the content', () => {
  it('has every part of the report', () => {
    for (const part of [
      `${source.summary.finalScore}<small>/100`,
      `versão ${source.summary.scoringVersion} · provisória`,
      'Estabilidade em curva',
      'Limites do carro (estrada)',
      'Velocidade máxima',
      'Desenho do percurso',
      'Velocidade e aderência usada',
      'Diagrama G-G',
      'Massa em vazio: 1400 kg (carro selecionado)',
      'Qualidade dos dados',
      'Incidentes',
    ]) {
      expect(file).toContain(part);
    }
    expect(file).not.toMatch(/NaN|Infinity|undefined|null/);
  });

  it('draws the grip use as a percentage of the limit', () => {
    // The hardest brake of the shown part goes over the limit, so the axis does too
    const top = Math.max(...buildReportData(source, DEFAULT_REPORT_OPTIONS).shown!.chart.grip.map(Number));
    expect(top).toBeGreaterThan(1);
    expect(file).toContain('>150%</text>');
    const [, line = ''] = file.split('Aderência usada (% do limite)')[1]!.match(/d="([^"]+)" fill="none" stroke="#1c5cab"/)!;
    const heights = [...line.matchAll(/[ML][\d.]+ ([\d.]+)/g)].map(([, y]) => Number(y));
    // The plot is 80 units high and ends at 232
    expect(Math.min(...heights)).toBeCloseTo(232 - (80 * top) / 1.5, 0);
  });

  it('escapes the text of the CSV', () => {
    const vehicleSpecs = { ...source.vehicleSpecs, name: '<img src=x onerror=alert(1)>' };
    const open = render({ ...source, vehicleSpecs }, OPEN);
    expect(open).toContain('Zulmira &lt;b&gt;&quot;Marcador&quot;&lt;/b&gt; &amp; Filhos');
    expect(open).not.toContain(DRIVER);
    expect(open).not.toContain('<img');
  });

  it('shortens very long names', () => {
    const vehicleSpecs = { ...source.vehicleSpecs, name: 'C'.repeat(500) };
    const open = render({ ...source, vehicleSpecs, driverName: 'D'.repeat(500) }, OPEN);
    expect(open).not.toMatch(/C{91}|D{91}/);
  });

  it('says clearly that it is not protected', () => {
    expect(render(source, OPEN)).toContain('Sem proteção do percurso');
    expect(file).not.toContain('Sem proteção do percurso');
  });
});

describe('many incidents', () => {
  const many = render(
    makeReportSource({
      rowAt: (i) => (i > 1400 && i < 2150 && i % 12 === 0 ? { accel_lon_comp_g: -0.8 } : {}),
    }),
  );

  it('says that the list is shortened and how many are missing', () => {
    const [, missing] = many.match(/Lista encurtada: 24 de \d+ incidentes\. Faltam (\d+)/) ?? [];
    expect(Number(missing)).toBeGreaterThan(10);
    expect(file).not.toContain('Lista encurtada');
  });

  it('keeps the numbers on the timeline apart and inside the drawing', () => {
    const chart = many.match(/<svg[^>]*aria-label="Velocidade e.*?<\/svg>/)![0];
    const dots = [...chart.matchAll(/<circle cx="([\d.]+)" cy="([\d.]+)"/g)].map(
      ([, x, y]) => [Number(x), Number(y)] as const,
    );
    expect(dots).toHaveLength(24);
    dots.forEach(([x, y], i) => {
      expect(x).toBeLessThanOrEqual(692);
      for (const [ox, oy] of dots.slice(i + 1)) {
        expect(Math.hypot(ox - x, oy - y)).toBeGreaterThan(15);
      }
    });
  });
});

describe('unusual trips', () => {
  it('says why there is no grade', () => {
    const broken = render(
      makeReportSource({ rowAt: (i) => (i > 1000 && i < 1200 ? { accel_x_raw_g: '' } : {}) }),
    );
    expect(broken).toContain('Esta viagem não tem nota: leituras do IMU em falta.');
    expect(broken).not.toContain('/100');
    expect(broken).toContain('Diagrama G-G');
  });

  it('gives a very short trip a page without its route', () => {
    const short = render(makeReportSource({ rows: 200 }));
    expect(short).toContain('demasiado curta para mostrar');
    expect(short).not.toContain('Desenho do percurso');
    expect(short.match(/class="page"/g)).toHaveLength(1);
  });

  it('writes the reasons of a protected report without numbers of the whole trip', () => {
    const tunnel = makeReportSource({
      rowAt: (i) => (i > 1000 && i < 1250 ? { lat: '', lon: '', speed_kmh: 0 } : {}),
    });
    expect(render(tunnel)).toContain('Houve uma falha de GPS longa.');
    expect(render(tunnel)).toContain('posição estimada');
    expect(render(tunnel)).not.toMatch(/Falha de GPS de|% das linhas/);
    expect(render(tunnel, OPEN)).toMatch(/Falha de GPS de 49,8 s seguidos/);
  });
});

describe('the margin of the grade', () => {
  const uncertainty = {
    score: source.summary.finalScore,
    interval: { low: 81, high: 97 },
    pillars: source.pillars.map(() => ({ low: 63, high: 99 })),
    gradeProbabilities: [{ grade: 'A' as const, probability: 0.73 }],
    mainSource: 'tilt' as const,
    repetitions: 400,
  };

  it('is shown with its meaning, and without exact details in a protected report', () => {
    const margin = render({ ...source, uncertainty });
    expect(margin).toContain('margem: 81 a 97');
    expect(margin).toContain('continua provisória');
    expect(margin).not.toContain('63 a 99');
    expect(margin).not.toContain('A 73%');
    const open = render({ ...source, uncertainty }, OPEN);
    expect(open).toContain('63 a 99');
    expect(open).toContain('A 73%');
  });

  it('is missing until it is calculated, and without a grade', () => {
    expect(file).toContain('ainda não foi calculada');
    const summary = { ...source.summary, isSufficientData: false };
    expect(render({ ...source, uncertainty, summary })).not.toContain('margem');
  });
});
