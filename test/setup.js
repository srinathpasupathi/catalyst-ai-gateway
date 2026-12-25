'use strict';

const http = require('http');
const { createHash } = require('crypto');
const { inspect } = require('util');
const { startFake } = require('./fake-catalyst');
const { startProvider } = require('./fake-provider');
const schema = require('./schema');
const gateway = require('../functions/ai_gateway');

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const KEYS = { shop: 'shop-test-key', blog: 'blog-test-key', old: 'old-test-key' };
const ADMIN = 'admin-test-key';
const PROMPT = 'PROMPT-TEXT-that-stays-private';
const PROVIDER_KEY = 'provider-test-key';
const MESSAGE = { model: 'claude-opus-5-6', max_tokens: 100, messages: [{ role: 'user', content: PROMPT }] };

// Runs the real function behind a local server, with both fakes behind the real SDKs.
async function setup() {
  const fake = await startFake(schema);
  const provider = await startProvider();
  Object.assign(process.env, {
    ANTHROPIC_API_KEY: PROVIDER_KEY, ANTHROPIC_BASE_URL: provider.url, ADMIN_KEY_HASH: sha256(ADMIN), MAX_OUTPUT_TOKENS: '2000',
    ANTHROPIC_LOG: 'debug' // the gateway has to stay silent even with this
  });
  const logs = [];
  for (const name of ['log', 'info', 'warn', 'error', 'debug']) console[name] = (...parts) => logs.push(parts.map((part) => (typeof part === 'string' ? part : inspect(part, { depth: 9 }))).join(' '));

  const server = http.createServer((req, res) => {
    // Catalyst answers a Bearer header itself, before the function runs.
    if (/^bearer/i.test(req.headers.authorization)) return res.writeHead(401, { 'content-type': 'application/json' }).end('{}');
    Object.assign(req.headers, fake.catalystHeaders);
    return gateway(req, res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const calls = fake.tables.GatewayCalls;

  async function call(method, path, { key = KEYS.shop, admin, body } = {}) {
    const res = await fetch(url + path, {
      method,
      headers: { ...(key ? { 'x-api-key': key } : {}), ...(admin ? { 'x-admin-key': admin } : {}) },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body)
    });
    const text = await res.text();
    return { status: res.status, headers: res.headers, body: JSON.parse(text), text };
  }
  return {
    fake, provider, logs, url, call, calls,
    send: (changes, options) => call('POST', '/v1/messages', { body: { ...MESSAGE, ...changes }, ...options }),
    counted: () => calls.reduce((sum, row) => sum + Number(row.amount_micro), 0),
    states: () => calls.map((row) => row.state).sort(),
    addApp: (name, values) => fake.tables.GatewayApps.push({
      ROWID: String(fake.tables.GatewayApps.length + 1), app_name: name, key_hash: sha256(KEYS[name]),
      models: 'claude-opus-5-6, claude-haiku-5-5', daily_budget_micro: '1000000', state: 'active', ...values
    }),
    reset() {
      fake.tables.GatewayApps.length = calls.length = fake.calls.length = logs.length = 0;
      fake.before = fake.after = null;
      provider.reset();
    },
    stop() { fake.stop(); provider.stop(); server.closeAllConnections(); server.close(); }
  };
}

module.exports = { setup, KEYS, ADMIN, PROMPT, PROVIDER_KEY, MESSAGE };
