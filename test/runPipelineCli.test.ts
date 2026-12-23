/**
 * `scripts/runPipeline.ts`: refused files and the scoring version next to a grade.
 *
 * Run:
 *   npx vitest run test/runPipelineCli.test.ts
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { labsisCsv } from './audit/helpers.ts';

describe('runPipeline CLI', () => {
  it('reports a refused file, processes the rest and exits with an error', () => {
    const dir = mkdtempSync(join(tmpdir(), 'run-pipeline-'));
    try {
      mkdirSync(join(dir, 'tmp/csv'), { recursive: true });
      writeFileSync(join(dir, 'tmp/csv/a_refused.csv'), 'timestamp_ms;speed_kmh\n1;2');
      writeFileSync(join(dir, 'tmp/csv/b_valid.csv'), labsisCsv(20));

      const run = spawnSync(process.execPath, [resolve('scripts/runPipeline.ts')], {
        cwd: dir,
        encoding: 'utf-8',
      });

      expect(run.stderr).toMatch(/a_refused\.csv[\s\S]*separated by ";"/);
      expect(run.stdout).toContain('=== b_valid.csv ===');
      expect(run.status).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it('prints the scoring version next to a grade, and only there', () => {
    const dir = mkdtempSync(join(tmpdir(), 'run-pipeline-'));
    try {
      mkdirSync(join(dir, 'tmp/csv'), { recursive: true });
      writeFileSync(join(dir, 'tmp/csv/a_graded.csv'), labsisCsv(1600));
      writeFileSync(join(dir, 'tmp/csv/b_short.csv'), labsisCsv(20));

      const run = spawnSync(process.execPath, [resolve('scripts/runPipeline.ts')], {
        cwd: dir,
        encoding: 'utf-8',
      });

      const [graded, short] = run.stdout.split('=== b_short.csv ===');
      expect(graded).toMatch(/Score\s+: 100\/100 \(A\+.*\) \| scoring v2\.3, provisional/);
      expect(short).toContain('INSUFFICIENT DATA');
      expect(short).not.toContain('v2.3');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
