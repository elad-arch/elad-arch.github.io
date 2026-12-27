// Linked forecast, locked months, new months, recurring series, loans, undo.
import { test, expect } from '../support/fixtures.js';
import { CURRENT, NEXT, PAST, baseData, card, recurring } from '../support/data.js';

const LATER = '2026-05';
const seed = () => baseData({ connected: false });
const byId = (data, month, id) => data[month].expenses.find(t => t.id === id);
const byName = (data, month, name) => data[month].expenses.find(t => t.description === name);

async function editRow(device, name, fields) {
    await device.row(name).locator('.transaction-name').click();
    for (const [id, value] of Object.entries(fields)) await device.page.locator(`#${id}`).fill(String(value));
    await device.page.locator('#transactionModal').getByRole('button', { name: 'שמירה' }).click();
}

test('opening normalized data does not change it', async ({ device }) => {
    await device.open(seed());
    expect(await device.data()).toEqual(seed());
});

test('a change this month moves the opening balance of the next month', async ({ device }) => {
    await device.open(seed());
    await expect(device.page.locator('#finalBalance')).toHaveText('₪5,750');
    await device.row('מתנה').locator('.transaction-check').click();
    await expect(device.page.locator('#finalBalance')).toHaveText('₪6,000');

    const data = await device.data();
    expect(data[CURRENT].balance).toBe(2000);
    expect(data[NEXT].balance).toBe(6000);

    await device.page.locator('#nextMonthBtn').click();
    await expect(device.page.locator('#balanceDisplay')).toHaveText('₪6,000');
    await expect(device.page.locator('#balanceDisplayBtn')).toBeDisabled();
});

test('editing the balance by hand', async ({ device }) => {
    await device.open(seed());
    await device.page.locator('#balanceDisplayBtn').click();
    await device.page.locator('#currentBalanceInput').fill('-150.5');
    await device.page.locator('#balanceSaveBtn').click();
    const data = await device.data();
    expect(data[CURRENT].balance).toBe(-150.5);
    expect(data[NEXT].balance).toBe(3599.5);
});

test('past months are locked, can be opened, and lock again when leaving', async ({ device }) => {
    const { page } = device;
    await device.open(seed());
    const check = device.row('שכירות').locator('.transaction-check');

    await page.locator('#prevMonthBtn').click();
    await expect(page.locator('#monthLockText')).toHaveText('חודש שעבר · לקריאה בלבד');
    await check.click();
    await device.row('שכירות').locator('.transaction-name').click();
    await expect(page.locator('#transactionModal')).not.toHaveClass(/active/);
    expect(await device.data()).toEqual(seed());

    await page.locator('#monthLockBtn').click();
    await check.click();
    expect(byId(await device.data(), PAST, 'rent-feb').checked).toBe(false);

    await page.locator('#nextMonthBtn').click();
    await page.locator('#prevMonthBtn').click();
    await check.click();
    expect(byId(await device.data(), PAST, 'rent-feb').checked).toBe(false);
});

test('new month like the previous one', async ({ device }) => {
    const data = seed();
    Object.assign(data[NEXT].expenses[0], {
        amount: 3100, checked: false,
        bankPassed: { txId: 't', date: '2026-04-01', amount: -3100, description: 'x' },
        seriesTemplate: { description: 'שכירות', amount: 3000, type: 'onetime', recurrence: { isRecurring: true, dayOfMonth: 1 }, tags: [] }
    });
    data[NEXT].expenses[1] = card('card-apr', 'ויזה 1234', 1800, { bankCardIds: ['card-1'], bankEstimate: { date: '2026-04-10', at: 'x' } });
    data[NEXT].expenses.push({ ...seed()[CURRENT].expenses[3], id: 'gift-apr' });
    await device.open(data, { month: NEXT });
    await device.page.locator('#nextMonthBtn').click();
    await device.page.locator('#copyMonthBtn').click();

    const saved = await device.data();
    const expenses = saved[LATER].expenses;
    expect(expenses.map(t => t.description)).toEqual(['שכירות', 'ויזה 1234', 'הלוואת רכב']); // no one-time rows
    const [rent, visa, car] = expenses;
    expect(rent).toMatchObject({ amount: 3000, checked: true, recurringId: 'rec-rent' }); // the regular amount
    expect(rent).not.toHaveProperty('bankPassed');
    expect(visa).toMatchObject({ amount: 0, bankCardIds: ['card-1'] });
    expect(visa).not.toHaveProperty('bankEstimate');
    expect(car).toMatchObject({ loanCurrent: 8, globalLoanId: 'loan-car' });
    // The unchecked April rent is not counted: 5750 + 9000 - 1800 - 500 - 250
    expect(saved[LATER].balance).toBe(12200);
});

test.describe('recurring series', () => {
    test('change from this month on', async ({ device }) => {
        await device.open(seed());
        await editRow(device, 'שכירות', { amountInput: 3200 });
        await device.choose('בחודש הזה ובחודשים הבאים');
        const data = await device.data();
        expect([PAST, CURRENT, NEXT].map(m => byName(data, m, 'שכירות').amount)).toEqual([3000, 3200, 3200]);
    });

    test('change only this month', async ({ device }) => {
        await device.open(seed());
        await editRow(device, 'שכירות', { amountInput: 3200 });
        await device.choose('רק בחודש הזה');
        const data = await device.data();
        expect([PAST, CURRENT, NEXT].map(m => byName(data, m, 'שכירות').amount)).toEqual([3000, 3200, 3000]);
        expect(byId(data, CURRENT, 'rent-mar').seriesTemplate.amount).toBe(3000);
    });

    test('delete from this month on keeps past months', async ({ device }) => {
        await device.open(seed());
        await device.row('שכירות').locator('.transaction-name').click();
        await device.page.locator('#txDeleteBtn').click();
        await device.choose('מחיקה גם מהחודשים הבאים');
        const data = await device.data();
        expect([PAST, CURRENT, NEXT].map(m => !!byName(data, m, 'שכירות'))).toEqual([true, false, false]);
    });
});

test('deleting a loan removes it from every month, after confirming', async ({ device }) => {
    await device.open(seed());
    await device.row('הלוואת רכב').click();
    await device.page.locator('.loan-edit-btn').click();
    await device.page.locator('#txDeleteBtn').click();
    await device.page.locator('#confirmModalConfirmBtn').click();
    const data = await device.data();
    expect([CURRENT, NEXT].map(m => !!byName(data, m, 'הלוואת רכב'))).toEqual([false, false]);
});

test('add an expense, then undo', async ({ device }) => {
    const { page } = device;
    await device.open(seed());
    await page.locator('#expenseCard .primary-btn').click();
    await page.locator('#descriptionInput').fill('<b>ספרים</b>');
    await page.locator('#amountInput').fill('80');
    await page.locator('#transactionModal').getByRole('button', { name: 'שמירה' }).click();
    await expect(device.row('<b>ספרים</b>')).toContainText('₪80'); // shown as text, not as HTML
    expect((await device.data())[NEXT].balance).toBe(5670);

    await page.locator('#undoBtn').click();
    expect(await device.data()).toEqual(seed());
});

test('two different loans with the same name stay separate', async ({ device }) => {
    const data = seed();
    data[CURRENT].expenses.push({ ...data[CURRENT].expenses[2], id: 'loan-2', globalLoanId: 'loan-other', checked: false });
    await device.open(data);
    expect((await device.data())[CURRENT].expenses.filter(t => t.type === 'loan').map(t => t.globalLoanId)).toEqual(['loan-car', 'loan-other']);
});

test('old recurring rows without an id are linked by name', async ({ device }) => {
    const data = seed();
    for (const [month, id] of [[CURRENT, 'net-mar'], [NEXT, 'net-apr']]) {
        const row = recurring(id, 'אינטרנט', 100, 12, undefined);
        data[month].expenses.push(row);
    }
    await device.open(data);
    const saved = await device.data();
    expect(byId(saved, CURRENT, 'net-mar').recurringId).toBeTruthy();
    expect(byId(saved, NEXT, 'net-apr').recurringId).toBe(byId(saved, CURRENT, 'net-mar').recurringId);
});

test('the distribution chart opens', async ({ device }) => {
    await device.open(seed());
    await device.page.locator('#expenseCard').getByRole('button', { name: 'אפשרויות הרשימה' }).click();
    await device.page.locator('#listMenuChart').click();
    await expect(device.page.locator('#chartModal')).toHaveClass(/active/);
    expect(await device.page.evaluate(() => !!Chart.getChart('pieChart'))).toBe(true);
});
