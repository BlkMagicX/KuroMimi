import { readFile } from 'node:fs/promises';
import { nodeResolve } from '@rollup/plugin-node-resolve';
import { babel } from '@rollup/plugin-babel';
import terser from '@rollup/plugin-terser';

const extensions = ['.ts', '.tsx', '.js'];
const destination = '../plugins/kuromimi/ui';
function bundle(input, file, name) {
  return {
    input,
    output: { file, format: 'iife', name, inlineDynamicImports: true },
    plugins: [
      nodeResolve({ browser: true, extensions }),
      babel({
        babelHelpers: 'bundled',
        extensions,
        exclude: /node_modules/,
        presets: [['solid', { delegateEvents: false }], '@babel/preset-typescript'],
      }),
      {
        name: 'panel-style',
        async load(id) {
          if (!id.endsWith('.css')) return;
          this.emitFile({ type: 'asset', fileName: 'workbench.css', source: await readFile(id) });
          return '';
        },
      },
      terser({ maxWorkers: 1 }),
    ],
  };
}
export default [
  bundle('src/main.tsx', destination + '/workbench.js', 'KuroMimiWorkbench'),
  bundle('src/panel/start.ts', destination + '/panel.js'),
  bundle('src/panel/host.ts', '../adapters/agy/plugins/kuromimi/ui/host.js', 'AgyHost'),
];
