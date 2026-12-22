/**
 * Agent worktrees live under `.claude/worktrees`; their tests are not this checkout's tests.
 * Local car models (`local-models/`) are served by the dev server and never built.
 *
 * Run:
 *   npx vitest run test/viteConfig.test.ts
 */
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { describe, expect, it } from 'vitest';
import { configDefaults } from 'vitest/config';
import config, { localModelsPlugin } from '../vite.config.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

describe('vite config', () => {
  it('excludes .claude from the tests and keeps the default exclusions', () => {
    const { test } = config as { test?: { exclude?: string[] } };
    expect(test?.exclude).toEqual([...configDefaults.exclude, '.claude/**']);
  });
});

describe('local models', () => {
  it('are served by the dev server only', async () => {
    const root = mkdtempSync(join(tmpdir(), 'local-models-'));
    const directory = join(root, 'local-models');
    mkdirSync(directory);
    writeFileSync(join(directory, 'car.glb'), 'model bytes');
    writeFileSync(join(directory, 'notes.txt'), 'private');
    writeFileSync(join(root, 'secret.glb'), 'outside');

    const plugin = localModelsPlugin(directory);
    expect(plugin.apply).toBe('serve');
    const server = await createServer({
      configFile: false,
      root,
      logLevel: 'silent',
      plugins: [plugin],
      server: { port: 0, host: '127.0.0.1' },
    });
    try {
      await server.listen();
      const { port } = server.httpServer!.address() as AddressInfo;
      const get = (path: string) => fetch(`http://127.0.0.1:${port}/local-models/${path}`);

      expect(await (await get('car.glb')).text()).toBe('model bytes');
      // Without a list the app gets an empty one
      expect(await (await get('manifest.json')).json()).toEqual({});
      writeFileSync(join(directory, 'manifest.json'), '{"25374":"car.glb"}');
      expect(await (await get('manifest.json')).json()).toEqual({ '25374': 'car.glb' });
      for (const path of ['missing.glb', 'notes.txt', '..%2Fsecret.glb', '%']) {
        expect((await get(path)).status).toBe(404);
      }
    } finally {
      await server.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('are not part of a build, even when the folder is filled', () => {
    const marker = `build-test-${process.pid}-${Date.now()}`;
    const directory = join(ROOT, 'local-models');
    const manifestFile = join(directory, 'manifest.json');
    const hadDirectory = existsSync(directory);
    const hadManifest = existsSync(manifestFile);
    const output = mkdtempSync(join(tmpdir(), 'telemetry-build-'));

    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, `${marker}.glb`), marker);
    if (!hadManifest) writeFileSync(manifestFile, JSON.stringify({ 25374: `${marker}.glb` }));
    try {
      const build = spawnSync(
        process.execPath,
        ['node_modules/vite/bin/vite.js', 'build', '--outDir', output, '--emptyOutDir'],
        // Under Vitest NODE_ENV is "test", which would make a development bundle
        { cwd: ROOT, env: { ...process.env, NODE_ENV: 'production' }, encoding: 'utf8' },
      );
      expect(build.status, build.stderr).toBe(0);

      const files = readdirSync(output, { recursive: true })
        .map(String)
        .filter((path) => statSync(join(output, path)).isFile());
      expect(files.filter((path) => path.endsWith('.glb'))).toHaveLength(8);
      for (const path of files) {
        const content = readFileSync(join(output, path), 'latin1');
        expect(path).not.toContain('local-models');
        expect(path).not.toContain(marker);
        expect(content, path).not.toContain(marker);
        // The app does not even ask for them
        expect(content, path).not.toContain('local-models');
      }
    } finally {
      rmSync(join(directory, `${marker}.glb`), { force: true });
      if (!hadManifest) rmSync(manifestFile, { force: true });
      if (!hadDirectory) rmSync(directory, { recursive: true, force: true });
      rmSync(output, { recursive: true, force: true });
    }
  }, 180_000);
});
