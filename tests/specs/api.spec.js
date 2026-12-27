// api/data.js called directly, against the fake JSONbin.
import { test, expect } from '../support/fixtures.js';
import { createHash } from 'node:crypto';

const TOKEN = 'a'.repeat(43);
const OTHER = 'b'.repeat(43);

const call = (server, { method = 'GET', token = TOKEN, body } = {}) => fetch(`${server.origin}/api/data`, {
    method,
    headers: { ...(token && { Authorization: `Bearer ${token}` }), 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body)
});
const save = (server, data, baseVersion, token) => call(server, { method: 'POST', token, body: { data, baseVersion } });

test('rejects requests without a valid token, and other methods', async ({ server }) => {
    expect((await call(server, { token: null })).status).toBe(401);
    expect((await call(server, { token: 'short' })).status).toBe(401);
    expect((await call(server, { method: 'DELETE' })).status).toBe(405);
});

test('the first save locks the store to its token, keeping only a hash', async ({ server }) => {
    expect((await save(server, 'cipher-1', null)).status).toBe(200);
    const record = await server.record();
    expect(record.authHash).toBe(createHash('sha256').update(TOKEN).digest('hex'));
    expect(JSON.stringify(record)).not.toContain(TOKEN);

    expect((await call(server, { token: OTHER })).status).toBe(401);
    expect((await save(server, 'stolen', record.version, OTHER)).status).toBe(401);
    expect(await server.record()).toEqual(record);
});

test('a save from an outdated version gets 409 and changes nothing', async ({ server }) => {
    const { version: v1 } = await (await save(server, 'cipher-1', null)).json();
    const { version: v2 } = await (await save(server, 'cipher-2', v1)).json();
    expect(v2).toBeGreaterThan(v1);

    for (const stale of [v1, null]) {
        const response = await save(server, 'stale', stale);
        expect(response.status).toBe(409);
        expect((await response.json()).version).toBe(v2);
    }
    expect(await (await call(server)).json()).toEqual({ data: 'cipher-2', version: v2 });
});

test('rejects invalid and oversized bodies', async ({ server }) => {
    for (const data of [undefined, '', { plain: true }]) {
        expect((await save(server, data, null)).status).toBe(400);
    }
    expect((await save(server, 'x'.repeat(4 * 1024 * 1024 + 1), null)).status).toBe(413);
    expect(await server.record()).toEqual({});
});

test('storage and configuration failures are reported, responses are never cached', async ({ server }) => {
    expect((await call(server)).headers.get('cache-control')).toBe('no-store');
    await server.setBinDown(true);
    expect((await call(server)).status).toBe(502);
    await server.unconfigure();
    expect((await call(server)).status).toBe(500);
});
