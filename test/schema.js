'use strict';

// The two tables from the README.
const int = { type: 'int' };
module.exports = {
  GatewayApps: {
    app_name: { max: 30, unique: true, mandatory: true },
    key_hash: { max: 64, unique: true, mandatory: true },
    models: { max: 255, mandatory: true },
    daily_budget_micro: { type: 'int', mandatory: true },
    state: { max: 10, mandatory: true }
  },
  GatewayCalls: {
    call_id: { max: 32, unique: true, mandatory: true },
    app_name: { max: 30, mandatory: true },
    day_utc: { max: 10, mandatory: true },
    model: { max: 50, mandatory: true },
    state: { max: 10, mandatory: true },
    amount_micro: { type: 'int', mandatory: true },
    input_tokens: int,
    output_tokens: int,
    started_at: int,
    finished_at: int
  }
};
