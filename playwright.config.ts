import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 60_000,
  expect: {
    timeout: 12_000,
  },
  fullyParallel: false,
  retries: 0,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:4190',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command:
      'NODE_ENV=test PORT=4190 STORAGE_MODE=memory AUTH_MODE=local APP_ORIGIN=http://127.0.0.1:4190 GUEST_COOKIE_SECRET=e2e-tierbrawl-hmac-secret-key-0123456789abcdef node dist/backend/src/server.js',
    url: 'http://127.0.0.1:4190/api/health',
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
