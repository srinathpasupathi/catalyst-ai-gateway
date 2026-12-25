# Setup prompt

Open this folder in Claude Code, Codex or Cursor on a machine with Node 24 and the Catalyst CLI, and paste this:

```text
Set up this AI gateway in my own Catalyst by Zoho project. Read README.md and AGENTS.md first.

1. Check that Node is version 22 or later, that the Catalyst CLI is installed and that I am logged in. If not, tell me what to run.
2. Show me my Catalyst projects and ask which one to use. Do not pick one yourself. Run catalyst init for it and keep the existing catalyst.json.
3. Create the two tables exactly as in README.md. If you cannot create tables, give me the steps for the console and wait. Check with me that app_name and key_hash in GatewayApps and call_id in GatewayCalls are unique columns.
4. Compare functions/ai_gateway/prices.js with https://platform.claude.com/docs/en/about-claude/pricing. If a price is different, show me and ask before you change it and its date.
5. Run npm run setup and npm test. Stop if a test fails.
6. Copy functions/ai_gateway/catalyst-config.example.json to catalyst-config.json in the same folder. Tell me to run npm run new-admin-key, and to put the hash and my provider key into the file myself. Do not ask me to paste a key into this chat, and do not commit this file.
7. Tell me what will be deployed and where, and ask me before you run: catalyst deploy --only functions:ai_gateway
8. Ask me for the names, models and daily budgets of my apps. Tell me to run npm run new-app for each one myself, and guide me through adding the rows to GatewayApps.
9. Before the first real call, tell me that it costs money. Suggest a small budget and a spend limit at the provider. Then help me send one short message and look at the usage report.
```
