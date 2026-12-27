// Regular and immediate card charges, one bank line for several cards, and data that must not be trusted blindly.
import { test, expect } from '../support/fixtures.js';
import { CURRENT, NEXT, baseData, bankCard, bankTx, card, settlement } from '../support/data.js';

const cal = (id, date, amount, extra) => settlement(id, date, amount, 'כאל', { settlementProvider: 'visaCal', ...extra });
const regular = (date, amount) => ({ date, amount, kind: 'regular' });
const immediate = (date, amount) => ({ date, amount, kind: 'immediate' });
const cardTx = (id, processedDate, amount, accountId = 'card-1') =>
    bankTx(id, '2026-03-05', amount, 'חנות לדוגמה', { kind: 'card', accountId, processedDate });
const immediateRow = (id, date, amount, cardId = 'card-1') => ({
    ...baseData()[CURRENT].expenses[3], id, description: `חיוב מיידי ${id}`, amount, bankImmediate: { cardId, date }
});
const find = (data, month, id) => data[month].expenses.find(t => t.id === id);
const final = device => device.page.locator('#finalBalance');

/** baseData() with a second Cal card, 800, in the current month. */
function twoCards(bank) {
    const data = baseData();
    data[CURRENT].expenses.push(card('card2-mar', 'ויזה 5678', 800, { bankCardIds: ['card-2'] }));
    bank.summary.cards = [bankCard('card-1'), bankCard('card-2', [], { last4: '5678' })];
    return data;
}

test.describe('immediate charges', () => {
    test('an immediate charge that posted today does not mark the monthly charge as passed', async ({ device, bank }) => {
        bank.summary.cards = [bankCard('card-1', [immediate('2026-03-15', 120), regular('2026-03-20', 1500)])];
        bank.summary.transactions = [cal('s1', '2026-03-15', -120)];
        await device.open(baseData());
        expect(await device.openReview()).toEqual([]);
        await expect(final(device)).toHaveText('₪5,750');
    });

    test('the monthly charge posted on the 1st, an immediate one is due on the 24th', async ({ device, bank }) => {
        bank.summary.cards = [bankCard('card-1', [immediate('2026-03-24', 120), regular('2026-04-01', 1800)], { regularChargeDay: 1 })];
        bank.summary.transactions = [cal('s1', '2026-03-01', -1500)];
        await device.open(baseData());
        const keys = ['pass:card-mar', `card:${NEXT}:card-apr`, 'immediate:card-1:2026-03-24'];
        expect((await device.openReview()).sort()).toEqual([...keys].sort());
        expect(await device.data()).toEqual(baseData());

        await device.approve(keys);
        const data = await device.data();
        expect(find(data, CURRENT, 'card-mar')).toMatchObject({ amount: 1500, checked: false, bankPassed: { txId: 's1' } });
        expect(find(data, NEXT, 'card-apr').amount).toBe(1800);
        const added = data[CURRENT].expenses.filter(t => t.bankImmediate);
        expect(added).toEqual([{
            id: expect.any(String), description: 'חיוב מיידי · ויזה 1234', amount: 120, type: 'onetime',
            recurrence: { isRecurring: false, dayOfMonth: null }, tags: [], checked: true,
            bankImmediate: { cardId: 'card-1', date: '2026-03-24' },
            bankEstimate: { date: '2026-03-24', at: '2026-03-15T07:30:00Z' }
        }]);
        await expect(final(device)).toHaveText('₪7,130'); // 5750 + 1500 - 120
        expect(await device.openReview()).toEqual([]);

        await device.page.locator('#undoBtn').click();
        expect(await device.data()).toEqual(baseData());
    });

    test('offered even when the card row was already marked as passed', async ({ device, bank }) => {
        const data = baseData();
        find(data, CURRENT, 'card-mar').checked = false;
        bank.summary.cards = [bankCard('card-1', [immediate('2026-03-24', 120)])];
        await device.open(data);
        expect(await device.openReview()).toEqual(['immediate:card-1:2026-03-24']);
    });

    test('an added row follows the amount, and is not added twice', async ({ device, bank }) => {
        const data = baseData();
        data[CURRENT].expenses.push(immediateRow('imm', '2026-03-24', 120));
        bank.summary.cards = [bankCard('card-1', [immediate('2026-03-24', 150)])];
        await device.open(data);
        expect(await device.openReview()).toEqual([`card:${CURRENT}:imm`]);
    });

    test('an added row is offered as passed once the charge posts, even a few days late', async ({ device, bank }) => {
        const data = baseData();
        data[CURRENT].expenses.push(immediateRow('imm', '2026-03-12', 120));
        bank.summary.cards = [bankCard('card-1', [regular('2026-04-01', 0)], { regularChargeDay: 1 })];
        bank.summary.transactions = [cal('s1', '2026-03-14', -120), cardTx('c1', '2026-03-12', -70), cardTx('c2', '2026-03-12', -50)];
        await device.open(data);
        expect(await device.openReview()).toEqual(['pass:imm']);
    });

    test('one line for the immediate charges of two cards marks both rows', async ({ device, bank }) => {
        const data = twoCards(bank);
        data[CURRENT].expenses.push(immediateRow('imm1', '2026-03-15', 120), immediateRow('imm2', '2026-03-15', 30, 'card-2'));
        bank.summary.cards[0].upcomingCharges = [immediate('2026-03-15', 120)];
        bank.summary.cards[1].upcomingCharges = [immediate('2026-03-15', 30)];
        bank.summary.transactions = [cal('s1', '2026-03-15', -150)];
        await device.open(data);
        expect(await device.openReview()).toEqual(['pass:imm1', 'pass:imm2']);
    });

    test('a past immediate charge is not taken for the monthly one', async ({ device, bank }) => {
        bank.summary.cards = [bankCard('card-1', [], { regularChargeDay: 20 })];
        bank.summary.transactions = [cal('s1', '2026-03-12', -120), cardTx('c1', '2026-03-12', -120)];
        await device.open(baseData());
        expect(await device.openReview()).toEqual([]);
    });
});

test.describe('one bank line for several cards', () => {
    for (const [name, amount] of [['exact', -2300], ['a little different', -2250]]) {
        test(`marks all the cards it covers (${name})`, async ({ device, bank }) => {
            const data = twoCards(bank);
            bank.summary.transactions = [cal('s1', '2026-03-10', amount)];
            await device.open(data);
            expect(await device.openReview()).toEqual(['pass:card-mar', 'pass:card2-mar']);
            await expect(device.page.locator('#bankReviewList')).toContainText('שורה אחת לכמה כרטיסים');
            await device.approve(['pass:card-mar', 'pass:card2-mar']);
            await expect(final(device)).toHaveText('₪7,250');
        });
    }

    test('a line that fits one card marks only that card', async ({ device, bank }) => {
        const data = twoCards(bank);
        bank.summary.transactions = [cal('s1', '2026-03-10', -810)];
        await device.open(data);
        expect(await device.openReview()).toEqual(['pass:card2-mar']);
    });

    test('a bank line already used for one row is not offered for another', async ({ device, bank }) => {
        const data = twoCards(bank);
        const passed = (txId, amount) => ({ checked: false, bankPassed: { txId, date: '2026-03-10', amount, description: 'x' } });
        // Both lines would also fit another row: 810 the second card, 250 the gift
        Object.assign(find(data, CURRENT, 'card-mar'), passed('s1', -810));
        Object.assign(find(data, CURRENT, 'rent-mar'), passed('t1', -250));
        bank.summary.transactions = [cal('s1', '2026-03-10', -810), bankTx('t1', '2026-03-10', -250, 'x')];
        await device.open(data);
        expect(await device.openReview()).toEqual([]);
    });
});

test('a refund from the card company is not a charge', async ({ device, bank }) => {
    bank.summary.transactions = [cal('s1', '2026-03-10', 1500)];
    await device.open(baseData());
    expect(await device.openReview()).toEqual([]);
});

test('a credit larger than the purchases gives 0, never a negative expense', async ({ device, bank }) => {
    bank.summary.cards = [bankCard('card-1', [regular('2026-03-20', -75)])];
    await device.open(baseData());
    expect(await device.openReview()).toEqual([`card:${CURRENT}:card-mar`]);
    await expect(device.page.locator('#bankReviewList')).toContainText('צפוי זיכוי של ₪75');
    await device.approve([`card:${CURRENT}:card-mar`]);
    expect(find(await device.data(), CURRENT, 'card-mar').amount).toBe(0);
});

test('foreign currency is left out, and the balance says so', async ({ device, bank }) => {
    bank.summary.accounts.push({ id: 'acc-2', balance: 1000, currency: 'USD' });
    bank.summary.transactions = [bankTx('t1', '2026-03-03', -250, 'fee', { currency: 'USD' })];
    await device.open(baseData());
    expect(await device.openReview()).toEqual([]);
    await device.page.locator('#bankStatusLine').click();
    await expect(device.page.locator('#confirmModalText')).toContainText('חשבון במטבע חוץ לא נכלל');
});

test('after a failed bank sync the status shows the time of the last good data', async ({ device, bank }) => {
    bank.summary.lastScrapeStatus = 'partial';
    bank.summary.sources = [
        { provider: 'mizrahi', kind: 'bank', ok: false, lastSuccessAt: '2026-03-12T07:00:00Z', lastScrapeAt: '2026-03-15T07:00:00Z' },
        { provider: 'visaCal', kind: 'card', ok: true, lastSuccessAt: '2026-03-15T07:00:00Z', lastScrapeAt: '2026-03-15T07:00:00Z' }
    ];
    await device.open(baseData());
    await expect(device.page.locator('#bankStatusLine')).toHaveText('BankBox · נתוני בנק מ-12.3, 09:00 (לא עודכן: מזרחי טפחות)');
});
