// Sign-in, on-device encryption, cloud backup, second device.
import { test, expect } from '../support/fixtures.js';
import { encrypt } from '../support/crypto.js';
import { CURRENT, PASSWORD, baseData } from '../support/data.js';
import CryptoJS from 'crypto-js';

const offline = () => baseData({ connected: false });

test('first use: starts empty, stores only encrypted data, does not keep the password', async ({ device }) => {
    await device.goto();
    await device.login();
    await device.choose('המשך עם הסיסמה הזו');
    await device.waitUnlocked();

    expect(await device.data()).toEqual({ [CURRENT]: { income: [], expenses: [], balance: 0 }, tags: {}, settings: {} });
    expect(await device.storage('syncPassword')).toBeNull();
    expect(await device.page.evaluate(() => JSON.stringify(localStorage))).not.toContain(PASSWORD);
});

test('wrong password on a device with data: stays locked and keeps the data', async ({ device }) => {
    await device.seed(offline(), { remembered: false });
    await device.goto();
    const before = await device.storage('budgetDataEnc');
    await device.login('not-the-password');
    await expect(device.page.locator('#lockError')).toHaveText('הסיסמה שגויה.');
    await expect(device.page.locator('#lockScreen')).toHaveClass(/active/);
    expect(await device.storage('budgetDataEnc')).toBe(before);

    await device.login();
    await device.waitUnlocked();
    expect(await device.data()).toEqual(offline());
});

test('"remember me" opens the app without asking again', async ({ device }) => {
    await device.seed(offline(), { remembered: false });
    await device.goto();
    await device.login(PASSWORD, { remember: true });
    await device.waitUnlocked();
    await device.page.reload();
    await device.waitUnlocked();
    expect(await device.storage('syncPassword')).toBe(PASSWORD);
});

test('a change survives a reload', async ({ device }) => {
    await device.open(offline());
    await device.row('מתנה').locator('.transaction-amount').click();
    await device.page.locator('.transaction-amount.editing input').fill('333');
    await device.page.keyboard.press('Enter');
    await device.data(); // flush
    await device.page.reload();
    await device.waitUnlocked();
    await expect(device.row('מתנה')).toContainText('₪333');
});

test('locking forgets the password and shows the lock screen', async ({ device }) => {
    await device.open(offline());
    await device.page.locator('#mainMenuBtn').click();
    await device.page.locator('#lockBtn').click();
    await expect(device.page.locator('#lockPasswordInput')).toBeVisible();
    await expect(device.page.locator('#lockError')).toHaveText('');
    expect(await device.storage('syncPassword')).toBeNull();
    expect(await device.storage('budgetDataEnc')).not.toBeNull();
});

test('forgotten password: device data is deleted only after confirming', async ({ device }) => {
    await device.seed(offline(), { remembered: false });
    await device.goto();
    await device.page.locator('#lockResetBtn').click();
    await device.choose('ביטול');
    expect(await device.storage('budgetDataEnc')).not.toBeNull();

    await device.page.locator('#lockResetBtn').click();
    await device.choose('מחיקה מהמכשיר');
    await expect(device.page.locator('#lockResetBtn')).toBeHidden();
    expect(await device.storage('budgetDataEnc')).toBeNull();
});

test('unencrypted data from an old version is encrypted and the plain copy removed', async ({ device }) => {
    await device.seedStorage({ budgetData: JSON.stringify(offline()) });
    await device.goto();
    await device.login();
    await device.waitUnlocked();
    expect(await device.data()).toEqual(offline());
    expect(await device.storage('budgetData')).toBeNull();
});

test('a cloud backup in the old CryptoJS format still opens', async ({ device, server }) => {
    await server.setRecord({ data: CryptoJS.AES.encrypt(JSON.stringify(offline()), PASSWORD).toString() });
    await device.goto();
    await device.login();
    await device.waitUnlocked();
    expect(await device.data()).toEqual(offline());
});

test.describe('cloud backup', () => {
    const backupButton = device => device.page.locator('#backupBtn');

    async function backUp(device) {
        await backupButton(device).click();
        await expect(backupButton(device)).toHaveAttribute('data-state', 'saved');
    }

    async function setGift(device, amount) {
        await device.row('מתנה').locator('.transaction-amount').click();
        await device.page.locator('.transaction-amount.editing input').fill(String(amount));
        await device.page.keyboard.press('Enter');
        await expect(device.row('מתנה')).toContainText(`₪${amount}`);
    }

    const giftOf = data => data[CURRENT].expenses.find(t => t.id === 'gift-mar').amount;

    test('nothing is uploaded until the button is pressed, and then only ciphertext', async ({ device, server }) => {
        await device.open(offline());
        await setGift(device, 260);
        await device.data();
        expect(await server.record()).toEqual({});
        await expect(backupButton(device)).toHaveAttribute('data-state', 'dirty');

        await backUp(device);
        const record = await server.record();
        expect(Object.keys(record).sort()).toEqual(['authHash', 'data', 'version']);
        expect(Object.keys(JSON.parse(record.data)).sort()).toEqual(['ct', 'iv', 'salt', 'v']);
        expect(JSON.stringify(record)).not.toContain('משכורת');
        expect(JSON.stringify(record)).not.toContain(PASSWORD);
    });

    test('a second device loads the backup; a wrong password is refused', async ({ device, newDevice }) => {
        await device.open(offline());
        await backUp(device);

        const second = await newDevice();
        await second.goto();
        await second.login('not-the-password');
        await expect(second.page.locator('#lockError')).toHaveText('הסיסמה שגויה.');
        await second.login();
        await second.waitUnlocked();
        expect(await second.data()).toEqual(offline());
        await expect(backupButton(second)).toHaveAttribute('data-state', 'saved');
    });

    for (const [choice, expected] of [
        ['גיבוי ודריסת הענן', { device: 222, cloud: 222 }],
        ['טעינת הגרסה מהענן', { device: 111, cloud: 111 }],
        ['ביטול', { device: 222, cloud: 111 }]
    ]) {
        test(`conflict between two devices: "${choice}"`, async ({ device, newDevice }) => {
            await device.open(offline());
            await backUp(device);
            const second = await newDevice();
            await second.goto();
            await second.login();
            await second.waitUnlocked();

            await setGift(device, 111);
            await backUp(device);
            await setGift(second, 222);
            await backupButton(second).click();
            await second.choose(choice);
            if (expected.device === 111) {
                // the local change was never backed up, so the app asks once more
                await second.page.locator('#confirmModalConfirmBtn').click();
                await expect(second.page.locator('#confirmModalText')).toHaveText('הנתונים נטענו מהענן.');
            } else if (expected.cloud === 222) {
                await expect(backupButton(second)).toHaveAttribute('data-state', 'saved');
            }
            expect(giftOf(await second.data())).toBe(expected.device);

            const third = await newDevice();
            await third.goto();
            await third.login();
            await third.waitUnlocked();
            expect(giftOf(await third.data())).toBe(expected.cloud);
        });
    }

    test('a failed backup says so and the data stays on the device', async ({ device, server }) => {
        await device.open(offline());
        await server.setBinDown(true);
        await backupButton(device).click();
        await expect(device.page.locator('#confirmModalText')).toContainText('הגיבוי לענן נכשל');
        await expect(backupButton(device)).toHaveAttribute('data-state', 'dirty');
        expect(await device.data()).toEqual(offline());
    });

    test('a reminder appears after 3 days without a backup', async ({ device }) => {
        await device.open(offline());
        await device.setTime('2026-03-18T10:01:00+02:00');
        await device.returnToApp();
        await expect(backupButton(device)).toHaveAttribute('data-state', 'overdue');
    });
});

test('the seeded format matches what the app itself writes', async ({ device }) => {
    await device.open(offline());
    const seeded = JSON.parse(await encrypt(offline(), PASSWORD));
    await device.data();
    expect(Object.keys(JSON.parse(await device.storage('budgetDataEnc')))).toEqual(Object.keys(seeded));
});
