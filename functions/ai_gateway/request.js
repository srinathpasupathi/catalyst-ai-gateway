'use strict';

// Checks a request and builds the one that goes to the provider. Only the fields below pass: the budget can only
// hold if every price of a call is known before it. Tools, images, caching and beta features cost extra or have
// other prices.
const { PRICES, costOf } = require('./prices');

const MAX_BODY_BYTES = 64 * 1024;
const EXTRA_INPUT_TOKENS = 1000; // room for what the provider adds around a request
const FIELDS = ['model', 'max_tokens', 'messages', 'system', 'stop_sequences', 'output_config', 'stream'];
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = (value) => typeof value === 'string' && value !== '';
const hasOnly = (object, names) => Object.keys(object).every((name) => names.includes(name));

function checkContent(content) {
  if (isText(content)) return content;
  if (!Array.isArray(content) || !content.length) return null;
  if (!content.every((part) => isObject(part) && part.type === 'text' && isText(part.text) && hasOnly(part, ['type', 'text']))) return null;
  return content;
}

// Returns { params, worstCase } or { status, type, message }. A message never repeats what the caller sent.
function checkRequest(body, { models, maxOutputTokens }) {
  const refuse = (message, type = 'invalid_request_error', status = 400) => ({ status, type, message });
  let input;
  try { input = JSON.parse(body); } catch { return refuse('The body is not JSON'); }
  if (!isObject(input)) return refuse('The body must be a JSON object');
  if (input.stream !== undefined && input.stream !== false) return refuse('This gateway does not stream. Leave out stream');
  if (!hasOnly(input, FIELDS)) return refuse(`Only these fields are allowed: ${FIELDS.slice(0, -1).join(', ')}`);

  const { model, max_tokens: maxTokens, messages, system, stop_sequences: stops, output_config: output } = input;
  if (typeof model !== 'string' || !models.includes(model) || !Object.hasOwn(PRICES, model)) {
    return refuse('This key may not use this model', 'permission_error', 403);
  }
  if (!Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > maxOutputTokens) {
    return refuse(`max_tokens must be a whole number from 1 to ${maxOutputTokens}`);
  }
  const good = Array.isArray(messages) && messages.length > 0 && messages.length <= 200 && messages.every((m) =>
    isObject(m) && ['user', 'assistant'].includes(m.role) && checkContent(m.content) && hasOnly(m, ['role', 'content']));
  if (!good || messages.at(-1).role !== 'user') {
    return refuse('messages must be 1 to 200 user and assistant messages with text only, and end with a user message');
  }
  if (system !== undefined && !isText(system)) return refuse('system must be a text');
  if (stops !== undefined && !(Array.isArray(stops) && stops.length <= 4 && stops.every(isText))) {
    return refuse('stop_sequences must be up to 4 texts');
  }
  if (output !== undefined && !(isObject(output) && hasOnly(output, ['effort']) && EFFORTS.includes(output.effort))) {
    return refuse(`output_config can only have effort: ${EFFORTS.join(', ')}`);
  }

  // standard_only: the prices in prices.js are those of the standard tier.
  const params = { model, max_tokens: maxTokens, messages, service_tier: 'standard_only' };
  if (system !== undefined) params.system = system;
  if (stops !== undefined) params.stop_sequences = stops;
  if (output !== undefined) params.output_config = output;

  // The most this call should be able to cost. A token of text stands for at least one byte, so the bytes are more than
  // the input tokens. Thinking is part of the output tokens, and those stop at max_tokens.
  const mostInput = Buffer.byteLength(JSON.stringify(params)) + EXTRA_INPUT_TOKENS;
  return { params, worstCase: costOf(model, mostInput, maxTokens) };
}

module.exports = { checkRequest, MAX_BODY_BYTES };
