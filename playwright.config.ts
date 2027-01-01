import { defineConfig } from '@playwright/test';

// The original snapshots were captured on Windows. Keep other platforms separate.
const baselines = process.platform === 'win32' ? 'baselines' : 'baselines/{platform}';

export default defineConfig({
  testDir: './tests/visual',
  fullyParallel: true,
  workers: Number(process.env.PLAYWRIGHT_WORKERS ?? 4),
  snapshotPathTemplate: `{testDir}/${baselines}/{projectName}/{arg}{ext}`,
  use: {
    locale: 'zh-TW',
    timezoneId: 'Asia/Taipei',
    colorScheme: 'light',
  },
  projects: [
    {
      name: 'mobile',
      use: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
    },
    { name: 'desktop', use: { viewport: { width: 1440, height: 1000 } } },
  ],
  webServer: {
    // Demo data is read-only. Each test has its own browser context and routes.
    command: 'node node_modules/next/dist/bin/next dev --hostname 127.0.0.1 --port 0',
    wait: { stdout: /Local:\s+(?<PLAYWRIGHT_TEST_BASE_URL>http:\/\/127\.0\.0\.1:\d+)\s/ },
    reuseExistingServer: false,
    timeout: 120000,
    env: { NEXT_DIST_DIR: '.next-visual', STORAGE_MODE: 'demo', DATABASE_URL: '' },
  },
  expect: { toHaveScreenshot: { animations: 'disabled', maxDiffPixelRatio: 0.002 } },
});
