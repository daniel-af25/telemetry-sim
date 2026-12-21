/**
 * Agent worktrees live under `.claude/worktrees`; their tests are not this checkout's tests.
 *
 * Run:
 *   npx vitest run test/viteConfig.test.ts
 */
import { describe, expect, it } from 'vitest';
import { configDefaults } from 'vitest/config';
import config from '../vite.config.ts';

describe('vite config', () => {
  it('excludes .claude from the tests and keeps the default exclusions', () => {
    const { test } = config as { test?: { exclude?: string[] } };
    expect(test?.exclude).toEqual([...configDefaults.exclude, '.claude/**']);
  });
});
