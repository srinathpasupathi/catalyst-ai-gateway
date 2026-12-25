'use strict';

// Makes a key:  npm run new-app -- shop 5      (name, US dollars per day)
//               npm run new-admin-key
const { createHash, randomBytes } = require('crypto');

const [name = '', usd = ''] = process.argv.slice(2);
const key = randomBytes(32).toString('hex');
const hash = createHash('sha256').update(key).digest('hex');

if (name === '--admin') {
  console.log(`Admin key, shown only now:  ${key}`);
  console.log(`ADMIN_KEY_HASH:             ${hash}`);
} else if (/^[a-z0-9_]{1,30}$/.test(name) && /^\d{1,6}(\.\d{1,6})?$/.test(usd)) {
  console.log(`Key for the app, shown only now:  ${key}\n`);
  console.log('Add this row to the table GatewayApps:');
  console.log(`  app_name            ${name}`);
  console.log(`  key_hash            ${hash}`);
  console.log('  models              claude-opus-5-6');
  console.log(`  daily_budget_micro  ${Math.round(Number(usd) * 1e6)}`);
  console.log('  state               active');
} else {
  console.error('Usage: npm run new-app -- NAME DOLLARS_PER_DAY   (name: lower case letters, digits and _, up to 30)');
  process.exit(1);
}
