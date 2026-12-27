// Offline work, and what the service worker must stay away from.
import { test, expect } from '../support/fixtures.js';
import { CURRENT, baseData } from '../support/data.js';
import fs from 'node:fs';

const VERSION = fs.readFileSync(new URL('../../version.js', import.meta.url), 'utf8').match(/APP_VERSION = '(.+)'/)[1];

const waitForWorker = device => expect(device.page.locator('#swVersion')).toHaveText(VERSION);
const cachedUrls = device => device.page.evaluate(async () => {
    const urls = [];
    for (const key of await caches.keys()) urls.push(...(await (await caches.open(key)).keys()).map(r => r.url));
    return urls;
});

test('the worker runs the version in version.js, with one cache named after it', async ({ newDevice }) => {
    const device = await newDevice({ serviceWorkers: 'allow' });
    await device.open(baseData());
    await waitForWorker(device);
    await expect(device.page.locator('#appVersion')).toHaveText(VERSION);
    expect(await device.page.evaluate(() => caches.keys())).toEqual([`mazpen-${VERSION}`]);
});

test('works offline: opens, edits and keeps the change', async ({ newDevice, server }) => {
    const device = await newDevice({ serviceWorkers: 'allow' });
    await device.open(baseData({ connected: false }));
    await waitForWorker(device);
    await device.page.reload(); // the libraries are cached once the worker controls the page
    await device.waitUnlocked();
    await expect.poll(async () => (await cachedUrls(device)).filter(url => /chart\.js|crypto-js/.test(url)).length).toBe(2);

    await server.setSiteDown(true);
    await device.page.reload();
    await device.waitUnlocked();
    await device.row('מתנה').locator('.transaction-check').click();
    await device.data();
    await device.page.reload();
    await device.waitUnlocked();
    expect((await device.data())[CURRENT].expenses.find(t => t.id === 'gift-mar').checked).toBe(false);

    await device.page.locator('#backupBtn').click();
    await expect(device.page.locator('#confirmModalText')).toContainText('הגיבוי לענן נכשל');
});

test('BankBox and the backup API never go through the worker or its cache', async ({ newDevice, bank }) => {
    const device = await newDevice({ serviceWorkers: 'allow' });
    await device.open(baseData());
    await waitForWorker(device);
    await device.page.reload();
    await device.waitSynced();
    await device.page.locator('#backupBtn').click();
    await expect(device.page.locator('#backupBtn')).toHaveAttribute('data-state', 'saved');
    await device.page.locator('#mainMenuBtn').click();
    await device.page.locator('#loadFromCloudBtn').click();
    await expect(device.page.locator('#confirmModalText')).toHaveText('הנתונים נטענו מהענן.');

    expect(await device.page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
    expect(bank.requests).toHaveLength(2);
    expect(bank.requests.filter(request => request.fromServiceWorker)).toEqual([]);
    const urls = await cachedUrls(device);
    expect(urls.length).toBeGreaterThan(5);
    expect(urls.filter(url => /ts\.net|\/api\//.test(url))).toEqual([]);
});

test('resetting the offline component clears its cache and keeps the data', async ({ newDevice }) => {
    const device = await newDevice({ serviceWorkers: 'allow' });
    await device.open(baseData());
    await waitForWorker(device);
    await device.page.evaluate(() => caches.open('mazpen-old'));

    await device.menu(/רענון רכיב האופליין/);
    await device.choose('ביטול');
    expect(await device.page.evaluate(() => caches.has('mazpen-old'))).toBe(true);

    await device.menu(/רענון רכיב האופליין/);
    const reloaded = device.page.waitForEvent('load');
    await device.choose('רענון');
    await reloaded;
    await device.waitSynced();
    await waitForWorker(device);
    expect(await device.page.evaluate(() => caches.has('mazpen-old'))).toBe(false);
    expect(await device.data()).toEqual(baseData());
});
