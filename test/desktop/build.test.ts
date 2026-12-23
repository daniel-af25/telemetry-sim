/**
 * Issue #94: what goes into the Windows program, and the check that nothing private does.
 *
 * Run:
 *   npx vitest run test/desktop/build.test.ts
 */
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { findFileProblems, findProgramProblems, readProgram } from '../../desktop/check.ts';
import { contentTypeOf, packFiles, unpackFiles } from '../../desktop/package.ts';
import { findSourceProblems } from '../../desktop/source.ts';
import { buildShareable, buildSite, findWebView2, readLocalModels, readOptions } from '../../scripts/buildDesktop.ts';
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

describe('building the version to share', () => {
  /** Runs the build with one step replaced. */
  const build = (change: Partial<Parameters<typeof buildShareable>[0]> = {}) => {
    const done: string[] = [];
    const steps = {
      findSourceProblems: () => [],
      readPublished: () => published,
      collectFiles: () => built,
      compile: (files: ReadonlyMap<string, Uint8Array>) => {
        done.push('compiled');
        return program(files as ReadonlyMap<string, Buffer>);
      },
      ...change,
    };
    return { done, run: () => buildShareable(steps, secrets) };
  };

  it('returns the program when nothing is wrong', () => {
    expect(readProgram(build().run()).size).toBe(built.size);
  });

  it('stops before compiling when the source or the files have a problem', () => {
    const source = build({ findSourceProblems: () => ['src/main.ts: is not committed'] });
    expect(source.run).toThrow(/src\/main\.ts: is not committed/);
    const files = build({ collectFiles: () => new Map([...built, ['private.glb', glb('x')]]) });
    expect(files.run).toThrow(/private\.glb/);
    expect([...source.done, ...files.done]).toEqual([]);
  });

  it('stops when only the finished program has a problem, or the source changes meanwhile', () => {
    expect(build({ compile: () => program(built, glb('x')) }).run).toThrow(/unpacked car model/);
    let calls = 0;
    expect(build({ findSourceProblems: () => (calls++ ? ['src: changed'] : []) }).run).toThrow(/src: changed/);
  });
});

describe('the source of the version to share', () => {
  let repo = '';
  const git = (...args: string[]) => {
    const result = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], {
      cwd: repo,
      encoding: 'utf-8',
    });
    expect(result.status, result.stderr).toBe(0);
  };
  const write = (path: string, text = 'x') => writeFileSync(join(repo, path), text);

  beforeEach(() => {
    repo = mkdtempSync(join(folder, 'repo-'));
    for (const name of ['src', 'public', 'scripts', 'desktop']) mkdirSync(join(repo, name));
    for (const name of ['src/main.ts', 'index.html', 'vite.config.ts', 'package.json', 'package-lock.json']) write(name);
    write('.gitignore', '*.log\n.env\n');
    git('init', '-q');
    // The real script with all it imports
    cpSync(join(ROOT, 'desktop'), join(repo, 'desktop'), { recursive: true });
    cpSync(join(ROOT, 'scripts/buildDesktop.ts'), join(repo, 'scripts/buildDesktop.ts'));
    write('package.json', '{"type":"module"}');
    git('add', '-A');
    git('commit', '-qm', 'first');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    // Hides new files from a plain "git status"
    git('config', 'status.showUntrackedFiles', 'no');
  });

  it('is accepted when it is committed and on origin/main', () => {
    write('notes.txt');
    expect(findSourceProblems(repo)).toEqual([]);
  });

  it.each(['src/main.ts', 'index.html', 'vite.config.ts', 'package.json', 'package-lock.json', 'desktop/check.ts',
    'src/new.ts', 'public/generic.glb', 'public/hidden.log', '.env', 'desktop/New.cs'])(
    'is refused with a change in %s',
    (path) => {
      write(path, 'changed');
      expect(findSourceProblems(repo)).toEqual([`${path}: is not committed as it is`]);
    },
  );

  it('is refused when git was told to ignore changes', () => {
    git('update-index', '--assume-unchanged', 'src/main.ts');
    write('src/main.ts', 'changed');
    expect(findSourceProblems(repo)).toEqual(['src/main.ts: git does not report its changes']);
  });

  it('is refused when the commit is only local, unless that is allowed', () => {
    write('public/model.glb');
    git('add', '-A');
    git('commit', '-qm', 'local');
    expect(findSourceProblems(repo)).toEqual([expect.stringMatching(/not on origin\/main/)]);
    expect(findSourceProblems(repo, true)).toEqual([]);
    git('update-ref', '-d', 'refs/remotes/origin/main');
    expect(findSourceProblems(repo)).toHaveLength(1);
  });

  it('stops the script itself', () => {
    const run = () =>
      spawnSync(process.execPath, ['scripts/buildDesktop.ts', '--webview2', 'nowhere'], { cwd: repo, encoding: 'utf-8' });
    // Unchanged, it gets as far as the next step
    expect(run().stderr).toMatch(/library .* is missing|only be built on Windows/);
    mkdirSync(join(repo, 'dist-desktop'));
    write('dist-desktop/telemetry-sim.exe', 'older');
    write('src/main.ts', 'private');
    const stopped = run();
    expect(stopped.stderr).toMatch(/must not be built[\s\S]*src\/main\.ts: is not committed/);
    expect(stopped.status).toBe(1);
    // Nothing older is left that looks like the result
    expect(readdirSync(join(repo, 'dist-desktop'))).toEqual([]);
  });
});

describe('the build script', () => {
  it('asks for local models in the personal version, and only there', () => {
    const asks = (personal: boolean) =>
      [...buildSite(join(folder, personal ? 'personal' : 'share'), personal)].some(
        ([path, content]) => path.endsWith('.js') && content.includes('local-models/'),
      );
    expect(asks(true)).toBe(true);
    expect(asks(false)).toBe(false);
  }, 60_000);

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
