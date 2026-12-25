'use strict';

const { handle } = require('./gateway');
const { openStore, isBusy } = require('./store');
const { openProvider } = require('./provider');
const { MAX_BODY_BYTES } = require('./request');

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= MAX_BODY_BYTES) chunks.push(chunk);
  }
  return size > MAX_BODY_BYTES ? null : Buffer.concat(chunks).toString('utf8');
}

function reply(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
}
const failure = (type, message) => ({ type: 'error', error: { type, message } });

module.exports = async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const body = await readBody(req);
    if (body === null) return reply(res, 413, failure('request_too_large', `The body can have up to ${MAX_BODY_BYTES} bytes`));
    const { env } = process;
    const answer = await handle({
      method: req.method, path: url.pathname.replace(/\/+$/, ''), query: url.searchParams, headers: req.headers, body, env,
      openStore: () => openStore(req),
      openProvider: () => openProvider({ apiKey: env.ANTHROPIC_API_KEY, baseURL: env.ANTHROPIC_BASE_URL }),
      now: Date.now, log: console.error
    });
    return reply(res, answer.status, answer.body, answer.headers);
  } catch (err) {
    // SDK errors can be plain objects and can carry request headers. Log these two fields only.
    console.error('Request failed', err && err.code, err && err.message);
    if (isBusy(err)) return reply(res, 503, failure('overloaded_error', 'The gateway is busy. Try again'), { 'Retry-After': '2' });
    return reply(res, 500, failure('api_error', 'The gateway failed'));
  }
};
