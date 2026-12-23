/**
 * The C# parts of the Windows program without a window: which built-in file an address gets, which
 * links leave the program, and the loader file on disk. Needs the C# compiler of Windows, so it is
 * skipped on other systems, also in CI.
 *
 * Run:
 *   npx vitest run test/desktop/host.test.ts
 */
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { packFiles } from '../../desktop/package.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const COMPILER = join(process.env['SystemRoot'] ?? '', 'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
const ORIGIN = 'https://telemetry-sim.example';

describe.skipIf(process.platform !== 'win32' || !existsSync(COMPILER))('the Windows program', () => {
  let folder = '';
  let probe = '';

  beforeAll(() => {
    folder = mkdtempSync(join(tmpdir(), 'desktop-host-'));
    probe = join(folder, 'probe.exe');
    const sources = ['desktop/Addresses.cs', 'desktop/BuiltInFiles.cs', 'desktop/LoaderFile.cs', 'desktop/NearbyFiles.cs',
      'test/desktop/HostProbe.cs'];
    const result = spawnSync(
      COMPILER,
      ['/nologo', '/warnaserror+', `/out:${probe}`, ...sources.map((name) => join(ROOT, name))],
      { encoding: 'utf-8' },
    );
    expect(result.stdout + result.stderr).toBe('');
    writeFileSync(
      join(folder, 'app.pak'),
      packFiles(
        new Map([
          ['index.html', Buffer.from('start page')],
          ['assets/worker-1.mjs', Buffer.from('worker')],
          ['models/car.glb', Buffer.from('')],
        ]),
      ),
    );
    writeFileSync(join(folder, 'secret.txt'), 'secret');
  }, 60_000);
  afterAll(() => rmSync(folder, { recursive: true, force: true }));

  function ask(addresses: string[]): string[] {
    const result = spawnSync(probe, [join(folder, 'app.pak')], {
      cwd: folder,
      input: addresses.join('\n'),
      encoding: 'utf-8',
    });
    expect(result.stderr).toBe('');
    return result.stdout.trimEnd().split(/\r?\n/);
  }

  it('answers its own addresses from the built-in files', () => {
    expect(
      ask([`${ORIGIN}/`, `${ORIGIN}/index.html?x=1#y`, `${ORIGIN}/assets/worker-1.mjs`, `${ORIGIN}/models/car.glb`]),
    ).toEqual([
      'True|text/html; charset=utf-8 start page|',
      'True|text/html; charset=utf-8 start page|',
      'True|text/javascript; charset=utf-8 worker|',
      'True|model/gltf-binary |',
    ]);
  });

  it('knows nothing outside of them', () => {
    const paths = ['/missing', '/INDEX.html', '/secret.txt', '/../secret.txt', '/..%2fsecret.txt', '/..%5csecret.txt',
      '/assets/%2e%2e/%2e%2e/secret.txt', '/%', '/C:/Windows/win.ini', '//server/share', '/index.html%00', '/assets/'];
    expect(ask(paths.map((path) => ORIGIN + path))).toEqual(paths.map(() => 'True|404|'));
  });

  it.each([
    ['https://example.com/a?b=1', 'https://example.com/a?b=1'],
    ['https://telemetry-sim.example.evil.com/', 'https://telemetry-sim.example.evil.com/'],
    ['http://example.com/', ''],
    ['http://telemetry-sim.example/', ''],
    ['https://telemetry-sim.example:8443/', ''],
    ['https://telemetry-sim.example@evil.com/', ''],
    ['https://user:pass@example.com/', ''],
    ['file:///C:/Windows/win.ini', ''],
    ['\\\\server\\share\\a.exe', ''],
    ['ms-settings:display', ''],
    ['javascript:alert(1)', ''],
    [`blob:${ORIGIN}/1`, ''],
    ['notepad.exe', ''],
  ])('%s is not its own, and the browser gets "%s"', (address, external) => {
    expect(ask([address])).toEqual([`False|404|${external}`]);
  });

  it.each([
    ['Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.Core.dll'],
    ['microsoft.web.webview2.winforms.EXE', 'microsoft.web.webview2.winforms.EXE'],
    ['WebView2Loader.dll', 'WebView2Loader.dll'],
    ['telemetry-sim.exe.config', 'telemetry-sim.exe.config'],
    ['trip.csv', 'nothing'],
  ])('with %s beside the program it finds: %s', (name, found) => {
    const place = mkdtempSync(join(folder, 'nearby é '));
    writeFileSync(join(place, 'telemetry-sim.exe'), '');
    writeFileSync(join(place, name), '');
    const result = spawnSync(probe, ['nearby', join(place, 'telemetry-sim.exe')], { encoding: 'utf-8' });
    expect(result.stdout.trim()).toBe(found);
  });

  async function startLoader(parent: string, content: string) {
    const source = join(folder, `${content}.bin`);
    writeFileSync(source, content);
    const child = spawn(probe, ['loader', parent, source]);
    const [output] = (await once(child.stdout, 'data')) as [Buffer];
    return {
      file: join(output.toString('utf-8').trim(), 'WebView2Loader.dll'),
      async close() {
        child.stdin.end();
        await once(child, 'exit');
      },
    };
  }

  it('writes the loader, repairs a changed one, and keeps versions that run apart', async () => {
    const parent = join(folder, 'dados é', 'loader');
    const [first, twin] = await Promise.all([startLoader(parent, 'old'), startLoader(parent, 'old')]);
    expect(twin.file).toBe(first.file);
    expect(readFileSync(first.file, 'utf-8')).toBe('old');
    // Nobody can exchange it while a program uses it
    expect(() => writeFileSync(first.file, 'changed')).toThrow();

    const next = await startLoader(parent, 'new');
    expect(readFileSync(next.file, 'utf-8')).toBe('new');
    expect(existsSync(first.file)).toBe(true);
    await Promise.all([first.close(), twin.close(), next.close()]);

    writeFileSync(next.file, 'changed');
    const repaired = await startLoader(parent, 'new');
    expect(readFileSync(repaired.file, 'utf-8')).toBe('new');
    // The version that no longer runs is cleaned up, and no draft is left
    expect(readdirSync(parent)).toHaveLength(1);
    expect(readdirSync(join(repaired.file, '..'))).toEqual(['WebView2Loader.dll']);
    await repaired.close();
  }, 30_000);
});
