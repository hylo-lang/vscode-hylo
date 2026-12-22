import { defineConfig } from 'vitest/config';

export default defineConfig({
  // The tests in `src/test` need a running editor; see `.vscode-test.mjs`.
  test: { include: ['src/**/*.test.ts'], exclude: ['src/test/**'] }
});
