'use strict';

const { createHash, randomBytes, timingSafeEqual } = require('crypto');
const { setTimeout: sleep } = require('timers/promises');
const { checkRequest } = require('./request');
const { callProvider } = require('./provider');
const { costOf, toUsd } = require('./prices');

// By default, an Advanced I/O function is stopped after 30 seconds. The answer has to be written down before that.
const PROVIDER_LIMIT_MS = 25_000;
const START_LIMIT_MS = 28_000;
const BUDGET_TRIES = 3;

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);

// Errors look like those of the provider, so an SDK made for it can read them.
const refuse = (status, type, message, headers) => ({ status, headers, body: { type: 'error', error: { type, message } } });

// True when the call fits into the budget of the day. The row with the reservation is there before the total is read.
// Of several calls that pass, the last one to read has seen the rows of all others, so together they fit.
async function reserveBudget({ store, app, day, id, model, amount, now, pause }) {
  if (amount > app.budget) return { fits: false };
  let row;
  try {
    for (let n = 1; n <= BUDGET_TRIES; n++) {
      if (n > 1) {
        // Calls that arrive together can block each other. Step back for a moment, and try again.
        await pause(200 * n * (0.5 + Math.random()));
        if (await store.total(app.name, day) + amount > app.budget) continue;
        await store.update(row, { amount_micro: amount, state: 'reserved' });
      } else {
        row = await store.reserve({ id, app: app.name, day, model, amount, now });
      }
      const total = await store.total(app.name, day);
      if (total < amount) throw new Error('The total does not have the own reservation');
      if (total <= app.budget) return { fits: true, row };
      await store.update(row, { amount_micro: 0, state: 'refused' });
    }
  } catch (err) {
    // The provider was not called, so nothing has to be held back for this call.
    if (row) await store.update(row, { amount_micro: 0, state: 'freed' }).catch(() => {});
    throw err;
  }
  return { fits: false };
}

const isCount = (value) => Number.isSafeInteger(value) && value >= 0;

async function createMessage({ app, body, store, provider, maxOutputTokens, now, pause = sleep, log, startedAt }) {
  const { params, worstCase, ...problem } = checkRequest(body, { models: app.models, maxOutputTokens });
  if (!params) return refuse(problem.status, problem.type, problem.message);

  const id = randomBytes(16).toString('hex');
  const headers = { 'x-gateway-call-id': id };
  const { fits, row } = await reserveBudget({
    store, app, id, day: dayOf(startedAt), model: params.model, amount: worstCase, now: startedAt, pause
  });
  if (!fits) {
    return refuse(429, 'rate_limit_error', `This call could cost up to ${toUsd(worstCase)} USD, and that does not fit into the rest of the daily budget. ` +
      'The budget starts again at 00:00 UTC', { ...headers, 'x-should-retry': 'false' });
  }

  // From here on the reservation counts until it is settled. If this function dies, it stays for the rest of the day.
  const settle = async (values) => {
    try {
      await store.update(row, { ...values, finished_at: now() });
    } catch (err) {
      log('Could not settle, the full reservation stays', id, err && err.code, err && err.message);
    }
  };

  const timeLeft = Math.min(PROVIDER_LIMIT_MS, START_LIMIT_MS - (now() - startedAt));
  if (timeLeft < 1000) {
    await settle({ state: 'freed', amount_micro: 0 });
    return refuse(503, 'overloaded_error', 'The gateway is busy. Try again', { ...headers, 'Retry-After': '2' });
  }
  const { message, refused, free, log: details } = await callProvider(provider, params, timeLeft);

  if (refused) {
    log('Provider error', id, JSON.stringify(details));
    await settle(free ? { state: 'freed', amount_micro: 0 } : { state: 'kept' });
    return refuse(refused.status, refused.type, refused.message, { ...headers, ...(refused.retryAfter && { 'Retry-After': String(refused.retryAfter) }) });
  }

  const usage = message && message.usage;
  const input = usage && usage.input_tokens + (usage.cache_creation_input_tokens || 0) + (usage.cache_read_input_tokens || 0);
  if (!usage || !isCount(input) || !isCount(usage.output_tokens)) {
    log('No usage in the answer, the full reservation stays', id);
    await settle({ state: 'kept' });
    return refuse(502, 'api_error', 'The provider sent an answer without usage', headers);
  }
  const cost = costOf(params.model, input, usage.output_tokens);
  if (cost > worstCase) log('A call cost more than its reservation', id, cost, worstCase);
  await settle({ state: 'settled', amount_micro: cost, input_tokens: input, output_tokens: usage.output_tokens });
  return { status: 200, body: message, headers: { ...headers, 'x-gateway-cost-usd': toUsd(cost) } };
}

async function report({ store, day, app }) {
  const { calls, complete } = await store.listCalls(day, app);
  const apps = {};
  for (const call of calls) {
    const line = (apps[call.app] ??= { spent: 0, held: 0, calls: {}, models: {} });
    const model = (line.models[call.model] ??= { calls: 0, input_tokens: 0, output_tokens: 0, spent: 0 });
    line.calls[call.state] = (line.calls[call.state] || 0) + 1;
    if (call.state === 'settled') {
      line.spent += call.amount;
      model.calls++;
      model.input_tokens += call.input;
      model.output_tokens += call.output;
      model.spent += call.amount;
    } else {
      line.held += call.amount;
    }
  }
  const usd = ({ spent, ...rest }) => ({ ...rest, spent_usd: toUsd(spent) });
  return {
    day_utc: day,
    complete,
    apps: Object.fromEntries(Object.entries(apps).map(([name, { spent, held, calls: states, models }]) => [name, {
      spent_usd: toUsd(spent), held_usd: toUsd(held), calls: states,
      models: Object.fromEntries(Object.entries(models).filter(([, m]) => m.calls).map(([key, m]) => [key, usd(m)]))
    }]))
  };
}

function isAdmin(key, wanted) {
  if (typeof key !== 'string' || !key) return false;
  if (!/^[0-9a-f]{64}$/.test(wanted || '')) throw new Error('ADMIN_KEY_HASH is not set correctly');
  return timingSafeEqual(Buffer.from(sha256(key), 'hex'), Buffer.from(wanted, 'hex'));
}

async function handle(request) {
  const { method, path, query, headers, env, openStore, openProvider, now } = request;
  const wanted = { '/v1/messages': 'POST', '/usage': 'GET' }[path];
  if (!wanted) return refuse(404, 'not_found_error', 'No such address');
  if (method !== wanted) return refuse(405, 'invalid_request_error', `Use ${wanted}`, { Allow: wanted });

  const startedAt = now();
  const key = headers['x-api-key'];
  const admin = path === '/usage' && headers['x-admin-key'] !== undefined;
  const noKey = () => refuse(401, 'authentication_error', 'Wrong or missing key');
  if (admin ? !isAdmin(headers['x-admin-key'], env.ADMIN_KEY_HASH) : typeof key !== 'string' || !key) return noKey();

  const store = await openStore();
  const app = admin ? undefined : await store.findApp(sha256(key));
  if (!admin && !app) return noKey();

  if (path === '/usage') {
    const day = query.get('day') ?? dayOf(startedAt);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return refuse(400, 'invalid_request_error', 'day must look like 2026-12-25');
    return { status: 200, body: await report({ store, day, app: app && app.name }) };
  }

  const maxOutputTokens = Number(env.MAX_OUTPUT_TOKENS || 2000);
  if (!Number.isInteger(maxOutputTokens) || maxOutputTokens < 1) throw new Error('MAX_OUTPUT_TOKENS is not a whole number');
  return createMessage({ ...request, app, store, provider: openProvider(), maxOutputTokens, startedAt });
}

module.exports = { handle };
