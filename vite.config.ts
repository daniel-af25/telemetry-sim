import { createReadStream, existsSync, statSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';
import { configDefaults, defineConfig } from 'vitest/config';

/**
 * Serves `local-models/` (private car models that git ignores) from the dev server only.
 * `public/` is never involved, so a build cannot contain them.
 */
export function localModelsPlugin(
  directory = fileURLToPath(new URL('./local-models', import.meta.url)),
): Plugin {
  return {
    name: 'local-models',
    apply: 'serve',
    configureServer(server) {
      const route = `${server.config.base.replace(/\/$/, '')}/local-models`;
      server.middlewares.use(route, (request, response) => {
        let name = '';
        try {
          name = decodeURIComponent((request.url ?? '').split('?')[0] ?? '').replace(/^\/+/, '');
        } catch {
          // A malformed address is answered as a missing file
        }
        const file = resolve(join(directory, name));
        const isModel = name.endsWith('.glb');
        const isManifest = name === 'manifest.json';

        if (file.startsWith(resolve(directory) + sep) && (isModel || isManifest)) {
          response.setHeader('Content-Type', isModel ? 'model/gltf-binary' : 'application/json');
          if (existsSync(file) && statSync(file).isFile()) {
            createReadStream(file).pipe(response);
            return;
          }
          // Without local models the app gets an empty list rather than an error
          if (isManifest) {
            response.end('{}');
            return;
          }
        }
        response.statusCode = 404;
        response.end();
      });
    },
  };
}

export default defineConfig({
  plugins: [localModelsPlugin()],
  test: {
    // Agent worktrees have their own copy of the tests
    exclude: [...configDefaults.exclude, '.claude/**'],
  },
  optimizeDeps: {
    exclude: ['maplibre-gl'],
  },
});
