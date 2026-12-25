# Test results

Measured on 25 December 2026 in the Development environment of a Catalyst project, India data centre. These are observations from one morning, not guarantees.

**No real provider was called.** The provider was a small fake server on `127.0.0.1` inside the same function, and the provider key was made up. Token counts and costs below come from that fake.

I work on Catalyst at Zoho. This is my own example, not an official Zoho product.

| | |
|---|---|
| Function | Advanced I/O, stack `node24`, Node 24.22.3 in the function |
| Packages | auth 1.0.1, datastore 1.0.0, `@anthropic-ai/sdk` 1.25.0 |
| Tables | Columns and unique settings as in the README, `App User` without permissions |
| Entry file | A test-only file beside the unchanged code. It ran the fake provider, started calls together and moved the clock. It is not in this repo |

## Requests

| Test | Answer |
|---|---|
| Normal call: 12 input and 34 output tokens of `claude-opus-5-6` | 200 in 0.4 s, `x-gateway-cost-usd: 0.000728` |
| Wrong key, no key, key in upper case, app with `state` = `off` | 401 |
| `Authorization: Bearer` with a correct key | 401 `INVALID_TOKEN` from Catalyst, before the function |
| A model that the app may not use | 403 |
| A body of 70 KB; one of 54 KB | 413; 200 |
| Usage with the key of an app, with the admin key, with a wrong admin key | 200, 200, 401 |
| The SDK snippet of the README | Message read; an error of the gateway arrives as status 503, type `overloaded_error` |

`ANTHROPIC_API_KEY` and `ANTHROPIC_BASE_URL` were accepted as variable names and reached the function unchanged.

The sum of a BigInt column comes back as text, and as `null` when no row matches:

```json
[{ "GatewayCalls": { "SUM(amount_micro)": "728" } }]
```

## Provider errors

| The fake provider | Answer | Booking |
|---|---|---|
| 400, 413 | 400, 413 | Freed |
| 401, 404 | 502 | Freed |
| 429 with `retry-after: 7` | 503 with `Retry-After: 7` | Freed |
| 529 | 503 with `Retry-After: 5` | Freed |
| 500, 503 | 502 | Kept in full |
| 504 | 504 | Kept in full |
| Connection lost | 502 | Kept in full |
| 200 without usage; 200 that is not JSON | 502 | Kept in full |
| No answer for 40 s | 504 after 25.2 s | Kept in full |

Catalyst passed on the bodies of the 502, 503 and 504 answers unchanged.

## Budget with overlapping calls

Each round: 20 calls at once, one booking of 0.024520 USD each, a budget of 0.125 USD. So 5 fit.

| Rounds | Result |
|---|---|
| 12, started inside one function, the provider fails with 500 (bookings stay) | 5 calls reached the provider in each round, 15 got 429. Sum 0.122600 USD each time |
| 6, as separate HTTP requests, bookings stay | 5 reached the provider in each round. Sum 0.122600 USD each time. Of the other 15, 3 to 5 got the 429 of Catalyst and the rest that of the gateway |
| 8, started inside one function, the provider answers and bookings are settled | 17 to 20 calls answered in each round, never more than 5 at the provider at the same time |

No round went over its budget. All calls ran in one function process at a time. Calls from several processes were not compared.

## Load

| Test | Result |
|---|---|
| 20, 40 and 80 HTTP requests at once | 15, 15 and 16 answered. The others got 429 `TOO_MANY_REQUESTS` from Catalyst before the function |
| 40 at once through the SDK with its default retries | All 40 answered |
| 200 calls started inside one function | All 200 answered in 3.2 s |
| 500 calls started inside one function | 478 answered, 22 got the "busy" error that becomes 503. Up to 20 real costs could not be saved, and the full booking stayed |
| 1,000 calls started inside one function | The function ran out of time. Its open calls stayed `reserved` and counted in full. Later requests also ran out of time for about two minutes, then a new process answered |
| Usage report over 950 calls | 2.1 s, including a cold start |

The two largest tests are far above what arrives at one function by default.

## Time

- Cold start with all packages (40 MB in `node_modules`): the first answer took 1.8 to 3.3 s, later ones about 0.25 s.
- A call that started 60 ms before midnight UTC and ended after it was booked on the old day. A call at midnight was booked on the new day.
- A request of 60 seconds was stopped with 408 `EXECUTION_TIME_EXCEEDED`, and the next requests worked.

## Privacy

The logs that could be read and the rows of `GatewayCalls` had no prompt, no answer, no key and no text of a provider error. The log lines look like this:

```text
Provider error 2921520c78010b180dbb8abe26aad990 {"status":529,"type":"overloaded_error","request":"req_fake"}
```

## Not tested

The real Claude API, its token counts and bills, the Production environment, and other data centres.
