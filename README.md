# AI gateway with a daily budget on Catalyst by Zoho

A small server-side gateway for the Claude Messages API, running as one function on [Catalyst by Zoho](https://catalyst.zoho.com/). Your apps get their own keys, each with its models and a daily budget in US dollars. The key of the provider stays in the function.

I work on Catalyst at Zoho. This is my own example, not an official Zoho product.

**About Catalyst by Zoho:** it is an [agent-ready, full-stack cloud](https://catalyst.zoho.com/). One project brings front-end hosting, functions, app hosting, databases, file storage, sign-in, jobs, events and AI services. Coding agents can work with it through [agent skills](https://catalyst.zoho.com/catalyst-agent-skills.html), an [MCP server](https://docs.catalyst.zoho.com/en/ai-toolkit/catalyst-mcp-server/overview/) and a [CLI mode without prompts](https://docs.catalyst.zoho.com/en/ai-toolkit/ni-cli/motivation/).

**Tested against a fake provider only.** No call to the real Claude API was made with this code. Try it with a small budget first, and set a spend limit in the [Claude Console](https://platform.claude.com/docs/en/api/rate-limits) as well.

- **One key for each app.** Only a hash of it is stored.
- **A budget that is booked before the call.** The gateway books the most a call can cost, calls the provider, then replaces the booking with the real cost.
- **A usage report** for each app and day: calls, tokens, dollars.
- **No prompts and no answers** in tables or logs.

It does not stream, and it passes text only: no tools, images, prompt caching or beta features. Their prices could not be booked before the call with this simple rule.

## Status

Run on a live Catalyst project on 25 December 2026, in the Development environment, with a made-up key and a fake provider inside the function: keys, budgets, provider errors, the 25-second timeout, usage reports and the UTC day change. In 26 rounds of 20 overlapping calls, no round went over its budget. The numbers are in [RESULTS.md](RESULTS.md).

There are also 26 automated tests for Node 24. They run the real `@zcatalyst` packages and the real `@anthropic-ai/sdk` over HTTP against two small fakes (`test/fake-catalyst.js` and `test/fake-provider.js`).

Not tested: the real Claude API, its real token counts and bills, and the Production environment.

## How it fits together

```
your app --x-api-key--> Advanced I/O function ai_gateway
                          1. find the app of this key         <-- Data Store: GatewayApps
                          2. book the most this call can cost --> Data Store: GatewayCalls
                          3. add up the day, refuse if it is too much
                          4. call the provider                --> Claude Messages API
                          5. replace the booking with the real cost
```

## Quickest way

Clone this repo, open it in Claude Code, Codex or Cursor, and paste the prompt from [PROMPT.md](PROMPT.md).

## Doing it yourself

You need a Catalyst project, Node 24, the Catalyst CLI (`npm install -g zcatalyst-cli`, then `catalyst login`) and a key for the Claude API.

1. In the Catalyst console, open Data Store and create two tables. The names have to match exactly.

   `GatewayApps`

   | Column | Type | Settings |
   |---|---|---|
   | `app_name` | Var Char, 30 | Is Mandatory, **Is Unique** |
   | `key_hash` | Var Char, 64 | Is Mandatory, **Is Unique** |
   | `models` | Var Char, 255 | Is Mandatory. A list with commas |
   | `daily_budget_micro` | BigInt | Is Mandatory. 1,000,000 is one US dollar |
   | `state` | Var Char, 10 | Is Mandatory. Only `active` works |

   `GatewayCalls`

   | Column | Type | Settings |
   |---|---|---|
   | `call_id` | Var Char, 32 | Is Mandatory, **Is Unique** |
   | `app_name` | Var Char, 30 | Is Mandatory |
   | `day_utc` | Var Char, 10 | Is Mandatory |
   | `model` | Var Char, 50 | Is Mandatory |
   | `state` | Var Char, 10 | Is Mandatory |
   | `amount_micro` | BigInt | Is Mandatory |
   | `input_tokens` | BigInt | |
   | `output_tokens` | BigInt | |
   | `started_at` | BigInt | Milliseconds since 1970 |
   | `finished_at` | BigInt | Milliseconds since 1970 |

   [Is Unique cannot be added later](https://docs.catalyst.zoho.com/en/cloud-scale/help/data-store/columns/). Remove all permissions of the App User role on both tables: only the function needs them.

2. Link the folder to your project. Check afterwards that the content of `catalyst.json` is unchanged. The project ID is in the [General settings](https://docs.catalyst.zoho.com/en/getting-started/set-up-a-catalyst-project/general-settings/) of your project, and the org ID is part of the [console URL](https://docs.catalyst.zoho.com/en/getting-started/catalyst-organizations/).

   ```sh
   catalyst init --org YOUR_ORG_ID -p YOUR_PROJECT_ID -ni
   ```

3. Install and test.

   ```sh
   npm run setup
   npm test
   ```

4. Copy the config and fill it in. The copy is in `.gitignore`.

   ```sh
   cp functions/ai_gateway/catalyst-config.example.json functions/ai_gateway/catalyst-config.json
   npm run new-admin-key
   ```

   | Variable | Meaning |
   |---|---|
   | `ANTHROPIC_API_KEY` | Your key for the Claude API |
   | `ADMIN_KEY_HASH` | The hash that the command above prints. The admin key shows the usage of all apps |
   | `MAX_OUTPUT_TOKENS` | The highest `max_tokens` a caller may ask for. 2000 if you leave it out |
   | `ANTHROPIC_BASE_URL` | Optional. Another address for the provider, for tests. Must start with `https` |

5. Check the prices in `functions/ai_gateway/prices.js` against the [price list](https://platform.claude.com/docs/en/about-claude/pricing). They were checked on 25 December 2026.

6. Deploy.

   ```sh
   catalyst deploy --only functions:ai_gateway
   ```

7. Make a key for each app, here with 5 dollars a day. The command prints the row to add to `GatewayApps` in the console.

   ```sh
   npm run new-app -- shop 5
   ```

   To change a budget or the models, or to switch an app off, edit its row. It counts from the next call.

## The API

Set `URL` to the URL of `ai_gateway` without a slash at the end, and `KEY` to the key of an app.

```sh
curl -i "$URL/v1/messages" -H "x-api-key: $KEY" -H "content-type: application/json" \
  -d '{"model":"claude-opus-5-6","max_tokens":1000,"messages":[{"role":"user","content":"Say hello"}]}'
```

The answer is the [message of the provider](https://platform.claude.com/docs/en/api/messages/create) as it is, with two more headers: `x-gateway-call-id` and `x-gateway-cost-usd`. Check `stop_reason` before you use the text: with `refusal` or `max_tokens` there can be no answer, or half of one.

The gateway takes `model`, `max_tokens`, `messages`, `system`, `stop_sequences` and `output_config.effort`. For a conversation, send back the text of the earlier answers. Thinking blocks are not accepted. A request can have up to 64 KB. That is a limit of this example.

With the SDK for JavaScript:

```js
const client = new Anthropic({
  baseURL: GATEWAY_URL,
  apiKey: 'not-used',
  // Catalyst answers a Bearer header itself, so the key goes into its own header.
  defaultHeaders: { Authorization: null, 'x-api-key': GATEWAY_KEY },
  maxRetries: 0 // each retry is a new call that can cost money
});
```

Keep the key of an app on a server. In a browser or a mobile app, everybody can read it.

Usage of a day (UTC). Without `day` it is today:

```sh
curl "$URL/usage?day=2026-12-25" -H "x-api-key: $KEY"          # this app
curl "$URL/usage?day=2026-12-25" -H "x-admin-key: $ADMIN_KEY"  # all apps
```

```json
{
  "day_utc": "2026-12-25",
  "complete": true,
  "apps": {
    "shop": {
      "spent_usd": "0.000728",
      "held_usd": "0.000000",
      "calls": { "settled": 1 },
      "models": { "claude-opus-5-6": { "calls": 1, "input_tokens": 12, "output_tokens": 34, "spent_usd": "0.000728" } }
    }
  }
}
```

`held_usd` is what counts against the budget without a known cost. The report reads up to 9,000 calls, a limit of this example. With more, `complete` is `false`.

## How far over the budget can it go

**The rule.** Each call first writes its own row with the most it can cost. Then it reads the sum of the day, with its own row in it. It goes on only if the sum fits. Of several calls that pass at the same time, the last one to read has seen the rows of all the others, so together they fit. In the live test, 20 calls at once with a budget for 5 never went over ([RESULTS.md](RESULTS.md)).

**What this depends on:**

- **A finished insert is visible to the next query.** That was so in every live round, but the Catalyst pages linked here do not promise it. If a row shows up late, calls that overlap can miss each other. The day can then go over by up to the bookings of the calls that overlap: with 20 at once, up to 19 times the most one call can cost. A call that does not see its own row is refused.
- **The booking is really the most a call can cost.** It takes the bytes of the request as input tokens, plus 1,000, and `max_tokens` as output tokens. That is an estimate on the safe side, not a promise of the provider. When a call costs more, the gateway logs it and counts the real cost.
- **The prices in `prices.js` are right for your account.** If your workspace runs [in the US only](https://platform.claude.com/docs/en/about-claude/pricing#data-residency-pricing), its prices are 1.1 times as high. Change the table then.

**The other side:** the booking is usually much higher than the real cost. A call is refused when the rest of the budget is smaller than its booking, even if the real cost would fit. Calls that arrive together can also block each other. Each one tries 3 times in about a second and then gets a 429. Low `max_tokens` values help with both.

The budget protects against an app that spends too much. Set a spend limit at the provider too.

## What happens when something goes wrong

| Case | Answer | What counts |
|---|---|---|
| The provider refuses with a 4xx, or is overloaded (529) | 400, 413, 502 or 503 | Nothing. The booking is freed |
| No answer within 25 seconds, a lost connection, another 5xx, or an answer without usage | 502 or 504 | **The full booking, for the rest of the day.** The call may have run and may be billed |
| The function stops during a call, or the real cost cannot be saved | 408 from Catalyst or no answer, or the normal one | The full booking, for the rest of the day |
| The budget is used up | 429 with `x-should-retry: false` | Nothing |
| The Data Store cannot be used before the call | 500 or 503. The provider is not called | Nothing, or the full booking if it cannot be freed |
| The model declines ([`refusal`](https://platform.claude.com/docs/en/build-with-claude/refusals-and-fallback)) | 200 with the message | The tokens in `usage`. The provider [does not bill all of these](https://platform.claude.com/docs/en/build-with-claude/refusals-and-fallback/pricing), so this can be too much |
| Your app sends a call again | A new answer | Both calls. There is no idempotency key |

Errors have the shape of the [provider's errors](https://platform.claude.com/docs/en/api/errors), with a text from the gateway. The provider's own text is left out, because it can say something about your account. The log has the call ID, the status, the error type and the request ID of the provider.

A call belongs to the UTC day on which it started. The state of a row in `GatewayCalls` is `reserved`, `settled`, `freed`, `kept` (unclear failure) or `refused`.

## Things that can catch you out

- **Calls have to be short.** By default, Catalyst [stops an Advanced I/O function after 30 seconds](https://docs.catalyst.zoho.com/en/serverless/help/functions/advanced-io/). This example stops waiting after 25. Thinking takes time and counts as output tokens. A low `effort` and a small `max_tokens` help. For longer work use a job function.
- **There are two kinds of 429.** One with `x-should-retry: false` is from the gateway: the budget is used up. One with `TOO_MANY_REQUESTS` in the body is from Catalyst: by default, only a number of function calls run at once in a project. That call did not reach the gateway and booked nothing, so you can send it again after a moment. In the live test, 15 or 16 of the calls that arrived together got through.
- **`Authorization: Bearer` does not get through.** Catalyst answers it with 401 before the function runs. Use `x-api-key`.
- **Node 20 breaks this without an error.** The `@zcatalyst/*` 1.x packages need Node 22 or later. On Node 20, npm installs 0.0.x versions instead and says nothing. Use Node 24 and `npm run setup`, which uses the lockfile.
- **A deploy replaces the environment variables** with those in `catalyst-config.json`. Keep the file complete.
- **Everybody who can open the project in the console** can see the provider key and change budgets.
- **The gateway stores no prompts, but the provider has its own rules** for keeping data. Claude Opus 5.6 [requires 30-day data retention](https://platform.claude.com/docs/en/models/opus-5-6/overview), with exceptions.
- **A new model needs a price.** Add it to `prices.js`, then to the `models` of an app. Check that the size limit in `request.js` still keeps it in one price range.
- **The table grows** by one row for each call. Nothing is deleted.

## When not to use this

- You need streaming, tools, images or answers that take longer than 25 seconds.
- The budget must hold to the cent.
- Strangers can call it. There is no limit on how many requests a key may send, only on what they cost.

## Limits

Limits of Catalyst itself that this repo mentions are defaults or what one test project showed, not fixed ceilings. Catalyst support can raise soft limits on request: write to support@zohocatalyst.com with your project, the limit and the number you need. See [Catalyst limits and how to raise them](https://github.com/srinathpasupathi/catalyst-examples/blob/main/limits.md).

## Related examples

- [catalyst-ai-support-triage](https://github.com/srinathpasupathi/catalyst-ai-support-triage): sort support messages with Claude and fall back to a person
- [catalyst-docs-qa](https://github.com/srinathpasupathi/catalyst-docs-qa): answer questions from your own documents, with checked citations
- [catalyst-document-archive](https://github.com/srinathpasupathi/catalyst-document-archive): scan documents and find them by the words in them
- [catalyst-agent-memory](https://github.com/srinathpasupathi/catalyst-agent-memory): give coding agents a memory that lasts between sessions

All examples, sorted by what you want to build: [catalyst-examples](https://github.com/srinathpasupathi/catalyst-examples).

## License

[MIT](LICENSE)
