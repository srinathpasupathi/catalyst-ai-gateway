'use strict';

// The only file that talks to Catalyst.
const { setTimeout: sleep } = require('timers/promises');
const { zcAuth } = require('@zcatalyst/auth');
const { Datastore } = require('@zcatalyst/datastore');

const APPS = 'GatewayApps';
const CALLS = 'GatewayCalls';
const PAGE = 300; // the most rows that one SELECT returns by default
const MAX_PAGES = 30;

// Everything that goes into a query passes one of these.
const checked = (pattern, what) => (value) => {
  if (!pattern.test(String(value))) throw new Error(`Unexpected ${what}`);
  return String(value);
};
const hash = checked(/^[0-9a-f]{64}$/, 'key hash');
const appName = checked(/^[a-z0-9_]{1,30}$/, 'app name');
const dayText = checked(/^\d{4}-\d{2}-\d{2}$/, 'day');
const callId = checked(/^[0-9a-f]{32}$/, 'call ID');
const rowId = checked(/^\d{1,19}$/, 'ROWID');

// Numbers come back as strings.
function toNumber(value, what) {
  const number = Number(value);
  if (value === null || value === undefined || value === '' || !Number.isSafeInteger(number) || number < 0) throw new Error(`Unexpected ${what}`);
  return number;
}

const isBusy = (err) => Boolean(err) && (Number(err.statusCode) === 429 || /TOO_MANY_REQUESTS/.test(String(err.code)));

// By default, Catalyst answers 429 when too many calls run at once. Such a call was not carried out, so it is safe to repeat.
async function patiently(call, tries = 4) {
  for (let n = 1; ; n++) {
    try { return await call(); } catch (err) {
      if (!isBusy(err) || n === tries) throw err;
      await sleep(100 * 2 ** n * (0.5 + Math.random()));
    }
  }
}

async function openStore(req) {
  // Admin scope, because callers have a key of this gateway and are not signed-in Catalyst users.
  // Always pass the app to the service class, so calls run with the scope you chose.
  const app = await zcAuth.init(req, { scope: 'admin' });
  const db = new Datastore(app);
  const select = async (table, sql) => (await patiently(() => db.executeZCQLQuery(sql))).map((row) => row[table]);

  return {
    async findApp(keyHash) {
      const [row] = await select(APPS, `SELECT app_name, key_hash, models, daily_budget_micro, state FROM ${APPS} WHERE key_hash = '${hash(keyHash)}'`);
      if (!row || row.key_hash !== keyHash || row.state !== 'active') return null;
      return {
        name: appName(row.app_name),
        models: String(row.models).split(',').map((model) => model.trim()),
        budget: toNumber(row.daily_budget_micro, 'daily_budget_micro')
      };
    },

    // One row for each call, written before the call. Returns its ROWID.
    async reserve({ id, app, day, model, amount, now }) {
      try {
        const row = await patiently(() => db.table(CALLS).insertRow({
          call_id: callId(id), app_name: app, day_utc: day, model, state: 'reserved',
          amount_micro: amount, input_tokens: 0, output_tokens: 0, started_at: now, finished_at: 0
        }));
        return rowId(row.ROWID);
      } catch (err) {
        // The ID is random, so a row with it is our own: the insert went through, its answer got lost, and the SDK
        // sent it again.
        const [row] = await select(CALLS, `SELECT ROWID FROM ${CALLS} WHERE call_id = '${callId(id)}'`);
        if (!row) throw err;
        return rowId(row.ROWID);
      }
    },

    // Everything that counts for this app and day: real costs, and reservations of calls that run now.
    async total(app, day) {
      const [row] = await select(CALLS, `SELECT SUM(amount_micro) FROM ${CALLS} WHERE app_name = '${appName(app)}' AND day_utc = '${dayText(day)}'`);
      const value = row && Object.values(row)[0];
      return value === null || value === undefined ? 0 : toNumber(value, 'sum');
    },

    update: (id, values) => patiently(() => db.table(CALLS).updateRow({ ROWID: rowId(id), ...values })),

    // All calls of a day, or those of one app.
    async listCalls(day, app) {
      const who = app === undefined ? '' : ` AND app_name = '${appName(app)}'`;
      const calls = [];
      for (let page = 0, after = '0'; page < MAX_PAGES; page++) {
        const rows = await select(CALLS, `SELECT ROWID, app_name, model, state, amount_micro, input_tokens, output_tokens FROM ${CALLS} ` +
          `WHERE day_utc = '${dayText(day)}'${who} AND ROWID > ${rowId(after)} ORDER BY ROWID ASC LIMIT 1, ${PAGE}`);
        calls.push(...rows.map((row) => ({
          app: row.app_name, model: row.model, state: row.state, amount: toNumber(row.amount_micro, 'amount_micro'),
          input: toNumber(row.input_tokens, 'input_tokens'), output: toNumber(row.output_tokens, 'output_tokens')
        })));
        if (rows.length < PAGE) return { calls, complete: true };
        after = rows.at(-1).ROWID;
      }
      return { calls, complete: false };
    }
  };
}

module.exports = { openStore, isBusy };
