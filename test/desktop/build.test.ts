/**
 * Issue #94: what goes into the Windows program, and the check that nothing private does.
 *
 * Run:
 *   npx vitest run test/desktop/build.test.ts
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findFileProblems, findProgramProblems, readProgram } from '../../desktop/check.ts';
import { contentTypeOf, packFiles, unpackFiles } from '../../desktop/package.ts';
import { findWebView2, readLocalModels, readOptions } from '../../scripts/buildDesktop.ts';
import { labsisCsv } from '../audit/helpers.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
let folder = '';
beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), 'desktop-build-'));
});
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const glb = (text: string) => Buffer.from(`glTF\x02\0\0\0${text}`, 'latin1');
const published = new Map([
  ['favicon.svg', Buffer.from('<svg/>')],
  ['demo/trip.csv', Buffer.from(`# synthetic=true\n${labsisCsv(3)}`)],
  ['models/vehicles/sedan.glb', glb('generic')],
]);
const built = new Map([
  ...published,
  ['index.html', Buffer.from('<!doctype html>')],
  ['assets/index-Ab_1-x.js', Buffer.from('console.log("timestamp_ms", "elapsed_s")')],
]);
const secrets = { folders: ['D:\\work\\telemetry-sim'], modelNames: ['private_car.glb'] };
/** As a compiler puts the package between its own data. */
const program = (files: ReadonlyMap<string, Buffer>, extra: Buffer = Buffer.alloc(0)) =>
  Buffer.concat([Buffer.from('MZ code'), packFiles(files), Buffer.from('more'), extra]);

describe('the package', () => {
  it('gives every file back', () => {
    expect(unpackFiles(packFiles(built))).toEqual(new Map([...built].sort(([a], [b]) => (a < b ? -1 : 1))));
  });

  it.each(['../a.js', 'a/../b.js', '/a.js', 'a\\b.js', 'C:/a.js', 'a//b.js', '.env', 'a b.js', ''])(
    'refuses the name "%s"',
    (name) => {
      expect(() => packFiles(new Map([[name, Buffer.from('x')]]))).toThrow(/plain file name/);
    },
  );

  it.each([
    ['index.html', 'text/html; charset=utf-8'],
    ['assets/worker.js', 'text/javascript; charset=utf-8'],
    ['assets/maplibre-gl-worker.mjs', 'text/javascript; charset=utf-8'],
    ['assets/index.css', 'text/css; charset=utf-8'],
    ['assets/inter.woff2', 'font/woff2'],
    ['data/vehicles.index.json', 'application/json; charset=utf-8'],
    ['models/vehicles/sedan.GLB', 'model/gltf-binary'],
    ['favicon.svg', 'image/svg+xml'],
  ])('serves %s as %s', (path, type) => {
    expect(contentTypeOf(path)).toBe(type);
  });

  it.each(['program.exe', 'noextension', 'a.constructor'])('knows no type for %s', (path) => {
    expect(() => contentTypeOf(path)).toThrow(/content type/);
  });
});

describe('the check of the version to share', () => {
  it('accepts a build of the repository, also inside a program', () => {
    expect(findFileProblems(built, published, secrets)).toEqual([]);
    expect(findProgramProblems(program(built), published, secrets)).toEqual([]);
    expect(readProgram(program(built)).size).toBe(built.size);
  });

  it.each<[string, string | Buffer, RegExp]>([
    ['models/vehicles/other.glb', glb('x'), /not a file of the repository/],
    ['models/vehicles/sedan.glb', glb('private'), /differs/],
    ['local-models/manifest.json', '{}', /not a file of the repository/],
    ['assets/car.js', glb('hidden'), /is a car model/],
    ['demo/other.csv', labsisCsv(3), /is a CSV file/],
    ['TRIP.CSV', labsisCsv(3), /is a CSV file/],
    ['assets/chunk.js', `const trip = \`${labsisCsv(3)}\``, /contains a trip/],
    ['assets/chunk.js', '//# sourceMappingURL=data:application/json;base64,e30=', /contains a source map/],
    ['assets/chunk.js', 'fetch("/local-models/manifest.json")', /mentions the local models/],
    ['assets/chunk.js', 'load("Private_Car.glb")', /mentions the local model private_car\.glb/],
    ['assets/chunk.js', 'at C:\\\\Users\\\\somebody\\\\file.ts', /folder of a user/],
    ['assets/chunk.js', 'at c:/users/somebody/file.ts', /folder of a user/],
    ['assets/chunk.js', 'at D:/work/telemetry-sim/src/main.ts', /folder of this computer/],
  ])('refuses %s with private content', (path, content, reason) => {
    const files = new Map([...built, [path, Buffer.from(content)]]);
    const problem = expect.stringMatching(reason);
    expect(findFileProblems(files, published, secrets)).toContainEqual(problem);
    expect(findProgramProblems(program(files), published, secrets)).toContainEqual(problem);
  });

  it('refuses a source map, which cannot even be packed', () => {
    const files = new Map([...built, ['assets/index.js.map', Buffer.from('{}')]]);
    expect(findFileProblems(files, published, secrets)).toContain('assets/index.js.map: is a source map');
    expect(() => packFiles(files)).toThrow(/content type/);
  });

  it('refuses a build without one of its files', () => {
    const files = new Map(built);
    files.delete('favicon.svg');
    expect(findFileProblems(files, published, secrets)).toEqual(['favicon.svg: is missing']);
  });

  it.each<[string, Buffer, RegExp]>([
    ['a folder in the texts of .NET', Buffer.from('C:\\Users\\somebody\\x.cs', 'utf16le'), /folder of a user/],
    ['the same one byte later', Buffer.from('\0' + 'local-models', 'utf16le').subarray(1), /local models/],
    ['a model that is not packed', glb('x'), /unpacked car model/],
    ['test code', Buffer.from('TELEMETRY_SIM_TEST_', 'utf16le'), /test build/],
  ])('refuses a program with %s', (_, extra, reason) => {
    const problem = expect.stringMatching(reason);
    expect(findProgramProblems(program(built, extra), published, secrets)).toContainEqual(problem);
    expect(findProgramProblems(program(built, Buffer.concat([Buffer.from('x'), extra])), published, secrets)).toContainEqual(problem);
  });

  it('refuses a program with a second package, or with none', () => {
    expect(() => readProgram(program(built, packFiles(built)))).toThrow(/more than one/);
    expect(() => readProgram(Buffer.from('MZ'))).toThrow(/no files/);
  });
});

describe('the build script', () => {
  it('makes the personal version only when asked, and never in a workflow', () => {
    expect(readOptions([], {}).personal).toBe(false);
    expect(readOptions([], { CI: 'true' }).personal).toBe(false);
    expect(readOptions(['--personal'], {}).personal).toBe(true);
    expect(() => readOptions(['--personal'], { CI: 'true' })).toThrow(/never built by a workflow/);
    expect(() => readOptions(['--personal'], { GITHUB_ACTIONS: 'true' })).toThrow(/never built by a workflow/);
    for (const name of readdirSync(join(ROOT, '.github/workflows'))) {
      expect(readFileSync(join(ROOT, '.github/workflows', name), 'utf-8'), name).not.toMatch(
        /build:?Desktop|desktop-personal|local-models/i,
      );
    }
  });

  it('says where to get the library of Microsoft, and refuses another file', () => {
    expect(() => findWebView2(folder)).toThrow(/is missing[\s\S]*https:\/\/api\.nuget\.org\/[\s\S]*--webview2/);
    const file = join(folder, 'microsoft.web.webview2.1.0.4402.50.nupkg');
    writeFileSync(file, 'something else');
    expect(() => findWebView2(folder)).toThrow(/not the expected file/);
  });

  it('takes only the local models of the list', () => {
    expect(() => readLocalModels(folder)).toThrow(/no list of local models/);
    writeFileSync(join(folder, 'a.glb'), 'a');
    writeFileSync(join(folder, 'unused.glb'), 'b');
    const list = (value: unknown) => writeFileSync(join(folder, 'manifest.json'), JSON.stringify(value));
    list({ 1: 'a.glb', 2: 'a.glb' });
    expect([...readLocalModels(folder).keys()]).toEqual(['local-models/manifest.json', 'local-models/a.glb']);
    list({ 1: '../secret.glb' });
    expect(() => readLocalModels(folder)).toThrow(/not a plain/);
  });

  it('writes where git ignores', () => {
    const result = spawnSync('git', ['check-ignore', 'dist-desktop/telemetry-sim-personal.exe'], { cwd: ROOT });
    expect(result.status).toBe(0);
  });
});
