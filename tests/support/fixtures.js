import { test as base, expect } from '@playwright/test';
import { fork } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { encrypt, decrypt } from './crypto.js';
import { BANK_TOKEN, BANK_URL, CURRENT, NOW, PASSWORD, bankSummary } from './data.js';

const require = createRequire(import.meta.url);
const CDN_FILES = {
    'https://cdn.jsdelivr.net/npm/chart.js': fileURLToPath(new URL('../node_modules/chart.js/dist/chart.umd.min.js', import.meta.url)),
    'https://cdnjs.cloudflare.com/ajax/libs/crypto-js/4.2.0/crypto-js.min.js': require.resolve('crypto-js/crypto-js.js')
};

/** One browser "device": its own storage, with the CDNs and BankBox faked. */
class Device {
    constructor(context, page, origin, bank) {
        Object.assign(this, { context, page, origin, bank });
    }

    /** Put data on the device before the app opens. `remembered: false` leaves the lock screen up. */
    async seed(data, { password = PASSWORD, remembered = true, month = CURRENT } = {}) {
        const items = { budgetDataEnc: await encrypt(data, password), currentMonth: month };
        if (remembered) items.syncPassword = password;
        await this.seedStorage(items);
    }

    /** Written once, from a plain file of the site, so data the app deletes is never seeded again. */
    async seedStorage(items) {
        await this.page.goto(`${this.origin}/version.js`);
        await this.page.evaluate(entries => {
            for (const [key, value] of Object.entries(entries)) localStorage.setItem(key, value);
        }, items);
    }

    async goto() {
        await this.page.goto(this.origin);
    }

    /** Seed, open, and wait until the data is on screen (and the first bank sync is done). */
    async open(data, options) {
        await this.seed(data, options);
        await this.goto();
        await this.waitUnlocked();
        if (data.settings.bankbox) await this.waitSynced();
    }

    async waitUnlocked() {
        await expect(this.page.locator('#lockScreen')).not.toHaveClass(/active/);
    }

    async waitSynced() {
        await expect(this.page.locator('#bankStatusLine')).toContainText('נתוני בנק');
    }

    async login(password = PASSWORD, { remember = false } = {}) {
        await this.page.locator('#lockPasswordInput').fill(password);
        await this.page.locator('#lockRememberCheckbox').setChecked(remember);
        await this.page.locator('#lockSubmitBtn').click();
    }

    /** What is really stored on the device, decrypted outside the app. */
    async data(password = PASSWORD) {
        await this.page.evaluate(() => flushLocalSave());
        return decrypt(await this.storage('budgetDataEnc'), password);
    }

    storage(key) {
        return this.page.evaluate(k => localStorage.getItem(k), key);
    }

    row(name, list = 'expense') {
        return this.page.locator(`#${list}List .transaction-item`).filter({ hasText: name });
    }

    async choose(label) {
        await this.page.locator('#choiceActions').getByRole('button', { name: label, exact: true }).click();
    }

    async menu(name) {
        await this.page.locator('#mainMenuBtn').click();
        await this.page.locator('#mainMenuSheet').getByRole('button', { name }).click();
    }

    async setTime(iso) {
        await this.page.clock.setFixedTime(new Date(iso));
    }

    /** The app is brought back to the foreground. */
    async returnToApp() {
        await this.page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    }

    // ---------- bank review ----------

    /** Keys of everything offered for approval ([] when the banner is hidden). Leaves the review open. */
    async openReview() {
        if (await this.page.locator('#bankUpdatesBanner').isHidden()) return [];
        await this.page.locator('#bankUpdatesBanner').click();
        return this.page.locator('#bankReviewList input').evaluateAll(els => els.map(el => el.dataset.key));
    }

    async approve(keys) {
        for (const box of await this.page.locator('#bankReviewList input').all()) {
            await box.setChecked(keys.includes(await box.getAttribute('data-key')));
        }
        await this.page.locator('#bankReviewApplyBtn').click();
    }
}

export const test = base.extend({
    workerServer: [async ({}, use) => {
        const child = fork(fileURLToPath(new URL('./server.js', import.meta.url)));
        const port = await new Promise((resolve, reject) => {
            child.once('message', message => resolve(message.port));
            child.once('exit', code => reject(new Error(`Test server exited (${code})`)));
        });
        let nextId = 1;
        const send = (action, value) => new Promise(resolve => {
            const id = nextId++;
            const onMessage = message => {
                if (message.id !== id) return;
                child.off('message', onMessage);
                resolve(message.record);
            };
            child.on('message', onMessage);
            child.send({ id, action, value });
        });
        await use({ origin: `http://localhost:${port}`, send });
        child.kill();
    }, { scope: 'worker' }],

    /** The site and its cloud backup, clean for every test. */
    server: async ({ workerServer }, use) => {
        const { origin, send } = workerServer;
        await send('reset');
        await use({
            origin,
            record: () => send('read'),
            setRecord: record => send('set', { record }),
            setBinDown: binDown => send('set', { binDown }),
            setSiteDown: siteDown => send('set', { siteDown }),
            unconfigure: () => send('unconfigure')
        });
    },

    /** The fake BankBox. Tests change `summary` / `mode` / `status` before opening the app. */
    bank: async ({}, use) => {
        await use({ summary: bankSummary(), mode: 'ok', status: 200, requests: [] });
    },

    newDevice: async ({ browser, server, bank, contextOptions }, use) => {
        const contexts = [];
        const unexpected = [];
        await use(async (options = {}) => {
            const context = await browser.newContext({ ...contextOptions, ...options });
            contexts.push(context);
            await context.route(url => url.origin !== server.origin, async route => {
                const request = route.request();
                const url = new URL(request.url());
                if (url.origin === BANK_URL) return fulfillBank(route, bank, server.origin);
                if (CDN_FILES[request.url()]) {
                    return route.fulfill({
                        path: CDN_FILES[request.url()], contentType: 'text/javascript',
                        headers: { 'access-control-allow-origin': '*' }
                    });
                }
                if (url.hostname === 'fonts.googleapis.com') return route.fulfill({ contentType: 'text/css', body: '' });
                unexpected.push(request.url());
                return route.abort();
            });
            const page = await context.newPage();
            await page.clock.setFixedTime(new Date(NOW));
            page.on('pageerror', error => unexpected.push(`page error: ${error.message}`));
            return new Device(context, page, server.origin, bank);
        });
        await Promise.all(contexts.map(context => context.close()));
        expect(unexpected, 'unexpected outgoing requests or page errors').toEqual([]);
    },

    device: async ({ newDevice }, use) => {
        await use(await newDevice());
    }
});

async function fulfillBank(route, bank, origin) {
    const request = route.request();
    bank.requests.push({ url: request.url(), headers: request.headers(), fromServiceWorker: !!request.serviceWorker() });
    if (bank.mode === 'network') return route.abort('connectionrefused');
    // Playwright adds a permissive CORS header when there is none, so a refusal names another origin.
    const headers = { 'access-control-allow-origin': bank.mode === 'cors' ? 'https://other.example' : origin };
    if (new URL(request.url()).pathname === '/healthz') return route.fulfill({ body: 'ok', headers });
    if (bank.status !== 200) return route.fulfill({ status: bank.status, headers, json: { error: 'fake' } });
    if (request.headers().authorization !== `Bearer ${BANK_TOKEN}`) {
        return route.fulfill({ status: 401, headers, json: { error: 'invalid_token' } });
    }
    return route.fulfill({ headers, json: bank.summary });
}

export { expect };
