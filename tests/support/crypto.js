// Independent Node implementation of the app's on-device format (v2), so the tests
// seed and read localStorage without trusting the app's own encryption code.
import { webcrypto } from 'node:crypto';

const ITERATIONS = 310000;
const keys = new Map();

function deriveKey(password, saltBase64) {
    const id = `${password}|${saltBase64}`;
    if (!keys.has(id)) {
        keys.set(id, (async () => {
            const base = await webcrypto.subtle.importKey('raw', Buffer.from(password), 'PBKDF2', false, ['deriveKey']);
            return webcrypto.subtle.deriveKey(
                { name: 'PBKDF2', hash: 'SHA-256', salt: Buffer.from(saltBase64, 'base64'), iterations: ITERATIONS },
                base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']
            );
        })());
    }
    return keys.get(id);
}

export async function encrypt(data, password) {
    const salt = Buffer.from('mazpen-test-salt').toString('base64');
    const iv = webcrypto.getRandomValues(new Uint8Array(12));
    const key = await deriveKey(password, salt);
    const ct = await webcrypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, Buffer.from(JSON.stringify(data)));
    return JSON.stringify({ v: 2, salt, iv: Buffer.from(iv).toString('base64'), ct: Buffer.from(ct).toString('base64') });
}

export async function decrypt(payload, password) {
    const { v, salt, iv, ct } = JSON.parse(payload);
    if (v !== 2) throw new Error(`Unexpected payload version: ${v}`);
    const key = await deriveKey(password, salt);
    const plain = await webcrypto.subtle.decrypt(
        { name: 'AES-GCM', iv: Buffer.from(iv, 'base64') }, key, Buffer.from(ct, 'base64')
    );
    return JSON.parse(Buffer.from(plain).toString('utf8'));
}
