import { defineConfig } from 'vitest/config';
import fs from 'node:fs';
import path from 'node:path';

const uiRoot = path.resolve(import.meta.dirname);
// Worktrees may symlink node_modules to a checkout outside the project root;
// allow its real path so `?inline` asset imports (e.g. the scoped highlight.js
// themes in src/lib/hljs-themes.ts) pass Vite's fs check.
const nodeModulesRealPath = fs.realpathSync(path.join(uiRoot, 'node_modules'));

export default defineConfig({
  server: {
    fs: {
      allow: [uiRoot, nodeModulesRealPath, path.resolve(uiRoot, '../plugins')],
    },
  },
  resolve: {
    alias: { '@': path.resolve(import.meta.dirname, 'src') },
    // Plugin tests live outside ui/: resolve these packages to the one copy in
    // ui/node_modules so plugin and core share a single React and test runner.
    dedupe: [
      'vitest',
      '@testing-library/react',
      '@testing-library/dom',
      '@testing-library/user-event',
      '@tanstack/react-query',
      'react',
      'react-dom',
    ],
  },
  // Plugin files have no nearby tsconfig, so ask for the automatic JSX runtime.
  esbuild: { jsx: 'automatic' },
  test: {
    environment: 'jsdom',
    environmentOptions: { jsdom: { url: 'http://localhost/' } },
    include: [
      'src/**/*.vitest.{ts,tsx}',
      '../plugins/*/ui/**/*.vitest.{ts,tsx}',
    ],
    restoreMocks: true,
    setupFiles: ['src/test/setup.ts'],
  },
});
