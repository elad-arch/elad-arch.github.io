// Connecting to BankBox, errors, when a sync happens, linking cards.
import { test, expect } from '../support/fixtures.js';
import { BANK_TOKEN, BANK_URL, CURRENT, NEXT, baseData, bankCard, card } from '../support/data.js';

async function openSettings(device) {
    await device.menu(/חיבור ל-BankBox/);
}

async function connect(device, url = BANK_URL, token = BANK_TOKEN) {
    await device.page.locator('#bankUrlInput').fill(url);
    await device.page.locator('#bankTokenInput').fill(token);
    await device.page.locator('#bankSaveBtn').click();
}

const disconnected = () => baseData({ connected: false });
const errorOf = device => device.page.locator('#bankSettingsError');

test('connecting changes only the connection settings', async ({ device, bank }) => {
    bank.summary.accounts[0].balance = 1234;
    await device.open(disconnected());
    expect(bank.requests).toEqual([]);
    await openSettings(device);
    await connect(device, `${BANK_URL}/settings`); // a pasted path is dropped
    await expect(device.page.locator('#bankSettingsStatus')).toContainText('מחובר ✓');
    await expect(device.page.locator('#bankTokenInput')).toHaveValue('');
    expect(await device.data()).toEqual(baseData());
});

test('outside the private server the address is asked for, and About names the host', async ({ device }) => {
    await device.open(disconnected());
    await openSettings(device);
    await expect(device.page.locator('#bankUrlInput')).toBeVisible();
    await expect(device.page.locator('#bankPrivateServerHint')).toBeHidden();
    await expect(device.page.locator('#appHost')).toHaveText('localhost');
});

test('the request: read-only, asks from 10 days before the month, with the token in the header only', async ({ device, bank }) => {
    await device.open(baseData());
    expect(bank.requests).toHaveLength(1);
    const [{ url, headers }] = bank.requests;
    expect(url).toBe(`${BANK_URL}/api/mazpen/v1/summary?since=2026-02-19`);
    expect(headers.authorization).toBe(`Bearer ${BANK_TOKEN}`);
});

for (const [name, url, message] of [
    ['http', 'http://bankbox.test-tailnet.ts.net', 'להתחיל ב-https://'],
    ['a port', 'https://bankbox.test-tailnet.ts.net:8080', 'לא צריכה לכלול פורט'],
    ['another host', 'https://bankbox.example.com', 'שמסתיימת ב-ts.net'],
    ['a look-alike host', 'https://ts.net.example.com', 'שמסתיימת ב-ts.net']
]) {
    test(`an address with ${name} is refused without contacting it`, async ({ device, bank }) => {
        await device.open(disconnected());
        await openSettings(device);
        await connect(device, url);
        await expect(errorOf(device)).toContainText(message);
        expect(bank.requests).toEqual([]);
        expect(await device.data()).toEqual(disconnected());
    });
}

for (const [name, setup, message] of [
    ['401', { status: 401 }, 'מפתח הגישה לא תקין'],
    ['403', { status: 403 }, 'MAZPEN_ORIGINS'],
    ['500', { status: 500 }, 'BankBox החזיר שגיאה'],
    ['no network', { mode: 'network' }, 'לא מצליח להגיע ל-BankBox'],
    ['CORS', { mode: 'cors' }, '(CORS)']
]) {
    test(`error while connecting: ${name}`, async ({ device, bank }) => {
        Object.assign(bank, setup);
        await device.open(disconnected());
        await openSettings(device);
        await connect(device);
        await expect(errorOf(device)).toContainText(message);
        await expect(errorOf(device)).not.toContainText(BANK_TOKEN);
        expect(await device.data()).toEqual(disconnected()); // nothing saved, including the token
    });

    test(`error during a later sync: ${name}`, async ({ device, bank }) => {
        Object.assign(bank, setup);
        await device.seed(baseData());
        await device.goto();
        await expect(device.page.locator('#bankStatusLine')).toHaveAttribute('data-state', 'error');
        await device.page.locator('#bankStatusLine').click();
        await expect(device.page.locator('#confirmModalText')).toContainText(message);
        await expect(device.page.locator('#bankUpdatesBanner')).toBeHidden();
        expect(await device.data()).toEqual(baseData());
    });
}

test('an unsupported API version is refused', async ({ device, bank }) => {
    bank.summary.apiVersion = 2;
    await device.open(disconnected());
    await openSettings(device);
    await connect(device);
    await expect(errorOf(device)).toHaveText('גרסת ה-API של BankBox לא נתמכת.');
});

test('returning to the app syncs again only after 30 minutes', async ({ device, bank }) => {
    await device.open(baseData());
    await device.setTime('2026-03-15T10:29:00+02:00');
    await device.returnToApp();
    // A sync would show up in `fetching` synchronously
    expect(await device.page.evaluate(() => bankbox.fetching)).toBe(false);
    expect(bank.requests).toHaveLength(1);

    await device.setTime('2026-03-15T10:31:00+02:00');
    await device.returnToApp();
    await expect.poll(() => bank.requests.length).toBe(2);
});

test('a manual sync with nothing new says so', async ({ device, bank }) => {
    await device.open(baseData());
    await device.menu(/סנכרון/);
    await expect(device.page.locator('#confirmModalText')).toContainText('הכל מעודכן');
    expect(bank.requests).toHaveLength(2);
    expect(await device.data()).toEqual(baseData());
});

test('disconnecting removes only the address and token, after confirming', async ({ device }) => {
    await device.open(baseData());
    await openSettings(device);
    await device.page.locator('#bankDisconnectBtn').click();
    await device.page.locator('#confirmModalConfirmBtn').click();
    await expect(device.page.locator('#bankStatusLine')).toBeHidden();
    expect(await device.data()).toEqual(disconnected());
});

test('card links: a suggestion by last 4 digits, saved only when asked', async ({ device, bank }) => {
    const data = baseData();
    data[CURRENT].expenses[1] = card('card-mar', 'ויזה 1234', 1500);
    bank.summary.cards = [bankCard('card-1'), bankCard('card-2', [], { last4: '9999' })];
    await device.open(data);
    await openSettings(device);
    const selects = device.page.locator('.bank-card-select');
    await expect(selects.nth(0)).toHaveValue('card-mar');
    await expect(selects.nth(1)).toHaveValue('');
    expect(await device.data()).toEqual(data);

    await device.page.locator('.bank-links-save').click();
    data[CURRENT].expenses[1].bankCardIds = ['card-1'];
    data[NEXT].expenses[1].bankCardIds = ['card-1']; // the same row in the month that already exists
    data.settings.bankbox.ignoredCards = ['card-2']; // saved as "no link", so it is not offered again
    expect(await device.data()).toEqual(data);
});
