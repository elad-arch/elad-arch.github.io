// Which row each BankBox card belongs to: offered by name, saved only after approval, and kept from month to month.
import { test, expect } from '../support/fixtures.js';
import { CURRENT, NEXT, PAST, bankCard, baseData, card, oneTime, recurring, settlement } from '../support/data.js';

const NAME = 'מקס (בהצדעה״)״';
const maxCard = (extra = {}) => bankCard('card-max', [{ date: '2026-04-10', amount: 640, kind: 'regular' }], { provider: 'max', name: 'מקס', last4: '4321', ...extra });
const expense = (data, month, id) => data[month].expenses.find(t => t.id === id);

/** baseData plus a Max row: `current` / `next` are the rows in March and April. */
function withMax(current, next) {
    const data = baseData();
    if (current) data[CURRENT].expenses.push(current);
    if (next) data[NEXT].expenses.push(next);
    return data;
}

async function openSettings(device) {
    await device.menu(/חיבור ל-BankBox/);
    return device.page.locator('.bank-card-select[data-card-id="card-max"]');
}

async function open({ device, bank }, data, cards = [maxCard()]) {
    bank.summary.cards = [bankCard('card-1'), ...cards];
    const sum = list => list.filter(t => t.checked).reduce((total, t) => total + t.amount, 0);
    data[NEXT].balance = data[CURRENT].balance + sum(data[CURRENT].income) - sum(data[CURRENT].expenses);
    await device.open(data);
}

test('a card row is offered by the company name, and its amount follows after approval', async ({ device, bank }) => {
    const data = withMax(card('max-mar', NAME, 500), card('max-apr', NAME, 0));
    await open({ device, bank }, data);
    expect(await device.openReview()).toEqual(['link:card-max']);
    await expect(device.page.locator('#bankReviewList')).toContainText(NAME);
    expect(await device.data()).toEqual(data);

    await device.approve(['link:card-max']);
    // The review opens again with the amount
    await expect(device.page.locator('#bankReviewList input')).toHaveAttribute('data-key', `card:${NEXT}:max-apr`);
    let saved = await device.data();
    expect(expense(saved, CURRENT, 'max-mar').bankCardIds).toEqual(['card-max']);
    expect(expense(saved, NEXT, 'max-apr')).toMatchObject({ bankCardIds: ['card-max'], amount: 0 });
    await device.approve([`card:${NEXT}:max-apr`]);
    saved = await device.data();
    expect(expense(saved, NEXT, 'max-apr').amount).toBe(640);
    expect(saved[PAST]).toEqual(data[PAST]);
});

test('a regular expense can be linked, and becomes a card row from this month on', async ({ device, bank }) => {
    const data = withMax(recurring('max-mar', NAME, 500, 10, 'rec-max'), recurring('max-apr', NAME, 500, 10, 'rec-max'));
    data[PAST].expenses.push(recurring('max-feb', NAME, 500, 10, 'rec-max'));
    await open({ device, bank }, data);
    const select = await openSettings(device);
    await expect(select).toHaveValue('max-mar');
    await expect(select.locator('optgroup').last()).toHaveAttribute('label', /יהפכו לסוג/);
    expect(await device.data()).toEqual(data);

    await device.page.locator('.bank-links-save').click();
    const saved = await device.data();
    expect(expense(saved, CURRENT, 'max-mar')).toMatchObject({ type: 'variable', amount: 500, bankCardIds: ['card-max'] });
    expect(expense(saved, NEXT, 'max-apr')).toMatchObject({ type: 'variable', bankCardIds: ['card-max'] });
    expect(saved[PAST]).toEqual(data[PAST]);
    expect(await device.page.evaluate(() => bankbox.proposals.map(p => p.key))).toEqual([`card:${NEXT}:max-apr`]);
});

test('a row that exists only next month is listed, linked and updated', async ({ device, bank }) => {
    await open({ device, bank }, withMax(null, card('max-apr', NAME, 0)));
    const select = await openSettings(device);
    await expect(select.locator('option:checked')).toContainText('אפריל');
    await device.page.locator('.bank-links-save').click();
    expect(expense(await device.data(), NEXT, 'max-apr').bankCardIds).toEqual(['card-max']);
    expect(await device.page.evaluate(() => bankbox.proposals.map(p => p.key))).toEqual([`card:${NEXT}:max-apr`]);
});

test('a link from last month still works when a new month starts', async ({ device, bank }) => {
    const data = withMax(card('max-mar', NAME, 500), card('max-apr', NAME, 0));
    data[PAST].expenses.push(card('max-feb', NAME, 300, { bankCardIds: ['card-max'] }));
    await open({ device, bank }, data);
    expect(await device.openReview()).toEqual([`card:${NEXT}:max-apr`]);
});

test('changing a link moves it in the later months too', async ({ device, bank }) => {
    const linked = { bankCardIds: ['card-max'] };
    const data = withMax(card('max-mar', NAME, 500, linked), card('max-apr', NAME, 0, linked));
    data[CURRENT].expenses.push(card('other-mar', 'כרטיס אחר', 0));
    data[NEXT].expenses.push(card('other-apr', 'כרטיס אחר', 0));
    await open({ device, bank }, data);
    await (await openSettings(device)).selectOption('other-mar');
    await device.page.locator('.bank-links-save').click();
    const saved = await device.data();
    for (const [month, id] of [[CURRENT, 'max-mar'], [NEXT, 'max-apr']]) expect(expense(saved, month, id)).not.toHaveProperty('bankCardIds');
    for (const [month, id] of [[CURRENT, 'other-mar'], [NEXT, 'other-apr']]) expect(expense(saved, month, id).bankCardIds).toEqual(['card-max']);
});

test('"no link" is remembered, and can be changed later', async ({ device, bank }) => {
    await open({ device, bank }, withMax(card('max-mar', NAME, 500), card('max-apr', NAME, 0)));
    const select = await openSettings(device);
    await select.selectOption('');
    await device.page.locator('.bank-links-save').click();
    expect(await device.page.evaluate(() => [bankbox.proposals.length, bankbox.note])).toEqual([0, '']);
    await select.selectOption('max-mar');
    await device.page.locator('.bank-links-save').click();
    const saved = await device.data();
    expect(saved.settings.bankbox).not.toHaveProperty('ignoredCards');
    expect(expense(saved, CURRENT, 'max-mar').bankCardIds).toEqual(['card-max']);
});

test('saving without a change keeps a different row that was linked in a later month', async ({ device, bank }) => {
    const data = baseData();
    data[NEXT].expenses.push(card('special', 'שם אחר', 0, { bankCardIds: ['card-1'] }));
    await open({ device, bank }, data, []);
    await openSettings(device);
    await device.page.locator('.bank-links-save').click();
    expect(await device.data()).toEqual(data);
});

test.describe('which row is suggested', () => {
    for (const [name, rows, cards, expected] of [
        ['a similar word is not a company', [oneTime('a', 'מתנה למיכאל', 100), oneTime('b', 'טיול למקסיקו', 100), oneTime('c', 'מקס סטוק', 100)], [maxCard(), bankCard('card-cal', [{ date: '2026-04-10', amount: 5 }], { name: 'כאל', last4: '7777' })], {}],
        ['Amex is not Max', [card('a', 'אמקס', 100)], [maxCard()], {}],
        ['a card row before a regular expense', [oneTime('a', 'קנייה במקס', 100), card('b', 'מקס', 100)], [maxCard()], { 'card-max': 'b' }],
        ['two rows of the company: no guess', [card('a', 'מקס שלי', 1), card('b', 'מקס משותף', 1)], [maxCard()], {}],
        ['two rows of the company: by the name in BankBox', [card('a', 'מקס רגיל', 1), card('b', NAME, 1)], [maxCard({ name: 'מקס בהצדעה' })], { 'card-max': 'b' }],
        ['a row with other digits belongs to another card', [card('a', 'מקס 9999', 1)], [maxCard()], {}],
        ['digits before the name', [card('a', 'מקס', 1), card('b', 'כרטיס 4321', 1)], [maxCard()], { 'card-max': 'b' }],
        ['one row for two cards of the company', [card('a', 'מקס', 1)], [maxCard(), { ...maxCard(), id: 'card-max2', last4: '8765' }], { 'card-max': 'a', 'card-max2': 'a' }],
        ['a link to a card that no longer exists does not hold the row', [card('a', 'מקס', 1, { bankCardIds: ['card-old'] })], [maxCard()], { 'card-max': 'a' }]
    ]) {
        test(name, async ({ device, bank }) => {
            const data = baseData();
            data[CURRENT].expenses.push(...rows);
            await open({ device, bank }, data, cards);
            const links = await device.page.evaluate(() => Object.fromEntries(bankbox.proposals.filter(p => p.kind === 'link').map(p => [p.card.id, p.rowId])));
            expect(links).toEqual(expected);
            expect(await device.data()).toEqual(data);
        });
    }
});

test('a card that cannot be matched, or has no row in the charge month, says so', async ({ device, bank }) => {
    await open({ device, bank }, withMax(card('gold-mar', 'זהב', 1, { bankCardIds: ['card-gold'] })), [maxCard(), maxCard({ id: 'card-gold', name: 'זהב' })]);
    await device.page.locator('#bankStatusLine').click();
    const text = device.page.locator('#confirmModalText');
    await expect(text).toContainText('הכרטיס מקס (4321) לא משויך לשורה');
    await expect(text).toContainText('אין באפריל');
});

test('an Amex charge in the bank is not taken for a Max charge', async ({ device, bank }) => {
    bank.summary.transactions = [settlement('s1', '2026-03-10', -500, 'אמקס')];
    await open({ device, bank }, withMax(card('max-mar', NAME, 500, { bankCardIds: ['card-max'] })), [maxCard({ upcomingCharges: [], nextChargeDate: null })]);
    expect(await device.openReview()).toEqual([]);
});
