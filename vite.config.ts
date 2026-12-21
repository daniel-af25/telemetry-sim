import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Agent worktrees have their own copy of the tests
    exclude: [...configDefaults.exclude, '.claude/**'],
  },
  optimizeDeps: {
    exclude: ['maplibre-gl'],
  },
});
