// Local stand-in for Vercel: serves the repo as static files and runs the real api/data.js
// against an in-memory JSONbin. Started as a child process, one per Playwright worker.
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const BIN_ID = 'fake-bin';
const MASTER_KEY = 'fake-master-key';
const TYPES = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
    '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json'
};

let state;
function reset() {
    state = { record: {}, binDown: false, siteDown: false };
    process.env.JSONBIN_BIN_ID = BIN_ID;
    process.env.JSONBIN_MASTER_KEY = MASTER_KEY;
}
reset();

// api/data.js may only talk to JSONbin. Anything else is a bug, and must never reach the network.
globalThis.fetch = async (url, options = {}) => {
    const base = `https://api.jsonbin.io/v3/b/${BIN_ID}`;
    if (options.headers?.['X-Master-Key'] !== MASTER_KEY) return new Response('{}', { status: 401 });
    if (state.binDown) return new Response('{}', { status: 500 });
    if (url === `${base}/latest` && !options.method) return Response.json(state.record);
    if (url === base && options.method === 'PUT') {
        state.record = JSON.parse(options.body);
        return Response.json({});
    }
    throw new Error(`Unexpected outgoing request: ${options.method || 'GET'} ${url}`);
};

// The handler logs storage errors. Keep the output clean when a test causes one on purpose.
const logError = console.error;
console.error = (...args) => { if (!state.binDown) logError(...args); };

const { default: apiHandler } = await import('../../api/data.js');

async function readBody(req) {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    return Buffer.concat(chunks).toString('utf8');
}

async function handleApi(req, res) {
    const raw = await readBody(req);
    try { req.body = raw ? JSON.parse(raw) : undefined; } catch { req.body = raw; }
    res.status = code => { res.statusCode = code; return res; };
    res.json = value => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value)); return res; };
    await apiHandler(req, res);
}

async function handleStatic(pathname, res) {
    const file = path.join(ROOT, pathname === '/' ? 'index.html' : decodeURIComponent(pathname));
    const type = TYPES[path.extname(file)];
    if (!file.startsWith(ROOT + path.sep) || !type) { res.writeHead(404).end(); return; }
    try {
        const content = await fs.readFile(file);
        res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' }).end(content);
    } catch {
        res.writeHead(404).end();
    }
}

const server = http.createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost');
    if (state.siteDown) { req.socket.destroy(); return; }
    if (pathname === '/api/data') return handleApi(req, res);
    return handleStatic(pathname, res);
});

// Control channel for the tests (not reachable from the browser)
process.on('message', ({ id, action, value }) => {
    if (action === 'reset') reset();
    if (action === 'set') Object.assign(state, value);
    if (action === 'unconfigure') delete process.env.JSONBIN_MASTER_KEY;
    process.send({ id, record: state.record });
});
process.on('disconnect', () => process.exit());

server.listen(0, 'localhost', () => process.send({ port: server.address().port }));
