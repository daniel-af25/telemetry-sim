/**
 * Issue #93: the privacy check of the folder that is published (`scripts/checkPublicBundle.ts`).
 *
 * Run:
 *   npx vitest run test/publicBundle.test.ts
 */
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findProblems, MODEL_HASHES } from '../scripts/checkPublicBundle.ts';
import { labsisCsv } from './audit/helpers.ts';

const PUBLIC = fileURLToPath(new URL('../public', import.meta.url));
let root = '';
let site = '';

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'public-bundle-'));
  site = join(root, 'site');
  // As a build does it
  cpSync(PUBLIC, site, { recursive: true });
  mkdirSync(join(site, 'assets'));
  writeFileSync(join(site, 'index.html'), '<!doctype html>');
  writeFileSync(join(site, 'assets/index-Ab_1-x.js'), 'const columns = { time: "timestamp_ms", speed: "speed_kmh", lat: "lat" }; const at = { lat: 40, lon: -20 }');
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** The problems with one more file in the folder. */
function withFile(path: string, content = 'x'): string[] {
  const file = join(site, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
  try {
    return findProblems(site);
  } finally {
    rmSync(file);
  }
}

/** The problems with another content in a file that belongs there. */
function replaced(path: string, content: string | Buffer): string[] {
  writeFileSync(join(site, path), content);
  try {
    return findProblems(site);
  } finally {
    cpSync(join(PUBLIC, path), join(site, path));
  }
}

describe('the privacy check', () => {
  it('accepts what a build makes from the public folder', () => {
    expect(findProblems(site)).toEqual([]);
  });

  it.each([
    ['demo/session.csv', /not a known example/],
    ['SESSION.CSV', /not a known example/],
    ['models/vehicles/private_car.glb', /not one of the public ones/],
    ['models/private.gltf', /not one of the public ones/],
    ['local-models/car.glb', /private folder/],
    ['assets/tmp/notes.txt', /private folder/],
    ['assets/index-Ab_1-x.js.map', /source map/],
    ['demo/session.json', /not a file that the app needs/],
    ['.env', /not a file that the app needs/],
    ['assets/photo.png', /not a file that the app needs/],
  ])('refuses %s', (path, reason) => {
    const problems = withFile(path);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(path);
    expect(problems[0]).toMatch(reason);
  });

  it('refuses a recorded trip, a source map and the private models inside an expected file', () => {
    expect(withFile('assets/chunk.js', `const trip = \`${labsisCsv(3)}\``)).toEqual([
      expect.stringMatching(/contains a recorded trip/),
    ]);
    expect(withFile('assets/chunk.js', '//# sourceMappingURL=data:application/json;base64,e30=')).toEqual([
      expect.stringMatching(/source map/),
    ]);
    expect(withFile('assets/chunk.js', 'fetch("/local-models/manifest.json")')).toEqual([
      expect.stringMatching(/private car models/),
    ]);
  });

  it('refuses a trip as JSON, in a script, the catalog or a file with another name', () => {
    const objects = JSON.stringify([{ lat: 12.3456789, lon: -1.2345678 }]);
    const lists = JSON.stringify({ speed_kmh: [12.5, 13], heading_deg: [90] });
    const refused = [expect.stringMatching(/contains a recorded trip/)];
    for (const trip of [objects, lists]) {
      expect(withFile('assets/chunk.js', `const t = ${trip}`)).toEqual(refused);
      expect(withFile('assets/chunk.js', `const t = JSON.parse(${JSON.stringify(trip)})`)).toEqual(refused);
      expect(replaced('data/vehicles.index.json', trip)).toEqual(refused);
      expect(withFile('assets/font.woff2', `wOF2${trip}`)).toEqual(refused);
    }
  });

  it('refuses a CSV with the name of a font or a model, and another model with a public name', () => {
    expect(withFile('assets/font.woff2', labsisCsv(3))).toEqual([
      expect.stringMatching(/not a font/),
      expect.stringMatching(/contains a recorded trip/),
    ]);
    const refused = [expect.stringMatching(/sedan\.glb: not the public car model/)];
    expect(replaced('models/vehicles/sedan.glb', labsisCsv(3))).toEqual(refused);
    const other = readFileSync(join(PUBLIC, 'models/vehicles/suv.glb'));
    expect(replaced('models/vehicles/sedan.glb', other)).toEqual(refused);
  });

  it('knows exactly the models of the public manifest', () => {
    const { models } = JSON.parse(readFileSync(join(PUBLIC, 'models/manifest.json'), 'utf-8')) as { models: { file: string }[] };
    expect(Object.keys(MODEL_HASHES).sort()).toEqual(models.map(({ file }) => `models/${file}`).sort());
  });

  it('refuses an example that was changed or is missing', () => {
    const file = join(site, 'demo/made-up-trip-algarve-brisk.csv');
    appendFileSync(file, '\n');
    expect(findProblems(site)).toEqual([expect.stringMatching(/algarve-brisk\.csv: differs/)]);
    rmSync(file);
    expect(findProblems(site)).toEqual([expect.stringMatching(/algarve-brisk\.csv: is missing/)]);
    cpSync(join(PUBLIC, 'demo/made-up-trip-algarve-brisk.csv'), file);
  });

  it('refuses a folder that is not a build', () => {
    expect(findProblems(join(root, 'nothing'))).toHaveLength(1);
  });
});
