// What BankBox data is offered for approval, and what an approval changes.
import { test, expect } from '../support/fixtures.js';
import { CURRENT, NEXT, PAST, baseData, bankCard, bankTx, card, loan, settlement } from '../support/data.js';

const expense = (data, month, id) => data[month].expenses.find(t => t.id === id);

/** One proposal of each kind. */
function fillBank(bank) {
    bank.summary.accounts[0].balance = 1750.25;
    bank.summary.cards = [bankCard('card-1', [{ date: '2026-04-01', amount: 1800 }])];
    bank.summary.transactions = [bankTx('tx-rent', '2026-03-01', -3000, 'העברה לשוכר')];
}
const ALL = ['balance', `card:${NEXT}:card-apr`, 'pass:rent-mar'];

test.describe('approval', () => {
    test('nothing changes before approval, or when closing the review', async ({ device, bank }) => {
        fillBank(bank);
        await device.open(baseData());
        await expect(device.page.locator('#bankUpdatesText')).toHaveText('3 עדכונים מהבנק');
        expect(await device.data()).toEqual(baseData());

        expect(await device.openReview()).toEqual(ALL);
        expect(await device.data()).toEqual(baseData());
        await device.page.getByRole('button', { name: 'לא עכשיו' }).click();
        expect(await device.data()).toEqual(baseData());
    });

    test('approving everything changes exactly the approved values', async ({ device, bank }) => {
        fillBank(bank);
        await device.open(baseData());
        await device.openReview();
        await device.approve(ALL);

        const expected = baseData();
        expected[CURRENT].balance = 1750.25;
        expected.settings.bankbox.appliedBalance = { month: CURRENT, value: 1750.25, at: '2026-03-15T07:00:00Z' };
        Object.assign(expense(expected, CURRENT, 'rent-mar'), {
            checked: false,
            bankPassed: { txId: 'tx-rent', date: '2026-03-01', amount: -3000, description: 'העברה לשוכר' },
            bankMatchPattern: 'העברה לשוכר'
        });
        Object.assign(expense(expected, NEXT, 'card-apr'), {
            amount: 1800, bankEstimate: { date: '2026-04-01', at: '2026-03-15T07:30:00Z' }
        });
        expected[NEXT].balance = 8500.25; // 1750.25 + 9000 - (1500 + 500 + 250)
        expect(await device.data()).toEqual(expected);
        await expect(device.page.locator('#bankUpdatesBanner')).toBeHidden();
        await expect(device.page.locator('#balanceBankChip')).toContainText('מהבנק');
        await expect(device.row('שכירות')).toContainText('עבר בבנק · 1/3');
    });

    for (const key of ALL) {
        test(`approving only ${key} leaves the rest pending`, async ({ device, bank }) => {
            fillBank(bank);
            await device.open(baseData());
            await device.openReview();
            await device.approve([key]);
            const data = await device.data();
            expect({
                balance: data[CURRENT].balance !== 2000,
                [`card:${NEXT}:card-apr`]: expense(data, NEXT, 'card-apr').amount !== 0,
                'pass:rent-mar': !expense(data, CURRENT, 'rent-mar').checked
            }).toEqual(Object.fromEntries(ALL.map(k => [k, k === key])));
            expect(data[PAST]).toEqual(baseData()[PAST]);
            expect(await device.openReview()).toEqual(ALL.filter(k => k !== key));
        });
    }

    test('with nothing selected there is nothing to apply', async ({ device, bank }) => {
        fillBank(bank);
        await device.open(baseData());
        await device.openReview();
        for (const box of await device.page.locator('#bankReviewList input').all()) await box.uncheck();
        await expect(device.page.locator('#bankReviewApplyBtn')).toBeDisabled();
    });

    test('undo reverts the whole approval', async ({ device, bank }) => {
        fillBank(bank);
        await device.open(baseData());
        await device.openReview();
        await device.approve(ALL);
        await device.page.locator('#undoBtn').click();
        expect(await device.data()).toEqual(baseData());
        expect(await device.openReview()).toEqual(ALL);
    });

    test('an approved value can still be changed by hand', async ({ device, bank }) => {
        fillBank(bank);
        await device.open(baseData());
        await device.openReview();
        await device.approve(['pass:rent-mar']);
        await device.row('שכירות').locator('.transaction-check').click();
        const rent = expense(await device.data(), CURRENT, 'rent-mar');
        expect(rent.checked).toBe(true);
        expect(rent).not.toHaveProperty('bankPassed');
    });

    test('while viewing another month, a manual sync goes to the current month and changes nothing else', async ({ device, bank }) => {
        fillBank(bank);
        await device.open(baseData(), { month: PAST });
        await expect(device.page.locator('#bankUpdatesBanner')).toBeHidden();
        await device.page.locator('#bankStatusLine').click();
        await expect(device.page.locator('#bankReviewModal')).toHaveClass(/active/);
        await expect(device.page.locator('#currentMonthDisplay')).toHaveText('מרץ 2026');
        await device.approve(['balance']);
        const data = await device.data();
        expect(data[CURRENT].balance).toBe(1750.25);
        expect(data[PAST]).toEqual(baseData()[PAST]);
    });
});

/** Each case: change the data / summary, and list the proposals that should be offered. */
async function expectProposals({ device, bank }, { transactions = [], cards, data = baseData() }, expected) {
    bank.summary.transactions = transactions;
    if (cards) bank.summary.cards = cards;
    await device.open(data);
    expect(await device.openReview()).toEqual(expected);
    return device.page.locator('#bankReviewList');
}

test.describe('card charges that already left the account', () => {
    for (const [name, description, extra] of [
        ['with quotes', 'ויזה כא"ל'],
        ['with Hebrew gershayim', 'כא״ל חיוב חודשי'],
        ['in English', 'VISA CAL 03/26'],
        ['general word only', 'חיוב ויזה'],
        ['by settlementProvider, over the text', 'ישראכרט', { settlementProvider: 'visaCal' }]
    ]) {
        test(`recognized ${name}`, async ({ device, bank }) => {
            await expectProposals({ device, bank }, { transactions: [settlement('s1', '2026-03-10', -1480, description, extra)] }, ['pass:card-mar']);
        });
    }

    for (const [name, tx] of [
        ['another company', settlement('s1', '2026-03-10', -1500, 'ישראכרט')],
        ['"cal" inside another word', settlement('s1', '2026-03-10', -1500, 'LOCAL SHOP')],
        ['a transaction not marked as a settlement', bankTx('s1', '2026-03-10', -1500, 'ויזה כאל')],
        ['last month', settlement('s1', '2026-02-27', -1500, 'ויזה כאל')],
        ['still pending', settlement('s1', '2026-03-10', -1500, 'ויזה כאל', { status: 'pending' })]
    ]) {
        test(`not matched: ${name}`, async ({ device, bank }) => {
            await expectProposals({ device, bank }, { transactions: [tx] }, []);
        });
    }

    test('approving stops counting the card, without learning the description', async ({ device, bank }) => {
        await expectProposals({ device, bank }, { transactions: [settlement('s1', '2026-03-10', -1480, 'ויזה כא"ל')] }, ['pass:card-mar']);
        await device.approve(['pass:card-mar']);
        const row = expense(await device.data(), CURRENT, 'card-mar');
        expect(row).toMatchObject({ checked: false, amount: 1500, bankPassed: { txId: 's1' } });
        expect(row).not.toHaveProperty('bankMatchPattern');
    });

    test('several cards of one company: each row gets its own closest charge', async ({ device, bank }) => {
        const data = baseData();
        data[CURRENT].expenses.push(card('card2-mar', 'ויזה 5678', 800, { bankCardIds: ['card-2'] }));
        data[NEXT].balance = 4950;
        const list = await expectProposals({ device, bank }, {
            data,
            cards: [bankCard('card-1'), bankCard('card-2', [], { last4: '5678' })],
            transactions: [settlement('s1', '2026-03-10', -810, 'ויזה כאל'), settlement('s2', '2026-03-10', -1490, 'ויזה כאל')]
        }, ['pass:card-mar', 'pass:card2-mar']);
        await expect(list.locator('.bank-review-row', { hasText: 'ויזה 1234' })).toContainText('₪1,490');
        await expect(list.locator('.bank-review-row', { hasText: 'ויזה 5678' })).toContainText('₪810');
    });

    test('one charge is never used for two cards', async ({ device, bank }) => {
        const data = baseData();
        data[CURRENT].expenses.push(card('card2-mar', 'ויזה 5678', 1500, { bankCardIds: ['card-2'] }));
        await expectProposals({ device, bank }, {
            data, cards: [bankCard('card-1'), bankCard('card-2')],
            transactions: [settlement('s1', '2026-03-10', -1500, 'ויזה כאל')]
        }, ['pass:card-mar']);
    });

    test('when a charge date is known, only a charge on that date counts', async ({ device, bank }) => {
        await expectProposals({ device, bank }, {
            cards: [bankCard('card-1', [{ date: '2026-03-20', amount: 1500 }])],
            transactions: [settlement('s1', '2026-03-10', -1500, 'ויזה כאל')]
        }, []);
    });
});

test.describe('standing orders to the card company ("הרשאה")', () => {
    test('not taken as the card charge; matched to the loan it pays', async ({ device, bank }) => {
        await expectProposals({ device, bank }, { transactions: [settlement('s1', '2026-03-05', -500, 'הרשאה כאל')] }, ['pass:loan-mar']);
    });

    test('taken as the card charge only when the amount is nearly identical, with a warning', async ({ device, bank }) => {
        const list = await expectProposals({ device, bank }, { transactions: [settlement('s1', '2026-03-10', -1505, 'הרשאה כאל')] }, ['pass:card-mar']);
        await expect(list).toContainText('כדאי לוודא');
    });

    test('ignored when it matches nothing', async ({ device, bank }) => {
        await expectProposals({ device, bank }, { transactions: [settlement('s1', '2026-03-10', -900, 'הרשאה כאל')] }, []);
    });
});

test.describe('upcoming card amounts', () => {
    const upcoming = (...charges) => [bankCard('card-1', charges)];

    test('offered in the month the charge falls in', async ({ device, bank }) => {
        const list = await expectProposals({ device, bank }, {
            cards: upcoming({ date: '2026-03-31', amount: 1600 }, { date: '2026-04-01', amount: 700 }, { date: '2026-04-15', amount: 50.5 })
        }, [`card:${CURRENT}:card-mar`, `card:${NEXT}:card-apr`]);
        await expect(list).toContainText('ויזה 1234 · אפריל');
        await device.approve([`card:${NEXT}:card-apr`]);
        const data = await device.data();
        expect(expense(data, NEXT, 'card-apr').amount).toBe(750.5);
        expect(expense(data, CURRENT, 'card-mar').amount).toBe(1500);
    });

    test('across the end of the year', async ({ device, bank }) => {
        const data = baseData();
        data['2026-12'] = data[CURRENT];
        data['2027-01'] = data[NEXT];
        for (const month of [PAST, CURRENT, NEXT]) delete data[month];
        bank.summary.cards = upcoming({ date: '2027-01-01', amount: 640 });
        await device.setTime('2026-12-20T10:00:00+02:00');
        await device.open(data, { month: '2026-12' });
        expect(await device.openReview()).toEqual(['card:2027-01:card-apr']);
    });

    for (const [name, change] of [
        ['the card link, before the name', rows => {
            rows.push(card('linked', 'שם אחר', 0, { bankCardIds: ['card-1'] }));
            return 'linked';
        }],
        ['recurringId, before the name', rows => {
            rows.push(card('series', 'שם אחר', 0, { recurringId: 'rec-card' }));
            return 'series';
        }]
    ]) {
        test(`the row in the target month is found by ${name}`, async ({ device, bank }) => {
            const data = baseData();
            expense(data, CURRENT, 'card-mar').recurringId = 'rec-card';
            const id = change(data[NEXT].expenses);
            await expectProposals({ device, bank }, { data, cards: upcoming({ date: '2026-04-01', amount: 700 }) }, [`card:${NEXT}:${id}`]);
        });
    }

    test('not offered for an inactive row, an unlinked row, an unchanged amount or a past charge', async ({ device, bank }) => {
        const data = baseData();
        expense(data, NEXT, 'card-apr').checked = false;
        data[CURRENT].expenses.push(card('unlinked', 'מאסטרקארד', 100));
        await expectProposals({ device, bank }, {
            data,
            cards: upcoming({ date: '2026-02-20', amount: 90 }, { date: '2026-03-20', amount: 1500 }, { date: '2026-04-01', amount: 700 })
        }, []);
    });

    test('a month that does not exist yet gives a message, and is not created', async ({ device, bank }) => {
        await expectProposals({ device, bank }, { cards: upcoming({ date: '2026-05-01', amount: 700 }) }, []);
        await device.page.locator('#bankStatusLine').click();
        await expect(device.page.locator('#confirmModalText')).toContainText('יש חיוב אשראי צפוי במאי');
        expect(await device.data()).toEqual(baseData());
    });
});

test.describe('planned transactions that passed in the bank', () => {
    test('income and expenses, by amount', async ({ device, bank }) => {
        await expectProposals({ device, bank }, {
            transactions: [bankTx('t1', '2026-03-09', 9100, 'שכר'), bankTx('t2', '2026-03-05', -500, 'החזר הלוואה'), bankTx('t3', '2026-03-06', -777, 'קנייה')]
        }, ['pass:loan-mar', 'pass:salary-mar']);
    });

    test('between equal amounts, the closest day wins', async ({ device, bank }) => {
        const data = baseData();
        data[CURRENT].expenses.push(loan('loan-late', 'הלוואה אחרת', 500, { globalLoanId: 'loan-late', loanBillingDay: 20 }));
        await device.setTime('2026-03-25T10:00:00+02:00');
        await expectProposals({ device, bank }, { data, transactions: [bankTx('t1', '2026-03-20', -500, 'החזר')] }, ['pass:loan-late']);
    });

    test('a learned description matches even when the amount changed, and still needs approval', async ({ device, bank }) => {
        const data = baseData();
        expense(data, CURRENT, 'rent-mar').bankMatchPattern = 'העברה לשוכר';
        await expectProposals({ device, bank }, { data, transactions: [bankTx('t1', '2026-03-01', -3500, 'העברה ל"שוכר" 77')] }, ['pass:rent-mar']);
        expect(await device.data()).toEqual(data);
    });

    test('one bank transaction marks one row, and marked rows are not offered again', async ({ device, bank }) => {
        const data = baseData();
        const passed = { txId: 't0', date: '2026-03-01', amount: -3000, description: 'x' };
        Object.assign(expense(data, CURRENT, 'rent-mar'), { checked: false, bankPassed: passed });
        data[NEXT].balance = 8750;
        await expectProposals({ device, bank }, { data, transactions: [bankTx('t0', '2026-03-01', -3000, 'x')] }, []);
    });
});

test('several accounts are summed; an account without a balance is skipped', async ({ device, bank }) => {
    bank.summary.accounts = [{ id: 'a', balance: 0.1 }, { id: 'b', balance: 0.2 }, { id: 'c', balance: null }];
    await device.open(baseData());
    await device.openReview();
    await device.approve(['balance']);
    expect((await device.data())[CURRENT].balance).toBe(0.3);
});

test('text from the bank is shown as text, not as HTML', async ({ device, bank }) => {
    const evil = '<img src=x onerror="window.hacked=1">';
    const list = await expectProposals({ device, bank }, { transactions: [bankTx('t1', '2026-03-01', -3000, evil)] }, ['pass:rent-mar']);
    await expect(list).toContainText(evil);
    await expect(list.locator('img')).toHaveCount(0);
});
