'use strict';

// US cents per million tokens, from https://platform.claude.com/docs/en/about-claude/pricing
// Checked on 25 December 2026. Prices change: check them before you deploy, and change the date.
//
// Haiku 5.5 costs more above 100,000 input tokens. The size limit in request.js keeps every request below that.
const PRICES = {
  'claude-opus-5-6': { input: 400, output: 2000 },
  'claude-sonnet-5-6': { input: 200, output: 1000 },
  'claude-haiku-5-5': { input: 10, output: 50 }
};

// Money is a whole number of micro-dollars (1,000,000 = 1 US dollar), rounded up.
const costOf = (model, inputTokens, outputTokens) =>
  Math.ceil((inputTokens * PRICES[model].input + outputTokens * PRICES[model].output) / 100);

const toUsd = (micro) => (micro / 1e6).toFixed(6);

module.exports = { PRICES, costOf, toUsd };
