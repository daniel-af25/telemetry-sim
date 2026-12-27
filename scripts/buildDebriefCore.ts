/**
 * Packs `src/debrief/debriefCore.ts` into `dist-debrief/telemetry-core.cjs`, one file without
 * dependencies. The LABSIS trip debrief loads it from the folder it lies in.
 *
 * Run:
 *   npm run build:debrief
 *
 * Tests:
 *   npx vitest run test/debriefCore.test.ts
 */
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'vite';
import { SCORING_VERSION } from '../src/core/scoring.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const FILE_NAME = 'telemetry-core.cjs';

export async function buildDebriefCore(outDir: string, source: string): Promise<string> {
  await build({
    configFile: false,
    root: ROOT,
    logLevel: 'error',
    publicDir: false,
    build: {
      outDir,
      emptyOutDir: true,
      minify: false,
      target: 'node22',
      lib: {
        entry: resolve(ROOT, 'src/debrief/debriefCore.ts'),
        formats: ['cjs'],
        fileName: () => FILE_NAME,
      },
      rollupOptions: {
        output: {
          banner:
            `/* Made by "npm run build:debrief" in github.com/daniel-af25/telemetry-sim, commit ${source}.\n` +
            `   Scoring ${SCORING_VERSION}. Do not edit: change the source there and build it again. */`,
        },
      },
    },
  });
  return resolve(outDir, FILE_NAME);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
  const isChanged = git('status', '--porcelain', '--', 'src', 'scripts/buildDebriefCore.ts') !== '';
  const source = git('rev-parse', '--short=10', 'HEAD') + (isChanged ? ' with local changes' : '');
  console.log(await buildDebriefCore(resolve(ROOT, 'dist-debrief'), source));
}
