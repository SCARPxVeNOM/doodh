// Sample shops for showing the Doodh Bazaar: five dairies 1 to 3 km from yours, with milk to sell and to buy.
// They are not real shops. Their phone numbers start with +91 1, which is not a mobile number, so a call goes nowhere.
//
//   npm run bazaar:demo            add the sample shops and their posts (again: fresh posts, the old ones removed)
//   npm run bazaar:demo -- new     one more sample shop posts milk right now: shows a live "doodh aaya" alert
//   npm run bazaar:demo -- remove  take every sample shop, post and deal out of the Bazaar
//
// Uses the private data the app runs on (PRIVATE_DATA_DIR, default data/mock-private, as start-private.command).
// Your own dairy is found from its Bazaar place; set DEMO_NEAR=lat,lng to put the shops somewhere else.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createBazaarStore } from '../server/bazaar.js';
import { createIdentityStore } from '../server/identity.js';

const HOUR = 3600_000;
const action = process.argv[2] || 'add';
const root = path.resolve(process.env.PRIVATE_DATA_DIR || './data/mock-private');
if (!existsSync(path.join(root, 'identity.sqlite'))) {
  console.error(`No app data in ${root}. Start the app once (start-private.command) and sign in, or set PRIVATE_DATA_DIR.`);
  process.exit(1);
}
const idDb = new DatabaseSync(path.join(root, 'identity.sqlite'));
const bzDb = new DatabaseSync(path.join(root, 'bazaar.sqlite'));
createIdentityStore(idDb); // makes sure the tables exist
const store = createBazaarStore(bzDb);

// Every sample shop's id starts with this, so they can be found and taken out again.
const PREFIX = 'demo-shop-';
// km north and east of your dairy. Fictional shops; localities are only labels.
const SHOPS = [
  { key: 'gopal', owner: 'Gopal Yadav', shop: 'Gopal Doodh Dairy', locality: 'Hosa Road', north: 1.1, east: 0.4 },
  { key: 'lakshmi', owner: 'Lakshmi Gowda', shop: 'Lakshmi Milk Centre', locality: 'Bommasandra', north: -1.8, east: 1.2 },
  { key: 'nandini', owner: 'Ravi Kumar', shop: 'Nandi Hills Dairy Farm', locality: 'Hebbagodi', north: -0.6, east: -1.9 },
  { key: 'kamadhenu', owner: 'Suma Reddy', shop: 'Kamadhenu Tea Stall', locality: 'Electronic City', north: 2.4, east: -0.9 },
  { key: 'annapurna', owner: 'Imran Khan', shop: 'Annapurna Sweets', locality: 'Singasandra', north: 2.9, east: 1.5 },
  { key: 'ganga', owner: 'Manjunath S', shop: 'Ganga Gau Shala', locality: 'Chandapura', north: -2.2, east: -1.3 },
];
// What each one has posted. Sathi may bargain on Kamadhenu's: post your own milk to sell, let Sathi set
// the rate ("kam se kam 56"), and it makes a deal with them for both owners to say haan to.
const POSTS = {
  gopal: { direction: 'sell', milk: 'cow', quantityMl: 25_000, pricePaise: 5600, fat: 4.2, slot: 'morning', hours: 30, meet: 'Hosa Road signal' },
  lakshmi: { direction: 'sell', milk: 'buffalo', quantityMl: 15_000, pricePaise: 6800, fat: 6.5, slot: 'evening', hours: 20, meet: 'Bommasandra bus stand' },
  nandini: { direction: 'sell', milk: 'cow', quantityMl: 40_000, pricePaise: 5400, hours: 36, meet: 'Hebbagodi gate' },
  kamadhenu: { direction: 'buy', milk: 'cow', quantityMl: 30_000, pricePaise: 5800, hours: 26, meet: 'Electronic City Phase 1', agent: true, limitPaise: 6000 },
  annapurna: { direction: 'buy', milk: 'buffalo', quantityMl: 20_000, pricePaise: 7000, hours: 40 },
};
const FRESH = { direction: 'sell', milk: 'cow', quantityMl: 12_000, pricePaise: 5500, fat: 4.0, hours: 8, meet: 'Chandapura circle' };

const idOf = (key) => `${PREFIX}${key}`;
const member = (key) => ({ businessId: idOf(key), accountId: `${idOf(key)}-owner` });

function demoIds() {
  return idDb.prepare('SELECT id FROM businesses WHERE id LIKE ?').all(`${PREFIX}%`).map((r) => r.id);
}

function remove() {
  const ids = demoIds();
  bzDb.exec('BEGIN');
  for (const id of ids) {
    const posts = bzDb.prepare('SELECT id FROM posts WHERE business_id = ?').all(id).map((r) => r.id);
    for (const p of posts) {
      bzDb.prepare('DELETE FROM deals WHERE sell_post = ? OR buy_post = ?').run(p, p);
      bzDb.prepare('DELETE FROM post_events WHERE post_id = ?').run(p);
      bzDb.prepare('DELETE FROM told WHERE post_id = ?').run(p);
      bzDb.prepare('DELETE FROM calls WHERE post_id = ?').run(p);
      bzDb.prepare('DELETE FROM reports WHERE post_id = ?').run(p);
    }
    bzDb.prepare('DELETE FROM posts WHERE business_id = ?').run(id);
    for (const t of ['places', 'consents', 'alerts', 'suspensions']) bzDb.prepare(`DELETE FROM ${t} WHERE business_id = ?`).run(id);
    bzDb.prepare('DELETE FROM blocks WHERE business_id = ? OR blocked_id = ?').run(id, id);
  }
  bzDb.exec('COMMIT');
  idDb.exec('BEGIN');
  for (const id of ids) {
    idDb.prepare('DELETE FROM sessions WHERE business_id = ?').run(id);
    idDb.prepare('DELETE FROM invites WHERE business_id = ?').run(id);
    const accounts = idDb.prepare('SELECT account_id FROM memberships WHERE business_id = ?').all(id).map((r) => r.account_id);
    idDb.prepare('DELETE FROM memberships WHERE business_id = ?').run(id);
    for (const a of accounts) idDb.prepare('DELETE FROM accounts WHERE id = ?').run(a);
    idDb.prepare('DELETE FROM businesses WHERE id = ?').run(id);
  }
  idDb.exec('COMMIT');
  return ids.length;
}

// Your dairy's Bazaar place: the shops go around it.
function anchor() {
  if (process.env.DEMO_NEAR) {
    const [lat, lng] = process.env.DEMO_NEAR.split(',').map(Number);
    if (Number.isFinite(lat) && Number.isFinite(lng)) return { lat, lng, who: 'DEMO_NEAR' };
  }
  const own = bzDb.prepare('SELECT business_id, lat, lng FROM places WHERE business_id NOT LIKE ?').all(`${PREFIX}%`);
  if (!own.length) return null;
  const name = idDb.prepare('SELECT shop_name, locality FROM businesses WHERE id = ?').get(own[0].business_id);
  return { lat: own[0].lat, lng: own[0].lng, who: name?.shop_name || `${name?.locality || 'your'} dairy` };
}
const offset = ({ lat, lng }, north, east) => ({ lat: lat + north / 111.32, lng: lng + east / (111.32 * Math.cos((lat * Math.PI) / 180)) });

function addShop(s, here, n) {
  const m = member(s.key);
  const phone = `+9110000000${String(n).padStart(2, '0')}`; // not a mobile number: a call reaches nobody
  idDb.prepare('INSERT INTO businesses(id, locality, shop_name) VALUES (?,?,?) ON CONFLICT DO UPDATE SET locality = excluded.locality, shop_name = excluded.shop_name')
    .run(m.businessId, s.locality, s.shop);
  idDb.prepare('INSERT INTO accounts(id, verified_phone, name) VALUES (?,?,?) ON CONFLICT DO UPDATE SET name = excluded.name').run(m.accountId, phone, s.owner);
  idDb.prepare("INSERT INTO memberships(account_id, business_id, role) VALUES (?,?,'owner') ON CONFLICT DO NOTHING").run(m.accountId, m.businessId);
  store.setPlace(m, { ...offset(here, s.north, s.east), locality: s.locality });
  store.consent(m);
  return m;
}
function post(key, p) {
  return store.create(member(key), { ...p, expiresAt: Date.now() + p.hours * HOUR, agent: Boolean(p.agent), limitPaise: p.limitPaise ?? null });
}
const rs = (paise) => `₹${paise / 100}`;
const describe = (s, p) => `${s.shop.padEnd(24)} ${p.direction === 'sell' ? 'sells' : 'buys '} ${p.quantityMl / 1000} L ${p.milk}${p.pricePaise ? ` at ${rs(p.pricePaise)}/L` : ''}${p.fat ? `, fat ${p.fat}` : ''}${p.meet ? `, meet at ${p.meet}` : ''}${p.agent ? `  [Sathi may bargain, up to ${rs(p.limitPaise)}]` : ''}`;

if (action === 'remove') {
  console.log(`Removed ${remove()} sample shops and everything they posted.`);
} else if (action === 'new') {
  const here = anchor();
  if (!here) { console.error('Your dairy has not joined the Bazaar yet. In the app say "Bazaar mein 10 litre doodh bechna hai" once, allow the location, then run this again.'); process.exit(1); }
  const s = SHOPS.find((x) => x.key === 'ganga');
  addShop(s, here, SHOPS.indexOf(s) + 1);
  post('ganga', FRESH);
  console.log(`Posted just now: ${describe(s, FRESH)}`);
  console.log('With "paas mein doodh aaye to batana" said in the app, it tells you about this within a minute.');
} else if (action === 'add') {
  const here = anchor();
  if (!here) { console.error('Your dairy has not joined the Bazaar yet. In the app say "Bazaar mein 10 litre doodh bechna hai" once, allow the location, then run this again.'); process.exit(1); }
  remove(); // fresh posts every time: a post lasts at most 48 hours
  SHOPS.forEach((s, i) => { if (POSTS[s.key]) { addShop(s, here, i + 1); post(s.key, POSTS[s.key]); } });
  console.log(`Sample shops around ${here.who} (${here.lat}, ${here.lng}). Not real shops; calls go nowhere.\n`);
  for (const s of SHOPS) if (POSTS[s.key]) console.log(`  ${describe(s, POSTS[s.key])}`);
  console.log(`
Try saying in the app:
  "Doodh kaun bech raha hai?"            the three sellers, nearest first
  "Sabse sasta doodh kaun de raha hai?"  compared by rate: Nandi Hills at ₹54 first
  "Bhains ka doodh kaun bech raha hai?"  only Lakshmi Milk Centre
  "Doodh kaun kharidega?"                Kamadhenu and Annapurna
  "Paas mein doodh aaye to batana"       then run:  npm run bazaar:demo -- new
  "20 litre gaay ka doodh bechna hai 60 rupaye litre"
      and let Sathi set the rate ("kam se kam 56"): it bargains with Kamadhenu Tea Stall and asks both for haan.
Posts end in 20 to 40 hours: run this again on the day you show it. Take them out with:  npm run bazaar:demo -- remove`);
} else {
  console.error('Use: npm run bazaar:demo  |  npm run bazaar:demo -- new  |  npm run bazaar:demo -- remove');
  process.exit(1);
}
