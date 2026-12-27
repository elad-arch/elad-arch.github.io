// server/: the private server that replaces Vercel. Runs from a folder with only the files the Dockerfile copies.
import { test as base, expect } from '@playwright/test';
import { fork } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BANK_TOKEN, CURRENT, NOW, PASSWORD, bankSummary, baseData } from '../support/data.js';
import { decrypt, encrypt } from '../support/crypto.js';

const REPO = fileURLToPath(new URL('../../', import.meta.url));
const TOKEN = 'a'.repeat(43);
const APP = 'https://mazpen.test-tailnet.ts.net';

/** Copy what the Dockerfile copies, so a file missing from it fails here. */
function buildImageFolder() {
    const target = fs.mkdtempSync(path.join(os.tmpdir(), 'mazpen-image-'));
    for (const line of fs.readFileSync(path.join(REPO, 'server/Dockerfile'), 'utf8').split('\n').filter(l => l.startsWith('COPY '))) {
        const parts = line.split(/\s+/).slice(1);
        const to = parts.pop();
        for (const from of parts) {
            fs.cpSync(path.join(REPO, from), to === './' ? path.join(target, from) : path.join(target, to), { recursive: true });
        }
    }
    return target;
}

const test = base.extend({
    bank: async ({}, use) => {
        const bank = { requests: [], status: 200, body: JSON.stringify(bankSummary()), hang: false };
        const server = http.createServer((req, res) => {
            bank.requests.push({ method: req.method, url: req.url, headers: req.headers });
            if (bank.hang) return;
            if (bank.redirect && req.url !== bank.redirect) { res.writeHead(302, { Location: bank.redirect }).end('{}'); return; }
            res.writeHead(bank.status, { 'Content-Type': 'application/json', 'Set-Cookie': 'bb_sess=secret' }).end(bank.body);
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        bank.url = `http://127.0.0.1:${server.address().port}`;
        await use(bank);
        server.closeAllConnections();
        server.close();
    },
    start: async ({ bank }, use) => {
        const cleanups = [];
        await use(async (env = {}) => {
            const folder = buildImageFolder();
            const child = fork(path.join(folder, 'server/server.mjs'), {
                execArgv: ['--import', new URL('../support/fake-jsonbin.mjs', import.meta.url).href], silent: true,
                env: { PATH: process.env.PATH, PORT: '0', BANKBOX_URL: bank.url, BANKBOX_TIMEOUT_MS: '500', JSONBIN_BIN_ID: 'fake-bin', JSONBIN_MASTER_KEY: 'fake-key', ...env }
            });
            let log = '';
            child.stdout.on('data', chunk => { log += chunk; });
            child.stderr.on('data', chunk => { log += chunk; });
            cleanups.push(() => { child.kill('SIGKILL'); fs.rmSync(folder, { recursive: true, force: true }); });
            const port = await new Promise((resolve, reject) => {
                child.once('message', message => resolve(message.port));
                child.once('exit', code => reject(new Error(`Server exited (${code}): ${log}`)));
            });
            return { url: `http://127.0.0.1:${port}`, log: () => log, child };
        });
        cleanups.forEach(cleanup => cleanup());
    }
});

const auth = { Authorization: `Bearer ${TOKEN}` };

test('serves every file the app and its worker need, and nothing else', async ({ start }) => {
    const { url } = await start();
    const worker = fs.readFileSync(path.join(REPO, 'sw.js'), 'utf8');
    const shell = [...worker.match(/APP_SHELL = \[([\s\S]*?)\]/)[1].matchAll(/'([^']+)'/g)].map(m => m[1]);
    const icons = JSON.parse(fs.readFileSync(path.join(REPO, 'manifest.webmanifest'), 'utf8')).icons.map(i => `/${i.src}`);
    for (const file of new Set([...shell, ...icons, '/sw.js'])) {
        const response = await fetch(url + file);
        expect(response.status, file).toBe(200);
        const local = fs.readFileSync(path.join(REPO, file === '/' ? 'index.html' : file));
        expect(Buffer.from(await response.arrayBuffer()).equals(local), file).toBe(true);
    }
    for (const file of ['/server/server.mjs', '/api/data.js', '/.env', '/server/.env', '/..%2f..%2fetc/passwd', '/icons/', '/toString', '/CLAUDE.md']) {
        expect((await fetch(url + file)).status, file).toBe(404);
    }
    const page = await fetch(url);
    expect(page.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(page.headers.get('x-content-type-options')).toBe('nosniff');
    expect((await fetch(url, { method: 'POST' })).status).toBe(405);
});

test('forwards only the read request to BankBox, with only the key', async ({ start, bank }) => {
    const { url, log } = await start();
    const response = await fetch(`${url}/api/mazpen/v1/summary?since=2026-02-19&other=1`, {
        headers: { Authorization: `Bearer ${BANK_TOKEN}`, Cookie: 'bb_sess=stolen', Origin: 'https://other.example', 'X-Other': '1' }
    });
    expect(await response.json()).toEqual(bankSummary());
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(bank.requests).toHaveLength(1);
    const [request] = bank.requests;
    expect(request).toMatchObject({ method: 'GET', url: '/api/mazpen/v1/summary?since=2026-02-19' });
    expect(request.headers.authorization).toBe(`Bearer ${BANK_TOKEN}`);
    for (const name of ['cookie', 'origin', 'x-other']) expect(request.headers).not.toHaveProperty(name);

    expect((await fetch(`${url}/api/mazpen/v1/summary`, { method: 'POST' })).status).toBe(405);
    for (const other of ['/api/summary', '/api/transactions', '/api/mazpen/v1/', '/api/mazpen/v1/summary/../../../sources', '/api/auth/state']) {
        expect((await fetch(url + other)).status, other).toBe(404);
    }
    expect(bank.requests).toHaveLength(1);
    expect(log()).not.toContain(BANK_TOKEN);
});

test('BankBox errors: passed on, or 502 when there is no valid answer', async ({ start, bank }) => {
    const { url, log } = await start();
    const summary = () => fetch(`${url}/api/mazpen/v1/summary`, { headers: { Authorization: `Bearer ${BANK_TOKEN}` } });
    Object.assign(bank, { status: 401, body: '{"error":"invalid_token"}' });
    let response = await summary();
    expect([response.status, await response.json()]).toEqual([401, { error: 'invalid_token' }]);
    Object.assign(bank, { status: 200, body: '<html>' });
    expect((await summary()).status).toBe(502);
    Object.assign(bank, { body: '{"private":true}', redirect: '/api/transactions' }); // never followed
    expect((await summary()).status).toBe(502);
    expect(bank.requests.map(r => r.url)).not.toContain('/api/transactions');
    bank.hang = true;
    response = await summary();
    expect([response.status, await response.json()]).toEqual([502, { error: 'bankbox_unreachable' }]);
    expect(log()).not.toContain(BANK_TOKEN);
});

test('backup: the same rules as on Vercel', async ({ start }) => {
    const { url } = await start();
    const save = (body, headers = auth) => fetch(`${url}/api/data`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body });
    expect((await fetch(`${url}/api/data`)).status).toBe(401);
    expect((await fetch(`${url}/api/data`, { method: 'DELETE', headers: auth })).status).toBe(405);
    const first = await save(JSON.stringify({ data: 'v2:encrypted', baseVersion: null }));
    expect(first.status).toBe(200);
    const { version } = await first.json();
    expect(await (await fetch(`${url}/api/data`, { headers: auth })).json()).toEqual({ data: 'v2:encrypted', version });
    expect((await save(JSON.stringify({ data: 'x', baseVersion: 1 }))).status).toBe(409);
    expect((await save(JSON.stringify({ data: 'x', baseVersion: version }), { Authorization: `Bearer ${'b'.repeat(43)}` })).status).toBe(401);
    expect((await save('not json')).status).toBe(400);
    expect((await save('x'.repeat(5 * 1024 * 1024)).then(r => r.status, () => 413))).toBe(413);
    expect((await fetch(`${url}/healthz`)).status).toBe(200); // still running
});

test('without the backup keys everything else works, and the server stops cleanly', async ({ start }) => {
    const { url, child } = await start({ JSONBIN_MASTER_KEY: '', JSONBIN_BIN_ID: '' });
    expect((await fetch(`${url}/api/data`, { headers: auth })).status).toBe(500);
    expect((await fetch(url)).status).toBe(200);
    const exited = new Promise(resolve => child.once('exit', resolve));
    child.kill('SIGTERM');
    expect(await exited).toBe(0);
});

test('Tailscale publishes only inside the tailnet, and no port is opened', () => {
    const serve = JSON.parse(fs.readFileSync(path.join(REPO, 'server/tailscale/serve.json'), 'utf8'));
    expect(serve).not.toHaveProperty('AllowFunnel');
    expect(serve.Web['${TS_CERT_DOMAIN}:443'].Handlers).toEqual({ '/': { Proxy: 'http://127.0.0.1:8090' } });
    expect(fs.readFileSync(path.join(REPO, 'server/docker-compose.yml'), 'utf8')).not.toMatch(/^\s*ports:/m);
});

test('the app in the browser: sync, backup and load, with the browser talking only to its own address', async ({ start, bank, browser }) => {
    const { url } = await start();
    bank.body = JSON.stringify(bankSummary({ accounts: [{ id: 'acc-1', balance: 2345, balanceAt: '2026-03-15T07:00:00Z' }] }));
    const outside = [];
    const open = async () => {
        const context = await browser.newContext({ locale: 'he-IL', timezoneId: 'Asia/Jerusalem', serviceWorkers: 'block' });
        await context.route('**/*', async route => {
            const request = route.request();
            const target = new URL(request.url());
            const library = { 'cdn.jsdelivr.net': 'chart.js/dist/chart.umd.min.js', 'cdnjs.cloudflare.com': 'crypto-js/crypto-js.js' }[target.hostname];
            if (library) return route.fulfill({ path: path.join(REPO, 'tests/node_modules', library), contentType: 'text/javascript' });
            if (target.hostname === 'fonts.googleapis.com') return route.fulfill({ contentType: 'text/css', body: '' });
            if (target.origin !== APP) { outside.push(request.url()); return route.abort(); }
            return route.fulfill({ response: await route.fetch({ url: url + target.pathname + target.search }) });
        });
        const page = await context.newPage();
        await page.clock.setFixedTime(new Date(NOW));
        return { context, page };
    };
    const data = baseData();

    const first = await open();
    await first.page.goto(`${APP}/version.js`);
    await first.page.evaluate(([payload, password, month]) => {
        Object.entries({ budgetDataEnc: payload, syncPassword: password, currentMonth: month }).forEach(([k, v]) => localStorage.setItem(k, v));
    }, [await encrypt(data, PASSWORD), PASSWORD, CURRENT]);
    await first.page.goto(APP);
    await expect(first.page.locator('#bankStatusLine')).toContainText('נתוני בנק');
    expect(await first.page.evaluate(() => bankbox.proposals.map(p => [p.key, p.to]))).toEqual([['balance', 2345]]);
    await first.page.locator('#mainMenuBtn').click();
    await expect(first.page.locator('#appHost')).toHaveText('השרת הפרטי');
    await first.page.locator('#mainMenuSheet').getByRole('button', { name: /חיבור ל-BankBox/ }).click();
    await expect(first.page.locator('#bankUrlInput')).toBeHidden(); // only the key is asked for
    await first.page.locator('#bankTokenInput').fill(BANK_TOKEN);
    await first.page.locator('#bankSaveBtn').click();
    await expect(first.page.locator('#bankSettingsStatus')).toContainText('מחובר ✓');
    await first.page.evaluate(() => closeBankSettings());

    bank.redirect = '/moved'; // BankBox gives no valid answer
    await first.page.locator('#bankStatusLine').click();
    await expect(first.page.locator('#confirmModalText')).toContainText('BankBox לא עונה');
    await first.page.evaluate(() => closeConfirmModal());
    bank.redirect = null;

    // The saved BankBox address is not replaced (checked on the second device), so the backup still fits Vercel
    await first.page.locator('#backupBtn').click();
    await expect(first.page.locator('#backupBtn')).toHaveAttribute('data-state', 'saved');
    await first.context.close();

    const second = await open(); // a new device: the home screen app
    await second.page.goto(APP);
    await second.page.locator('#lockPasswordInput').fill(PASSWORD);
    await second.page.locator('#lockSubmitBtn').click();
    await expect(second.page.locator('#lockScreen')).not.toHaveClass(/active/);
    await second.page.evaluate(() => flushLocalSave());
    expect(await decrypt(await second.page.evaluate(() => localStorage.getItem('budgetDataEnc')), PASSWORD)).toEqual(data);
    await second.context.close();
    expect(outside).toEqual([]);
});
