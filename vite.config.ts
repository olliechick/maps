import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { defineConfig, type Plugin } from 'vite';

/**
 * After the build, write the list of every app file into dist/sw.js, so the service worker
 * saves the whole app at install and works offline from the first launch. The version is a
 * hash of all the files, so each deploy gets a fresh cache and the old one is dropped.
 */
function precacheServiceWorker(): Plugin {
  return {
    name: 'precache-service-worker',
    apply: 'build',
    closeBundle() {
      const dist = 'dist';
      const files: string[] = [];
      const walk = (dir: string) => {
        for (const name of readdirSync(dir)) {
          const path = join(dir, name);
          if (statSync(path).isDirectory()) walk(path);
          else files.push(relative(dist, path));
        }
      };
      walk(dist);
      const app = files.filter((f) => f !== 'sw.js' && !f.endsWith('.map') && !f.split('/').some((p) => p.startsWith('.'))).sort();
      const hash = createHash('sha256');
      for (const f of app) hash.update(f).update(readFileSync(join(dist, f)));
      const urls = app.map((f) => (f === 'index.html' ? '/' : `/${f}`));
      const swPath = join(dist, 'sw.js');
      const sw = readFileSync(swPath, 'utf8')
        .replace("'__VERSION__'", JSON.stringify(hash.digest('hex').slice(0, 12)))
        .replace('/*__PRECACHE__*/[]', JSON.stringify(urls));
      if (sw.includes('__VERSION__') || sw.includes('__PRECACHE__')) throw new Error('sw.js placeholders not found');
      writeFileSync(swPath, sw);
    },
  };
}

export default defineConfig({
  define: { __BUILD_TIME__: JSON.stringify(new Date().toISOString()) },
  build: { target: 'es2022', sourcemap: true, chunkSizeWarningLimit: 1500 }, // MapLibre is big; it loads only on the ride screen
  plugins: [precacheServiceWorker()],
});
