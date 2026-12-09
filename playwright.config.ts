import { fileURLToPath } from 'node:url';
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/browser',
  reporter: 'line',
  webServer: [
    {
      command: 'vite --config tests/browser/vite.config.ts --host 127.0.0.1 --port 4173',
      url: 'http://127.0.0.1:4173',
      reuseExistingServer: false,
    },
    {
      command: 'npm ci --prefer-offline --no-fund && npm run build && node dist/server.js',
      cwd: fileURLToPath(new URL('./examples/browser-playback/', import.meta.url)),
      env: { PORT: '4174', TTS_MODE: 'fixture' },
      url: 'http://127.0.0.1:4174',
      reuseExistingServer: false,
    },
    {
      command:
        'node scripts/build-demo.mjs && vite preview --outDir .artifacts/demo --host 127.0.0.1 --port 4175 --strictPort --base /vocal-stack/',
      url: 'http://127.0.0.1:4175/vocal-stack/',
      reuseExistingServer: false,
    },
  ],
  use: { headless: true },
  projects: [
    { name: 'chromium', use: { browserName: 'chromium' } },
    { name: 'firefox', use: { browserName: 'firefox' } },
    { name: 'webkit', use: { browserName: 'webkit' } },
  ],
});
