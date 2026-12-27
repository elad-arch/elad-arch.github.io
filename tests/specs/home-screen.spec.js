// Installed on the phone's home screen: install settings, theme colour, and the notch / home indicator areas.
import { test, expect } from '../support/fixtures.js';
import { baseData } from '../support/data.js';

const PHONE = { viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true };
const INSETS = { top: 59, bottom: 34, left: 0, right: 0 };

const themeColor = device => device.page.locator('meta[name="theme-color"]').getAttribute('content');
const toHex = rgb => '#' + rgb.match(/\d+/g).slice(0, 3).map(n => Number(n).toString(16).padStart(2, '0')).join('');

/** Pretend the screen has a notch and a home indicator, as on an iPhone. */
async function withInsets(device) {
    const cdp = await device.context.newCDPSession(device.page);
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: INSETS });
}

test('the manifest and the iPhone tags describe a standalone app, and every icon exists', async ({ device }) => {
    await device.goto();
    const { manifest, icons, touchIcon } = await device.page.evaluate(async () => {
        const manifest = await (await fetch(document.querySelector('link[rel="manifest"]').href)).json();
        const size = async src => {
            const image = new Image();
            image.src = src;
            await image.decode();
            return `${image.naturalWidth}x${image.naturalHeight}`;
        };
        const icons = [];
        for (const icon of manifest.icons.filter(i => i.type === 'image/png')) icons.push([icon.sizes, await size(icon.src)]);
        return { manifest, icons, touchIcon: await size(document.querySelector('link[rel="apple-touch-icon"]').href) };
    });
    expect(manifest).toMatchObject({ display: 'standalone', start_url: '/', scope: '/', dir: 'rtl', lang: 'he' });
    expect(icons.map(([declared]) => declared)).toEqual(expect.arrayContaining(['192x192', '512x512']));
    for (const [declared, actual] of icons) expect(actual).toBe(declared);
    expect(touchIcon).toBe('180x180');
    await expect(device.page.locator('meta[name="apple-mobile-web-app-capable"]')).toHaveAttribute('content', 'yes');
    await expect(device.page.locator('meta[name="viewport"]')).toHaveAttribute('content', /viewport-fit=cover/);
});

test('the status bar colour follows the theme', async ({ newDevice }) => {
    const device = await newDevice({ ...PHONE, colorScheme: 'dark' });
    await device.open(baseData());
    const background = () => device.page.evaluate(() => {
        const probe = document.createElement('div');
        probe.style.color = 'var(--bg-gradient-start)';
        document.body.append(probe);
        const color = getComputedStyle(probe).color;
        probe.remove();
        return color;
    });
    const dark = await themeColor(device);
    expect(dark).toBe(toHex(await background()));

    await device.page.emulateMedia({ colorScheme: 'light' });
    await expect.poll(() => themeColor(device)).not.toBe(dark);
    expect(await themeColor(device)).toBe(toHex(await background()));

    await device.page.evaluate(() => { cycleTheme(); cycleTheme(); }); // auto -> light -> dark
    expect(await themeColor(device)).toBe(dark);
});

test('content, header, windows and menus stay clear of the notch and the home indicator', async ({ newDevice }) => {
    const device = await newDevice(PHONE);
    await device.open(baseData());
    await withInsets(device);
    const { page } = device;
    const box = selector => page.locator(selector).boundingBox();
    const height = PHONE.viewport.height;

    expect((await box('.app-topbar')).y).toBeGreaterThanOrEqual(INSETS.top);
    const padding = await page.evaluate(() => parseFloat(getComputedStyle(document.body).paddingBottom));
    expect(padding).toBeGreaterThanOrEqual(INSETS.bottom + 20);

    await page.evaluate(() => { document.body.classList.add('header-pinned'); window.scrollTo(0, 400); });
    await expect.poll(async () => Math.round((await box('.app-header')).y)).toBe(0);
    await expect.poll(async () => (await box('.app-topbar')).y).toBeGreaterThanOrEqual(INSETS.top); // the padding is animated

    await page.evaluate(() => openSheet('mainMenuSheet'));
    expect(Math.round((await box('.app-header')).y)).toBe(0); // still pinned behind the menu
    const scrolled = await page.evaluate(() => window.scrollY);
    await page.mouse.move(200, 80);
    await page.mouse.wheel(0, 300);
    await page.waitForTimeout(200);
    expect(await page.evaluate(() => window.scrollY)).toBe(scrolled); // the page behind does not scroll
    const sheet = await box('#mainMenuSheet .sheet');
    expect(sheet.y).toBeGreaterThanOrEqual(INSETS.top);
    expect(Math.round(sheet.y + sheet.height)).toBe(height);
    const body = await box('#mainMenuSheet .sheet-body');
    expect(body.y + body.height).toBeLessThanOrEqual(height - INSETS.bottom);
    await page.evaluate(() => closeSheets());

    // A window taller than the screen
    await page.evaluate(() => {
        const modal = document.getElementById('confirmModal');
        modal.querySelector('.modal-content').insertAdjacentHTML('beforeend', '<div style="height:2000px"></div>');
        modal.classList.add('active');
    });
    const modal = await box('#confirmModal .modal-content');
    expect(modal.y).toBeGreaterThanOrEqual(INSETS.top);
    expect(modal.y + modal.height).toBeLessThanOrEqual(height - INSETS.bottom);
});

test('nothing makes an iPhone zoom in while typing', async ({ newDevice }) => {
    const device = await newDevice(PHONE);
    await device.open(baseData());
    const small = await device.page.evaluate(() => [...document.querySelectorAll('input, select, textarea')]
        .filter(el => !['checkbox', 'radio', 'file', 'color', 'hidden'].includes(el.type) && !el.hidden)
        .filter(el => parseFloat(getComputedStyle(el).fontSize) < 16)
        .map(el => el.id || el.className));
    expect(small).toEqual([]);
});
