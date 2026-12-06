import { defineConfig } from 'vite'

export default defineConfig({
  // Verovio ships its WebAssembly inside one large ES module; pre-bundling it only slows the dev server down.
  optimizeDeps: { exclude: ['verovio'] },
  build: { target: 'es2022', chunkSizeWarningLimit: 9000 },
  // the layout worker (src/layout/verovio-worker.ts) imports Verovio as a module
  worker: { format: 'es' },
})
