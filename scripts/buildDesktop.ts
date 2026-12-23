/**
 * Builds the app as one Windows program that needs no installation and no internet. Runs on Windows
 * only, with the C# compiler that is part of Windows, and downloads nothing.
 *
 * Usage:
 *   node scripts/buildDesktop.ts              # telemetry-sim.exe, to share
 *   node scripts/buildDesktop.ts --personal   # also telemetry-sim-personal.exe, with local-models/
 *
 * Options:
 *   --webview2 <folder>       with Microsoft's WebView2 package (default: tmp/webview2)
 *   --local-models <folder>   the private models of the personal version (default: local-models)
 *   --allow-unpublished       share a commit that is not on origin/main yet
 *   --test                    programs for automatic checks, in dist-desktop/test (see desktop/TestHooks.cs)
 *
 * The programs go to dist-desktop/, which git ignores. The one to share is only built from committed
 * and published files (desktop/source.ts), and checked by desktop/check.ts before it gets its name. The
 * personal version and test builds may be built from any state.
 *
 * Tests:
 *   npx vitest run test/desktop
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { findFileProblems, findProgramProblems, readProgram, type Secrets } from '../desktop/check.ts';
import { type Files, packFiles } from '../desktop/package.ts';
import { findSourceProblems } from '../desktop/source.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const OUTPUT = join(ROOT, 'dist-desktop');
const WINDOWS = process.env['SystemRoot'] ?? 'C:\\Windows';

const WEBVIEW2 = {
  version: '1.0.4402.50',
  file: 'microsoft.web.webview2.1.0.4402.50.nupkg',
  sha256: 'ce932a5fc2e49a050839434eec3d31f8ff0b7cb8e2ffcc79cb541b256f4b1f2b',
  url: 'https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/1.0.4402.50/microsoft.web.webview2.1.0.4402.50.nupkg',
};
const CORE = 'lib/net462/Microsoft.Web.WebView2.Core.dll';
const WINFORMS = 'lib/net462/Microsoft.Web.WebView2.WinForms.dll';
const LOADER = 'runtimes/win-x64/native/WebView2Loader.dll';
const LICENSES = ['LICENSE.txt', 'NOTICE.txt'];

function run(command: string, args: string[], options: { env?: NodeJS.ProcessEnv } = {}): string {
  const result = spawnSync(command, args, { cwd: ROOT, encoding: 'utf-8', windowsHide: true, ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} ended with ${result.status}:\n${result.stdout}${result.stderr}`);
  }
  return result.stdout;
}

/** All files below a folder, named as in an address: `folder/file.ext`. */
function readFolder(folder: string): Map<string, Buffer> {
  const names = readdirSync(folder, { recursive: true, encoding: 'utf-8' });
  return new Map(
    names
      .filter((name) => statSync(join(folder, name)).isFile())
      .map((name) => [name.replaceAll('\\', '/'), readFileSync(join(folder, name))]),
  );
}

/** The checked package of Microsoft in a folder. */
export function findWebView2(folder: string): string {
  const file = join(folder, WEBVIEW2.file);
  if (!existsSync(file)) {
    throw new Error(
      `Microsoft's WebView2 library ${WEBVIEW2.version} is missing: ${file}\n` +
        `Download it from ${WEBVIEW2.url}\n` +
        `save it as ${WEBVIEW2.file}, and name its folder with --webview2 <folder>.`,
    );
  }
  const sha256 = createHash('sha256').update(readFileSync(file)).digest('hex');
  if (sha256 !== WEBVIEW2.sha256) {
    throw new Error(`${file} is not the expected file.\n  expected SHA-256 ${WEBVIEW2.sha256}\n  found    SHA-256 ${sha256}`);
  }
  return file;
}

/** Unpacks the few files that are needed. Returns their folder. */
function unpackWebView2(file: string): string {
  const target = join(OUTPUT, 'work', 'webview2');
  mkdirSync(target, { recursive: true });
  // The tar of Windows, which reads zip files. Another one may come first in the PATH
  run(join(WINDOWS, 'System32', 'tar.exe'), ['-xf', file, '-C', target, CORE, WINFORMS, LOADER, ...LICENSES]);
  return target;
}

/** The list of the local models and the files it names, as the app asks for them. */
export function readLocalModels(folder: string): Map<string, Buffer> {
  const manifestFile = join(folder, 'manifest.json');
  if (!existsSync(manifestFile)) throw new Error(`There is no list of local models: ${manifestFile}`);
  const manifest = readFileSync(manifestFile);
  const names = new Set(Object.values(JSON.parse(manifest.toString('utf-8')) as Record<string, string>));
  const files = new Map([['local-models/manifest.json', manifest]]);
  for (const name of names) {
    if (!/^[\w-][\w.-]*\.glb$/.test(name)) throw new Error(`${manifestFile}: "${name}" is not a plain .glb name`);
    files.set(`local-models/${name}`, readFileSync(join(folder, name)));
  }
  return files;
}

/** The web build of one version, without the local models themselves. */
export function buildSite(work: string, personal: boolean): Map<string, Buffer> {
  const site = join(work, 'site');
  run(
    process.execPath,
    // src/main.ts asks for local models only in this mode
    ['node_modules/vite/bin/vite.js', 'build', '--outDir', site, '--emptyOutDir', '--base', '/',
      ...(personal ? ['--mode', 'desktop-personal'] : [])],
    { env: { ...process.env, NODE_ENV: 'production' } },
  );
  return readFolder(site);
}

function assemblyInfo(title: string): string {
  const { version } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf-8')) as { version: string };
  const commit = run('git', ['rev-parse', '--short', 'HEAD']).trim();
  const changed = run('git', ['status', '--porcelain', '--untracked-files=no']).trim() ? ', changed' : '';
  const attributes = {
    AssemblyTitle: title,
    AssemblyProduct: title,
    AssemblyDescription: 'Replays and grades recorded car trips',
    AssemblyCopyright: '\u00a9 2026 Daniel Afonso, MIT License',
    AssemblyVersion: `${version}.0`,
    AssemblyFileVersion: `${version}.0`,
    AssemblyInformationalVersion: `${version} (${commit}${changed})`,
  };
  return Object.entries(attributes)
    .map(([name, value]) => `[assembly: System.Reflection.${name}(${JSON.stringify(value)})]\n`)
    .join('');
}

function compile(
  program: string,
  webView2: string,
  files: Files,
  options: { personal: boolean; test: boolean },
): Buffer {
  const work = dirname(program);
  const title = options.personal ? 'telemetry-sim (personal, do not share)' : 'telemetry-sim';
  const pack = join(work, 'app.pak');
  const info = join(work, 'AssemblyInfo.cs');
  writeFileSync(pack, packFiles(files));
  writeFileSync(info, assemblyInfo(title));

  const compiler = join(WINDOWS, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  if (!existsSync(compiler)) throw new Error(`The C# compiler of Windows is missing: ${compiler}`);
  const defines = [options.personal && 'PERSONAL', options.test && 'TEST_BUILD'].filter((name) => name);
  const sources = readdirSync(join(ROOT, 'desktop')).filter((name) => name.endsWith('.cs'));
  run(compiler, [
    '/nologo', '/noconfig', '/target:winexe', '/platform:x64', '/optimize+', '/warnaserror+', '/codepage:65001',
    '/utf8output', `/out:${program}`,
    ...(defines.length ? [`/define:${defines.join(';')}`] : []),
    `/win32icon:${join(ROOT, 'desktop', 'app.ico')}`,
    `/win32manifest:${join(ROOT, 'desktop', 'app.manifest')}`,
    ...['System.dll', 'System.Core.dll', 'System.Drawing.dll', 'System.Windows.Forms.dll',
      join(webView2, CORE), join(webView2, WINFORMS)].map((name) => `/reference:${name}`),
    `/resource:${pack},app.pak`,
    `/resource:${join(ROOT, 'desktop', 'app.ico')},app.ico`,
    ...[CORE, WINFORMS, LOADER].map((name) => `/resource:${join(webView2, name)},${name.split('/').at(-1)}`),
    ...sources.map((name) => join(ROOT, 'desktop', name)),
    info,
  ]);
  return readFileSync(program);
}

function stopOn(problems: string[]): void {
  if (problems.length === 0) return;
  throw new Error(`The version to share must not be built like this:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
}

export interface ShareableSteps {
  findSourceProblems(): string[];
  /** The files that must be in the program without a change. */
  readPublished(): Files;
  collectFiles(): Files;
  compile(files: Files): Buffer;
}

/** The program to share, or an error when anything in it or in its source could be private. */
export function buildShareable(steps: ShareableSteps, secrets: Secrets): Buffer {
  stopOn(steps.findSourceProblems());
  const published = steps.readPublished();
  const files = steps.collectFiles();
  stopOn(findFileProblems(files, published, secrets));
  const program = steps.compile(files);
  stopOn(findProgramProblems(program, published, secrets));
  // Something may have been edited during the build
  stopOn(steps.findSourceProblems());
  return program;
}

export function readOptions(args: string[], env: NodeJS.ProcessEnv) {
  const { values } = parseArgs({
    args,
    options: {
      personal: { type: 'boolean', default: false },
      test: { type: 'boolean', default: false },
      'allow-unpublished': { type: 'boolean', default: false },
      webview2: { type: 'string', default: join(ROOT, 'tmp', 'webview2') },
      'local-models': { type: 'string', default: join(ROOT, 'local-models') },
    },
  });
  if (values.personal && (env['CI'] || env['GITHUB_ACTIONS'])) {
    throw new Error('The personal version is never built by a workflow');
  }
  return values;
}

function main(): void {
  const values = readOptions(process.argv.slice(2), process.env);
  const target = values.test ? join(OUTPUT, 'test') : OUTPUT;
  const variants = values.personal ? [true, false] : [false];
  const programOf = (personal: boolean): string =>
    join(target, `telemetry-sim${personal ? '-personal' : ''}${values.test ? '-test' : ''}.exe`);
  // A build that fails must not leave an older program that looks like its result
  for (const personal of variants) rmSync(programOf(personal), { force: true });

  const sourceProblems = () => findSourceProblems(ROOT, values['allow-unpublished']);
  if (!values.test && !values.personal) stopOn(sourceProblems());
  if (process.platform !== 'win32') throw new Error('The Windows program can only be built on Windows');

  const localModels = resolve(values['local-models']);
  const webView2 = unpackWebView2(findWebView2(resolve(values.webview2)));
  const licenses = new Map(
    LICENSES.map((name) => [`licenses/WebView2-${name}`, readFileSync(join(webView2, name))]),
  );
  const secrets: Secrets = {
    folders: [homedir(), ROOT],
    modelNames: existsSync(localModels) ? readdirSync(localModels).filter((name) => name.endsWith('.glb')) : [],
  };

  for (const personal of variants) {
    const work = join(OUTPUT, 'work', personal ? 'personal' : 'share');
    mkdirSync(work, { recursive: true });
    // Windows shows this name in the file properties
    const draft = join(work, basename(programOf(personal)));
    const collectFiles = () =>
      new Map([...buildSite(work, personal), ...licenses, ...(personal ? readLocalModels(localModels) : [])]);
    const compileFiles = (files: Files) => compile(draft, webView2, files, { personal, test: values.test });

    let program: Buffer;
    let note: string;
    if (personal) {
      program = compileFiles(collectFiles());
      note = 'PERSONAL: contains private car models. Do not share it.';
    } else if (values.test) {
      program = compileFiles(collectFiles());
      note = 'TEST BUILD: not checked. Do not share it.';
    } else {
      const readPublished = () => new Map([...readFolder(join(ROOT, 'public')), ...licenses]);
      const steps = { findSourceProblems: sourceProblems, readPublished, collectFiles, compile: compileFiles };
      program = buildShareable(steps, secrets);
      note = 'Checked: made only from committed files, nothing private in it.';
    }
    const count = readProgram(program).size;

    mkdirSync(target, { recursive: true });
    renameSync(draft, programOf(personal));
    const sha256 = createHash('sha256').update(program).digest('hex');
    console.log(
      `${programOf(personal)}\n  ${(program.length / 1e6).toFixed(1)} MB, ${count} files, SHA-256 ${sha256}\n  ${note}`,
    );
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
