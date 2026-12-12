// For the people who run DOODH, not for dairies:
//   node scripts/bazaar-admin.js reports
//   node scripts/bazaar-admin.js suspend <business id>
//   node scripts/bazaar-admin.js restore <business id>
import { existsSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createBazaarStore } from '../server/bazaar.js';
import { createIdentityStore } from '../server/identity.js';

const [action, businessId] = process.argv.slice(2);
const root = path.resolve(process.env.PRIVATE_DATA_DIR || './data/private');
const file = (name) => path.join(root, name);
if (!['reports', 'suspend', 'restore'].includes(action) || (action !== 'reports' && !businessId)) {
  console.error('Use: reports | suspend <business id> | restore <business id>');
  process.exit(1);
}
if (!existsSync(file('bazaar.sqlite')) || !existsSync(file('identity.sqlite'))) {
  console.error(`No Bazaar data in ${root}. Set PRIVATE_DATA_DIR.`);
  process.exit(1);
}
const identity = createIdentityStore(new DatabaseSync(file('identity.sqlite')));
const bazaar = createBazaarStore(new DatabaseSync(file('bazaar.sqlite')));
const name = (id) => identity.business(id)?.name ?? 'unknown business';

if (action === 'reports') {
  const reports = bazaar.reports();
  for (const r of reports) {
    const state = bazaar.suspended({ businessId: r.reported_id }) ? ' [suspended]' : '';
    console.log(`${new Date(r.at).toISOString()}  ${name(r.business_id)} reported ${name(r.reported_id)} (${r.reported_id})${state}: ${r.text}`);
  }
  if (!reports.length) console.log('No reports.');
} else if (!identity.business(businessId)) {
  console.error('No business with that id.');
  process.exitCode = 1;
} else {
  bazaar.suspend(businessId, action === 'suspend');
  console.log(`${name(businessId)}: ${action === 'suspend' ? 'suspended' : 'restored'}.`);
}
