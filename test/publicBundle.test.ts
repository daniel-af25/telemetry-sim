/**
 * Issue #93: the privacy check of the folder that is published (`scripts/checkPublicBundle.ts`).
 *
 * Run:
 *   npx vitest run test/publicBundle.test.ts
 */
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findProblems } from '../scripts/checkPublicBundle.ts';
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
  writeFileSync(join(site, 'assets/index-Ab_1-x.js'), 'console.log("timestamp_ms", "elapsed_s")');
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

describe('the privacy check', () => {
  it('accepts what a build makes from the public folder', () => {
    expect(findProblems(site)).toEqual([]);
  });

  it.each([
    ['demo/session.csv', /not a known example/],
    ['SESSION.CSV', /not a known example/],
    ['models/vehicles/private_car.glb', /not in the public manifest/],
    ['models/private.gltf', /not in the public manifest/],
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
