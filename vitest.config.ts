import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      'vocal-stack/text': fileURLToPath(new URL('./src/text/index.ts', import.meta.url)),
      'vocal-stack/turn': fileURLToPath(new URL('./src/turn/index.ts', import.meta.url)),
      'vocal-stack/testing': fileURLToPath(new URL('./src/testing/index.ts', import.meta.url)),
    },
  },
  test: {
    globals: true,
    environment: 'node',
    exclude: [
      'tests/browser/**',
      'examples/browser-playback/**',
      '**/node_modules/**',
      '**/dist/**',
    ],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html', 'lcov'],
      exclude: [
        'node_modules/',
        'dist/',
        'examples/',
        'recipes/**',
        'stackblitz-demos/',
        'tests/**',
        '**/*.test.ts',
        '**/*.config.ts',
        '**/types.ts',
        'src/index.ts',
      ],
      thresholds: {
        lines: 90,
        functions: 90,
        branches: 85,
        statements: 90,
      },
    },
    mockReset: true,
    restoreMocks: true,
  },
});
