import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
    testDir: './specs',
    fullyParallel: true,
    forbidOnly: !!process.env.CI,
    reporter: [['list']],
    use: {
        ...devices['Desktop Chrome'],
        locale: 'he-IL',
        timezoneId: 'Asia/Jerusalem',
        // Only service-worker.spec.js turns the service worker on.
        serviceWorkers: 'block',
        trace: 'retain-on-failure'
    }
});
