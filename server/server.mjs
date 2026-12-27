// server.mjs - המצפן על שרת פרטי, במקום Vercel. בלי תלויות חיצוניות.
//
// שלושה תפקידים:
// 1. מגיש את קבצי האפליקציה (רק את הרשימה שב-APP_FILES).
// 2. /api/data - אותו קוד גיבוי שרץ ב-Vercel (api/data.js).
// 3. /api/mazpen/v1/summary - מעביר ל-BankBox את בקשת הקריאה היחידה שהמצפן צריך.
//    כך הדפדפן פונה רק לכתובת של המצפן, ו-iCloud Private Relay לא חוסם.
//    שום נתיב אחר ב-BankBox לא נגיש מכאן.
//
// השרת מאזין רק ל-127.0.0.1. Tailscale מפרסם אותו ב-HTTPS בתוך ה-tailnet.

import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import backupHandler from '../api/data.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8090);
const HOST = process.env.HOST || '127.0.0.1';
const BANKBOX_URL = (process.env.BANKBOX_URL || 'http://bankbox:8080').replace(/\/+$/, '');
const BANKBOX_TIMEOUT = Number(process.env.BANKBOX_TIMEOUT_MS || 15000);
const MAX_BODY_BYTES = 4.5 * 1024 * 1024; // כמו ב-Vercel

const APP_FILES = {
    '/index.html': 'text/html; charset=utf-8',
    '/styles.css': 'text/css; charset=utf-8',
    '/version.js': 'text/javascript; charset=utf-8',
    '/script.js': 'text/javascript; charset=utf-8',
    '/bankbox.js': 'text/javascript; charset=utf-8',
    '/sw.js': 'text/javascript; charset=utf-8',
    '/manifest.webmanifest': 'application/manifest+json; charset=utf-8',
    '/favicon.svg': 'image/svg+xml',
    '/icons/icon-180.png': 'image/png',
    '/icons/icon-192.png': 'image/png',
    '/icons/icon-512.png': 'image/png',
    '/icons/icon-512-maskable.png': 'image/png'
};

const SECURITY_HEADERS = {
    'Content-Security-Policy': "frame-ancestors 'none'", // שאר הכללים נמצאים ב-index.html
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Strict-Transport-Security': 'max-age=31536000'
};

function sendJson(res, status, value, headers = {}) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
    res.end(JSON.stringify(value));
}

function allowRead(req, res) {
    if (req.method === 'GET' || req.method === 'HEAD') return true;
    sendJson(res, 405, { error: 'read_only' }, { Allow: 'GET, HEAD' });
    return false;
}

async function serveFile(req, res, pathname) {
    const file = pathname === '/' ? '/index.html' : pathname;
    if (!Object.hasOwn(APP_FILES, file)) return sendJson(res, 404, { error: 'not_found' });
    if (!allowRead(req, res)) return;
    const content = await fs.readFile(path.join(ROOT, file));
    res.writeHead(200, { 'Content-Type': APP_FILES[file], 'Content-Length': content.length, 'Cache-Control': 'no-cache' });
    res.end(req.method === 'HEAD' ? undefined : content);
}

// null אם הגוף גדול מדי
async function readBody(req) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
        size += chunk.length;
        if (size > MAX_BODY_BYTES) return null;
        chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString('utf8');
}

// מריץ את api/data.js, שמצפה ל-request.body ול-response.status().json() כמו ב-Vercel
async function backup(req, res) {
    const raw = await readBody(req);
    if (raw === null) return sendJson(res, 413, { error: 'Data too large' }, { Connection: 'close' });
    let body;
    try { body = raw ? JSON.parse(raw) : undefined; } catch { return sendJson(res, 400, { error: 'Invalid body' }); }
    const request = { method: req.method, headers: req.headers, body };
    const response = {
        code: 200,
        setHeader: (name, value) => res.setHeader(name, value),
        status(code) { this.code = code; return this; },
        json(value) { sendJson(res, this.code, value); return this; }
    };
    await backupHandler(request, response);
}

async function bankSummary(req, res, searchParams) {
    if (!allowRead(req, res)) return;
    const url = new URL(`${BANKBOX_URL}/api/mazpen/v1/summary`);
    if (searchParams.has('since')) url.searchParams.set('since', searchParams.get('since'));
    const headers = { Accept: 'application/json' }; // בלי עוגיות ובלי כותרות אחרות מהדפדפן
    if (req.headers.authorization) headers.Authorization = req.headers.authorization;
    let status;
    let text;
    try {
        const upstream = await fetch(url, { headers, redirect: 'error', signal: AbortSignal.timeout(BANKBOX_TIMEOUT) });
        status = upstream.status;
        text = await upstream.text();
        JSON.parse(text);
    } catch (error) {
        console.error(`[bankbox] ${error.name}: ${error.cause?.code || 'no valid answer'}`); // בלי תוכן ובלי מפתח
        return sendJson(res, 502, { error: 'bankbox_unreachable' });
    }
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(req.method === 'HEAD' ? undefined : text);
}

const server = http.createServer(async (req, res) => {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
    try {
        const { pathname, searchParams } = new URL(req.url, 'http://localhost');
        if (pathname === '/healthz') return sendJson(res, 200, { ok: true });
        if (pathname === '/api/data') return await backup(req, res);
        if (pathname === '/api/mazpen/v1/summary') return await bankSummary(req, res, searchParams);
        return await serveFile(req, res, pathname);
    } catch (error) {
        console.error(`[server] ${req.method}: ${error.message}`);
        if (res.headersSent) res.destroy();
        else sendJson(res, 500, { error: 'server_error' });
    }
});

server.listen(PORT, HOST, () => {
    const { port } = server.address();
    console.log(`Mazpen server listening on ${HOST}:${port}`);
    if (process.send) process.send({ port }); // לבדיקות
});
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => { server.close(() => process.exit(0)); server.closeAllConnections(); });
