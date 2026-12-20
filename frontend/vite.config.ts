import { defineConfig } from 'vite';
import { resolve } from 'node:path';

export default defineConfig({
  esbuild: {
    jsx: 'automatic',
    jsxImportSource: 'preact',
  },
  build: {
    outDir: resolve(__dirname, '../plugins/kuromimi/ui'),
    emptyOutDir: false,
    cssCodeSplit: false,
    sourcemap: false,
    minify: 'esbuild',
    lib: {
      entry: resolve(__dirname, 'src/main.tsx'),
      name: 'KuroMimiWorkbench',
      formats: ['iife'],
      fileName: () => 'workbench.js',
    },
    rollupOptions: {
      output: {
        assetFileNames: (assetInfo) => {
          if (assetInfo.name && assetInfo.name.endsWith('.css')) {
            return 'workbench.css';
          }
          return '[name][extname]';
        },
      },
    },
  },
});
