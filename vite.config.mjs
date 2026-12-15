import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const STANDARD_CHUNK_BUDGET = 600_000;
const PLOTLY_CHUNK_BUDGET = 2_800_000;

function enforceChunkBudgets() {
  return {
    name: 'enforce-chunk-budgets',
    generateBundle(_options, bundle) {
      for (const output of Object.values(bundle)) {
        if (output.type !== 'chunk') continue;
        const mapModule = Object.keys(output.modules).find(id =>
          /node_modules[\\/](?:maplibre-gl|@plotly[\\/]mapbox-gl)[\\/]/.test(id)
          && !id.endsWith('.css')
        );
        if (mapModule) this.error(`Geographic map code must not enter the scientific chart bundle: ${mapModule}`);
        const isLazyPlotlyRenderer = output.name === 'PlotlyRenderer';
        const budget = isLazyPlotlyRenderer ? PLOTLY_CHUNK_BUDGET : STANDARD_CHUNK_BUDGET;
        if (output.code.length > budget) {
          this.error(
            `${output.fileName} is ${output.code.length} bytes; budget is ${budget} bytes.`
          );
        }
      }
    },
  };
}

// Write .br and .gz copies of the larger text assets once at build time, so
// the server can send them without compressing on every request
// (backend/staticAssets.js). Skipped for the desktop build, which is served
// over loopback.
function precompressAssets() {
  let outDir = 'dist';
  return {
    name: 'precompress-assets',
    apply: 'build',
    configResolved(config) { outDir = path.resolve(config.root, config.build.outDir); },
    closeBundle() {
      if (process.env.CAIRN_SKIP_PRECOMPRESS === '1') return;
      const assets = path.join(outDir, 'assets');
      if (!fs.existsSync(assets)) return;
      for (const name of fs.readdirSync(assets)) {
        if (!/\.(?:js|css|svg|json|wasm)$/.test(name)) continue;
        const file = path.join(assets, name);
        const source = fs.readFileSync(file);
        if (source.length < 1024) continue;
        fs.writeFileSync(file + '.br', zlib.brotliCompressSync(source, {
          params: {
            [zlib.constants.BROTLI_PARAM_QUALITY]: 11,
            [zlib.constants.BROTLI_PARAM_SIZE_HINT]: source.length,
          },
        }));
        fs.writeFileSync(file + '.gz', zlib.gzipSync(source, { level: 9 }));
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), enforceChunkBudgets(), precompressAssets()],
  resolve: {
    alias: {
      buffer: 'buffer/',
      // gl-text asks for plain regl, which would ship a second WebGL library
      // beside Plotly's own fork. Plotly always hands gl-text its regl instance,
      // so both resolve to the one copy.
      regl: '@plotly/regl',
    },
  },
  define: { global: 'globalThis' },
  base: './',
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        // The API server's port (PORT, default 3000).
        target: `http://localhost:${/^\d{2,5}$/.test(process.env.PORT || '') ? process.env.PORT : 3000}`,
        changeOrigin: true
      }
    },
    watch: {
      ignored: ['**/r-backend/**']
    }
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        // Keep the editor libraries independently cacheable as notebook tools
        // grow. This dependency is loaded with the lazy document workspace.
        manualChunks(id) {
          if (/node_modules[\\/](?:@codemirror|@lezer|style-mod|w3c-keyname|crelt)[\\/]/.test(id)) return 'notebook-editor';
        },
      },
    },
    // Plotly is intentionally isolated behind a dynamic import and has its own
    // stricter named budget above. Vite's global warning threshold can therefore
    // acknowledge that one lazy scientific-visualization vendor chunk without
    // hiding growth in the application or page chunks.
    chunkSizeWarningLimit: PLOTLY_CHUNK_BUDGET / 1000,
  }
});
