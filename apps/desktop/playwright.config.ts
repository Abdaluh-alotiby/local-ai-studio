import { defineConfig } from '@playwright/test';

/**
 * Electron end-to-end tests. Run `pnpm build` first: the tests launch the built app (out/), the
 * same code the installer ships. app.spec.ts uses a mock studio (CI); live.spec.ts drives the real
 * studio on this PC and only runs with LAS_E2E_LIVE=1.
 */
export default defineConfig({
  testDir: 'e2e',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  workers: 1,
  fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]] : 'list',
  outputDir: 'test-results',
  use: { trace: 'retain-on-failure', screenshot: 'only-on-failure' },
});
