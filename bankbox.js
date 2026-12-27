// bankbox.js - חיבור ל-BankBox (שרת הבנק הפרטי, דרך Tailscale). קריאה בלבד.
//
// עקרונות:
// - שום דבר לא משתנה בלי אישור: הסנכרון רק מציע עדכונים, והמשתמש בוחר מה להחיל.
// - עו"ש וסימון "עבר בבנק": רק בחודש הנוכחי (של היום). חיובי אשראי צפויים: בחודש שבו החיוב יורד. חודשים שעברו לא מושפעים.
// - הכל נשאר ידני: אפשר לשנות כל ערך גם אחרי עדכון מהבנק.
//
// API: GET {baseUrl}/api/mazpen/v1/summary?since=YYYY-MM-DD, עם Authorization: Bearer <token>.
// ההגדרות (כתובת + מפתח) נשמרות ב-allData.settings.bankbox, מוצפנות יחד עם שאר הנתונים.

const BANKBOX_AUTO_SYNC_INTERVAL = 30 * 60 * 1000;

const bankbox = {
    summary: null,      // התשובה האחרונה מהשרת (בזיכרון בלבד)
    fetchedAt: 0,
    error: null,        // network | invalid_token | origin_not_allowed | version | http
    fetching: false,
    proposals: []
};

// זיהוי *שחיוב* בעו"ש הוא חיוב אשראי נעשה לפי isCardSettlement שמגיע מ-BankBox.
// מילות המפתח משמשות רק כדי לשייך את החיוב לחברת האשראי (אם BankBox לא שלח settlementProvider).
// הטקסט מנורמל קודם (בלי גרשיים), כך ש'ויזה כא"ל' נקרא 'ויזה כאל'. מילים באנגלית נבדקות כמילה שלמה.
const CARD_SETTLEMENT_KEYWORDS = {
    visaCal: ['כאל', 'כרטיסי אשראי לישראל', 'visa cal', 'cal'],
    isracard: ['ישראכרט', 'isracard'],
    max: ['מקס', 'לאומי קארד', 'max'],
    amex: ['אמריקן', 'אמקס', 'amex', 'american express'],
    diners: ['דיינרס', 'diners']
};
// מילים כלליות, נבדקות רק אם אף מילה ספציפית לא נמצאה
const CARD_SETTLEMENT_FALLBACK = { visaCal: ['ויזה', 'visa'] };
// "הרשאה" היא הוראת קבע לחברת האשראי (למשל החזר הלוואה), ולא בהכרח החיוב החודשי של הכרטיס
const STANDING_ORDER_WORDS = ['הרשאה', 'הוראת קבע'];

const BANK_PROVIDER_NAMES = {
    visaCal: 'כאל', isracard: 'ישראכרט', max: 'מקס', amex: 'אמריקן אקספרס', diners: 'דיינרס', mizrahi: 'מזרחי טפחות'
};

const BANKBOX_ERROR_TEXTS = {
    network: 'לא מצליח להגיע ל-BankBox בכתובת הזו. כדאי לבדוק ש-Tailscale מחובר, ולנסות לפתוח בדפדפן את הכתובת עם ‎/healthz בסוף – צריך להופיע ok.',
    cors: 'BankBox זמין, אבל הדפדפן חסם את התשובה (CORS). כנראה שכתובת המצפן שפתוחה עכשיו לא מופיעה בדיוק ב-MAZPEN_ORIGINS בשרת.',
    timeout: 'BankBox לא ענה בזמן. כדאי לנסות שוב בעוד רגע.',
    invalid_token: 'מפתח הגישה לא תקין או שבוטל. אפשר ליצור מפתח חדש ב-BankBox.',
    origin_not_allowed: 'BankBox לא מאשר את כתובת המצפן. צריך להוסיף אותה ל-MAZPEN_ORIGINS בשרת.',
    version: 'גרסת ה-API של BankBox לא נתמכת.',
    unreachable: 'המצפן עובד, אבל BankBox לא עונה. כדאי לבדוק שהוא פועל בשרת, ולנסות שוב בעוד רגע.',
    http: 'BankBox החזיר שגיאה. כדאי לנסות שוב מאוחר יותר.',
    bad_url: 'הכתובת צריכה להתחיל ב-https:// (למשל https://bankbox.xxxx.ts.net).',
    not_tsnet: 'הכתובת צריכה להיות כתובת ה-Tailscale של BankBox, שמסתיימת ב-ts.net (למשל https://bankbox.xxxx.ts.net). כתובת IP או שם קצר לא יעבדו.',
    port: 'הכתובת לא צריכה לכלול פורט (למשל :8080). משתמשים בכתובת של tailscale serve, בלי פורט: https://bankbox.xxxx.ts.net'
};

function getBankboxSettings() {
    return (allData.settings && allData.settings.bankbox) || null;
}

// על השרת הפרטי (server/) הבקשות ל-BankBox עוברות דרך הכתובת של המצפן עצמו, ולכן אין צורך להזין כתובת
function privateServerUrl() {
    return location.protocol === 'https:' && /\.ts\.net$/i.test(location.hostname) ? location.origin : null;
}

// הכתובת והמפתח שמשתמשים בהם בפועל. הכתובת השמורה לא משתנה, כי הגיבוי משותף גם לאתר ב-Vercel.
function getBankboxConnection() {
    const cfg = getBankboxSettings() || {};
    return { baseUrl: privateServerUrl() || cfg.baseUrl, token: cfg.token };
}

function isBankboxConfigured() {
    const cfg = getBankboxConnection();
    return !!(cfg.baseUrl && cfg.token);
}

// מחזיר { url } או { error }. מקבל גם כתובת שהודבקה עם נתיב (למשל ‎/settings) ומשאיר רק את הבסיס.
function parseBankboxUrl(value) {
    let url;
    try { url = new URL(String(value || '').trim()); } catch (e) { return { error: 'bad_url' }; }
    if (url.protocol !== 'https:') return { error: 'bad_url' };
    if (url.port) return { error: 'port' };
    if (!/\.ts\.net$/i.test(url.hostname)) return { error: 'not_tsnet' };
    return { url: url.origin };
}

function normalizeBankboxUrl(value) {
    return parseBankboxUrl(value).url || null;
}

function timeoutSignal(ms) {
    return (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) ? AbortSignal.timeout(ms) : undefined;
}

// כשהבקשה נכשלה בלי תשובה: בודקים אם השרת בכלל זמין, כדי להבדיל בין "אין חיבור" לבין חסימת CORS
async function diagnoseBankboxFailure(baseUrl) {
    try {
        await fetch(`${baseUrl}/healthz`, { mode: 'no-cors', cache: 'no-store', signal: timeoutSignal(8000) });
        return 'cors';
    } catch (e) {
        return 'network';
    }
}

function shiftDateKey(dateKey, days) {
    const [y, m, d] = dateKey.split('-').map(Number);
    const date = new Date(Date.UTC(y, m - 1, d + days));
    return date.toISOString().slice(0, 10);
}

// טקסט השגיאה, עם הכתובת שאליה ניסינו לפנות ופרטים טכניים - כדי שאפשר יהיה לזהות טעות הקלדה או חסימה
function bankboxErrorText(result, baseUrl) {
    const lines = [BANKBOX_ERROR_TEXTS[result.error] || BANKBOX_ERROR_TEXTS.http];
    if (['network', 'cors', 'timeout'].includes(result.error) && baseUrl) lines.push(`כתובת: ${baseUrl}`);
    if (result.detail) lines.push(`פרטים: ${result.detail}${result.sw ? ` · רכיב אופליין: ${result.sw}` : ''}`);
    return lines.join('\n');
}

async function fetchBankboxSummary(cfg) {
    const since = shiftDateKey(`${getCurrentMonthKey()}-01`, -10);
    let response;
    try {
        response = await fetch(`${cfg.baseUrl}/api/mazpen/v1/summary?since=${since}`, {
            headers: { Authorization: `Bearer ${cfg.token}` },
            cache: 'no-store',
            signal: timeoutSignal(20000)
        });
    } catch (e) {
        if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) return { ok: false, error: 'timeout' };
        const detail = e ? `${e.name || 'Error'}: ${e.message || ''}`.trim() : '';
        const sw = typeof getServiceWorkerVersion === 'function' ? await getServiceWorkerVersion() : '';
        return { ok: false, error: await diagnoseBankboxFailure(cfg.baseUrl), detail, sw };
    }
    if (response.status === 401) return { ok: false, error: 'invalid_token' };
    if (response.status === 403) return { ok: false, error: 'origin_not_allowed' };
    if (response.status === 502 && cfg.baseUrl === privateServerUrl()) return { ok: false, error: 'unreachable' };
    if (!response.ok) return { ok: false, error: 'http' };
    let data;
    try { data = await response.json(); } catch (e) { return { ok: false, error: 'http' }; }
    if (!data || data.apiVersion !== 1) return { ok: false, error: 'version' };
    return { ok: true, data };
}

// סנכרון: מושך נתונים ומחשב הצעות. לא משנה שום נתון.
async function syncBankbox({ manual = false } = {}) {
    if (!isBankboxConfigured() || bankbox.fetching) return;
    bankbox.fetching = true;
    renderBankStatus();
    const result = await fetchBankboxSummary(getBankboxConnection());
    bankbox.fetching = false;
    if (result.ok) {
        bankbox.summary = result.data;
        bankbox.fetchedAt = Date.now();
        bankbox.error = null;
    } else {
        bankbox.error = result.error;
    }
    refreshBankProposals();
    renderBankStatus();

    if (manual) {
        if (!result.ok) {
            openConfirmModal('שגיאה', sanitizeHTML(bankboxErrorText(result, getBankboxConnection().baseUrl)).replace(/\n/g, '<br>'), closeConfirmModal);
        } else if (bankbox.proposals.length > 0) {
            openBankReview();
        } else {
            openConfirmModal('מידע', `הכל מעודכן. אין שינויים מהבנק לחודש הנוכחי.${bankbox.note ? '<br>' + sanitizeHTML(bankbox.note) : ''}`, closeConfirmModal);
        }
    }
}

function maybeAutoSyncBankbox() {
    if (!sync.ready || !isBankboxConfigured()) return;
    if (Date.now() - bankbox.fetchedAt < BANKBOX_AUTO_SYNC_INTERVAL) return;
    syncBankbox();
}

// ---------- חישוב ההצעות (לחודש הנוכחי בלבד) ----------

function normalizeBankText(text) {
    return String(text || '').toLowerCase()
        .replace(/["'׳״`]/g, '')
        .replace(/[.,\-_/\\()]/g, ' ')
        .replace(/\s+/g, ' ').trim();
}

function textHasWord(text, word) {
    const w = normalizeBankText(word);
    if (/^[a-z0-9 ]+$/.test(w)) return new RegExp(`(^|[^a-z0-9])${w}($|[^a-z0-9])`).test(text);
    return text.includes(w);
}

function findProvider(text, table) {
    // המילה הארוכה קובעת: "אמקס" הוא אמריקן אקספרס, למרות ש"מקס" נמצא בתוכו
    let best = null;
    Object.keys(table).forEach(provider => table[provider].forEach(word => {
        if (textHasWord(text, word) && (!best || word.length > best.word.length)) best = { provider, word };
    }));
    return best && best.provider;
}

// לאיזו חברת אשראי שייך חיוב בעו"ש
function settlementProviderOf(tx) {
    if (tx.settlementProvider) return tx.settlementProvider;
    const text = normalizeBankText(tx.description);
    return findProvider(text, CARD_SETTLEMENT_KEYWORDS) || findProvider(text, CARD_SETTLEMENT_FALLBACK);
}

function isStandingOrder(tx) {
    const text = normalizeBankText(tx.description);
    return STANDING_ORDER_WORDS.some(word => textHasWord(text, word));
}

function amountsClose(a, b) {
    return Math.abs(Math.abs(a) - Math.abs(b)) <= Math.max(1, Math.abs(b) * 0.03);
}

// המצפן מנהל שקלים בלבד. סכומים במטבע אחר לא נכנסים לחישוב.
function isShekel(item) {
    return !item.currency || item.currency === 'ILS';
}

function daysBetween(fromKey, toKey) {
    return Math.round((Date.parse(toKey) - Date.parse(fromKey)) / (24 * 60 * 60 * 1000));
}

// ---------- שיוך כרטיסים לשורות ----------
// השיוך נשמר על השורה (bankCardIds). אם בחודש מסוים הוא חסר, השורה נמצאת לפי הסדרה או השם.
// כרטיס שהמשתמש בחר עבורו "בלי שיוך" נשמר ב-settings.bankbox.ignoredCards, ולא מוצע שוב.

function isLinkedTo(row, cardId) {
    return row.type === 'variable' && (row.bankCardIds || []).includes(cardId);
}

function isSameRow(a, b) {
    return (!!a.recurringId && a.recurringId === b.recurringId) || normalizeBankText(a.description) === normalizeBankText(b.description);
}

function isCardIgnored(cardId) {
    return ((getBankboxSettings() || {}).ignoredCards || []).includes(cardId);
}

// השורה שמשויכת לכרטיס: בחודש הנוכחי, ואם אין - בחודשים הבאים, ואחר כך בחודש האחרון שעבר
function findCardLink(cardId) {
    if (isCardIgnored(cardId)) return null;
    const now = getCurrentMonthKey();
    const months = getExistingMonths();
    const order = [...months.filter(key => key >= now).sort(), ...months.filter(key => key < now).sort().reverse()];
    for (const monthKey of order) {
        const row = (allData[monthKey].expenses || []).find(t => isLinkedTo(t, cardId));
        if (row) return { monthKey, row };
    }
    return null;
}

// השורה של הכרטיס בחודש מסוים: לפי השיוך, ואם אין - לפי סדרה או שם זהה
function findCardRow(cardId, monthKey, link = findCardLink(cardId)) {
    if (!link || !allData[monthKey]) return null;
    const rows = (allData[monthKey].expenses || []).filter(t => t.type === 'variable');
    return rows.find(t => isLinkedTo(t, cardId))
        || (link.row.recurringId ? rows.find(t => t.recurringId === link.row.recurringId) : null)
        || rows.find(t => isSameRow(t, link.row))
        || null;
}

// איזו חברת אשראי מוזכרת בשם של שורה. רק מילה שלמה (גם עם אות שימוש), כדי ש"מיכאל" לא ייחשב ל"כאל"
function rowProviderOf(row) {
    const text = ` ${normalizeBankText(row.description)} `;
    if (/ (מקס סטוק|max stock) /.test(text)) return null; // חנות, לא חברת האשראי
    return Object.keys(CARD_SETTLEMENT_KEYWORDS).find(provider => CARD_SETTLEMENT_KEYWORDS[provider]
        .some(word => new RegExp(` [הלבמוש]?${normalizeBankText(word)} `).test(text))) || null;
}

// השורות שאפשר לשייך: החודש הנוכחי, ושורות אשראי שקיימות רק בחודשים הבאים
function linkableRows() {
    const now = getCurrentMonthKey();
    const result = [];
    getExistingMonths().filter(key => key >= now).sort().forEach(monthKey => {
        (allData[monthKey].expenses || []).forEach(row => {
            if (row.type === 'loan' || row.bankImmediate) return;
            if (monthKey !== now && ((row.type !== 'variable' && !rowProviderOf(row)) || result.some(r => isSameRow(r.row, row)))) return;
            result.push({ monthKey, row });
        });
    });
    return result;
}

// הצעה לשיוך של כרטיס לא משויך: לפי 4 ספרות, ואם אין - לפי שם החברה. רק כשיש תשובה אחת ברורה
function suggestCardRow(card, candidates) {
    // שיוך לכרטיס שכבר לא קיים ב-BankBox (למשל אחרי חיבור מחדש) לא תופס את השורה
    const known = ((bankbox.summary && bankbox.summary.cards) || []).map(c => c.id);
    const free = candidates.filter(({ row }) => !(row.bankCardIds || []).some(id => known.includes(id)));
    const cardRowsFirst = matches => {
        const variable = matches.filter(({ row }) => row.type === 'variable');
        return variable.length ? variable : matches;
    };
    const digits = row => String(row.description).match(/\d{4,}/g) || [];
    if (card.last4) {
        const byDigits = cardRowsFirst(free.filter(({ row }) => digits(row).includes(card.last4)));
        if (byDigits.length) return byDigits[0];
    }
    // שורה עם 4 ספרות אחרות שייכת לכרטיס אחר
    const byProvider = cardRowsFirst(free.filter(({ row }) => rowProviderOf(row) === card.provider && !digits(row).length));
    if (byProvider.length <= 1) return byProvider[0] || null;
    // כמה שורות של אותה חברה: לפי מילים משותפות עם שם הכרטיס ב-BankBox
    const words = text => normalizeBankText(text).split(' ').filter(word => word.length > 2);
    const cardWords = words(card.name);
    const scored = byProvider.map(match => ({ match, score: words(match.row.description).filter(word => cardWords.includes(word)).length }))
        .sort((a, b) => b.score - a.score);
    return scored[0].score > scored[1].score ? scored[0].match : null;
}

// משייך כרטיס לשורה, בחודש שלה ובאותה שורה בחודשים הבאים. target ריק = בלי שיוך. חודשים שעברו לא משתנים.
function setCardRow(cardId, target) {
    getExistingMonths().filter(key => key >= getCurrentMonthKey()).forEach(monthKey => {
        const rows = (allData[monthKey].expenses || []).filter(t => t.type !== 'loan' && !t.bankImmediate);
        rows.filter(t => (t.bankCardIds || []).includes(cardId)).forEach(t => {
            t.bankCardIds = t.bankCardIds.filter(id => id !== cardId);
            if (t.bankCardIds.length === 0) delete t.bankCardIds;
        });
        if (!target || monthKey < target.monthKey) return;
        const row = monthKey === target.monthKey ? target.row
            : (target.row.recurringId && rows.find(t => t.recurringId === target.row.recurringId)) || rows.find(t => isSameRow(t, target.row));
        if (!row) return;
        row.type = 'variable';
        if (row.seriesTemplate) row.seriesTemplate.type = 'variable';
        row.bankCardIds = [...(row.bankCardIds || []), cardId];
    });
    const settings = allData.settings.bankbox;
    const ignored = (settings.ignoredCards || []).filter(id => id !== cardId);
    if (!target) ignored.push(cardId);
    if (ignored.length) settings.ignoredCards = ignored;
    else delete settings.ignoredCards;
}

function cardLabel(card) {
    return `${card.name || BANK_PROVIDER_NAMES[card.provider] || card.provider}${card.last4 ? ` (${card.last4})` : ''}`;
}

// ---------- חיובי אשראי: רגיל ומיידי ----------
// חברת האשראי מחייבת חלק מהעסקאות מיד, בתאריך נפרד מהחיוב החודשי (BankBox: kind = 'immediate').
// החיוב הרגיל שייך לשורת הכרטיס. חיוב מיידי הוא שורה חד-פעמית נפרדת (bankImmediate).

function regularChargesOf(card) {
    return (card.upcomingCharges || []).filter(c => typeof c.date === 'string' && c.kind !== 'immediate');
}

// חיובים מיידיים של כרטיס: צפויים, וגם כאלה שכבר ירדו החודש (לפי תאריך החיוב של תנועות הכרטיס)
function immediateChargesOf(card, transactions, monthKey) {
    const upcoming = (card.upcomingCharges || []).filter(c => typeof c.date === 'string');
    const charges = upcoming.filter(c => c.kind === 'immediate').map(c => ({ date: c.date, amount: c.amount, upcoming: true }));
    if (card.regularChargeDay) {
        const past = {};
        transactions.forEach(t => {
            const date = t.processedDate;
            if (t.kind !== 'card' || t.accountId !== card.id || t.status !== 'completed' || !isShekel(t)) return;
            if (typeof date !== 'string' || date.slice(0, 7) !== monthKey || bankDay(date) === card.regularChargeDay) return;
            if (upcoming.some(c => c.date === date)) return;
            past[date] = (past[date] || 0) - t.amount;
        });
        Object.keys(past).forEach(date => charges.push({ date, amount: past[date], upcoming: false }));
    }
    return charges.map(c => ({ ...c, amount: safeCalc(c.amount), cardId: card.id, provider: card.provider }));
}

// מחזיר פונקציה: לאיזה חיוב מיידי ({ provider, date }) שייכת שורת חיוב בעו"ש, או null אם זה לא חיוב מיידי
function immediateSettlementFinder(cards, immediates) {
    const isRegularDate = (provider, date) => cards.some(card => card.provider === provider
        && (card.regularChargeDay === bankDay(date) || regularChargesOf(card).some(c => c.date === date)));
    const groups = [];
    immediates.forEach(c => {
        let group = groups.find(g => g.provider === c.provider && g.date === c.date);
        if (!group) groups.push(group = { provider: c.provider, date: c.date, total: 0, parts: [] });
        group.total += c.amount;
        group.parts.push(c.amount);
    });
    return tx => {
        const provider = settlementProviderOf(tx);
        const same = groups.filter(g => g.provider === provider);
        // לפי סכום (של כל הכרטיסים יחד או של כרטיס אחד). בבנק זה יכול להופיע כמה ימים אחרי, למשל אחרי שבת
        const byAmount = same.find(g => {
            const delay = daysBetween(g.date, tx.date);
            return delay >= 0 && delay <= 4 && [g.total, ...g.parts].some(amount => Math.abs(Math.abs(tx.amount) - amount) <= 1);
        });
        if (byAmount) return byAmount;
        if (isStandingOrder(tx) || isRegularDate(provider, tx.date)) return null;
        return same.find(g => g.date === tx.date) || null;
    };
}

// מתאים שורות חיוב בעו"ש לשורות כרטיס. שורה אחת בבנק יכולה לכסות כמה כרטיסים של אותה חברה.
// entries: [{ row, expectedFor(tx) }] - הסכום הצפוי, או null אם החיוב לא יכול להיות של השורה.
function matchCardSettlements(entries, settlements) {
    const matches = [];
    let rowsLeft = [...entries];
    let txLeft = [...settlements];
    for (;;) {
        let best = null;
        txLeft.forEach(tx => {
            const options = rowsLeft.map(entry => ({ entry, expected: entry.expectedFor(tx) })).filter(o => o.expected !== null).slice(0, 8);
            for (let mask = 1; mask < (1 << options.length); mask++) {
                const chosen = options.filter((o, i) => mask & (1 << i));
                const expected = chosen.reduce((sum, o) => sum + o.expected, 0);
                const diff = Math.abs(Math.abs(tx.amount) - expected);
                const close = amountsClose(tx.amount, expected);
                // הוראת קבע ("הרשאה") נחשבת חיוב של הכרטיס רק אם הסכום שלה כמעט זהה לצפוי
                if (isStandingOrder(tx) && !(expected && close)) continue;
                // קודם סכום מדויק, אחר כך כרטיס אחד בסכום קרוב, ואחר כך הצירוף הקרוב ביותר
                const rank = [diff <= 0.05 ? 0 : (chosen.length === 1 && close ? 1 : 2), diff, chosen.length];
                const firstDifference = best ? rank.map((value, i) => value - best.rank[i]).find(d => d !== 0) : -1;
                if (firstDifference < 0) best = { rank, tx, entries: chosen.map(o => o.entry) };
            }
        });
        if (!best) return matches;
        best.entries.forEach(({ row }) => matches.push({ row, tx: best.tx, shared: best.entries.length > 1 }));
        rowsLeft = rowsLeft.filter(entry => !best.entries.includes(entry));
        txLeft = txLeft.filter(tx => tx !== best.tx);
    }
}

function bankDay(dateKey) {
    return parseInt(String(dateKey).slice(8, 10), 10);
}

function plannedDay(item) {
    if (item.type === 'loan') return item.loanBillingDay || null;
    return item.recurrence && item.recurrence.isRecurring ? item.recurrence.dayOfMonth : null;
}

function buildBankProposals(summary) {
    const monthKey = getCurrentMonthKey();
    const month = allData[monthKey];
    if (!summary) return { proposals: [], note: '' };
    if (!month) return { proposals: [], note: 'החודש הנוכחי עוד לא נוצר במצפן.' };

    const inMonth = dateKey => typeof dateKey === 'string' && dateKey.slice(0, 7) === monthKey;
    const proposals = [];
    const notes = [];
    const transactions = summary.transactions || [];
    const cards = summary.cards || [];

    // 1. עו"ש
    const withBalance = (summary.accounts || []).filter(a => typeof a.balance === 'number');
    const accounts = withBalance.filter(isShekel);
    if (accounts.length < withBalance.length) notes.push('חשבון במטבע חוץ לא נכלל בעו״ש.');
    if (accounts.length > 0) {
        const total = safeCalc(accounts.reduce((sum, a) => sum + a.balance, 0));
        const current = safeCalc(month.balance || 0);
        if (total !== current) {
            const at = accounts.map(a => a.balanceAt).filter(Boolean).sort().pop() || null;
            proposals.push({ key: 'balance', kind: 'balance', from: current, to: total, at });
        }
    }

    // 2. כרטיסי אשראי (שורות שמשויכות לכרטיס ב-BankBox)
    const expenses = month.expenses || [];
    const links = new Map(cards.map(card => [card.id, findCardLink(card.id)]));
    const rowOf = (card, key) => findCardRow(card.id, key, links.get(card.id));
    const linkedRows = expenses.map(row => ({ row, linked: cards.filter(card => rowOf(card, monthKey) === row) }))
        .filter(({ linked }) => linked.length > 0);

    // כרטיס עם חיוב קרוב שלא משויך: מציעים שורה מתאימה, או מסבירים למה הוא לא מתעדכן
    const candidates = linkableRows();
    cards.filter(card => !links.get(card.id) && !isCardIgnored(card.id)
        && (card.upcomingCharges || []).some(c => typeof c.date === 'string' && c.date.slice(0, 7) >= monthKey && c.amount > 0)).forEach(card => {
        const match = suggestCardRow(card, candidates);
        if (match) proposals.push({ key: `link:${card.id}`, kind: 'link', card, monthKey: match.monthKey, rowId: match.row.id });
        else notes.push(`הכרטיס ${cardLabel(card)} לא משויך לשורה, ולכן הסכום שלו לא מתעדכן. אפשר לשייך אותו בתפריט ⋯ ← חיבור ל-BankBox.`);
    });
    const immediates = cards.flatMap(card => immediateChargesOf(card, transactions, monthKey));

    // 2א. חיובי אשראי שכבר ירדו מהעו"ש. תנועה שכבר סימנה שורה לא מוצעת שוב לשורה אחרת.
    const transactionIds = new Set(transactions.map(t => t.id));
    const usedTx = new Set([...(month.income || []), ...expenses].map(t => t.bankPassed && t.bankPassed.txId).filter(id => transactionIds.has(id)));
    const settlements = transactions.filter(t => t.kind === 'bank' && t.isCardSettlement && t.status === 'completed'
        && inMonth(t.date) && t.amount < 0 && isShekel(t) && !usedTx.has(t.id));
    const findImmediate = immediateSettlementFinder(cards, immediates);
    const immediateSettlements = settlements.map(tx => ({ tx, charge: findImmediate(tx) })).filter(x => x.charge);
    immediateSettlements.forEach(({ tx }) => usedTx.add(tx.id));

    const entries = linkedRows.filter(({ row }) => !(row.bankPassed && usedTx.has(row.bankPassed.txId))).map(({ row, linked }) => {
        const charges = linked.flatMap(regularChargesOf).filter(c => inMonth(c.date));
        return {
            row,
            expectedFor: tx => {
                if (!linked.some(card => card.provider === settlementProviderOf(tx))) return null;
                if (charges.length === 0) return row.amount;
                // תאריך החיוב ידוע: רק חיוב באותו תאריך
                const onDate = charges.filter(c => c.date === tx.date);
                return onDate.length ? onDate.reduce((sum, c) => sum + c.amount, 0) : null;
            }
        };
    });
    // החיוב כבר ירד מהעו"ש החודש: להפסיק לספור את השורה, כדי שלא תיספר פעמיים
    const cardPasses = matchCardSettlements(entries, settlements.filter(tx => !usedTx.has(tx.id)));
    cardPasses.forEach(({ tx }) => usedTx.add(tx.id));
    linkedRows.forEach(({ row }) => {
        const match = row.checked && cardPasses.find(m => m.row === row);
        if (match) proposals.push({ key: `pass:${row.id}`, kind: 'pass', list: 'expenses', rowId: row.id, tx: match.tx, card: true, standing: isStandingOrder(match.tx), shared: match.shared });
    });

    // שורות של חיוב מיידי שהחיוב שלהן כבר ירד
    let immediateLeft = [...immediateSettlements];
    expenses.filter(row => row.bankImmediate && row.checked).forEach(row => {
        const card = cards.find(c => c.id === row.bankImmediate.cardId);
        const distance = tx => Math.abs(Math.abs(tx.amount) - row.amount);
        const match = card && immediateLeft.filter(({ charge }) => charge.provider === card.provider && charge.date === row.bankImmediate.date)
            .sort((x, y) => distance(x.tx) - distance(y.tx))[0];
        if (!match) return;
        if (distance(match.tx) <= 1) immediateLeft = immediateLeft.filter(x => x !== match); // חיוב של הכרטיס הזה בלבד
        proposals.push({ key: `pass:${row.id}`, kind: 'pass', list: 'expenses', rowId: row.id, tx: match.tx, card: true, shared: distance(match.tx) > 1 });
    });

    // 2ב. חיובים צפויים - בחודש שבו החיוב יורד (למשל חיוב ב-1/12 נכנס לדצמבר).
    // שורה שכבר לא פעילה באותו חודש (החיוב כבר ירד / סומן ידנית) לא מקבלת הצעה.
    const missingMonths = new Set();
    const proposeAmount = (targetKey, targetRow, total, date, estimated) => {
        const amount = Math.max(0, total); // זיכוי גדול מהקניות: אין חיוב
        if (!targetRow || !targetRow.checked || amount === safeCalc(targetRow.amount)) return;
        proposals.push({
            key: `card:${targetKey}:${targetRow.id}`, kind: 'card-amount', monthKey: targetKey, rowId: targetRow.id,
            from: targetRow.amount, to: amount, date, estimated, credit: Math.max(0, -total)
        });
    };
    const byTarget = {}; // לכל חודש: כל שורה, והחיובים של הכרטיסים שלה
    cards.filter(card => links.get(card.id)).forEach(card => {
        const rowName = links.get(card.id).row.description;
        regularChargesOf(card).filter(c => c.date.slice(0, 7) >= monthKey).forEach(c => {
            const targetKey = c.date.slice(0, 7);
            if (!allData[targetKey]) { missingMonths.add(targetKey); return; }
            const row = rowOf(card, targetKey);
            if (!row) {
                const text = `אין ב${getMonthName(targetKey)} שורת כרטיס אשראי בשם "${rowName}", ולכן החיוב שלה לא מוצע.`;
                if (c.amount > 0 && !notes.includes(text)) notes.push(text);
                return;
            }
            const groups = byTarget[targetKey] = byTarget[targetKey] || new Map();
            const group = groups.get(row) || { charges: [], estimated: false };
            group.charges.push(c);
            group.estimated = group.estimated || !!card.estimated;
            groups.set(row, group);
        });
    });
    Object.keys(byTarget).sort().forEach(targetKey => byTarget[targetKey].forEach(({ charges, estimated }, row) => {
        proposeAmount(targetKey, row, safeCalc(charges.reduce((sum, c) => sum + c.amount, 0)), charges.map(c => c.date).sort()[0], estimated);
    }));

    cards.filter(card => links.get(card.id)).forEach(card => {
        immediates.filter(c => c.upcoming && c.cardId === card.id && c.date.slice(0, 7) >= monthKey).forEach(c => {
            const targetKey = c.date.slice(0, 7);
            const target = allData[targetKey];
            if (!target) { missingMonths.add(targetKey); return; }
            const existing = (target.expenses || []).find(t => t.bankImmediate && t.bankImmediate.cardId === c.cardId && t.bankImmediate.date === c.date);
            if (existing) { proposeAmount(targetKey, existing, c.amount, c.date, card.estimated); return; }
            // כבר ירד היום מהעו"ש - אין מה להוסיף
            if (c.amount <= 0 || immediateSettlements.some(({ charge }) => charge.provider === c.provider && charge.date === c.date)) return;
            proposals.push({
                key: `immediate:${c.cardId}:${c.date}`, kind: 'immediate', monthKey: targetKey, cardId: c.cardId,
                description: `חיוב מיידי · ${links.get(card.id).row.description}`, to: c.amount, date: c.date, estimated: card.estimated
            });
        });
    });
    [...missingMonths].sort().forEach(key => notes.push(`יש חיוב אשראי צפוי ב${getMonthName(key)}, אבל החודש הזה עוד לא נוצר במצפן. אחרי שתיצור אותו, הסכום יוצע כאן.`));

    // 3. תנועות מתוכננות שכבר עברו בבנק
    const bankTx = transactions
        // הוראות קבע לחברת אשראי ("הרשאה") שלא שויכו לכרטיס מותאמות כמו כל תנועה אחרת (למשל להחזר הלוואה)
        .filter(t => t.kind === 'bank' && t.status === 'completed' && inMonth(t.date) && t.amount && isShekel(t)
            && !usedTx.has(t.id) && (!t.isCardSettlement || isStandingOrder(t)))
        .sort((a, b) => a.date.localeCompare(b.date));
    const usedItems = new Set();
    bankTx.forEach(tx => {
        const listKey = tx.amount > 0 ? 'income' : 'expenses';
        const amount = Math.abs(tx.amount);
        const text = normalizeBankText(tx.description);
        let best = null;
        (month[listKey] || []).forEach(item => {
            if (!item.checked || item.bankPassed || item.type === 'variable' || item.bankImmediate || usedItems.has(item.id)) return;
            const learned = !!item.bankMatchPattern && text.includes(item.bankMatchPattern);
            const diff = Math.abs(amount - item.amount);
            const closeAmount = diff <= Math.max(1, item.amount * 0.03);
            if (!learned && !closeAmount) return;
            let score = learned ? 100 : 0;
            score += diff <= 1 ? 60 : (closeAmount ? 40 : 0);
            const day = plannedDay(item);
            if (day && Math.abs(day - bankDay(tx.date)) <= 3) score += 20;
            if (!best || score > best.score) best = { item, score, learned };
        });
        if (best) {
            usedItems.add(best.item.id);
            proposals.push({ key: `pass:${best.item.id}`, kind: 'pass', list: listKey, rowId: best.item.id, tx, learned: best.learned });
        }
    });

    return { proposals, note: notes.join(' ') };
}

function refreshBankProposals() {
    const result = buildBankProposals(bankbox.summary);
    bankbox.proposals = result.proposals;
    bankbox.note = result.note;
}

// ---------- החלת ההצעות שנבחרו ----------

function applyBankProposals(keys) {
    const monthKey = getCurrentMonthKey();
    const month = allData[monthKey];
    const chosen = bankbox.proposals.filter(p => keys.includes(p.key));
    if (!month || chosen.length === 0) return;
    saveStateForUndo();
    const find = (listKey, id) => (month[listKey] || []).find(t => t.id === id);

    chosen.forEach(p => {
        if (p.kind === 'balance') {
            month.balance = p.to;
            if (currentMonth === monthKey) document.getElementById('currentBalanceInput').value = p.to;
            allData.settings.bankbox.appliedBalance = { month: monthKey, value: p.to, at: p.at };
        } else if (p.kind === 'link') {
            const row = ((allData[p.monthKey] || {}).expenses || []).find(t => t.id === p.rowId);
            if (row) setCardRow(p.card.id, { monthKey: p.monthKey, row });
        } else if (p.kind === 'card-amount') {
            const target = allData[p.monthKey] || month;
            const row = (target.expenses || []).find(t => t.id === p.rowId);
            if (row) {
                row.amount = p.to;
                row.bankEstimate = { date: p.date, at: bankbox.summary.generatedAt };
            }
        } else if (p.kind === 'immediate') {
            const target = allData[p.monthKey];
            if (!target) return;
            if (!target.expenses) target.expenses = [];
            target.expenses.push({
                id: `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
                description: p.description, amount: p.to, type: 'onetime',
                recurrence: { isRecurring: false, dayOfMonth: null }, tags: [], checked: true,
                bankImmediate: { cardId: p.cardId, date: p.date },
                bankEstimate: { date: p.date, at: bankbox.summary.generatedAt }
            });
        } else if (p.kind === 'pass') {
            const row = find(p.list, p.rowId);
            if (row) {
                row.checked = false;
                row.bankPassed = { txId: p.tx.id, date: p.tx.date, amount: p.tx.amount, description: p.tx.description };
                // לומדים את התיאור בבנק, כדי להציע את אותה התאמה גם בחודשים הבאים (עדיין באישור)
                if (!p.card) row.bankMatchPattern = normalizeBankText(p.tx.description);
            }
        }
    });

    saveData();
    render();
}

// ---------- תצוגה ----------

function formatBankTime(iso) {
    if (!iso) return '';
    const date = new Date(iso);
    const sameDay = date.toDateString() === new Date().toDateString();
    return date.toLocaleString('he-IL', sameDay ? { hour: '2-digit', minute: '2-digit' } : { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function formatBankDate(dateKey) {
    if (!dateKey) return '';
    const [, m, d] = dateKey.split('-').map(Number);
    return `${d}/${m}`;
}

// מתי עודכנו נתוני הבנק בפועל, ואילו חיבורים נכשלו. lastScrapeAt הוא זמן הניסיון האחרון, גם אם נכשל.
function bankDataStatus(summary) {
    const sources = summary.sources || [];
    const bankTimes = sources.filter(s => s.kind === 'bank').map(s => s.lastSuccessAt);
    const at = bankTimes.length ? (bankTimes.every(Boolean) ? [...bankTimes].sort()[0] : null) : summary.lastScrapeAt;
    const failed = [...new Set(sources.filter(s => !s.ok).map(s => BANK_PROVIDER_NAMES[s.provider] || s.provider))];
    const warning = failed.length ? ` (לא עודכן: ${failed.join(', ')})` : (summary.lastScrapeStatus === 'ok' ? '' : ' (חלקי)');
    return `${at ? `נתוני בנק מ-${formatBankTime(at)}` : 'אין עדיין נתוני בנק'}${warning}`;
}

function renderBankStatus() {
    const line = document.getElementById('bankStatusLine');
    const banner = document.getElementById('bankUpdatesBanner');
    const menuValue = document.getElementById('menuBankValue');
    const syncRow = document.getElementById('menuBankSync');
    if (!line) return;
    const configured = sync.ready && isBankboxConfigured();
    syncRow.disabled = !configured;
    line.classList.toggle('hidden', !configured);
    banner.classList.toggle('hidden', !configured || bankbox.proposals.length === 0 || currentMonth !== getCurrentMonthKey());

    if (!configured) {
        menuValue.textContent = 'לא מחובר';
        return;
    }
    let text;
    if (bankbox.fetching) text = 'BankBox · מסנכרן…';
    else if (bankbox.error) text = `BankBox · ${bankbox.error === 'network' ? 'אין חיבור' : 'שגיאה'}`;
    else if (bankbox.summary) text = `BankBox · ${bankDataStatus(bankbox.summary)}`;
    else text = 'BankBox · עוד לא סונכרן';
    line.textContent = text;
    line.dataset.state = bankbox.error ? 'error' : 'ok';
    menuValue.textContent = bankbox.error ? 'אין חיבור' : 'מחובר';
    const count = bankbox.proposals.length;
    document.getElementById('bankUpdatesText').textContent = count === 1 ? 'עדכון אחד מהבנק' : `${count} עדכונים מהבנק`;

    // תגית "מהבנק" ליד העו"ש, כל עוד הוא שווה לערך שאושר מהבנק
    const applied = allData.settings.bankbox.appliedBalance;
    const chip = document.getElementById('balanceBankChip');
    const fromBank = applied && currentMonth === applied.month && allData[currentMonth] && safeCalc(allData[currentMonth].balance || 0) === applied.value;
    chip.classList.toggle('hidden', !fromBank);
    if (fromBank) chip.textContent = `מהבנק · ${formatBankTime(applied.at)}`;
}

function describeProposal(p) {
    const month = allData[getCurrentMonthKey()];
    if (p.kind === 'balance') {
        return { title: 'עו״ש עכשיו', detail: `${formatMoney(p.from)} ← ${formatMoney(p.to)}`, note: p.at ? `לפי הבנק, ${formatBankTime(p.at)}` : '' };
    }
    if (p.kind === 'link') {
        const target = ((allData[p.monthKey] || {}).expenses || []).find(t => t.id === p.rowId) || {};
        return {
            title: `שיוך הכרטיס ${cardLabel(p.card)}`,
            detail: `לשורה "${target.description || ''}"${p.monthKey !== getCurrentMonthKey() ? ` · ${getMonthName(p.monthKey)}` : ''}`,
            note: `אחרי האישור יוצעו הסכומים של הכרטיס${target.type !== 'variable' ? ' · השורה תהפוך לסוג "כרטיס אשראי"' : ''}`
        };
    }
    const row = (month[p.list || 'expenses'] || []).find(t => t.id === p.rowId);
    const name = row ? row.description : '';
    if (p.kind === 'card-amount') {
        const target = allData[p.monthKey] || month;
        const cardRow = (target.expenses || []).find(t => t.id === p.rowId);
        const title = `${cardRow ? cardRow.description : ''}${p.monthKey && p.monthKey !== getCurrentMonthKey() ? ` · ${getMonthName(p.monthKey)}` : ''}`;
        return { title, detail: `${formatMoney(p.from)} ← ${formatMoney(p.to)}`, note: `חיוב צפוי ב-${formatBankDate(p.date)}${p.estimated ? ' · הערכה לפי התנועות בכרטיס' : ''}${p.credit ? ` · צפוי זיכוי של ${formatMoney(p.credit)}` : ''}` };
    }
    if (p.kind === 'immediate') {
        return {
            title: `${p.description}${p.monthKey !== getCurrentMonthKey() ? ` · ${getMonthName(p.monthKey)}` : ''}`,
            detail: `הוצאה חדשה: ${formatMoney(p.to)}`,
            note: `יורד בנפרד מהחיוב החודשי, ב-${formatBankDate(p.date)} · תתווסף שורה חד-פעמית`
        };
    }
    const verb = p.tx.amount > 0 ? 'נכנס' : 'ירד';
    return {
        title: name,
        detail: `${verb} בבנק ${formatMoney(Math.abs(p.tx.amount))} ב-${formatBankDate(p.tx.date)}`,
        note: `"${p.tx.description}"${p.card ? ' · חיוב כרטיס אשראי' : ''}${p.shared ? ' (שורה אחת לכמה כרטיסים)' : ''}${p.standing ? ' (הוראת קבע – כדאי לוודא)' : ''} · יסומן כ"עבר בבנק" ולא ייספר שוב`
    };
}

function openBankReview() {
    // העדכונים הם תמיד לחודש של היום - עוברים אליו אם מוצג חודש אחר
    if (currentMonth !== getCurrentMonthKey() && allData[getCurrentMonthKey()]) {
        currentMonth = getCurrentMonthKey();
        showCurrentMonth();
    }
    const container = document.getElementById('bankReviewList');
    const groups = [
        { title: 'עו״ש', kinds: ['balance'] },
        { title: 'כרטיסי אשראי', kinds: ['link', 'card-amount', 'immediate'] },
        { title: 'עבר בבנק', kinds: ['pass'] }
    ];
    container.innerHTML = bankbox.note ? `<p class="bank-hint">${sanitizeHTML(bankbox.note)}</p>` : '';
    groups.forEach(group => {
        const items = bankbox.proposals.filter(p => group.kinds.includes(p.kind));
        if (items.length === 0) return;
        const section = document.createElement('div');
        section.className = 'bank-review-group';
        section.innerHTML = `<div class="sheet-group-title">${group.title}</div>`;
        const list = document.createElement('div');
        list.className = 'sheet-list';
        items.forEach(p => {
            const d = describeProposal(p);
            const label = document.createElement('label');
            label.className = 'bank-review-row';
            label.innerHTML = `
                <input type="checkbox" checked data-key="${sanitizeHTML(p.key)}">
                <span class="bank-review-text">
                    <span class="bank-review-title">${sanitizeHTML(d.title)}</span>
                    <span class="bank-review-detail" dir="auto">${sanitizeHTML(d.detail)}</span>
                    ${d.note ? `<span class="bank-review-note">${sanitizeHTML(d.note)}</span>` : ''}
                </span>`;
            list.appendChild(label);
        });
        section.appendChild(list);
        container.appendChild(section);
    });
    updateBankReviewButton();
    document.getElementById('bankReviewModal').classList.add('active');
}

function updateBankReviewButton() {
    const count = document.querySelectorAll('#bankReviewList input[type="checkbox"]:checked').length;
    const btn = document.getElementById('bankReviewApplyBtn');
    btn.disabled = count === 0;
    btn.textContent = count === 0 ? 'לא נבחרו שינויים' : `החלת ${count === 1 ? 'שינוי אחד' : `${count} שינויים`}`;
}

function closeBankReview() {
    document.getElementById('bankReviewModal').classList.remove('active');
}

function confirmBankReview() {
    const keys = [...document.querySelectorAll('#bankReviewList input[type="checkbox"]:checked')].map(el => el.dataset.key);
    closeBankReview();
    const linked = bankbox.proposals.some(p => p.kind === 'link' && keys.includes(p.key));
    applyBankProposals(keys);
    refreshBankProposals();
    renderBankStatus();
    if (linked && bankbox.proposals.length > 0) openBankReview(); // אחרי שיוך יש סכומים חדשים לאשר
}

// ---------- הגדרות החיבור ----------

function openBankSettings() {
    const cfg = getBankboxSettings() || {};
    document.getElementById('bankUrlInput').value = cfg.baseUrl || '';
    document.getElementById('bankUrlGroup').classList.toggle('hidden', !!privateServerUrl());
    document.getElementById('bankPrivateServerHint').classList.toggle('hidden', !privateServerUrl());
    document.getElementById('bankTokenInput').value = '';
    document.getElementById('bankTokenInput').placeholder = cfg.token ? '•••••••• (שמור. להחלפה: להדביק מפתח חדש)' : 'bbx_...';
    document.getElementById('bankSettingsError').textContent = '';
    document.getElementById('bankDisconnectBtn').classList.toggle('hidden', !isBankboxConfigured());
    renderBankCardLinks();
    document.getElementById('bankSettingsModal').classList.add('active');
}

function closeBankSettings() {
    document.getElementById('bankSettingsModal').classList.remove('active');
}

async function saveBankSettings() {
    const errorEl = document.getElementById('bankSettingsError');
    const btn = document.getElementById('bankSaveBtn');
    const ownUrl = privateServerUrl();
    const parsed = ownUrl ? { url: ownUrl } : parseBankboxUrl(document.getElementById('bankUrlInput').value);
    const baseUrl = parsed.url;
    const existing = getBankboxSettings() || {};
    const token = document.getElementById('bankTokenInput').value.trim() || existing.token;
    if (!baseUrl) { errorEl.textContent = BANKBOX_ERROR_TEXTS[parsed.error]; return; }
    if (!token) { errorEl.textContent = 'צריך להדביק את מפתח הגישה שנוצר ב-BankBox.'; return; }

    btn.disabled = true;
    errorEl.textContent = 'בודק חיבור…';
    const result = await fetchBankboxSummary({ baseUrl, token });
    btn.disabled = false;
    if (!result.ok) {
        errorEl.textContent = bankboxErrorText(result, baseUrl);
        return;
    }
    saveStateForUndo();
    allData.settings.bankbox = ownUrl ? { ...existing, token } : { ...existing, baseUrl, token };
    bankbox.summary = result.data;
    bankbox.fetchedAt = Date.now();
    bankbox.error = null;
    saveData();
    refreshBankProposals();
    renderBankStatus();
    document.getElementById('bankTokenInput').value = '';
    document.getElementById('bankDisconnectBtn').classList.remove('hidden');
    errorEl.textContent = '';
    renderBankCardLinks();
    document.getElementById('bankSettingsStatus').textContent = `מחובר ✓ · ${(result.data.accounts || []).length} חשבונות, ${(result.data.cards || []).length} כרטיסים`;
}

async function disconnectBankbox() {
    const confirmed = await showAsyncConfirm('ניתוק BankBox', 'לנתק את המצפן מ-BankBox? הכתובת ומפתח הגישה יימחקו מהמצפן. שום נתון אחר לא ישתנה.');
    if (!confirmed) return;
    saveStateForUndo();
    delete allData.settings.bankbox;
    bankbox.summary = null;
    bankbox.proposals = [];
    bankbox.error = null;
    bankbox.fetchedAt = 0;
    saveData();
    closeBankSettings();
    render();
}

// שיוך שורות במצפן לכרטיסים ב-BankBox
function renderBankCardLinks() {
    const container = document.getElementById('bankCardLinks');
    const cards = (bankbox.summary && bankbox.summary.cards) || [];
    const now = getCurrentMonthKey();
    const candidates = linkableRows();
    container.innerHTML = '';
    document.getElementById('bankCardLinksSection').classList.toggle('hidden', cards.length === 0);
    if (cards.length === 0) return;

    const groups = [
        { title: 'כרטיסי אשראי', rows: candidates.filter(c => c.row.type === 'variable') },
        { title: 'הוצאות אחרות (יהפכו לסוג "כרטיס אשראי")', rows: candidates.filter(c => c.row.type !== 'variable') }
    ].filter(group => group.rows.length > 0);

    cards.forEach(card => {
        const link = findCardLink(card.id);
        const linkedRow = link && (findCardRow(card.id, now, link) || (link.monthKey > now ? link.row : null));
        const suggestion = link || isCardIgnored(card.id) ? null : suggestCardRow(card, candidates);
        const selected = linkedRow || (suggestion && suggestion.row);
        const wrapper = document.createElement('div');
        wrapper.className = 'bank-card-link';
        const options = groups.map(group => `<optgroup label="${sanitizeHTML(group.title)}">${group.rows.map(({ monthKey, row }) =>
            `<option value="${sanitizeHTML(row.id)}" ${row === selected ? 'selected' : ''}>${sanitizeHTML(row.description)}${monthKey !== now ? ` · מ${getMonthName(monthKey)}` : ''}</option>`).join('')}</optgroup>`).join('');
        wrapper.innerHTML = `
            <div class="bank-card-name">${sanitizeHTML(card.name || BANK_PROVIDER_NAMES[card.provider] || card.provider)}
                <span class="bank-card-meta" dir="ltr">${card.last4 ? '••' + sanitizeHTML(card.last4) : ''}</span>
                ${!card.nextChargeDate && !(card.upcomingCharges || []).length ? '<span class="bank-card-meta">· אין חיוב קרוב</span>' : ''}
                ${suggestion ? '<span class="auto-chip">הצעה</span>' : (selected ? '' : '<span class="bank-card-meta">· לא משויך</span>')}
            </div>
            <select class="form-input bank-card-select" data-card-id="${sanitizeHTML(card.id)}" data-linked-row="${linkedRow ? sanitizeHTML(linkedRow.id) : ''}" aria-label="שורת אשראי במצפן"><option value="">— בלי שיוך —</option>${options}</select>`;
        container.appendChild(wrapper);
    });
    if (candidates.length === 0) {
        container.insertAdjacentHTML('beforeend', '<p class="bank-hint">אין במצפן הוצאות שאפשר לשייך.</p>');
    }
}

function saveBankCardLinks() {
    const candidates = linkableRows();
    saveStateForUndo();
    document.querySelectorAll('#bankCardLinks .bank-card-select').forEach(select => {
        const { cardId, linkedRow } = select.dataset;
        if (select.value === linkedRow && (linkedRow || isCardIgnored(cardId))) return; // לא השתנה
        setCardRow(cardId, candidates.find(c => c.row.id === select.value) || null);
    });
    saveData();
    refreshBankProposals();
    render();
    renderBankCardLinks();
    document.getElementById('bankSettingsStatus').textContent = 'השיוך נשמר ✓';
}

function setupBankbox() {
    document.getElementById('bankReviewList').addEventListener('change', updateBankReviewButton);
    document.getElementById('bankUpdatesBanner').addEventListener('click', openBankReview);
    document.getElementById('bankStatusLine').addEventListener('click', () => syncBankbox({ manual: true }));
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') maybeAutoSyncBankbox();
    });
}
