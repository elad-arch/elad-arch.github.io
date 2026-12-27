// The Content-Security-Policy in index.html limits where data can be sent.
import { test, expect } from '../support/fixtures.js';
import { BANK_URL, baseData } from '../support/data.js';

/** Runs a request in the page and returns the CSP directive that blocked it, or null. */
const blockedBy = (page, url) => page.evaluate(async target => {
    let directive = null;
    const listen = event => { directive = event.effectiveDirective; };
    document.addEventListener('securitypolicyviolation', listen);
    await fetch(target, { mode: 'no-cors' }).catch(() => {});
    await new Promise(resolve => setTimeout(resolve, 50));
    document.removeEventListener('securitypolicyviolation', listen);
    return directive;
}, url);

test('requests to other hosts are blocked', async ({ device }) => {
    await device.open(baseData());
    for (const url of ['https://evil.example/steal', 'https://ts.net.evil.example/', 'http://bankbox.test-tailnet.ts.net/', 'https://api.jsonbin.io/v3/b/x']) {
        expect(await blockedBy(device.page, url), url).toBe('connect-src');
    }
    // The fixture also fails the test if any of these had left the browser.
});

test('the site itself and BankBox are allowed', async ({ device, bank }) => {
    await device.open(baseData());
    const before = bank.requests.length;
    expect(await blockedBy(device.page, `${BANK_URL}/healthz`)).toBeNull();
    expect(bank.requests).toHaveLength(before + 1);
    expect(await blockedBy(device.page, '/version.js')).toBeNull();
});

test('scripts from other hosts are blocked', async ({ device }) => {
    await device.open(baseData());
    const directive = await device.page.evaluate(() => new Promise(resolve => {
        document.addEventListener('securitypolicyviolation', event => resolve(event.effectiveDirective), { once: true });
        const script = document.createElement('script');
        script.src = 'https://evil.example/x.js';
        document.head.appendChild(script);
    }));
    expect(directive).toBe('script-src-elem');
});
