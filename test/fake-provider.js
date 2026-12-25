'use strict';

// A small local server in place of the Claude API. It answers POST /v1/messages in the documented shape, and with
// the errors a test asks for. It does not count tokens like the real one: a test sets the usage.
const http = require('http');
const { setTimeout: sleep } = require('timers/promises');

const TYPES = {
  400: 'invalid_request_error', 401: 'authentication_error', 402: 'billing_error', 403: 'permission_error', 404: 'not_found_error',
  413: 'request_too_large', 429: 'rate_limit_error', 500: 'api_error', 504: 'timeout_error', 529: 'overloaded_error'
};

async function startProvider() {
  const provider = { calls: [], running: 0, next: null };
  provider.reset = () => { provider.calls.length = 0; provider.next = null; };
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    provider.calls.push({ path: req.url, headers: req.headers, body });
    const plan = { status: 200, delay: 0, usage: { input_tokens: 12, output_tokens: 34 }, ...(provider.next && provider.next(body)) };
    if (plan.delay) await sleep(plan.delay);
    if (plan.drop) return req.socket.destroy();
    res.writeHead(plan.status, { 'content-type': 'application/json', 'request-id': 'req_fake', ...plan.headers });
    if (plan.raw !== undefined) return res.end(plan.raw);
    // The error text has things that must not reach a caller or a log.
    res.end(JSON.stringify(plan.status !== 200
      ? { type: 'error', error: { type: TYPES[plan.status], message: `SECRET-ACCOUNT-DETAIL about ${JSON.stringify(body.messages)}` }, request_id: 'req_fake' }
      : {
        id: 'msg_fake', type: 'message', role: 'assistant', model: body.model, content: [{ type: 'text', text: 'ANSWER-TEXT' }],
        stop_reason: 'end_turn', stop_sequence: null, usage: plan.usage, ...plan.message
      }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  provider.url = `http://127.0.0.1:${server.address().port}`;
  provider.stop = () => { server.closeAllConnections(); server.close(); };
  return provider;
}

module.exports = { startProvider };
