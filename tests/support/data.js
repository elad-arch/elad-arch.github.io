// Invented data only. The repo is public: never put real amounts, accounts, tokens or hosts here.
export const PASSWORD = 'test-password-1';
export const BANK_URL = 'https://bankbox.test-tailnet.ts.net';
export const BANK_TOKEN = 'bbx_fake_token_for_tests';

// "Today" in every test
export const NOW = '2026-03-15T10:00:00+02:00';
export const PAST = '2026-02';
export const CURRENT = '2026-03';
export const NEXT = '2026-04';

const once = { isRecurring: false, dayOfMonth: null };

export const oneTime = (id, description, amount, extra = {}) =>
    ({ id, description, amount, type: 'onetime', recurrence: { ...once }, tags: [], checked: true, ...extra });

export const recurring = (id, description, amount, dayOfMonth, recurringId, extra = {}) =>
    ({ id, description, amount, type: 'onetime', recurrence: { isRecurring: true, dayOfMonth }, recurringId, tags: [], checked: true, ...extra });

export const card = (id, description, amount, extra = {}) =>
    ({ id, description, amount, type: 'variable', recurrence: { ...once }, tags: [], checked: true, ...extra });

export const loan = (id, description, amount, extra = {}) => ({
    id, description, amount, type: 'loan', recurrence: { ...once }, tags: [], checked: true, completed: false,
    globalLoanId: 'loan-car', originalLoanAmount: 12000, loanTotal: 24, loanCurrent: 6, loanBillingDay: 5, ...extra
});

/** A normalized data set: loading it into the app must not change it. */
export function baseData({ connected = true } = {}) {
    return {
        [PAST]: {
            balance: 500,
            income: [recurring('salary-feb', 'משכורת', 9000, 10, 'rec-salary')],
            expenses: [recurring('rent-feb', 'שכירות', 3000, 1, 'rec-rent')]
        },
        [CURRENT]: {
            balance: 2000,
            income: [recurring('salary-mar', 'משכורת', 9000, 10, 'rec-salary')],
            expenses: [
                recurring('rent-mar', 'שכירות', 3000, 1, 'rec-rent'),
                card('card-mar', 'ויזה 1234', 1500, { bankCardIds: ['card-1'] }),
                loan('loan-mar', 'הלוואת רכב', 500),
                oneTime('gift-mar', 'מתנה', 250)
            ]
        },
        [NEXT]: {
            balance: 5750, // 2000 + 9000 - (3000 + 1500 + 500 + 250)
            income: [recurring('salary-apr', 'משכורת', 9000, 10, 'rec-salary')],
            expenses: [
                recurring('rent-apr', 'שכירות', 3000, 1, 'rec-rent'),
                card('card-apr', 'ויזה 1234', 0),
                loan('loan-apr', 'הלוואת רכב', 500, { loanCurrent: 7 })
            ]
        },
        tags: {},
        settings: connected ? { bankbox: { baseUrl: BANK_URL, token: BANK_TOKEN } } : {}
    };
}

export const bankCard = (id, charges = [], extra = {}) => ({
    id, provider: 'visaCal', name: 'כרטיס לדוגמה', last4: '1234', estimated: false,
    nextChargeDate: charges[0]?.date ?? null, upcomingCharges: charges, ...extra
});

export const bankTx = (id, date, amount, description, extra = {}) =>
    ({ id, kind: 'bank', status: 'completed', date, amount, description, isCardSettlement: false, ...extra });

export const settlement = (id, date, amount, description, extra = {}) =>
    bankTx(id, date, amount, description, { isCardSettlement: true, ...extra });

/** By default the bank agrees with baseData(), so there is nothing to propose. */
export const bankSummary = (extra = {}) => ({
    apiVersion: 1,
    generatedAt: '2026-03-15T07:30:00Z',
    lastScrapeAt: '2026-03-15T07:00:00Z',
    lastScrapeStatus: 'ok',
    accounts: [{ id: 'acc-1', balance: 2000, balanceAt: '2026-03-15T07:00:00Z' }],
    cards: [bankCard('card-1')],
    transactions: [],
    ...extra
});
