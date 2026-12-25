'use strict';

const sdk = require('@anthropic-ai/sdk');

const { Anthropic } = sdk;

function openProvider({ apiKey, baseURL }) {
  if (!apiKey) throw new Error('ANTHROPIC_API_KEY is not set');
  const url = new URL(baseURL || 'https://api.anthropic.com');
  if (url.protocol !== 'https:' && url.hostname !== '127.0.0.1') throw new Error('ANTHROPIC_BASE_URL must start with https');
  return new Anthropic({
    apiKey,
    authToken: null,
    baseURL: url.href.replace(/\/$/, ''),
    maxRetries: 0, // each retry could be billed, and only one call is reserved
    logLevel: 'off', // the SDK can log requests, also when a variable of its own asks for it
    openTelemetry: false
  });
}

// What the caller gets for an error of the provider. The provider's own message stays out: it can tell about the
// account behind this gateway, and it can repeat parts of the prompt.
const ERRORS = {
  400: [400, 'invalid_request_error', 'The provider refused this request'],
  413: [413, 'request_too_large', 'The request is too large for the provider'],
  429: [503, 'overloaded_error', 'The provider is busy. Try again later'],
  529: [503, 'overloaded_error', 'The provider is busy. Try again later'],
  504: [504, 'timeout_error', 'The provider did not answer in time']
};
const SETUP = [502, 'api_error', 'The gateway cannot use the provider. Tell its owner'];
const FAILED = [502, 'api_error', 'The call to the provider failed'];

// Returns { message } or { refused: { status, type, message, retryAfter }, free, log }.
async function callProvider(client, params, timeoutMs) {
  try {
    return { message: await client.messages.create(params, { timeout: timeoutMs }) };
  } catch (err) {
    const code = err instanceof sdk.APIError ? err.status : undefined;
    const timedOut = err instanceof sdk.APIConnectionTimeoutError;
    const [status, type, message] = timedOut ? ERRORS[504] : ERRORS[code] || (code >= 400 && code < 500 ? SETUP : FAILED);
    const wait = Number(err?.headers?.get?.('retry-after'));
    return {
      refused: { status, type, message, retryAfter: status === 503 ? Math.min(Math.max(Math.ceil(wait) || 5, 1), 3600) : undefined },
      // A 4xx or 529 is a clear no: the model did not run. After anything else it may have run, and may be billed.
      free: (code >= 400 && code < 500) || code === 529,
      // Never the message: it can have parts of the prompt.
      log: { status: code ?? (timedOut ? 'timeout' : 'no answer'), type: /^\w{1,40}$/.test(err?.type) ? err.type : undefined, request: err?.requestID ?? undefined }
    };
  }
}

module.exports = { openProvider, callProvider };
