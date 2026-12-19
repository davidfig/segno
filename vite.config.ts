import { defineConfig } from 'vite'

export default defineConfig({
  // Verovio ships its WebAssembly inside one large ES module; pre-bundling it only slows the dev server down.
  optimizeDeps: { exclude: ['verovio'] },
  build: { target: 'es2022', chunkSizeWarningLimit: 9000 },
  // the layout worker (src/layout/verovio-worker.ts) imports Verovio as a module
  worker: { format: 'es' },
  // the remote-control relay (worker/index.ts) runs under `pnpm relay` (wrangler dev) in development
  server: {
    proxy: {
      '/remote': { target: 'http://localhost:8787', ws: true },
      '/mcp': { target: 'http://localhost:8787' },
    },
  },
})
