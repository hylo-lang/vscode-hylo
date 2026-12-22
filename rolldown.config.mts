import { globSync } from 'node:fs';
import { defineConfig, type RolldownOptions } from 'rolldown';

/** Code running in the extension host, which provides the module `vscode`. */
const host: RolldownOptions = {
  platform: 'node',
  external: ['vscode'],
  // The other entry points of some dependencies, such as the language client's, cannot be bundled.
  resolve: { mainFields: ['module', 'main'] }
};

const output = { dir: 'out', sourcemap: true };

/**
 * Returns the bundle of the webview script at `input`, which shares no file with those of others: the
 * content security policy of a webview only lets one file in.
 */
const webview = (name: string, input: string): RolldownOptions => ({
  input: { [name]: input },
  platform: 'browser',
  output: { ...output, format: 'esm' }
});

export default defineConfig([
  {
    ...host,
    input: {
      extension: 'src/extension.ts',
      hyloDebug: 'src/debug/hyloDebug.ts'
    },
    output: { ...output, format: 'cjs', chunkFileNames: '[name].js' }
  },
  {
    ...host,
    // Mocha provides the functions declaring tests.
    input: globSync('src/test/*.test.ts'),
    output: { ...output, dir: 'out/test', format: 'cjs' }
  },
  webview('webview', 'src/webview/main.ts'),
  webview('def-use-graph', 'src/webview/def-use-graph.ts')
]);
