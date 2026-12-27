// Loaded before server/server.mjs in the tests: an in-memory JSONbin. BankBox requests go to a local fake.
const base = `https://api.jsonbin.io/v3/b/${process.env.JSONBIN_BIN_ID}`;
const realFetch = globalThis.fetch;
let record = {};
globalThis.fetch = async (input, options = {}) => {
    const url = String(input);
    if (url.startsWith(`${process.env.BANKBOX_URL}/`)) return realFetch(input, options);
    if (options.headers?.['X-Master-Key'] !== process.env.JSONBIN_MASTER_KEY) return new Response('{}', { status: 401 });
    if (url === `${base}/latest`) return Response.json(record);
    if (url === base && options.method === 'PUT') { record = JSON.parse(options.body); return Response.json({}); }
    throw new Error(`Unexpected outgoing request: ${url}`);
};
