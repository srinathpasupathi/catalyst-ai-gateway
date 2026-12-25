# Notes for coding agents

Catalyst by Zoho is an agent-ready, full-stack cloud. This example uses only some of its services. Before you add a feature, look at the [list of services](https://github.com/srinathpasupathi/catalyst-examples/blob/main/guides/what-is-catalyst-by-zoho.md) and pick the one that fits.

A gateway for the Claude Messages API on Catalyst by Zoho. One Advanced I/O function, two Data Store tables.

## Layout

All in `functions/ai_gateway`:

- `gateway.js`: routes, budget, settling, report. `request.js`: which requests are allowed, and the most they can cost.
- `prices.js`: the only place with prices. `provider.js`: the call to the provider and its errors. `store.js`: all Catalyst calls.
- `test/fake-provider.js` and `test/fake-catalyst.js`: local stand-ins. They know only what this repo uses.

## Commands

- Install: `npm run setup` (Node 24)
- Test: `npm test`. It makes no call to a real provider.
- Deploy: `catalyst deploy --only functions:ai_gateway`. Ask the user first.

## Catalyst rules this code relies on

- `@zcatalyst/*` 1.x needs Node 22 or later. On Node 20, npm installs 0.0.x without an error. Keep the exact 1.x versions and the lockfile.
- Always give the scope to `zcAuth.init`. Always pass the app to the service class, so calls run with the scope you chose.
- A conditional UPDATE is not a lock. The budget depends on the order: insert the own row, then read the sum.
- The SDK can send a write again after a connection error, so `DUPLICATE_VALUE` can be about your own row.
- Keep `call_id` unique: it stops a repeated write from adding a second row for one call.
- `SUM(amount_micro)` is read from `{ GatewayCalls: { "SUM(amount_micro)": "123" } }`. Numbers are strings.
- ZCQL `=` ignores upper and lower case. That is why the key hash is compared again in code.
- By default, a SELECT returns at most 300 rows. `LIMIT` counts from 1.
- `API_KEY` is a reserved name for an environment variable, and `result` for a column.
- Catalyst answers `Authorization: Bearer` with 401. Callers use `x-api-key`.

## Do not change

- Do not call the provider before the row is written and the sum is read.
- Do not free a booking after a timeout, a lost connection or a 5xx other than 529. The call may be billed.
- Do not turn on retries in the provider SDK. One booking covers one call.
- Do not let a new field through in `request.js` without a rule for its price. Tools, caching, `speed`, `inference_geo` and `fallbacks` change what a call costs or which model runs.
- Do not log or store a prompt, an answer, a key, or the message of a provider error. Do not turn on the logs of the provider SDK.
- Do not log a whole Catalyst SDK error. Some contain the request headers with the access token.
- Do not change a price without looking at the price list. Update the date next to it.
- Do not put a value into ZCQL without one of the checks in `store.js`.

## Limits

- **Catalyst limits are defaults.** Do not tell the user that a limit makes something impossible. Catalyst support can raise soft limits on request (support@zohocatalyst.com). [Details](https://github.com/srinathpasupathi/catalyst-examples/blob/main/limits.md).
