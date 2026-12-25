'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('crypto');
const { setup, KEYS, ADMIN, PROMPT, PROVIDER_KEY, MESSAGE } = require('./setup');
const { checkRequest } = require('../functions/ai_gateway/request');
const { costOf } = require('../functions/ai_gateway/prices');
const { handle } = require('../functions/ai_gateway/gateway');
const { openProvider } = require('../functions/ai_gateway/provider');
const { Anthropic } = require('../functions/ai_gateway/node_modules/@anthropic-ai/sdk');

const LIMITS = { models: ['claude-opus-5-6', 'claude-haiku-5-5'], maxOutputTokens: 2000 };
const worstCase = (changes) => checkRequest(JSON.stringify({ ...MESSAGE, ...changes }), LIMITS).worstCase;
let gw;
test.before(async () => { gw = await setup(); });
test.after(() => gw.stop());
test.beforeEach(() => { gw.reset(); gw.addApp('shop'); gw.addApp('blog'); });

test('a call goes through, and its real cost takes the place of the reservation', async () => {
  let during;
  gw.provider.next = () => { during = { ...gw.calls[0] }; };
  const res = await gw.send({ system: 'Be brief', output_config: { effort: 'low' }, stop_sequences: ['END'], stream: false });
  assert.equal(res.status, 200);
  assert.equal(res.body.content[0].text, 'ANSWER-TEXT');
  assert.equal(during.state, 'reserved');
  assert.ok(Number(during.amount_micro) >= costOf('claude-opus-5-6', 0, 100));
  const [row] = gw.calls;
  // 12 tokens at 4 USD and 34 tokens at 20 USD per million
  assert.deepEqual([row.state, row.amount_micro, row.input_tokens, row.output_tokens], ['settled', '728', '12', '34']);
  assert.equal(res.headers.get('x-gateway-cost-usd'), '0.000728');
  assert.equal(res.headers.get('x-gateway-call-id'), row.call_id);
  const [sent] = gw.provider.calls;
  assert.equal(sent.path, '/v1/messages');
  assert.equal(sent.headers.authorization, `Bearer ${PROVIDER_KEY}`);
  assert.ok(sent.headers['anthropic-version']);
  assert.deepEqual(sent.body, { ...MESSAGE, system: 'Be brief', output_config: { effort: 'low' }, stop_sequences: ['END'], service_tier: 'standard_only', ...('stream' in sent.body && { stream: false }) });
});

test('the official SDK can use the gateway, with the key in x-api-key', async () => {
  const client = new Anthropic({
    baseURL: gw.url, apiKey: 'not-used', defaultHeaders: { Authorization: null, 'x-api-key': KEYS.shop }, maxRetries: 0, logLevel: 'off'
  });
  const message = await client.messages.create(MESSAGE);
  assert.equal(message.content[0].text, 'ANSWER-TEXT');
  await assert.rejects(client.messages.create({ ...MESSAGE, model: 'claude-sonnet-5-6' }), (err) => err.status === 403 && err.type === 'permission_error');
});

test('keys: missing, wrong, inactive, and in other case', async () => {
  gw.addApp('old', { state: 'off' });
  for (const key of [null, 'nope', KEYS.old, KEYS.shop.toUpperCase()]) assert.equal((await gw.send({}, { key })).status, 401);
  assert.equal(gw.provider.calls.length, 0);
  assert.equal(gw.calls.length, 0);
});

test('models: only those of the app, and only those with a price', async () => {
  gw.fake.tables.GatewayApps[1].models = 'claude-haiku-5-5,some-other-model,constructor';
  for (const model of ['claude-opus-5-6', 'some-other-model', 'constructor', 7]) {
    assert.equal((await gw.send({ model }, { key: KEYS.blog })).status, 403);
  }
  assert.equal((await gw.send({ model: 'claude-haiku-5-5' }, { key: KEYS.blog })).status, 200);
  assert.equal(gw.provider.calls.length, 1);
});

test('requests that are too large, stream, or could cost extra are refused before anything is stored', async () => {
  const user = (content) => ({ messages: [{ role: 'user', content }] });
  const bad = [
    { max_tokens: 2001 }, { max_tokens: 0 }, { max_tokens: 1.5 }, { max_tokens: undefined }, { stream: true }, { tools: [] },
    { cache_control: { type: 'ephemeral' } }, { service_tier: 'auto' }, { inference_geo: 'us' }, { fallbacks: 'default' }, { speed: 'fast' },
    { messages: [] }, { messages: 'hi' }, user(''), user([]), user([{ type: 'image', source: {} }]),
    user([{ type: 'text', text: 'x', cache_control: { type: 'ephemeral' } }]), { messages: [{ role: 'system', content: 'x' }] },
    { messages: [...MESSAGE.messages, { role: 'assistant', content: 'x' }] }, { system: [] }, { stop_sequences: ['a', 'b', 'c', 'd', 'e'] },
    { output_config: { effort: 'huge' } }, { output_config: { effort: 'low', format: {} } }
  ];
  for (const changes of bad) assert.equal((await gw.send(changes)).status, 400, JSON.stringify(changes));
  for (const body of ['{', '[]', 'null']) assert.equal((await gw.call('POST', '/v1/messages', { body })).status, 400);
  assert.equal((await gw.send(user('x'.repeat(65 * 1024)))).status, 413);
  assert.equal(gw.calls.length, 0);
  assert.equal(gw.provider.calls.length, 0);
  assert.equal((await gw.send(user([{ type: 'text', text: 'fine' }]))).status, 200);
});

test('the reservation covers the bytes of the request and all output tokens, also for other scripts', () => {
  const text = '\u0ba4\u0bae\u0bbf\u0bb4\u0bcd'.repeat(1000); // Tamil: 3 bytes for each character
  assert.ok(worstCase({ messages: [{ role: 'user', content: text }] }) >= costOf('claude-opus-5-6', 15000, 100));
  assert.ok(worstCase({ max_tokens: 2000 }) - worstCase({ max_tokens: 1000 }) >= costOf('claude-opus-5-6', 0, 1000));
  assert.equal(costOf('claude-haiku-5-5', 1, 0), 1); // rounded up, never down
});

test('20 calls at once stay within the budget, over 3 rounds', async () => {
  const one = worstCase();
  for (let round = 0; round < 3; round++) {
    gw.reset();
    gw.addApp('shop', { daily_budget_micro: String(one * 5) });
    // The provider bills all that was reserved, so nothing is freed.
    let most = 0;
    gw.provider.next = () => { most = Math.max(most, gw.counted()); return { delay: 50, usage: { input_tokens: 0, output_tokens: Math.floor(one / 20) } }; };
    const results = await Promise.all(Array.from({ length: 20 }, () => gw.send()));
    const passed = results.filter((r) => r.status === 200).length;
    assert.ok(results.every((r) => r.status === 200 || r.status === 429));
    assert.ok(passed <= 5, `${passed} passed`);
    assert.equal(gw.provider.calls.length, passed);
    assert.ok(gw.counted() <= one * 5);
    assert.equal(gw.calls.length, 20);
  }
});

test('the reservation is written before the total is read, and both before the provider is called', async () => {
  const order = [];
  gw.fake.before = (call) => {
    if (call.path === '/table/GatewayCalls/row' && call.method === 'POST') order.push('reserve');
    if (call.path === '/query' && call.raw.includes('SUM(')) order.push('total');
  };
  gw.provider.next = () => { order.push('provider'); };
  await gw.send();
  assert.deepEqual(order, ['reserve', 'total', 'provider']);
});

test('the budget: a used one refuses, another app and another day do not count', async () => {
  const one = worstCase();
  gw.fake.tables.GatewayApps[0].daily_budget_micro = String(one + 700);
  assert.equal((await gw.send()).status, 200); // costs 728
  const res = await gw.send();
  assert.equal(res.status, 429);
  assert.equal(res.body.error.type, 'rate_limit_error');
  assert.equal(res.headers.get('x-should-retry'), 'false');
  assert.deepEqual(gw.states(), ['refused', 'settled']);
  assert.equal(gw.counted(), 728);
  assert.equal((await gw.send({}, { key: KEYS.blog })).status, 200);
  gw.calls[0].day_utc = '2026-01-01';
  assert.equal((await gw.send()).status, 200);
  gw.fake.tables.GatewayApps[0].daily_budget_micro = '0';
  assert.equal((await gw.send()).status, 429);
});

test('a clear no of the provider frees the reservation', async () => {
  const expected = { 400: 400, 401: 502, 402: 502, 403: 502, 404: 502, 413: 413, 429: 503, 529: 503 };
  for (const [status, answer] of Object.entries(expected)) {
    gw.provider.next = () => ({ status: Number(status), headers: { 'retry-after': '7' } });
    const res = await gw.send();
    assert.equal(res.status, answer, status);
    assert.equal(res.headers.get('retry-after'), answer === 503 ? '7' : null);
    assert.equal(gw.calls.at(-1).state, 'freed');
  }
  assert.equal(gw.counted(), 0);
  assert.equal(gw.provider.calls.length, 8); // no retries
});

test('after an unclear failure the full reservation stays', async () => {
  const plans = [
    [{ status: 500 }, 502], [{ status: 504 }, 504], [{ drop: true }, 502], [{ raw: 'not json' }, 502],
    [{ usage: null }, 502], [{ usage: { input_tokens: 'x', output_tokens: 1 } }, 502]
  ];
  for (const [plan, status] of plans) {
    gw.provider.next = () => plan;
    assert.equal((await gw.send()).status, status, JSON.stringify(plan));
    assert.equal(gw.calls.at(-1).state, 'kept');
  }
  assert.equal(gw.counted(), worstCase() * plans.length);
  assert.equal(gw.provider.calls.length, plans.length);
});

// Runs the gateway with its own clock, which has already used most of the 30 seconds.
async function late(usedMs) {
  const { openStore } = require('../functions/ai_gateway/store');
  const start = Date.now();
  let first = true;
  return handle({
    method: 'POST', path: '/v1/messages', query: new URLSearchParams(), body: JSON.stringify(MESSAGE), env: process.env,
    headers: { 'x-api-key': KEYS.shop },
    openStore: () => openStore({ headers: gw.fake.catalystHeaders }),
    openProvider: () => openProvider({ apiKey: PROVIDER_KEY, baseURL: gw.provider.url }),
    now: () => { if (first) { first = false; return start; } return Date.now() + usedMs; },
    log: console.error
  });
}

test('a provider that is too slow: the call ends in time and keeps its reservation', async () => {
  gw.provider.next = () => ({ delay: 3000 });
  const started = Date.now();
  const res = await late(26_500); // leaves 1.5 of 28 seconds
  assert.equal(res.status, 504);
  assert.ok(Date.now() - started < 2500);
  assert.equal(gw.calls[0].state, 'kept');
  assert.equal(gw.counted(), worstCase());
});

test('the day is the UTC day of the start, and the provider gets 25 seconds', async () => {
  const { openStore } = require('../functions/ai_gateway/store');
  const midnight = Date.UTC(2027, 2, 1);
  const timeouts = [];
  const at = (start) => {
    let first = true;
    return handle({
      method: 'POST', path: '/v1/messages', query: new URLSearchParams(), body: JSON.stringify(MESSAGE), env: process.env,
      headers: { 'x-api-key': KEYS.shop },
      openStore: () => openStore({ headers: gw.fake.catalystHeaders }),
      openProvider: () => ({ messages: { create: async (params, { timeout }) => { timeouts.push(timeout); return { usage: { input_tokens: 1, output_tokens: 1 } }; } } }),
      now: () => { if (first) { first = false; return start; } return start + 50; },
      log: console.error
    });
  };
  assert.equal((await at(midnight - 1)).status, 200); // ends on the next day
  assert.equal((await at(midnight)).status, 200);
  assert.deepEqual(gw.calls.map((row) => row.day_utc), ['2027-02-28', '2027-03-01']);
  assert.deepEqual(timeouts, [25_000, 25_000]);
});

test('one busy answer from the Data Store is repeated, and the caller does not notice', async () => {
  for (const part of ['key_hash', 'SUM(', '"reserved"', '"settled"']) {
    let refused = 0;
    gw.fake.before = (call) => (call.raw.includes(part) && !refused++ ? 'busy' : null);
    assert.equal((await gw.send()).status, 200, part);
    assert.ok(refused > 1, part);
  }
  assert.deepEqual(gw.states(), ['settled', 'settled', 'settled', 'settled']);
});

test('no time left: the provider is not called and the reservation is freed', async () => {
  const res = await late(27_500);
  assert.equal(res.status, 503);
  assert.equal(gw.provider.calls.length, 0);
  assert.equal(gw.counted(), 0);
});

test('when settling fails, the caller still gets the answer and the full reservation stays', async () => {
  gw.fake.before = (call) => (call.method === 'PATCH' ? 'busy' : null);
  const res = await gw.send();
  assert.equal(res.status, 200);
  assert.equal(gw.calls[0].state, 'reserved');
  assert.equal(gw.counted(), worstCase());
  assert.ok(gw.logs.some((line) => line.includes('Could not settle')));
});

test('without a reservation or a total, the provider is not called', async () => {
  gw.fake.before = (call) => (call.method === 'POST' && call.path.startsWith('/table/') ? 'busy' : null);
  assert.equal((await gw.send()).status, 503);
  gw.fake.before = (call) => (call.raw.includes('SUM(') ? 'busy' : null);
  const res = await gw.send();
  assert.equal(res.status, 503);
  assert.equal(res.headers.get('retry-after'), '2');
  assert.equal(gw.provider.calls.length, 0);
  assert.equal(gw.counted(), 0);
});

test('a total without the own reservation is not trusted', async () => {
  gw.fake.after = (call) => { if (call.path === '/table/GatewayCalls/row' && call.method === 'POST') gw.calls.at(-1).day_utc = '2026-01-01'; };
  assert.equal((await gw.send()).status, 500);
  assert.equal(gw.provider.calls.length, 0);
});

test('a reservation whose answer got lost counts once', async () => {
  let dropped = 0;
  gw.fake.after = (call) => (call.path === '/table/GatewayCalls/row' && call.method === 'POST' && !dropped++ ? 'drop' : null);
  assert.equal((await gw.send()).status, 200);
  assert.equal(dropped, 2);
  assert.deepEqual(gw.states(), ['settled']);
});

test('a call that costs more than its reservation is counted in full and logged', async () => {
  gw.provider.next = () => ({ usage: { input_tokens: 5000, output_tokens: 5000, cache_read_input_tokens: 100 } });
  assert.equal((await gw.send()).status, 200);
  assert.equal(gw.counted(), costOf('claude-opus-5-6', 5100, 5000));
  assert.ok(gw.logs.some((line) => line.includes('more than its reservation')));
});

test('a refusal of the model comes back as it is', async () => {
  gw.provider.next = () => ({ message: { content: [], stop_reason: 'refusal', stop_details: { type: 'refusal', category: 'cyber' } }, usage: { input_tokens: 5, output_tokens: 0 } });
  const res = await gw.send();
  assert.equal(res.status, 200);
  assert.equal(res.body.stop_reason, 'refusal');
  assert.equal(gw.calls[0].state, 'settled');
});

test('prompts, answers, keys and provider messages are in no log, table or error', async () => {
  const answers = [];
  for (const plan of [{}, { status: 400 }, { status: 401 }, { status: 500 }, { drop: true }, { raw: `${PROMPT} is not json` }]) {
    gw.provider.next = () => plan;
    answers.push((await gw.send({ system: PROMPT })).text);
  }
  answers.push((await gw.send({ [PROMPT]: 1 })).text, (await gw.send({ model: PROMPT })).text, (await gw.call('POST', '/v1/messages', { body: `{${PROMPT}` })).text);
  gw.fake.before = (call) => (call.method === 'PATCH' ? 'busy' : null);
  await gw.send();
  assert.ok(gw.logs.length > 0);
  // What the gateway wrote to Catalyst, without the headers.
  const stored = JSON.stringify(gw.fake.tables) + gw.fake.calls.map((c) => c.path + c.raw).join();
  for (const text of [PROMPT, 'ANSWER-TEXT', PROVIDER_KEY, KEYS.shop, 'SECRET-ACCOUNT', 'fake-admin-token']) {
    assert.ok(!gw.logs.join('\n').includes(text), `log: ${text}`);
    assert.ok(!stored.includes(text), `stored: ${text}`);
  }
  for (const text of [PROMPT, PROVIDER_KEY, 'SECRET-ACCOUNT']) assert.ok(!answers.join('\n').includes(text), `answer: ${text}`);
});

test('the usage report: an app sees itself, the admin sees all', async () => {
  await gw.send();
  await gw.send({ model: 'claude-haiku-5-5' });
  gw.provider.next = () => ({ status: 500 });
  await gw.send();
  gw.provider.next = null;
  await gw.send({}, { key: KEYS.blog });
  const own = (await gw.call('GET', '/usage')).body;
  assert.deepEqual(Object.keys(own.apps), ['shop']);
  assert.equal(own.complete, true);
  assert.deepEqual(own.apps.shop, {
    spent_usd: '0.000747', held_usd: (worstCase() / 1e6).toFixed(6), calls: { settled: 2, kept: 1 },
    models: {
      'claude-opus-5-6': { calls: 1, input_tokens: 12, output_tokens: 34, spent_usd: '0.000728' },
      'claude-haiku-5-5': { calls: 1, input_tokens: 12, output_tokens: 34, spent_usd: '0.000019' }
    }
  });
  const all = (await gw.call('GET', '/usage', { key: null, admin: ADMIN })).body;
  assert.deepEqual(Object.keys(all.apps).sort(), ['blog', 'shop']);
  assert.equal((await gw.call('GET', '/usage', { admin: 'wrong' })).status, 401);
  assert.equal((await gw.call('GET', '/usage', { key: 'wrong' })).status, 401);
  assert.equal((await gw.call('GET', "/usage?day=2026-01-01'%20OR")).status, 400);
  assert.deepEqual((await gw.call('GET', '/usage?day=2020-01-01')).body.apps, {});
  assert.equal((await gw.call('GET', '/v1/messages')).status, 405);
  assert.equal((await gw.call('GET', '/other')).status, 404);
});

test('a report over more than 300 calls is complete', async () => {
  await gw.send();
  for (let i = 0; i < 650; i++) gw.calls.push({ ...gw.calls[0], ROWID: String(18000000000000 + i), call_id: randomUUID() });
  const { apps, complete } = (await gw.call('GET', '/usage')).body;
  assert.equal(apps.shop.calls.settled, 651);
  assert.equal(complete, true);
});

test('wrong settings give 500 and say nothing about them', async () => {
  gw.fake.tables.GatewayApps[0].daily_budget_micro = 'five';
  assert.deepEqual((await gw.send()).body.error, { type: 'api_error', message: 'The gateway failed' });
  gw.fake.tables.GatewayApps[0].daily_budget_micro = '1000000';
  const { ANTHROPIC_BASE_URL: url, ANTHROPIC_API_KEY: key } = process.env;
  try {
    process.env.ANTHROPIC_BASE_URL = 'http://example.com';
    assert.equal((await gw.send()).status, 500);
    process.env.ANTHROPIC_BASE_URL = url;
    delete process.env.ANTHROPIC_API_KEY;
    assert.equal((await gw.send()).status, 500);
  } finally { Object.assign(process.env, { ANTHROPIC_BASE_URL: url, ANTHROPIC_API_KEY: key }); }
  assert.equal(gw.calls.length, 0);
});

test('the fake does not treat a missing table as an empty one', async () => {
  const { GatewayCalls } = gw.fake.tables;
  delete gw.fake.tables.GatewayCalls;
  try { assert.equal((await gw.send()).status, 500); } finally { gw.fake.tables.GatewayCalls = GatewayCalls; }
  assert.equal(gw.provider.calls.length, 0);
});
