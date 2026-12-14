import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: 'e2e',
  workers: 1,
  timeout: 40000,
  use: { channel: process.env.CI ? undefined : 'chrome', baseURL: 'http://127.0.0.1:14273' },
  webServer: {
    command: 'npm run dashboard',
    url: 'http://127.0.0.1:14273',
    env: { PORT: '14273', READPILOT_TELEMETRY_TOKEN: 'local-e2e-only' },
  },
});
