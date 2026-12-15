import { defineConfig } from 'vite';

export default defineConfig({
  build: { target: 'es2022', sourcemap: true, chunkSizeWarningLimit: 1500 }, // MapLibre is big; it loads only on the ride screen
});
