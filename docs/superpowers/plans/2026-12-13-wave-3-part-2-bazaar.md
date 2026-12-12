# Wave 3 Part 2: Doodh Bazaar by Voice Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Any signed-in milk business can post, find, call and record milk sales from the same mic, without ever touching a household's khata.

**Architecture:** One new voice handler sits in front of the family and khata handlers. `voice-router.js` decides whether a sentence belongs to the Bazaar; `bazaar-voice.js` runs the usual steps (preview, ask, confirm, save); `bazaar.js` keeps posts and their numbered history in its own `bazaar.sqlite`. Anything not for the Bazaar goes on to the khata unchanged.

**Tech Stack:** Node 24, Express 4, `node:sqlite`, `node:test`, React 19, TypeScript 5.9. No new dependencies.

**Spec:** [docs/wave-3-bazaar-spec.md](../../wave-3-bazaar-spec.md), sections 2, 3, 4, 7 and 8 (steps 2 to 4). Part 1 (safe saves, sign-in, family) is built on branch `wave-3`.

All code here was run in a scratch copy of `wave-3` at `66ce5cd`: 157 of 157 tests, typecheck and production build pass. The screen has not been opened in a browser yet; Task 4 does that.

## Global Constraints

- "The Bazaar deals in **litres**... The app never shows or says ml in the Bazaar." Kilo counts as the same number of litres.
- "A Bazaar action never creates, changes or settles a khata entry."
- "Anything that changes milk, money or a post is read back, then saved only after "haan"." Every read-back says "Bazaar mein" where the khata could be meant.
- Quantity 0.5 to 2,000 L. Deadline within 48 hours, read back as full date and time, India time.
- Nearest three within 5 km, then up to 10 km. At most 20 different businesses' numbers a day.
- "The server never sends coordinates." A number is sent only for a match the person chose to call.
- No Bazaar page, tab or menu. Screen additions: match list, call button, location button, all inside the understood card.
- Business and account IDs come from the session only. Never push or merge without the owner's yes.

## Decisions made while planning

| Decision | Why | If wrong |
| --- | --- | --- |
| After a post is saved, people already on the other side are read out at once. | The spec's own demo is post, then call. It saves one instruction. | Remove `search` from the `bazaar_post` save. |
| "Wapas lo" takes back whichever save is newer, khata or Bazaar. "Bazaar wali entry wapas lo" is always the Bazaar. | Both books understand the phrase. Nothing changes before "haan". | One condition in `understand()`. |
| A post by a removed family member disappears. | Their number must not be given out, and nobody else agreed to show theirs. | The owner posts again. |
| Location is kept to about 100 metres. | Enough for "2 km door", and less to leak. | One rounding line. |
| Sarvam AI does not restate Bazaar sentences yet. Hindi and Hinglish work by rules; other languages reach only the khata. | The rules cover the sentences we know. Add it after hearing real ones. | Some sentences get "samajh nahi aaya". |
| `server/localities.json` has ten Dehradun places with approximate positions. | A fallback when GPS fails. | **The owner must check these, or name another city, before real use.** |

## Review Focus

1. **A household sentence with a Bazaar word** ("Leena ko 20 litre doodh chahiye", "pichle mahine kitna doodh becha"). It must stay in the khata. Task 2 tests these and every sentence in the older tests.
2. **A post that closes, or whose poster is removed, between being read out and being called.** No number; the next match is offered. Task 3.
3. **A reply lost after a pickup is saved, then sent again.** Counts once. Task 3.
4. **"Doodh bik gaya" with no litres, or "sab bik gaya".** Ask, or use what is left. Never guess. Tasks 2 and 3.
5. **GPS refused or far off.** The locality list appears and the original instruction goes on. Task 3.

## Files

| File | Job |
| --- | --- |
| `server/bazaar.js` (rewrite) | Posts, history, matching, blocks, call limit, reports. Replaces the old store, which was never connected or deployed. |
| `server/voice-router.js` (new) | Khata or Bazaar, and what the sentence says. No database. |
| `server/bazaar-voice.js` (new) | Questions, read-backs, matches, calls and saves. |
| `server/localities.json` (new) | Places to pick when GPS fails. |
| `server/identity.js`, `server/index.js`, `server/parser.js` | Small additions: shop name and number lookup, connection, one export. |
| `web/src/...` | Match list, call button, location button. |
| `scripts/bazaar-admin.js` (new) | Lists reports, suspends and restores a business. |

---

### Task 1: Posts, matching and history

**Files:**
- Rewrite: `server/bazaar.js`
- Test: `test/bazaar.test.js` (rewrite)

**Interfaces:**
- Produces: `createBazaarStore(db, { now })`, `BazaarError` (`.code`), `kmBetween(a, b)`.
- Store methods take `member = { businessId, accountId }` first: `place`, `setPlace(m, { lat, lng, locality })`, `consented`, `consent`, `suspended`, `create(m, { direction, milk, slot, fat, quantityMl, pricePaise, expiresAt })`, `own(m, postId)`, `ownPosts(m)`, `pickup(m, { postId, version, ml })`, `lastPickup(m)`, `undoPickup(m, { postId, version })`, `hold(m, { postId, version, kind })`, `edit(m, { postId, version, quantityMl, pricePaise, expiresAt })`, `find(m, { direction, milk, km })`, `call(m, postId)`, `block`, `blocked`, `unblock`, `report(m, { postId, text })`, `leave(m)`. Without a member: `posterOf(postId)`, `reports()`, `suspend(businessId, on)`, `db`.
- A post is `{ id, businessId, accountId, direction, milk, slot, fat, quantityMl, leftMl, pricePaise, expiresAt, version, status }`; status is open, paused, closed, done or expired. `find` adds `km`.

- [ ] **Step 1: Replace the tests.**

`test/bazaar.test.js`:

```js
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createBazaarStore } from '../server/bazaar.js';

const HOUR = 3600_000;
const start = Date.parse('2026-12-14T04:00:00Z');
const dairy = { businessId: 'dairy', accountId: 'asha' };
const son = { businessId: 'dairy', accountId: 'suresh' };
const chai = { businessId: 'chai', accountId: 'bina' };
const home = { lat: 30.28, lng: 78 };
const north = (km) => ({ lat: home.lat + km / 111.2, lng: home.lng });

function setup(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  let time = start;
  const store = createBazaarStore(db, { now: () => time });
  const join = (member, place) => { store.setPlace(member, place); store.consent(member); };
  join(dairy, home);
  join(chai, north(2));
  const post = (member, direction, litres, more) => store.create(member, { direction, quantityMl: litres * 1000, expiresAt: time + 12 * HOUR, ...more });
  const sell = (member = dairy, more = {}) => post(member, 'sell', 20, more);
  return { store, join, post, sell, wait(ms) { time += ms; }, at: () => time };
}

test('a chai shop needing 15 L finds a 20 L offer, and each side tracks only its own milk', (t) => {
  const { store, sell, post } = setup(t);
  const offer = sell();
  const wanted = post(chai, 'buy', 15);
  const [match] = store.find(chai, { direction: 'sell' });
  assert.equal(match.id, offer.id);
  assert.equal(Math.round(match.km), 2);
  assert.equal('lat' in match, false);
  assert.equal(store.call(chai, offer.id).accountId, 'asha');
  assert.equal(store.pickup(dairy, { postId: offer.id, version: 1, ml: 8000 }).leftMl, 12_000);
  assert.equal(store.own(chai, wanted.id).leftMl, 15_000);
  assert.equal(store.pickup(chai, { postId: wanted.id, version: 1, ml: 8000 }).leftMl, 7000);
});

test('own, far, paused, closed, finished, expired, blocked and suspended posts never appear or give a number', (t) => {
  const { store, sell, wait } = setup(t);
  const seen = () => store.find(chai, { direction: 'sell' }).length;
  const hidden = (post) => { assert.equal(seen(), 0); assert.throws(() => store.call(chai, post.id), { code: 'GONE' }); };
  const post = sell();
  assert.equal(store.find(dairy, { direction: 'sell' }).length, 0);
  assert.throws(() => store.call(dairy, post.id), { code: 'GONE' });
  store.setPlace(chai, north(7));
  assert.equal(seen(), 0);
  assert.equal(store.find(chai, { direction: 'sell', km: 10 }).length, 1);
  store.setPlace(chai, north(11));
  hidden(post);
  store.setPlace(chai, north(2));
  store.hold(dairy, { postId: post.id, version: 1, kind: 'pause' });
  hidden(post);
  store.hold(dairy, { postId: post.id, version: 2, kind: 'resume' });
  assert.equal(seen(), 1);
  for (const [who, other] of [[chai, 'dairy'], [dairy, 'chai']]) {
    store.block(who, other);
    hidden(post);
    store.unblock(who, other);
    assert.equal(seen(), 1);
  }
  for (const id of ['dairy', 'chai']) {
    store.suspend(id, true);
    hidden(post);
    if (id === 'dairy') assert.throws(() => sell(), { code: 'SUSPENDED' });
    store.suspend(id, false);
    assert.equal(seen(), 1);
  }
  store.pickup(dairy, { postId: post.id, version: 3, ml: 20_000 });
  hidden(post);
  const second = sell();
  store.hold(dairy, { postId: second.id, version: 1, kind: 'close' });
  hidden(second);
  const third = sell();
  assert.equal(seen(), 1);
  wait(12 * HOUR);
  hidden(third);
});

test('an unstated milk type matches any, nearest first', (t) => {
  const { store, join, sell } = setup(t);
  const far = { businessId: 'far', accountId: 'f' };
  join(far, north(5));
  const cow = sell(far, { milk: 'cow' });
  const any = sell();
  const ids = (milk) => store.find(chai, { direction: 'sell', milk }).map((p) => p.id);
  assert.deepEqual(ids(null), [any.id, cow.id]);
  assert.deepEqual(ids('cow'), [any.id, cow.id]);
  assert.deepEqual(ids('buffalo'), [any.id]);
});

test('a family member must hear the new balance first, and too much milk closes the post', (t) => {
  const { store, sell } = setup(t);
  const post = sell();
  store.pickup(dairy, { postId: post.id, version: 1, ml: 8000 });
  assert.throws(() => store.pickup(son, { postId: post.id, version: 1, ml: 8000 }), { code: 'STALE' });
  const done = store.pickup(son, { postId: post.id, version: 2, ml: 14_000 });
  assert.deepEqual([done.leftMl, done.status], [0, 'done']);
  assert.throws(() => store.pickup(chai, { postId: post.id, version: 3, ml: 1 }), { code: 'NO_POST' });
});

test('an undone pickup comes back once, and each person undoes their own', (t) => {
  const { store, sell } = setup(t);
  const post = sell();
  store.pickup(dairy, { postId: post.id, version: 1, ml: 18_000 });
  store.pickup(son, { postId: post.id, version: 2, ml: 2000 });
  const mine = store.lastPickup(dairy);
  assert.equal(mine.ml, 18_000);
  assert.equal(store.undoPickup(dairy, mine).leftMl, 18_000);
  assert.throws(() => store.undoPickup(dairy, mine), { code: 'NO_PICKUP' });
  assert.equal(store.lastPickup(dairy), null);
  assert.equal(store.lastPickup(son).ml, 2000);
  assert.equal(store.find(chai, { direction: 'sell' })[0].leftMl, 18_000);
});

test('a pickup can be reported for a day after the deadline, but the post stays hidden', (t) => {
  const { store, sell, wait } = setup(t);
  const post = sell();
  wait(35 * HOUR);
  assert.equal(store.ownPosts(dairy)[0].status, 'expired');
  store.pickup(dairy, { postId: post.id, version: 1, ml: 5000 });
  assert.equal(store.find(chai, { direction: 'sell' }).length, 0);
  wait(HOUR);
  assert.equal(store.ownPosts(dairy).length, 0);
  assert.throws(() => store.pickup(dairy, { postId: post.id, version: 2, ml: 5000 }), { code: 'CLOSED' });
});

test('edits keep to the limits and never go below the milk already gone', (t) => {
  const { store, sell, at } = setup(t);
  const { id: postId } = sell();
  store.pickup(dairy, { postId, version: 1, ml: 8000 });
  assert.throws(() => store.edit(dairy, { postId, version: 2, quantityMl: 7000 }), { code: 'BELOW_COLLECTED' });
  const edited = store.edit(dairy, { postId, version: 2, quantityMl: 10_000, pricePaise: 5500 });
  assert.deepEqual([edited.leftMl, edited.pricePaise, edited.version], [2000, 5500, 3]);
  assert.throws(() => store.edit(dairy, { postId, version: 3, expiresAt: at() + 49 * HOUR }), { code: 'BAD_TIME' });
  assert.throws(() => sell(dairy, { quantityMl: 400 }), { code: 'BAD_QUANTITY' });
  assert.throws(() => sell(dairy, { quantityMl: 2_000_001 }), { code: 'BAD_QUANTITY' });
  assert.throws(() => sell(dairy, { pricePaise: 100_001 }), { code: 'BAD_PRICE' });
  assert.throws(() => sell(dairy, { expiresAt: at() }), { code: 'BAD_TIME' });
  assert.equal(sell(dairy, { expiresAt: at() + 48 * HOUR }).status, 'open');
});

test('twenty different numbers a day, and calling the same one again is free', (t) => {
  const { store, join, sell, wait } = setup(t);
  const posts = Array.from({ length: 21 }, (_, i) => {
    const other = { businessId: 'b' + i, accountId: 'a' + i };
    join(other, north(1));
    return sell(other, { expiresAt: start + 40 * HOUR });
  });
  for (const post of posts.slice(0, 20)) store.call(chai, post.id);
  store.call(chai, posts[0].id);
  assert.throws(() => store.call(chai, posts[20].id), { code: 'CALL_LIMIT' });
  wait(24 * HOUR);
  assert.equal(store.call(chai, posts[20].id).id, posts[20].id);
});

test('posting needs a place and each person\'s own permission; leaving removes both and closes posts', (t) => {
  const { store, sell } = setup(t);
  assert.throws(() => sell({ businessId: 'new', accountId: 'n' }), { code: 'NOT_JOINED' });
  assert.throws(() => sell(son), { code: 'NOT_JOINED' });
  sell();
  store.leave(dairy);
  assert.equal(store.place(dairy), null);
  assert.equal(store.consented(dairy), false);
  assert.equal(store.ownPosts(dairy).length, 0);
  assert.equal(store.find(chai, { direction: 'sell' }).length, 0);
  assert.throws(() => sell(), { code: 'NOT_JOINED' });
});

test('a report is kept for review with the post it was about', (t) => {
  const { store, sell } = setup(t);
  store.report(chai, { postId: sell().id, text: 'paani mila hua' });
  const [report] = store.reports();
  assert.deepEqual([report.business_id, report.reported_id, report.text], ['chai', 'dairy', 'paani mila hua']);
});
```

- [ ] **Step 2: See them fail**

Run: `node --test test/bazaar.test.js`
Expected: FAIL, `store.setPlace is not a function`.

- [ ] **Step 3: Replace the store.**

`server/bazaar.js`:

```js
import { randomUUID } from 'node:crypto';

const DAY = 24 * 3600_000;
const LATE_MS = DAY; // a pickup may be reported this long after the deadline
const MAX_WINDOW_MS = 2 * DAY; // milk spoils
const CALLS_PER_DAY = 20;

const schema = `
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 2000;
  CREATE TABLE IF NOT EXISTS places (
    business_id TEXT PRIMARY KEY, lat REAL NOT NULL, lng REAL NOT NULL, locality TEXT
  ) STRICT;
  CREATE TABLE IF NOT EXISTS consents (account_id TEXT PRIMARY KEY, business_id TEXT NOT NULL, at INTEGER NOT NULL) STRICT;
  CREATE TABLE IF NOT EXISTS suspensions (business_id TEXT PRIMARY KEY, at INTEGER NOT NULL) STRICT;
  CREATE TABLE IF NOT EXISTS posts (
    id TEXT PRIMARY KEY, business_id TEXT NOT NULL, account_id TEXT NOT NULL,
    direction TEXT NOT NULL CHECK (direction IN ('buy','sell')),
    milk TEXT CHECK (milk IN ('cow','buffalo')), slot TEXT CHECK (slot IN ('morning','evening')),
    fat REAL CHECK (fat > 0 AND fat < 20),
    quantity_ml INTEGER NOT NULL CHECK (quantity_ml > 0),
    price_paise INTEGER CHECK (price_paise > 0),
    expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS posts_expiry ON posts(expires_at);
  CREATE INDEX IF NOT EXISTS posts_owner ON posts(business_id, expires_at);
  -- Everything that happened to a post, in order. Milk left is always worked out from this list.
  CREATE TABLE IF NOT EXISTS post_events (
    post_id TEXT NOT NULL REFERENCES posts(id), version INTEGER NOT NULL CHECK (version >= 2),
    kind TEXT NOT NULL CHECK (kind IN ('pickup','undo','edit','pause','resume','close')),
    ml INTEGER, undoes INTEGER, detail TEXT,
    account_id TEXT NOT NULL, at INTEGER NOT NULL,
    PRIMARY KEY (post_id, version)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS post_events_account ON post_events(account_id, at);
  CREATE TABLE IF NOT EXISTS blocks (
    business_id TEXT NOT NULL, blocked_id TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (business_id, blocked_id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS calls (
    business_id TEXT NOT NULL, called_id TEXT NOT NULL, post_id TEXT NOT NULL, at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS calls_day ON calls(business_id, at);
  CREATE TABLE IF NOT EXISTS reports (
    id INTEGER PRIMARY KEY, business_id TEXT NOT NULL, reported_id TEXT NOT NULL, post_id TEXT NOT NULL, text TEXT, at INTEGER NOT NULL
  ) STRICT;
  -- Same table as the khata's, so saveOnce() works here too.
  CREATE TABLE IF NOT EXISTS saves (
    operation_id TEXT PRIMARY KEY, digest TEXT NOT NULL, result TEXT NOT NULL, at TEXT NOT NULL DEFAULT (datetime('now'))
  ) STRICT;
`;

export class BazaarError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
const fail = (code, message) => { throw new BazaarError(code, message); };

export function kmBetween(a, b) {
  const rad = Math.PI / 180;
  const h = Math.sin((b.lat - a.lat) * rad / 2) ** 2
    + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin((b.lng - a.lng) * rad / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

// member ({ businessId, accountId }) must come from the session, never from a request body.
export function createBazaarStore(db, { now = Date.now } = {}) {
  db.exec(schema);
  const q = (sql) => db.prepare(sql);
  const eventsOf = q('SELECT * FROM post_events WHERE post_id = ? ORDER BY version');
  const suspended = (id) => Boolean(q('SELECT 1 FROM suspensions WHERE business_id = ?').get(id));

  function view(row) {
    let left = row.quantity_ml;
    let version = 1;
    let held = 'open';
    const pickups = new Map();
    for (const e of eventsOf.all(row.id)) {
      version = e.version;
      if (e.kind === 'pickup') { pickups.set(e.version, e.ml); left -= e.ml; }
      if (e.kind === 'undo') left += pickups.get(e.undoes);
      if (e.kind === 'pause') held = 'paused';
      if (e.kind === 'resume') held = 'open';
      if (e.kind === 'close') held = 'closed';
    }
    const status = held === 'closed' ? 'closed' : left <= 0 ? 'done' : row.expires_at <= now() ? 'expired' : held;
    return {
      id: row.id, businessId: row.business_id, accountId: row.account_id, direction: row.direction, milk: row.milk, slot: row.slot,
      fat: row.fat, quantityMl: row.quantity_ml, leftMl: left, pricePaise: row.price_paise, expiresAt: row.expires_at, version, status,
    };
  }
  function own(member, postId) {
    const row = q('SELECT * FROM posts WHERE id = ? AND business_id = ?').get(postId, member.businessId);
    return row ? view(row) : fail('NO_POST', 'Yeh post nahi mili.');
  }
  function record(member, post, kind, { ml = null, undoes = null, detail = null } = {}) {
    q('INSERT INTO post_events(post_id,version,kind,ml,undoes,detail,account_id,at) VALUES (?,?,?,?,?,?,?,?)')
      .run(post.id, post.version + 1, kind, ml, undoes, detail && JSON.stringify(detail), member.accountId, now());
    return own(member, post.id);
  }
  // The owner must have heard the latest balance: someone else in the family may have changed it.
  function current(member, postId, version) {
    const post = own(member, postId);
    if (post.version !== version) fail('STALE', 'Is post mein abhi badlav hua hai.');
    return post;
  }
  const checkWindow = (expiresAt) => {
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= now() || expiresAt > now() + MAX_WINDOW_MS) fail('BAD_TIME', 'Samay agle 48 ghante ke andar ka hona chahiye.');
  };
  const checkQuantity = (ml) => {
    if (!Number.isSafeInteger(ml) || ml < 500 || ml > 2_000_000) fail('BAD_QUANTITY', 'Doodh aadha litre se 2,000 litre tak ho sakta hai.');
  };
  const checkPrice = (paise) => {
    if (paise !== null && (!Number.isSafeInteger(paise) || paise < 100 || paise > 100_000)) fail('BAD_PRICE', 'Rate ₹1 se ₹1,000 litre tak ho sakta hai.');
  };

  return {
    db,
    place: (member) => q('SELECT lat, lng, locality FROM places WHERE business_id = ?').get(member.businessId) || null,
    // About 100 metres is enough to say "2 km door", so nothing finer is kept.
    setPlace(member, { lat, lng, locality = null }) {
      if (!(Math.abs(lat) <= 90 && Math.abs(lng) <= 180)) fail('BAD_PLACE', 'Yeh jagah nahi mili.');
      const r = (n) => Math.round(n * 1000) / 1000;
      q(`INSERT INTO places(business_id,lat,lng,locality) VALUES (?,?,?,?)
        ON CONFLICT DO UPDATE SET lat = excluded.lat, lng = excluded.lng, locality = excluded.locality`)
        .run(member.businessId, r(lat), r(lng), locality);
    },
    consented: (member) => Boolean(q('SELECT 1 FROM consents WHERE account_id = ? AND business_id = ?').get(member.accountId, member.businessId)),
    consent(member) {
      q(`INSERT INTO consents(account_id,business_id,at) VALUES (?,?,?)
        ON CONFLICT DO UPDATE SET business_id = excluded.business_id, at = excluded.at`).run(member.accountId, member.businessId, now());
    },
    suspended: (member) => suspended(member.businessId),

    create(member, { direction, milk = null, slot = null, fat = null, quantityMl, pricePaise = null, expiresAt }) {
      if (!this.place(member) || !this.consented(member)) fail('NOT_JOINED', 'Pehle jagah aur number ki ijazat dijiye.');
      if (suspended(member.businessId)) fail('SUSPENDED', 'Aapka Bazaar abhi band hai.');
      checkQuantity(quantityMl);
      checkPrice(pricePaise);
      checkWindow(expiresAt);
      const id = randomUUID();
      q(`INSERT INTO posts(id,business_id,account_id,direction,milk,slot,fat,quantity_ml,price_paise,expires_at,created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(id, member.businessId, member.accountId, direction, milk, slot, fat, quantityMl, pricePaise, expiresAt, now());
      return own(member, id);
    },
    own,
    // Posts the owner can still speak about: open, paused, or past the deadline by less than a day.
    ownPosts(member) {
      return q('SELECT * FROM posts WHERE business_id = ? AND expires_at > ? ORDER BY expires_at, created_at, id')
        .all(member.businessId, now() - LATE_MS).map(view).filter((p) => ['open', 'paused', 'expired'].includes(p.status));
    },
    // Records at most the milk that is left, which then closes the post.
    pickup(member, { postId, version, ml }) {
      const post = current(member, postId, version);
      if (!['open', 'paused', 'expired'].includes(post.status) || post.expiresAt + LATE_MS <= now()) fail('CLOSED', 'Yeh post band ho chuki hai.');
      if (!Number.isSafeInteger(ml) || ml <= 0) fail('BAD_QUANTITY', 'Kitne litre, yeh dobara boliye.');
      return record(member, post, 'pickup', { ml: Math.min(ml, post.leftMl) });
    },
    // The newest pickup this person saved that still counts.
    lastPickup(member) {
      const e = q(`SELECT e.* FROM post_events e JOIN posts p ON p.id = e.post_id
        WHERE e.account_id = ? AND p.business_id = ? AND e.kind = 'pickup'
          AND NOT EXISTS (SELECT 1 FROM post_events u WHERE u.post_id = e.post_id AND u.kind = 'undo' AND u.undoes = e.version)
        ORDER BY e.at DESC, e.version DESC LIMIT 1`).get(member.accountId, member.businessId);
      return e ? { postId: e.post_id, version: e.version, ml: e.ml, at: e.at } : null;
    },
    undoPickup(member, { postId, version }) {
      const post = own(member, postId);
      const events = eventsOf.all(postId);
      if (!events.some((e) => e.version === version && e.kind === 'pickup') || events.some((e) => e.kind === 'undo' && e.undoes === version)) {
        fail('NO_PICKUP', 'Yeh entry pehle hi wapas li ja chuki hai.');
      }
      return record(member, post, 'undo', { undoes: version });
    },
    // kind: pause, resume or close
    hold(member, { postId, version, kind }) {
      const post = current(member, postId, version);
      const from = { pause: ['open'], resume: ['paused'], close: ['open', 'paused'] }[kind];
      if (!from.includes(post.status)) fail('CLOSED', post.status === 'expired' ? 'Is post ka samay nikal gaya. Nayi post daaliye.' : 'Yeh post pehle hi badal chuki hai.');
      return record(member, post, kind);
    },
    edit(member, { postId, version, quantityMl, pricePaise, expiresAt }) {
      const post = current(member, postId, version);
      if (!['open', 'paused'].includes(post.status)) fail('CLOSED', 'Is post ka samay nikal gaya. Nayi post daaliye.');
      const was = { quantityMl: post.quantityMl, pricePaise: post.pricePaise, expiresAt: post.expiresAt };
      const to = { quantityMl: quantityMl ?? was.quantityMl, pricePaise: pricePaise ?? was.pricePaise, expiresAt: expiresAt ?? was.expiresAt };
      checkQuantity(to.quantityMl);
      checkPrice(to.pricePaise);
      checkWindow(to.expiresAt);
      if (to.quantityMl < post.quantityMl - post.leftMl) fail('BELOW_COLLECTED', 'Itna doodh to pehle hi ja chuka hai.');
      q('UPDATE posts SET quantity_ml = ?, price_paise = ?, expires_at = ? WHERE id = ?').run(to.quantityMl, to.pricePaise, to.expiresAt, postId);
      return record(member, post, 'edit', { detail: { was, to } });
    },

    // Nearest first. The server keeps coordinates to itself; callers round km before showing it.
    find(member, { direction, milk = null, km = 5 }) {
      const here = this.place(member);
      if (!here || suspended(member.businessId)) return [];
      return q(`SELECT p.*, l.lat, l.lng FROM posts p JOIN places l ON l.business_id = p.business_id
          WHERE p.expires_at > ? AND p.direction = ? AND p.business_id <> ?
            AND (? IS NULL OR p.milk IS NULL OR p.milk = ?)
            AND NOT EXISTS (SELECT 1 FROM suspensions s WHERE s.business_id = p.business_id)
            AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.business_id = ? AND b.blocked_id = p.business_id) OR (b.business_id = p.business_id AND b.blocked_id = ?))`)
        .all(now(), direction, member.businessId, milk, milk, member.businessId, member.businessId)
        .map((row) => ({ ...view(row), km: kmBetween(here, row) }))
        .filter((p) => p.status === 'open' && p.km <= km)
        .sort((a, b) => a.km - b.km || a.expiresAt - b.expiresAt);
    },
    // Checks everything again at the moment of the call: the post may have closed since it was read out.
    call(member, postId) {
      const row = q('SELECT direction FROM posts WHERE id = ?').get(postId);
      const post = row && this.find(member, { direction: row.direction, km: 10 }).find((p) => p.id === postId);
      if (!post) fail('GONE', 'Yeh post ab nahi hai.');
      const since = now() - DAY;
      const known = q('SELECT 1 FROM calls WHERE business_id = ? AND called_id = ? AND at > ?').get(member.businessId, post.businessId, since);
      const { n } = q('SELECT count(DISTINCT called_id) AS n FROM calls WHERE business_id = ? AND at > ?').get(member.businessId, since);
      if (!known && n >= CALLS_PER_DAY) fail('CALL_LIMIT', 'Aaj ke 20 number poore ho gaye. Kal phir koshish kariye.');
      q('INSERT INTO calls(business_id,called_id,post_id,at) VALUES (?,?,?,?)').run(member.businessId, post.businessId, postId, now());
      return post;
    },
    // Whose post was read out, even if it has closed since.
    posterOf: (postId) => q('SELECT business_id AS businessId FROM posts WHERE id = ?').get(postId)?.businessId ?? null,
    block(member, businessId) {
      if (businessId === member.businessId) fail('SELF', 'Apne aap ko block nahi kar sakte.');
      q('INSERT INTO blocks(business_id,blocked_id,at) VALUES (?,?,?) ON CONFLICT DO NOTHING').run(member.businessId, businessId, now());
    },
    blocked: (member) => q('SELECT blocked_id AS id FROM blocks WHERE business_id = ? ORDER BY at DESC, rowid DESC').all(member.businessId).map((r) => r.id),
    unblock(member, businessId) {
      q('DELETE FROM blocks WHERE business_id = ? AND blocked_id = ?').run(member.businessId, businessId);
    },
    report(member, { postId, text }) {
      const reported = this.posterOf(postId) || fail('GONE', 'Yeh post nahi mili.');
      q('INSERT INTO reports(business_id,reported_id,post_id,text,at) VALUES (?,?,?,?,?)').run(member.businessId, reported, postId, text, now());
    },
    leave(member) {
      for (const post of this.ownPosts(member)) record(member, post, 'close');
      q('DELETE FROM places WHERE business_id = ?').run(member.businessId);
      q('DELETE FROM consents WHERE business_id = ?').run(member.businessId);
    },

    // For scripts/bazaar-admin.js only.
    reports: () => q('SELECT * FROM reports ORDER BY id DESC LIMIT 200').all().map((r) => ({ ...r })),
    suspend(businessId, on) {
      if (on) q('INSERT INTO suspensions(business_id,at) VALUES (?,?) ON CONFLICT DO NOTHING').run(businessId, now());
      else q('DELETE FROM suspensions WHERE business_id = ?').run(businessId);
    },
  };
}
```

- [ ] **Step 4: See them pass**

Run: `node --test test/bazaar.test.js` then `npm test`
Expected: 10 of 10, then no failures.

- [ ] **Step 5: Commit**

```bash
git add server/bazaar.js test/bazaar.test.js docs
git commit -m "Bazaar posts: matching nearby, numbered history, call limit, blocks" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: Khata or Bazaar

**Files:**
- Create: `server/voice-router.js`
- Modify: `server/parser.js` (export one function)
- Test: `test/voice-router.test.js`

**Interfaces:**
- Consumes: `findAmount`, `findQuantity`, `matchCustomer`, `normalise`, `parseCommand`, `numAt` from `parser.js`.
- Produces: `parseBazaar(text, { customers, openPosts, now })` returning `null` (khata) or a command whose `intent` is one of `bazaar_info | which | post | find | pickup | undo | balance | hold | edit | place | block | unblock | leave`; `milkDetails(text, now)` returning `{ ml, expiresAt, slot, fat, pricePaise, milk }`; `isBareUndo(text)`.

- [ ] **Step 1: Write the tests.**

`test/voice-router.test.js`:

```js
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { parseBazaar } from '../server/voice-router.js';

const now = Date.parse('2026-12-14T04:30:00Z'); // Monday, 10 in the morning in India
const customers = [{ id: 1, name: 'Ramu' }, { id: 2, name: 'Leena' }, { id: 3, name: 'Diya' }];
const openPosts = [{ direction: 'sell' }, { direction: 'buy' }];
const india = (ms) => new Date(ms + 5.5 * 3600_000).toISOString().slice(5, 16);

test('posts: direction, litres, milk, time, rate and fat in Hinglish and Hindi script', () => {
  const sentences = [
    ['Kal subah aath baje tak 15 litre gaay ka doodh chahiye', { direction: 'buy', ml: 15_000, milk: 'cow' }, '12-15T08:00'],
    ['कल सुबह आठ बजे तक 15 लीटर गाय का दूध चाहिए', { direction: 'buy', ml: 15_000, milk: 'cow' }, '12-15T08:00'],
    ['20 लीटर दूध बेचना है आज शाम छह बजे तक 60 रुपये लीटर', { direction: 'sell', ml: 20_000, pricePaise: 6000 }, '12-14T18:00'],
    ['5 kilo gaay ka doodh bacha hai aaj raat 9 baje tak bechna hai', { direction: 'sell', ml: 5000, milk: 'cow' }, '12-14T21:00'],
    ['do sau litre bhains ka doodh bechna hai sadhe chhe fat kal subah tak', { direction: 'sell', ml: 200_000, milk: 'buffalo', fat: 6.5 }, '12-15T10:00'],
    ['shaam ka 10 litre doodh bechna hai kal dopahar 12 baje tak rate pachpan', { ml: 10_000, slot: 'evening', pricePaise: 5500 }, '12-15T12:00'],
    ['sadhe aath baje tak 10 litre doodh bechna hai', { ml: 10_000 }, '12-14T20:30'],
    ['kal 8:30 baje tak 12 litre doodh chahiye', { direction: 'buy', ml: 12_000 }, '12-15T08:30'],
    ['2 ghante mein 20 litre doodh chahiye', { ml: 20_000 }, '12-14T12:00'],
    ['ek hazaar paanch sau litre doodh bechna hai', { ml: 1_500_000 }, null],
    ['aadha litre doodh bechna hai', { ml: 500 }, null],
    ['mujhe 10 litre doodh lena hai', { direction: 'buy', ml: 10_000 }, null],
    ['mere paas 20 litre doodh bacha hai kisi ko chahiye to batao', { direction: 'sell', ml: 20_000 }, null],
    ['भैंस का दूध चाहिए 10 लीटर परसों सुबह 7 बजे तक', { direction: 'buy', milk: 'buffalo', ml: 10_000 }, '12-16T07:00'],
    ['raat 12 baje tak 5 litre doodh bechna hai', { ml: 5000 }, '12-15T00:00'],
    ['20 litre doodh post karo', { direction: null, ml: 20_000 }, null],
  ];
  for (const [text, expected, until] of sentences) {
    const got = parseBazaar(text, { now, customers, openPosts });
    assert.equal(got?.intent, 'bazaar_post', text);
    for (const [key, value] of Object.entries(expected)) assert.equal(got[key], value, `${text}: ${key}`);
    assert.equal(got.expiresAt && india(got.expiresAt), until, text);
  }
});

test('finding, pickups and managing are told apart', () => {
  const sentences = [
    ['kaun doodh bech raha hai', 'bazaar_find', { direction: 'sell' }], ['doodh dhoondo', 'bazaar_find', { direction: 'sell' }], ['दूध ढूंढो', 'bazaar_find', { direction: 'sell' }],
    ['paas mein doodh kiske paas hai', 'bazaar_find', { direction: 'sell' }], ['bhains ka doodh kahan milega', 'bazaar_find', { milk: 'buffalo' }],
    ['kisko doodh chahiye', 'bazaar_find', { direction: 'buy' }], ['kharidar dikhao', 'bazaar_find', { direction: 'buy' }],
    ['aath litre bik gaya', 'bazaar_pickup', { direction: 'sell', ml: 8000 }], ['आठ लीटर बिक गया', 'bazaar_pickup', { ml: 8000 }], ['8 litre kharid liya', 'bazaar_pickup', { direction: 'buy' }],
    ['das litre diya', 'bazaar_which', { past: 'sell' }], ['aath litre mil gaya', 'bazaar_which', { past: 'buy' }], ['Ramesh ko 8 litre bik gaya', 'bazaar_which', { past: 'sell' }],
    ['doodh bik gaya', 'bazaar_pickup', { direction: 'sell', ml: null, all: false }], ['sara doodh bik gaya', 'bazaar_pickup', { all: true }],
    ['bazaar mein rate kya hai', 'bazaar_find', { direction: 'sell' }], ['bhains wali post band karo', 'bazaar_hold', { kind: 'close', milk: 'buffalo' }],
    ['बाजार से निकलना है', 'bazaar_leave', {}], ['location badlo', 'bazaar_place', {}],
    ['meri post rok do', 'bazaar_hold', { kind: 'pause' }], ['मेरी पोस्ट रोक दो', 'bazaar_hold', { kind: 'pause' }], ['meri post phir se chalu karo', 'bazaar_hold', { kind: 'resume' }],
    ['meri post hata do', 'bazaar_hold', { kind: 'close' }], ['meri post mein rate 55 kar do', 'bazaar_edit', { pricePaise: 5500 }], ['meri post 25 litre kar do', 'bazaar_edit', { ml: 25_000 }],
    ['meri post mein kitna bacha', 'bazaar_balance', {}], ['bazaar mein kitna doodh bacha hai', 'bazaar_balance', {}], ['bazaar wali entry wapas lo', 'bazaar_undo', {}],
    ['bazaar chhodo', 'bazaar_leave', {}], ['बाज़ार छोड़ो', 'bazaar_leave', {}], ['meri jagah badlo', 'bazaar_place', {}], ['block hatao', 'bazaar_unblock', {}], ['dahi kharidna hai', 'bazaar_info', {}],
  ];
  for (const [text, intent, expected] of sentences) {
    const got = parseBazaar(text, { now, customers, openPosts });
    assert.equal(got?.intent, intent, text);
    for (const [key, value] of Object.entries(expected)) assert.equal(got[key], value, `${text}: ${key}`);
  }
});

test('a named grahak, money without milk, totals and regular needs stay in the khata', () => {
  for (const text of ['Ramu ko 20 litre diya', 'Ramu ko 20 litre bik gaya', 'Leena ko 20 litre doodh chahiye', 'paanch sau mil gaye', '500 rupaye mile', 'Ramesh ko das litre diya',
    'roz 1 litre doodh chahiye', 'kal doodh nahi chahiye', 'pichle mahine kitna doodh becha', 'मोहित को कितना दूध बेचा', 'kal 2 litre extra doodh chahiye', 'naya grahak jodo Gopal 2 litre subah',
    '10 litre doodh kharab ho gaya', 'doodh ka rate kya chal raha hai', 'Ramu ka doodh 20 litre bechna hai',
    'sabka hisaab kar do', 'kal kitna doodh jaana hai', 'wapas lo']) {
    assert.equal(parseBazaar(text, { now, customers, openPosts }), null, text);
  }
  assert.equal(parseBazaar('das litre diya', { now, customers, openPosts: [] }), null);
});

test('every sentence already in the khata tests still goes to the khata, even for an empty khata', () => {
  let checked = 0;
  for (const file of readdirSync(import.meta.dirname).filter((f) => f.endsWith('.js') && !/^(?:bazaar|voice-router)/.test(f))) {
    for (const [, a, b, c] of readFileSync(new URL(file, import.meta.url), 'utf8').matchAll(/'([^'\n]{6,})'|"([^"\n]{6,})"|`([^`\n]{6,})`/g)) {
      checked += 1;
      assert.equal(parseBazaar(a || b || c, { now, customers: [], openPosts: [] }), null, a || b || c);
    }
  }
  assert.ok(checked > 1000);
});
```

- [ ] **Step 2: See them fail**

Run: `node --test test/voice-router.test.js`
Expected: FAIL, `Cannot find module` for `voice-router.js`.

- [ ] **Step 3: Export the number reader.**

`server/parser.js`:

````diff
@@ -353,5 +353,5 @@
 };
 
-function numAt(sk, i) {
+export function numAt(sk, i) {
   const w = sk[i];
   if (w === undefined) return null;
````

- [ ] **Step 4: Write the rules.**

`server/voice-router.js`:

```js
import { findAmount, findQuantity, matchCustomer, normalise, numAt, parseCommand } from './parser.js';

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const IST = 5.5 * HOUR;

// All word lists below are in skel() spelling: "bhains" is bains, "doodh" is dud, "chahiye" is cahie.
const BAZAAR = /^(?:bajar|mandi|market|markit)$/;
const POST = /^(?:post|posting|listing)$/;
const MILK = /^(?:dud|milk)$/;
const COW = /^(?:gai|gaya?i|cov|kau)$/;
const BUFFALO = /^(?:b[ae]i?ns|bafalo|bufalo)$/;
const SELL = /^(?:bec|beca|beco|becana|becna|becne|becni|becoge|bik|bika|bike|biki|bikna|bikau|bikri|sel|seling|seler|sale|bikgaya)$/;
const BUY = /^(?:karid|karida|karide|karido|karidana|karidna|karidne|karidni|karidar|karidi|buy|buying|buyer)$/;
const WANT = /^(?:cahi?e|cahiye|cahia)$/;
const OTHER_GOODS = /^(?:dahi|panir|gi|makan|mava|mavaa|koya|cac|butar)$/;
// Words that mean this is about a household's account, even beside "bik gaya" or "chahiye".
const KHATA = /^(?:ekstra|extra|hisab|bil|payment|pement|grahak|grahako|customer|kastamar|kompensation|compensation|rasid|receipt|delivery|dilivari)$/;
const MONEY = /^(?:rs|rupa?y?e?|rupa[iy]?[ey]|rupis?|rupi?ya|pais[ae]|cash|kaish|upi)$/;
const RATE = /^(?:rate|ret|bav|dam|kimat)$/;
const LITRE = /^(?:litre|liter|litr|ltr|lt|l|litar|kilo|kg|litres|liters|ltrs|kilos)$/;
// Everyday verbs one letter away from a real name: "lena" and Leena, "liya" and Diya.
const VERB = /^(?:len[aie]|lia|liya|lie|lo|dia|diya|die|den[aie]|de|do|mil\w*|gaya|gai|gaye|hai|cahie|cahiye|kar\w*|koi|kaun)$/;
// Regular needs, refusals and totals are khata talk: "roz 1 litre chahiye", "doodh nahi chahiye", "kitna doodh becha".
const REGULAR = /^(?:roj|rojana|har|nahi|nahin|mat|unko|usko|inko|isko|kita?n[aie])$/;
const NOT_A_PERSON = /^(?:kal|aj|parso|subah|sam|rat|dopahar|dud|milk|post|bajar|dukan|muje|mujko|hamko|ham|hame|apko|ap|unko|usko|isko|inko|kis|kisi|kisko|sab|sabko|logo|logon|log|pehle|pahale|dusre|tisre|agle|jagah|location|tarik|ek|aur|litre|kilo|gai|bains|vale|vala|nambar|number|rate|ret)$/;

const ml = (litres) => Math.round(litres * 1000);

// "20 litre", "aadha litre", and for a shop's larger amounts "do sau litre", "ek hazaar paanch sau litre".
function quantityIn(sk) {
  for (let i = 0; i < sk.length; i++) {
    let n = 0;
    let at = i;
    for (const [word, size] of [[/^(?:hajar|thousand)$/, 1000], [/^(?:sau|so|hundred)$/, 100]]) {
      const k = numAt(sk, at);
      if (k !== null && word.test(sk[at + 1] || '')) { n += k * size; at += 2; }
    }
    if (!n) continue;
    const rest = numAt(sk, at);
    if (rest !== null && rest < 100) { n += rest; at += 1; }
    if (LITRE.test(sk[at] || '')) return { ml: ml(n), index: i, len: at + 1 - i };
  }
  const q = findQuantity(sk);
  return q && { ml: ml(q.qty), index: q.index, len: q.len };
}

const PART = [[/^(?:subah|savere|sabah|morning)$/, 'am'], [/^(?:dopahar|dopehar)$/, 'noon'], [/^(?:sam|evening)$/, 'pm'], [/^(?:rat|rat ko|night)$/, 'night']];
const partOf = (w) => PART.find(([re]) => re.test(w || ''))?.[1] ?? null;
const DEFAULT_HOUR = { am: 10, noon: 14, pm: 20, night: 22 };

// "kal subah aath baje tak", "aaj shaam", "do ghante mein". Returns { at, used, slot }; at is null when no time was said.
export function findDeadline(sk, now) {
  const used = [];
  let slot = null;
  let part = null;
  let day = null;
  let hour = null;
  let minute = 0;
  for (let i = 0; i < sk.length; i++) {
    const p = partOf(sk[i]);
    if (p) {
      // "subah ka doodh" is which milk, not when.
      if (/^(?:ka|ke|ki|vala|vale)$/.test(sk[i + 1] || '') && (p === 'am' || p === 'pm')) slot = p === 'am' ? 'morning' : 'evening';
      else part ??= p;
    }
    if (/^(?:aj|today)$/.test(sk[i])) day ??= 0;
    if (/^(?:kal|tomorov)$/.test(sk[i])) day ??= 1;
    if (/^(?:paraso|parason|parso|parson)$/.test(sk[i])) day ??= 2;
    const n = numAt(sk, i);
    if (n === null) continue;
    if (/^(?:gante|ganta|hour|hours)$/.test(sk[i + 1] || '')) return { at: now + n * HOUR, used: [i], slot };
    const minutes = /^\d\d$/.test(sk[i + 1] || '') && Number(sk[i + 1]) < 60 ? 1 : 0; // "8:30 baje"
    const unit = sk[i + 1 + minutes] || '';
    if (hour === null && /^(?:baje|baj|bje|am|pm)$/.test(unit)) {
      hour = n;
      used.push(i);
      if (minutes) { minute = Number(sk[i + 1]); used.push(i + 1); }
      if (/^sade$/.test(sk[i - 1] || '')) minute = 30;
      if (/^sava$/.test(sk[i - 1] || '')) minute = 15;
      if (/^paune$/.test(sk[i - 1] || '')) { hour -= 1; minute = 45; }
      if (unit === 'am' || unit === 'pm') part = unit;
    }
  }
  if (hour === null && part === null && day === null) return { at: null, used, slot };
  const midnight = Math.floor((now + IST) / DAY) * DAY - IST;
  const at = (d, h) => midnight + d * DAY + h * HOUR + minute * 60_000;
  const first = (hours) => {
    if (day !== null) return at(day, hours.find((h) => at(day, h) > now) ?? hours[0]);
    return [0, 1].flatMap((d) => hours.map((h) => at(d, h))).find((time) => time > now);
  };
  if (hour === null) return { at: first([part ? DEFAULT_HOUR[part] : 20]), used, slot };
  if (hour > 12 || part === 'am') return { at: first([hour === 12 && part === 'am' ? 0 : hour]), used, slot };
  if (part === 'pm') return { at: first([hour % 12 + 12]), used, slot };
  if (part === 'noon') return { at: first([hour <= 4 ? hour + 12 : hour]), used, slot };
  if (part === 'night') return { at: first([hour === 12 ? 24 : hour <= 4 ? hour + 24 : hour + 12]), used, slot };
  // Only "aath baje": the next one today, or the working-hours one on a named day.
  if (day === null || day === 0) return { at: first([hour % 12, hour % 12 + 12].filter((h) => h > 0)), used, slot };
  return { at: first([hour >= 5 && hour < 12 ? hour : hour % 12 + 12]), used, slot };
}

function fatIn(sk) {
  const i = sk.findIndex((w) => /^(?:fat|fait)$/.test(w));
  if (i < 0) return { fat: null, used: [] };
  for (const at of [i - 1, i - 2, i + 1]) {
    const n = numAt(sk, at);
    if (n !== null && n > 0 && n < 20) return { fat: n + (/^sade$/.test(sk[at - 1] || '') ? 0.5 : 0), used: [at] };
  }
  return { fat: null, used: [] };
}

// Everything a Bazaar sentence can say about milk, in one place: also used for spoken answers and edits.
export function milkDetails(text, now) {
  const { sk } = normalise(text);
  const time = findDeadline(sk, now);
  const { fat, used } = fatIn(sk);
  const taken = [...time.used, ...used];
  // "sadhe aath baje tak 10 litre": the time and the fat are not litres.
  const amount = quantityIn(sk.map((w, i) => (taken.includes(i) || (taken.includes(i + 1) && /^(?:sade|sava|paune)$/.test(w)) ? '-' : w)));
  if (amount) for (let i = 0; i < amount.len; i++) taken.push(amount.index + i);
  const money = sk.some((w) => MONEY.test(w) || RATE.test(w)) ? findAmount(sk, { exclude: taken }) : null;
  return {
    ml: amount?.ml ?? null, expiresAt: time.at, slot: time.slot, fat, pricePaise: money ? Math.round(money.amount * 100) : null,
    milk: sk.some((w) => COW.test(w)) ? 'cow' : sk.some((w) => BUFFALO.test(w)) ? 'buffalo' : null,
  };
}

// "Ramesh ko", "Ramesh ne": somebody this khata does not know.
const someone = (sk) => sk.some((w, i) => /^(?:ko|ne)$/.test(sk[i + 1] || '') && /^[a-z]{3,}$/.test(w)
  && !NOT_A_PERSON.test(w) && numAt(sk, i) === null && ![SELL, BUY, WANT, MILK].some((re) => re.test(w)));

const command = (text, intent, more = {}) => ({ text, intent, customer: null, candidates: [], missing: [], ...more });

// Decides between khata and Bazaar (spec section 3). Returns null for the khata, or a Bazaar command.
// openPosts are this business's own posts; they decide whether "das litre diya" is a question.
export function parseBazaar(text, { customers = [], openPosts = [], now }) {
  const { sk } = normalise(text);
  const any = (re) => sk.some((w) => re.test(w));
  const says = (re) => re.test(sk.join(' '));
  const bazaar = any(BAZAAR);
  const post = any(POST);
  const what = milkDetails(text, now);

  // Sentences about the Bazaar itself. No grahak is called "meri post".
  if (bazaar && says(/\b(?:c?ho[dr]o|c?ho[dr] do|cor do|coro|codo|cod do|leave|band kar|se nikal|se hat)/)) return command(text, 'bazaar_leave');
  if (says(/(?:^|\b(?:mer[ai]|apn[ai]|hamar[ai]|dukan k[ai]) )(?:jagah|location|lokeshan|loketion|adres) (?:bad[ae]?l|cange)/)) return command(text, 'bazaar_place');
  if (says(/\bblo[ck]+ (?:hata|kol|nikal|kolo)|unblo[ck]/)) return command(text, 'bazaar_unblock');
  if (says(/\bblo[ck]+ ?kar/)) return command(text, 'bazaar_block', { postId: null });
  if (post || bazaar) {
    if (says(/\b(?:vapas l|vapis l|undo)/)) return command(text, 'bazaar_undo', { pickup: null });
    if (says(/\bphir se|fir se|calu|suru|resume|kol do/) && post) return command(text, 'bazaar_hold', { kind: 'resume', milk: what.milk, postId: null });
    if (says(/\b(?:rok|pause)/) && post) return command(text, 'bazaar_hold', { kind: 'pause', milk: what.milk, postId: null });
    if (says(/\b(?:band kar|hata|delete|dilit|katam|nikal)/) && post) return command(text, 'bazaar_hold', { kind: 'close', milk: what.milk, postId: null });
    if (post && says(/\b(?:kar|badal|bada|gata|cange)/) && !any(SELL) && !any(BUY) && !says(/\bpost karo?\b|post kar do\b/)) {
      return command(text, 'bazaar_edit', { postId: null, milk: what.milk, ml: what.ml, pricePaise: what.pricePaise, expiresAt: what.expiresAt });
    }
    if (says(/\b(?:kita?n[aie]|kya|bac[aie]|status|batao|dikao)\b/) && !any(WANT) && (post || says(/\bkita?n[aie]\b.*\b(?:bac[aie]|bik)/))) return command(text, 'bazaar_balance');
  }

  // A known grahak is named: the khata, always. Bazaar words must not be mistaken for a name.
  const words = sk.filter((w) => ![BAZAAR, POST, MILK, SELL, BUY, WANT, COW, BUFFALO, VERB].some((re) => re.test(w)));
  const known = matchCustomer(words, customers);
  if (known.customer || known.candidates.length) return null;
  if (any(KHATA) && !bazaar) return null;
  if (any(MONEY) && !what.ml && !bazaar) return null;
  if (any(REGULAR) && !bazaar) return null;

  const sold = says(/\b(?:bik (?:gaya|gai|gaye|cuk)|bik[aei]\b|bikgaya|bec (?:d[ie]|cuk)|bec[ae]\b|becdiya)/);
  const bought = says(/\b(?:karid (?:l|cuk)|karid[aei]\b)/);
  const gave = says(/\b(?:diya|dia|die|de d|le gay|le gai|ut gaya)/);
  const got = says(/\b(?:mila|mile|mil ga\w+|liya|lia|aya)\b/);
  const trade = bazaar || any(SELL) || any(BUY);

  if (any(OTHER_GOODS) && !any(MILK) && (trade || any(WANT))) return command(text, 'bazaar_info', { say: 'Bazaar mein abhi sirf doodh hai.' });

  let found = null;
  const asking = any(/^(?:kaun|kon|kiske|kisko|kahan|kaha|milega|dund\w*|dikao|dikaiye|batao|bataiye|koi|search)$/) || (bazaar && !what.ml && any(/^(?:kya|rate|ret|bav)$/));
  if (sold || bought || (what.ml && (gave || got) && !any(WANT) && !says(/\bbec(?:na|ne|ni)\b/))) {
    const direction = sold || (!bought && gave) ? 'sell' : 'buy';
    const clear = sold || bought || bazaar;
    if (!clear && !openPosts.some((p) => p.direction === direction)) return null;
    if (!clear && someone(sk)) return null; // "Ramesh ko das litre diya": the khata asks who Ramesh is
    found = command(text, 'bazaar_pickup', { direction, ml: what.ml, all: any(/^(?:sab|sara|pura|puri|sari)$/) && !what.ml, milk: what.milk, postId: null });
    if (!clear || (someone(sk) && !bazaar)) return command(text, 'bazaar_which', { past: direction, then: found });
    return found;
  }
  const near = any(/^(?:pas|najdik|aspas)$/);
  const spare = what.ml && any(MILK) && says(/\bbac[aie]? (?:hai|he|hua|gaya)\b/); // "20 litre doodh bacha hai"
  if (asking && !spare && (trade || (any(WANT) && any(MILK) && says(/\b(?:kisko|koi|kaun)\b/)) || (any(MILK) && (near || any(/^(?:kiske|milega|dund\w*|kahan|kaha)$/))))) {
    const buyers = says(/\b(?:karidar|buyer|karidn?e? ?val[ae]|lene val[ae]|kisko|kaun karid|koi karid)/);
    found = command(text, 'bazaar_find', { direction: buyers ? 'buy' : 'sell', milk: what.milk, ml: what.ml, km: 5, seen: [], matches: [], focus: null });
  } else if (trade || (post && what.ml) || (any(WANT) && any(MILK)) || (what.ml && any(WANT)) || spare || (what.ml && any(MILK) && says(/\blen[aie] hai\b/))) {
    const direction = any(SELL) || spare ? 'sell' : any(BUY) || any(WANT) || says(/\blen[aie]\b/) ? 'buy' : null;
    found = command(text, 'bazaar_post', { direction, ...what });
  }
  if (found && someone(sk) && !bazaar) return command(text, 'bazaar_which', { past: null, then: found });
  return found;
}

// "Wapas lo" with no name: the khata and the Bazaar both understand it, so the newer save wins.
export const isBareUndo = (text) => { const c = parseCommand(text, { customers: [], today: '2026-01-01' }); return c.intent === 'undo_last' && !c.heardName; };
```

- [ ] **Step 5: See them pass**

Run: `node --test test/voice-router.test.js` then `npm test`
Expected: 4 of 4, then no failures.

- [ ] **Step 6: Commit**

```bash
git add server/voice-router.js server/parser.js test/voice-router.test.js
git commit -m "Tell Bazaar sentences from khata sentences" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: The conversation

**Files:**
- Create: `server/bazaar-voice.js`, `server/localities.json`
- Modify: `server/identity.js`, `server/index.js`
- Test: `test/bazaar-voice.test.js`

**Interfaces:**
- Consumes: everything Tasks 1 and 2 produce; `parseFamily(text)`, `saveOnce(db, command, run)`, `draftProofs.sign/open(command, sessionToken)`.
- Produces: `identityStore.business(id)` returning `{ name, locality }` or null; `identityStore.phoneOf(accountId, businessId)`; `createPrivateApp({ ..., bazaar })`.
- Previews use the khata's shape plus `details: [label, value][]`, `matches: [{ id, name, locality, distance, litres, milk, price, until, fat }]` and `call: { name, phone, label }`. A question may have `kind: 'place'`, answered with `"lat,lng,accuracy"` or `"denied"`. A commit may return `next`, a preview to show straight away.

- [ ] **Step 1: Write the tests.**

`test/bazaar-voice.test.js`:

```js
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createBazaarStore } from '../server/bazaar.js';
import { openDb } from '../server/db.js';
import { createIdentityStore } from '../server/identity.js';
import { createApp, createPrivateApp } from '../server/index.js';

const HOUR = 3600_000;
const start = Date.parse('2026-12-14T04:30:00Z'); // Monday, 10 in the morning in India
const phones = { asha: '+919876543210', bina: '+919876543211', chetan: '+919876543212', suresh: '+919876543213', dev: '+919876543214', esha: '+919876543215' };

async function setup(t, { joined = true } = {}) {
  const previous = process.env.DEMO_TODAY;
  process.env.DEMO_TODAY = '2026-12-14';
  let time = start;
  const now = () => time;
  const central = new DatabaseSync(':memory:');
  const market = new DatabaseSync(':memory:');
  const books = new Map();
  const identityStore = createIdentityStore(central, { now });
  const bazaar = createBazaarStore(market, { now });
  const app = createPrivateApp({
    identityStore, bazaar, now, rephrase: null, secureCookies: false, phoneVerifier: {},
    resolveDairy(id) { if (!books.has(id)) books.set(id, openDb(':memory:')); return books.get(id); },
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await server[Symbol.asyncDispose]();
    for (const db of [central, market, ...books.values()]) db.close();
    if (previous === undefined) delete process.env.DEMO_TODAY; else process.env.DEMO_TODAY = previous;
  });
  async function send(who, path, body) {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
      method: body ? 'POST' : 'GET', headers: { cookie: `doodh_session=${who.token}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body),
    });
    return { status: response.status, ...await response.json() };
  }
  // One person talking to the app: each sentence answers the open question, like the mic does.
  function person(session, place) {
    const who = { token: session.token, member: session.member, card: null };
    if (joined && place) { bazaar.setPlace(who.member, place); bazaar.consent(who.member); }
    who.say = async (text) => {
      const q = who.card?.questions?.[0];
      who.card = q ? await send(who, '/answer', { command: who.card.command, field: q.field, spoken: text }) : await send(who, '/parse', { text });
      return who.card;
    };
    who.fresh = (text) => { who.card = null; return who.say(text); };
    who.tap = async (value) => { who.card = await send(who, '/answer', { command: who.card.command, field: who.card.questions[0].field, value }); return who.card; };
    who.yes = async () => { const { command } = who.card; const out = await send(who, '/commit', { command }); who.card = out.next || out.preview || null; return out; };
    who.get = (path) => send(who, path);
    who.post = (path, body) => send(who, path, body);
    return who;
  }
  const owner = (key, name, shopName, place) => person(identityStore.signInVerifiedOwner(phones[key], { name, locality: 'Dehradun', shopName }), place);
  const asha = owner('asha', 'Asha', 'Asha Dairy', { lat: 30.28, lng: 78 });
  const bina = owner('bina', 'Bina', 'Bina Chai', { lat: 30.298, lng: 78 });
  return { asha, bina, owner, person, identityStore, bazaar, wait(ms) { time += ms; }, now };
}

test('first use: location, consent, then the original instruction goes on', async (t) => {
  const { asha, bazaar } = await setup(t, { joined: false });
  let card = await asha.say('20 litre gaay ka doodh bechna hai kal subah aath baje tak');
  assert.equal(card.questions[0].kind, 'place');
  card = await asha.tap('30.2801234,78.0001234,2500'); // not accurate enough
  assert.equal(card.questions[0].field, 'place');
  assert.notEqual(card.questions[0].kind, 'place');
  card = await asha.say('Clement Town');
  assert.match(card.questions[0].question, /Aapka number Bazaar ke members/);
  card = await asha.say('haan');
  assert.equal(card.ready, true);
  assert.equal(card.readback, 'Bazaar mein: 20 litre gaay ka doodh bechna hai, Mangalvar 15 Dec, subah 8 baje tak.');
  assert.equal(bazaar.ownPosts(asha.member).length, 0); // nothing is saved before "haan"
  assert.equal((await asha.yes()).message, 'Bazaar mein post lag gayi.');
  assert.equal(bazaar.ownPosts(asha.member)[0].leftMl, 20_000);
  assert.equal(bazaar.place(asha.member).locality, 'Clement Town');
});

test('without consent a person can search but not post', async (t) => {
  const { asha, bina } = await setup(t, { joined: false });
  await asha.say('20 litre doodh bechna hai kal tak'); await asha.say('Clement Town'); await asha.say('haan'); await asha.yes();
  await bina.say('15 litre doodh chahiye kal tak');
  await bina.tap('30.27,78.01,30');
  let card = await bina.say('nahi');
  assert.equal(card.readOnly, true);
  assert.match(card.readback, /Ijazat ke bina/);
  card = await bina.fresh('kaun doodh bech raha hai');
  assert.match(card.readback, /^Asha Dairy/);
});

test('post, find, call: the buyer hears the offer and gets the number only when asked', async (t) => {
  const { asha, bina } = await setup(t);
  await asha.say('20 litre gaay ka doodh bechna hai kal subah aath baje tak 60 rupaye litre chhe fat');
  await asha.yes();
  await bina.say('कल सुबह आठ बजे तक 15 लीटर दूध चाहिए');
  const posted = await bina.yes();
  const card = posted.next; // straight after posting, the nearest offers are read out
  assert.equal(card.readback, 'Asha Dairy, lagbhag 2 km, 20 litre gaay ka doodh, ₹60 litre, 6 fat, seller ne bataya.');
  assert.doesNotMatch(JSON.stringify(card), /9876543210|"lat"|"lng"|30\.28/);
  const called = await bina.say('haan');
  assert.deepEqual(called.call, { name: 'Asha Dairy', phone: phones.asha, label: '9876543210' });
  assert.match((await bina.say('baat ho gayi')).readback, /^Badhiya/);
});

test('nearest three first, then more, and the next one after a failed call', async (t) => {
  const { bina, owner, bazaar, now } = await setup(t);
  const sellers = [1, 2, 3, 4].map((km) => {
    const s = owner(['chetan', 'suresh', 'dev', 'esha'][km - 1], `S${km}`, `Dairy ${km}`, { lat: 30.298 + km / 111.2, lng: 78 });
    return { ...s, post: bazaar.create(s.member, { direction: 'sell', quantityMl: 10_000, expiresAt: now() + 5 * HOUR }) };
  });
  let card = await bina.say('doodh dhoondo');
  assert.deepEqual(card.matches.map((m) => m.name), ['Dairy 1', 'Dairy 2', 'Dairy 3']);
  assert.match(card.readback, /^Pehla: Dairy 1.*Doosra: Dairy 2.*Teesra: Dairy 3/);
  assert.equal((await bina.say('pehle wale ko phone lagao')).call.name, 'Dairy 1');
  card = await bina.say('nahi bani agla batao');
  assert.match(card.readback, /^Dairy 2/);
  bazaar.hold(sellers[1].member, { postId: sellers[1].post.id, version: 1, kind: 'close' });
  card = await bina.say('haan'); // it closed after being read out
  assert.equal(card.call, undefined);
  assert.match(card.readback, /^Yeh post ab nahi hai\. Dairy 3/);
  card = await bina.say('aur batao');
  assert.deepEqual(card.matches.map((m) => m.name), ['Dairy 4']);
  card = await bina.say('aur batao');
  assert.match(card.questions[0].question, /10 km tak dekhun/);
  card = await bina.say('haan');
  assert.match(card.questions[0].question, /Aapki post Bazaar mein daal dun/);
  card = await bina.say('haan');
  assert.equal(card.command.intent, 'bazaar_post');
  assert.equal(card.command.direction, 'buy');
});

test('a person removed from the app can no longer be called, and their post is not shown', async (t) => {
  const { asha, bina, identityStore, bazaar, person, now } = await setup(t);
  identityStore.invite(asha.member, { phone: phones.suresh, name: 'Suresh' });
  const suresh = person(identityStore.joinInvitedDairy(identityStore.signInVerifiedPhone(phones.suresh).ticket), { lat: 30.28, lng: 78 });
  bazaar.create(suresh.member, { direction: 'sell', quantityMl: 10_000, expiresAt: now() + 5 * HOUR });
  const card = await bina.say('doodh dhoondo');
  assert.equal(card.matches.length, 1);
  identityStore.removePerson(asha.member, suresh.member.accountId);
  const after = await bina.say('haan');
  assert.equal(after.call, undefined);
  assert.doesNotMatch(JSON.stringify(after), /9876543213/);
});

test('eight litres: seller 12 left, buyer 7 left, "wapas lo" restores it, and Ramu\'s bill never moves', async (t) => {
  const { asha, bina, bazaar } = await setup(t);
  await asha.post('/customers', { name: 'Ramu', qty: 1, slot: 'morning', start_date: '2026-12-01', rate: 60 });
  const bill = async () => JSON.stringify((await asha.get('/bill/1?month=2026-12')).lines);
  const before = await bill();
  await asha.say('20 litre doodh bechna hai kal subah 8 baje tak'); await asha.yes();
  await bina.say('15 litre doodh chahiye kal subah 8 baje tak'); await bina.yes();
  let card = await asha.fresh('aath litre bik gaya');
  assert.match(card.readback, /^Bazaar mein: 8 litre bik gaya\. 12 litre baaki rahega/);
  const { command } = card;
  assert.match((await asha.yes()).message, /12 litre baaki/);
  assert.match((await asha.post('/commit', { command })).message, /12 litre baaki/); // a lost reply, sent again
  assert.equal(bazaar.ownPosts(asha.member)[0].leftMl, 12_000);
  await bina.fresh('aath litre mil gaya'); // no Bazaar word: khata or Bazaar?
  assert.match(bina.card.questions[0].question, /khate ka hai ya Bazaar/);
  await bina.say('bazaar ka');
  assert.match((await bina.yes()).message, /7 litre baaki/);
  card = await asha.fresh('wapas lo');
  assert.match(card.readback, /8 litre wali entry wapas hogi/);
  assert.match((await asha.yes()).message, /20 litre baaki/);
  assert.equal(await bill(), before);
});

test('more than is left records only what is left and closes the post', async (t) => {
  const { asha, bazaar } = await setup(t);
  await asha.say('5 litre doodh bechna hai kal tak'); await asha.yes();
  assert.match((await asha.fresh('aath litre bik gaya')).readback, /sirf 5 litre baaki tha, utna hi likhenge\. Post band ho jayegi/);
  await asha.yes();
  assert.equal(bazaar.ownPosts(asha.member).length, 0);
});

test('"doodh bik gaya" asks how much, and "sab bik gaya" means all that is left', async (t) => {
  const { asha } = await setup(t);
  await asha.say('20 litre doodh bechna hai kal tak'); await asha.yes();
  assert.equal((await asha.fresh('doodh bik gaya')).questions[0].question, 'Kitne litre bika?');
  assert.match((await asha.say('paanch')).readback, /5 litre bik gaya\. 15 litre baaki/);
  await asha.yes();
  assert.match((await asha.fresh('sab doodh bik gaya')).readback, /15 litre bik gaya\. Post band ho jayegi/);
});

test('someone else in the family saved first: the new balance is read out and nothing is lost', async (t) => {
  const { asha, identityStore, person } = await setup(t);
  identityStore.invite(asha.member, { phone: phones.suresh, name: 'Suresh' });
  const suresh = person(identityStore.joinInvitedDairy(identityStore.signInVerifiedPhone(phones.suresh).ticket));
  await asha.say('20 litre doodh bechna hai kal tak'); await asha.yes();
  await asha.fresh('8 litre bik gaya');
  await suresh.say('5 litre bik gaya'); await suresh.yes();
  const out = await asha.yes();
  assert.equal(out.status, 409);
  assert.match(out.preview.readback, /abhi badlav hua hai.*8 litre bik gaya\. 7 litre baaki/);
  assert.match((await asha.yes()).message, /7 litre baaki/);
});

test('milk given with no name: khata without a post, a question with one, and the answer is followed', async (t) => {
  const { asha } = await setup(t);
  await asha.post('/customers', { name: 'Ramu', qty: 1, slot: 'morning', start_date: '2026-12-01', rate: 60 });
  assert.equal((await asha.say('das litre diya')).command.intent.startsWith('bazaar'), false);
  await asha.fresh('20 litre doodh bechna hai kal tak'); await asha.yes();
  assert.equal((await asha.fresh('das litre diya')).questions[0].question, 'Grahak ko diya ya Bazaar mein?');
  assert.equal((await asha.say('grahak ko')).command.intent.startsWith('bazaar'), false);
  await asha.fresh('das litre diya');
  assert.match((await asha.say('bazaar mein')).readback, /10 litre bik gaya/);
  assert.equal((await asha.fresh('Ramesh ko 8 litre bik gaya')).questions[0].question, 'Grahak ko diya ya Bazaar mein?');
  assert.equal((await asha.fresh('Ramu ko 8 litre diya')).command.customer.name, 'Ramu');
});

test('manage a post by voice: balance, pause, resume, change and close', async (t) => {
  const { asha, bina } = await setup(t);
  await asha.say('20 litre doodh bechna hai kal tak'); await asha.yes();
  assert.match((await asha.fresh('meri post mein kitna bacha')).readback, /0 litre bika, 20 litre baaki/);
  await asha.fresh('meri post rok do');
  assert.equal((await asha.yes()).message, 'Post rok di.');
  assert.match((await bina.say('doodh dhoondo')).questions[0].question, /nahi mila/);
  await asha.fresh('meri post phir se chalu karo'); await asha.yes();
  assert.match((await asha.fresh('meri post mein rate 55 kar do')).readback, /20 litre doodh bechne ki post.*₹55 litre/);
  await asha.yes();
  await asha.fresh('meri post 25 litre kar do'); await asha.yes();
  await asha.fresh('meri post band karo');
  assert.match((await asha.yes()).message, /band kar di/);
  assert.match((await asha.fresh('meri post mein kitna bacha')).readback, /koi post khuli nahi/);
});

test('two posts: the app asks which, and understands "pehli wali" or the milk', async (t) => {
  const { asha, bazaar } = await setup(t);
  await asha.say('20 litre gaay ka doodh bechna hai kal subah 8 baje tak'); await asha.yes();
  await asha.fresh('20 litre gaay ka doodh bechna hai kal tak');
  assert.match(asha.card.warnings[0], /aisi ek post pehle se hai/);
  await asha.fresh('10 litre bhains ka doodh bechna hai kal tak'); await asha.yes();
  await asha.fresh('5 litre bik gaya');
  assert.equal(asha.card.questions[0].question, 'Kaunsi post?');
  assert.match((await asha.say('bhains wali')).readback, /5 litre baaki/);
  await asha.fresh('5 litre bik gaya');
  assert.match((await asha.say('pehli wali')).readback, /15 litre baaki/);
  await asha.yes();
  assert.deepEqual(bazaar.ownPosts(asha.member).map((p) => p.leftMl), [15_000, 10_000]);
});

test('block works by voice in both directions and "block hatao" reverses it; a report is kept', async (t) => {
  const { asha, bina, bazaar } = await setup(t);
  await asha.say('20 litre doodh bechna hai kal tak'); await asha.yes();
  await bina.say('doodh dhoondo');
  await bina.say('iski report karo paani mila hua hai');
  assert.match((await bina.yes()).message, /Shikayat/);
  assert.match(bazaar.reports()[0].text, /paani/);
  await bina.fresh('doodh dhoondo');
  await bina.say('isko block karo'); await bina.yes();
  assert.match((await bina.fresh('doodh dhoondo')).questions[0].question, /nahi mila/);
  assert.match((await bina.fresh('block hatao')).readback, /Asha Dairy ka block hatega/);
  await bina.yes();
  assert.equal((await bina.fresh('doodh dhoondo')).matches.length, 1);
});

test('missing details are asked one at a time, and bad ones are asked again', async (t) => {
  const { asha } = await setup(t);
  assert.equal((await asha.say('doodh bechna hai')).questions[0].question, 'Kitne litre?');
  assert.match((await asha.say('teen hazaar')).questions[0].question, /Kab tak|2,000/);
  await asha.fresh('doodh bechna hai');
  assert.match((await asha.say('paanch')).questions[0].question, /Kab tak/);
  assert.match((await asha.say('aaj subah 8 baje')).questions[0].question, /48 ghante/); // already past
  const card = await asha.say('aath baje');
  assert.match(card.readback, /5 litre doodh bechna hai, Somvar 14 Dec, raat 8 baje tak/);
});

test('a new instruction during the match list is followed, in the Bazaar or the khata', async (t) => {
  const { asha, bina } = await setup(t);
  await bina.post('/customers', { name: 'Ramu', qty: 1, slot: 'morning', start_date: '2026-12-01', rate: 60 });
  await asha.say('20 litre doodh bechna hai kal tak'); await asha.yes();
  await bina.say('doodh dhoondo');
  const card = await bina.say('Ramu ne 500 rupaye cash diye');
  assert.equal(card.command.intent, 'payment');
  assert.equal(card.command.customer.name, 'Ramu');
});

test('leaving closes posts and forgets the place; a suspended business is refused; only milk is sold', async (t) => {
  const { asha, bina, bazaar } = await setup(t);
  assert.equal((await asha.say('10 kilo paneer chahiye')).readback, 'Bazaar mein abhi sirf doodh hai.');
  await asha.fresh('20 litre doodh bechna hai kal tak'); await asha.yes();
  await asha.fresh('bazaar chhodo');
  assert.match((await asha.yes()).message, /Khata waisa hi/);
  assert.equal(bazaar.place(asha.member), null);
  assert.match((await bina.say('doodh dhoondo')).questions[0].question, /nahi mila/);
  bazaar.suspend(bina.member.businessId, true);
  assert.match((await bina.fresh('20 litre doodh bechna hai')).readback, /Bazaar abhi band hai/);
});

test('a changed or borrowed draft is refused', async (t) => {
  const { asha, bina } = await setup(t);
  const { command } = await asha.say('20 litre doodh bechna hai kal tak');
  assert.equal((await asha.post('/commit', { command: { ...command, ml: 1000 } })).status, 409);
  assert.equal((await bina.post('/commit', { command })).status, 409);
});

test('the open demo has no Bazaar, and says so', async (t) => {
  const db = openDb(':memory:');
  const server = createApp(db, { rephrase: null }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { await server[Symbol.asyncDispose](); db.close(); });
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/parse`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: '20 litre doodh bechna hai' }),
  });
  assert.equal((await response.json()).readback, 'Bazaar ke liye login kijiye.');
});
```

- [ ] **Step 2: See them fail**

Run: `node --test test/bazaar-voice.test.js`
Expected: FAIL. Sentences reach the khata, so Bazaar read-backs and questions are missing.

- [ ] **Step 3: Add the place list.**

`server/localities.json`:

```json
[
  { "name": "Clock Tower", "lat": 30.325, "lng": 78.042 },
  { "name": "Rajpur Road", "lat": 30.345, "lng": 78.06 },
  { "name": "Sahastradhara Road", "lat": 30.345, "lng": 78.085 },
  { "name": "Raipur", "lat": 30.31, "lng": 78.095 },
  { "name": "Ballupur", "lat": 30.335, "lng": 78.012 },
  { "name": "Prem Nagar", "lat": 30.334, "lng": 77.959 },
  { "name": "ISBT", "lat": 30.288, "lng": 77.998 },
  { "name": "Clement Town", "lat": 30.269, "lng": 78.009 },
  { "name": "Doiwala", "lat": 30.176, "lng": 78.124 },
  { "name": "Vikasnagar", "lat": 30.468, "lng": 77.774 }
]
```

- [ ] **Step 4: Let the identity store answer "which shop, what number".**

`server/identity.js`:

````diff
@@ -178,4 +178,12 @@
       });
     },
+    // What other Bazaar members may see of a business.
+    business(id) {
+      const row = db.prepare('SELECT locality, shop_name AS shopName FROM businesses WHERE id = ?').get(id);
+      return row ? { name: dairyName(row), locality: row.locality } : null;
+    },
+    // The number of the person who posted, while they are still in that business.
+    phoneOf: (accountId, businessId) => db.prepare(`SELECT a.verified_phone AS phone FROM accounts a
+      JOIN memberships m ON m.account_id = a.id WHERE a.id = ? AND m.business_id = ?`).get(accountId, businessId)?.phone ?? null,
     // The SMS service said it did not send this one.
     releaseCode(phone) {
````

- [ ] **Step 5: Write the conversation.**

`server/bazaar-voice.js`:

```js
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import express from 'express';
import { BazaarError, kmBetween } from './bazaar.js';
import { parseFamily } from './family-voice.js';
import { matchCustomer, normalise, numAt, skel } from './parser.js';
import { saveOnce } from './save-once.js';
import { isBareUndo, milkDetails, parseBazaar } from './voice-router.js';

const LOCALITIES = JSON.parse(readFileSync(new URL('./localities.json', import.meta.url), 'utf8'));
const PAGE = 3;
const MILK = { cow: 'gaay', buffalo: 'bhains' };
const ORDINAL = ['Pehla', 'Doosra', 'Teesra'];
const DAYS = ['Ravivar', 'Somvar', 'Mangalvar', 'Budhvar', 'Guruvar', 'Shukravar', 'Shanivar'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const YES_NO = [{ value: 'yes', label: 'Haan' }, { value: 'no', label: 'Nahi' }];

const litres = (ml) => (ml === 500 ? 'aadha litre' : ml === 250 ? 'paav litre' : `${(ml / 1000).toLocaleString('en-IN')} litre`);
const rupees = (paise) => `₹${(paise / 100).toLocaleString('en-IN')} litre`;
const about = (km) => (km < 1 ? '1 km se kam' : `lagbhag ${Math.round(km)} km`);
const milkOf = (p) => `${p.milk ? `${MILK[p.milk]} ka ` : ''}doodh${p.slot ? ` (${p.slot === 'morning' ? 'subah' : 'shaam'} ka)` : ''}`;
// "Mangalvar 15 Dec, subah 8 baje", always in India time.
export function when(ms) {
  const d = new Date(ms + 5.5 * 3600_000);
  const h = d.getUTCHours();
  const part = h < 4 || h >= 20 ? 'raat' : h < 12 ? 'subah' : h < 16 ? 'dopahar' : 'shaam';
  const minutes = d.getUTCMinutes() ? `:${String(d.getUTCMinutes()).padStart(2, '0')}` : '';
  return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}, ${part} ${h % 12 || 12}${minutes} baje`;
}
const describe = (p) => `${litres(p.quantityMl)} ${milkOf(p)} ${p.direction === 'sell' ? 'bechne' : 'kharidne'} ki post, ${when(p.expiresAt)} tak`;

// Spoken replies, compared in skel() spelling.
const words = (text) => normalise(text).sk;
const said = (text, re) => re.test(words(text).join(' '));
const isNo = (text) => said(text, /\b(?:nahi|nahin|na|no|mat|rehne|cancel)\b/);
const isYes = (text) => !isNo(text) && said(text, /^(?:han|ha|haan|ji|yes|ok|okay|tik|sahi|bilkul)\b/);
function ordinal(text) {
  const sk = words(text);
  const i = [/^(?:pehl[aei]|pahal[aei]|pahl[aei]|first)$/, /^(?:dusr[aei]|dusar[aei]|second)$/, /^(?:tisr[aei]|tisar[aei]|third)$/].findIndex((re) => sk.some((w) => re.test(w)));
  if (i >= 0) return i;
  const n = sk.length && sk.length <= 2 ? numAt(sk, 0) : null; // "do", "do number"
  return n >= 1 && n <= PAGE ? n - 1 : -1;
}

// "30.28,78.01,40" from the phone (the last number is its accuracy in metres), or a locality's name.
function placeFrom(value, spoken) {
  if (spoken == null && /^-?\d/.test(String(value))) {
    const [lat, lng, accuracy] = String(value).split(',').map(Number);
    if (![lat, lng, accuracy].every(Number.isFinite) || accuracy > 1000) return null;
    const nearest = LOCALITIES.map((l) => ({ ...l, km: kmBetween({ lat, lng }, l) })).sort((a, b) => a.km - b.km)[0];
    return { lat, lng, locality: nearest?.km <= 3 ? nearest.name : null };
  }
  const heard = words(String(spoken ?? value)).join(' ');
  const l = LOCALITIES.find((x) => x.name === value) || LOCALITIES.find((x) => heard.includes(skel(x.name.split(' ')[0])));
  return l ? { lat: l.lat, lng: l.lng, locality: l.name } : null;
}

// Runs before the family and khata voice routes, and passes on everything that is not for the Bazaar.
// mayTrade is the one place a paid plan will be checked: posting, and seeing a number.
export function createBazaarVoice({ store, identityStore, draftProofs, resolveDairy, now = Date.now, mayTrade = () => true }) {
  const router = express.Router();
  const ownPosts = (member, test = () => true) => store.ownPosts(member).filter(test);
  const contact = (post) => {
    const phone = identityStore.phoneOf(post.accountId, post.businessId);
    return phone && { ...identityStore.business(post.businessId), phone };
  };
  // Someone removed from a business leaves no number to call, so their post is not shown.
  const search = (member, c) => store.find(member, c).filter((p) => contact(p));
  const card = (p) => {
    const { name, locality } = identityStore.business(p.businessId);
    return {
      id: p.id, name, locality: store.place({ businessId: p.businessId })?.locality || locality, distance: about(p.km),
      litres: litres(p.leftMl), milk: milkOf(p), price: p.pricePaise ? rupees(p.pricePaise) : null, until: when(p.expiresAt),
      fat: p.fat ? `${p.fat} fat, ${p.direction === 'sell' ? 'seller' : 'buyer'} ne bataya` : null,
    };
  };
  const aloud = (m) => [m.name, m.distance, `${m.litres} ${m.milk}`, m.price, m.fat].filter(Boolean).join(', ');

  const blank = (cmd) => ({ command: cmd, readback: '', questions: [], ready: false, readOnly: false, warnings: [], conflicts: [], details: [] });
  const tell = (cmd, readback) => ({ ...blank(cmd), readback, readOnly: true });
  const save = (cmd, readback, details = []) => ({ ...blank(cmd), ready: true, readback, details });
  function ask(cmd, field, question, options = [], kind = undefined) {
    cmd.missing = [field];
    return { ...blank(cmd), questions: [{ field, question, options, ...(kind && { kind }) }] };
  }
  const askPlace = (cmd) => ask(cmd, 'place',
    cmd.noGps ? 'Aapki dukaan kis jagah par hai? Chuniye ya boliye.' : 'Aapki dukaan kahan hai? Phone ki location dijiye, ya jagah boliye.',
    LOCALITIES.map((l) => ({ value: l.name, label: l.name })), cmd.noGps ? undefined : 'place');

  // One of this business's posts: the only one that fits, or ask which.
  function pick(cmd, posts, none) {
    const chosen = posts.find((p) => p.id === cmd.postId) || (posts.length === 1 ? posts[0] : null);
    if (chosen) {
      cmd.postId = chosen.id;
      cmd.version = chosen.version;
      return { post: chosen };
    }
    if (!posts.length) return { reply: tell(cmd, none) };
    return { reply: ask(cmd, 'post', 'Kaunsi post?', posts.map((p) => ({ value: p.id, label: `${describe(p)}, ${litres(p.leftMl)} baaki` }))) };
  }

  const steps = {
    bazaar_info: (cmd) => tell(cmd, cmd.say),
    bazaar_which: (cmd) => ask(cmd, 'book', cmd.past === 'sell' ? 'Grahak ko diya ya Bazaar mein?' : 'Yeh grahak ke khate ka hai ya Bazaar ka?',
      [{ value: 'khata', label: 'Grahak ka khata' }, { value: 'bazaar', label: 'Bazaar' }]),
    bazaar_leave: (cmd) => save(cmd, 'Aapki sab Bazaar posts band hongi, aur jagah aur number ki ijazat hat jayegi. Khata waisa hi rahega.'),
    bazaar_place: (cmd) => (cmd.placed ? tell(cmd, 'Aapki jagah badal gayi.') : askPlace(cmd)),

    bazaar_post(cmd, member) {
      if (!store.place(member)) return askPlace(cmd);
      if (!mayTrade(member)) return tell(cmd, 'Post daalne ke liye Bazaar ka plan chahiye.');
      if (cmd.refused) return tell(cmd, 'Ijazat ke bina post nahi daal sakte. Aap Bazaar mein doodh dhoondh sakte hain.');
      if (!store.consented(member)) return ask(cmd, 'consent', 'Aapka number Bazaar ke members ko call ke liye milega. Theek hai?', YES_NO);
      if (!cmd.direction) return ask(cmd, 'direction', 'Doodh bechna hai ya kharidna hai?', [{ value: 'sell', label: 'Bechna hai' }, { value: 'buy', label: 'Kharidna hai' }]);
      if (!cmd.ml) return ask(cmd, 'ml', 'Kitne litre?', [], 'number');
      if (cmd.ml < 500 || cmd.ml > 2_000_000) return ask(cmd, 'ml', 'Doodh aadha litre se 2,000 litre tak ho sakta hai. Kitne litre?', [], 'number');
      if (!cmd.expiresAt) return ask(cmd, 'expiresAt', 'Kab tak? Jaise: kal subah aath baje.', [], 'text');
      if (cmd.expiresAt <= now() || cmd.expiresAt > now() + 48 * 3600_000) return ask(cmd, 'expiresAt', 'Samay agle 48 ghante ke andar ka hona chahiye. Kab tak?', [], 'text');
      const twin = ownPosts(member, (p) => p.status !== 'expired' && p.direction === cmd.direction && p.milk === (cmd.milk ?? null))[0];
      const kaam = cmd.direction === 'sell' ? 'bechna' : 'kharidna';
      const details = [['Kaam', `Doodh ${kaam}`], ['Doodh', litres(cmd.ml)]];
      if (cmd.milk) details.push(['Kiska', cmd.milk === 'cow' ? 'Gaay' : 'Bhains']);
      if (cmd.slot) details.push(['Kab ka', cmd.slot === 'morning' ? 'Subah' : 'Shaam']);
      if (cmd.fat) details.push(['Fat', `${cmd.fat} (aapne bataya)`]);
      if (cmd.pricePaise) details.push(['Rate', rupees(cmd.pricePaise)]);
      details.push(['Kab tak', when(cmd.expiresAt)]);
      return {
        ...save(cmd, `Bazaar mein: ${litres(cmd.ml)} ${milkOf(cmd)} ${kaam} hai, ${when(cmd.expiresAt)} tak${cmd.pricePaise ? `, ${rupees(cmd.pricePaise)}` : ''}.`, details),
        warnings: twin ? [`Aapki aisi ek post pehle se hai: ${describe(twin)}.`] : [],
      };
    },

    // cmd.matches: the posts just read out. cmd.focus: the one being talked about. The app sends both back.
    bazaar_find(cmd, member) {
      if (!store.place(member)) return askPlace(cmd);
      const all = search(member, cmd);
      if (cmd.page !== 'keep') {
        cmd.matches = all.filter((p) => !cmd.seen.includes(p.id)).slice(0, PAGE).map((p) => p.id);
        cmd.seen = [...cmd.seen, ...cmd.matches];
        cmd.focus = cmd.matches.length === 1 ? cmd.matches[0] : null;
        cmd.page = 'keep';
      }
      if (!cmd.matches.length) {
        const more = cmd.seen.length ? 'Aur koi' : 'Abhi koi';
        const who = cmd.direction === 'sell' ? 'bechne wala' : 'kharidne wala';
        if (cmd.km < 10) return ask(cmd, 'wider', `${more} ${who} 5 km mein nahi mila. 10 km tak dekhun?`, YES_NO);
        return ask(cmd, 'request', `${more} ${who} 10 km mein bhi nahi mila. Aapki post Bazaar mein daal dun?`, YES_NO);
      }
      const cards = cmd.matches.map((id) => all.find((p) => p.id === id)).filter(Boolean).map(card);
      const more = { value: 'more', label: 'Aur batao' };
      if (!cards.length) return ask(cmd, 'match', 'Yeh posts ab nahi hain. Aur dekhun?', [more]);
      const options = [...cards.map((m) => ({ value: m.id, label: `${m.name} ko phone` })), more];
      const focus = cards.find((m) => m.id === cmd.focus);
      return {
        ...ask(cmd, 'match', focus ? `${focus.name} ko phone lagaun?` : 'Kisko phone lagaun?', options),
        matches: cards, readback: focus ? `${aloud(focus)}.` : `${cards.map((m, i) => `${ORDINAL[i]}: ${aloud(m)}`).join('. ')}.`,
      };
    },

    bazaar_pickup(cmd, member) {
      const selling = cmd.direction === 'sell';
      const fits = ownPosts(member, (p) => p.direction === cmd.direction && (!cmd.milk || !p.milk || p.milk === cmd.milk));
      const { post, reply } = pick(cmd, fits, `Aapki ${selling ? 'bechne' : 'kharidne'} ki koi post khuli nahi hai. Grahak ka doodh ho to naam ke saath boliye.`);
      if (reply) return reply;
      if (cmd.all) cmd.ml = post.leftMl; // "sab bik gaya"
      if (!cmd.ml) return ask(cmd, 'ml', selling ? 'Kitne litre bika?' : 'Kitne litre mila?', [], 'number');
      const took = Math.min(cmd.ml, post.leftMl);
      const left = post.leftMl - took;
      const done = cmd.ml > post.leftMl ? `sirf ${litres(took)} baaki tha, utna hi likhenge` : `${litres(took)} ${selling ? 'bik gaya' : 'mil gaya'}`;
      return save(cmd, `Bazaar mein: ${done}. ${left ? `${litres(left)} baaki rahega.` : 'Post band ho jayegi.'}`,
        [['Post', describe(post)], [selling ? 'Bika' : 'Mila', litres(took)], ['Baaki', litres(left)]]);
    },

    bazaar_undo(cmd, member) {
      const last = cmd.pickup || store.lastPickup(member);
      if (!last) return tell(cmd, 'Bazaar mein aapki koi entry nahi mili jo wapas li ja sake.');
      cmd.pickup = { postId: last.postId, version: last.version, ml: last.ml };
      return save(cmd, `Bazaar mein: ${litres(last.ml)} wali entry wapas hogi.`, [['Post', describe(store.own(member, last.postId))]]);
    },

    bazaar_balance(cmd, member) {
      const posts = ownPosts(member, (p) => p.status !== 'expired');
      if (!posts.length) return tell(cmd, 'Bazaar mein aapki koi post khuli nahi hai.');
      const line = (p) => `${describe(p)}: ${litres(p.quantityMl - p.leftMl)} ${p.direction === 'sell' ? 'bika' : 'mila'}, ${litres(p.leftMl)} baaki${p.status === 'paused' ? ', ruki hui hai' : ''}`;
      return tell(cmd, `Bazaar mein: ${posts.map(line).join('. ')}.`);
    },

    bazaar_hold(cmd, member) {
      const from = { pause: ['open'], resume: ['paused'], close: ['open', 'paused'] }[cmd.kind];
      const { post, reply } = pick(cmd, ownPosts(member, (p) => from.includes(p.status) && (!cmd.milk || p.milk === cmd.milk)),
        cmd.kind === 'resume' ? 'Koi ruki hui post nahi hai.' : 'Bazaar mein aapki koi post khuli nahi hai.');
      const then = { pause: 'ruk jayegi. Kisi ko nahi dikhegi', resume: 'phir se chalu hogi', close: 'hamesha ke liye band hogi' }[cmd.kind];
      return reply || save(cmd, `Bazaar mein: ${describe(post)} ${then}.`);
    },

    bazaar_edit(cmd, member) {
      const { post, reply } = pick(cmd, ownPosts(member, (p) => p.status !== 'expired' && (!cmd.milk || p.milk === cmd.milk)), 'Bazaar mein aapki koi post khuli nahi hai.');
      if (reply) return reply;
      if (!cmd.ml && !cmd.pricePaise && !cmd.expiresAt) return ask(cmd, 'change', 'Kya badalna hai? Litre, rate ya samay boliye.', [], 'text');
      const rate = (p) => (p.pricePaise ? `, ${rupees(p.pricePaise)}` : '');
      const next = { ...post, quantityMl: cmd.ml ?? post.quantityMl, pricePaise: cmd.pricePaise ?? post.pricePaise, expiresAt: cmd.expiresAt ?? post.expiresAt };
      return save(cmd, `Bazaar mein: ab ${describe(next)}${rate(next)}.`, [['Pehle', describe(post) + rate(post)]]);
    },

    bazaar_unblock(cmd, member) {
      const blocked = store.blocked(member).map((id) => ({ value: id, label: identityStore.business(id)?.name || 'Purani dukaan' }));
      if (!blocked.length) return tell(cmd, 'Aapne kisi ko block nahi kiya hai.');
      const chosen = blocked.find((b) => b.value === cmd.business) || (blocked.length === 1 ? blocked[0] : null);
      if (!chosen) return ask(cmd, 'business', 'Kiska block hatana hai?', blocked);
      cmd.business = chosen.value;
      return save(cmd, `${chosen.label} ka block hatega.`);
    },

    // Block and report are about someone just read out.
    bazaar_block: (cmd) => aboutPoster(cmd, (name) => `${name} ko block karenge. Na unki post aapko dikhegi, na aapki unko.`),
    bazaar_report: (cmd) => aboutPoster(cmd, (name) => `${name} ki shikayat likhi jayegi: “${cmd.text}”.`),
  };
  function aboutPoster(cmd, readback) {
    const name = cmd.postId && identityStore.business(store.posterOf(cmd.postId))?.name;
    return name ? save(cmd, readback(name)) : tell(cmd, 'Pehle Bazaar mein dhoondhiye, phir boliye: pehle wale ko block karo.');
  }
  const OPEN_TO_ALL = new Set(['bazaar_info', 'bazaar_which', 'bazaar_leave']);
  function preview(command, member) {
    const cmd = { ...command, missing: [] };
    if (!OPEN_TO_ALL.has(cmd.intent) && store.suspended(member)) return tell(cmd, 'Aapka Bazaar abhi band hai. Khata chalta rahega.');
    return steps[cmd.intent](cmd, member);
  }
  const closing = (cmd, say) => tell({ ...cmd, intent: 'bazaar_info', missing: [], say }, say);

  // Reveals a number only now, after checking the post again.
  function call(cmd, postId, member) {
    if (!mayTrade(member)) return closing(cmd, 'Number dekhne ke liye Bazaar ka plan chahiye.');
    const at = { ...cmd, focus: postId };
    try {
      if (!search(member, { ...cmd, km: 10 }).some((p) => p.id === postId)) throw new BazaarError('GONE', 'Yeh post ab nahi hai.');
      const post = store.call(member, postId);
      const who = contact(post);
      const number = who.phone.replace(/^\+91(?=\d{10}$)/, '');
      at.missing = ['match'];
      return {
        ...blank(at), matches: [card(post)], call: { name: who.name, phone: who.phone, label: number },
        readback: `${who.name} ka number ${number.split('').join(' ')}. Button dabakar phone lagaiye.`,
        questions: [{ field: 'match', question: 'Baat na bane to boliye: agla batao.', soft: true,
          options: [{ value: 'next', label: 'Nahi bani, agla batao' }, { value: 'done', label: 'Baat ho gayi' }] }],
      };
    } catch (error) {
      if (!(error instanceof BazaarError)) throw error;
      if (error.code !== 'GONE') return closing(cmd, error.message);
      const shown = preview(advance(at), member);
      return { ...shown, readback: `${error.message} ${shown.readback}`.trim() };
    }
  }
  function advance(cmd) {
    const next = cmd.matches[cmd.matches.indexOf(cmd.focus) + 1];
    return next && cmd.focus ? { ...cmd, focus: next } : { ...cmd, page: 'next' };
  }

  // What the person meant about the matches on screen. null: it was something else.
  function aboutMatch(cmd, value, spoken, member) {
    if (value === 'more') return preview({ ...cmd, page: 'next' }, member);
    if (value === 'next') return preview(advance(cmd), member);
    if (value === 'done') return closing(cmd, 'Badhiya. Doodh mil jaye ya bik jaye to mujhe litre bata dijiye.');
    if (spoken == null) return cmd.matches.includes(value) ? call(cmd, value, member) : null;
    const at = ordinal(spoken);
    const target = at >= 0 ? cmd.matches[at] : cmd.focus || (cmd.matches.length === 1 ? cmd.matches[0] : null);
    if (target && said(spoken, /\bblo[ck]/)) return preview({ ...cmd, intent: 'bazaar_block', text: spoken, postId: target }, member);
    if (target && said(spoken, /\b(?:report|riport|sikayat|shikayat)/)) return preview({ ...cmd, intent: 'bazaar_report', text: spoken, postId: target }, member);
    if (said(spoken, /\baur (?:bata|dika|log|koi)/)) return preview({ ...cmd, page: 'next' }, member);
    if (said(spoken, /\b(?:agl[aei]|busy|biji|bisi|next)\b|nahi ban|katam|nahi uta/)) return preview(advance(cmd), member);
    if (said(spoken, /\b(?:bat ho ga|bat ban ga|ban gai|ho gai|pakka|done)/)) return aboutMatch(cmd, 'done', null, member);
    if (words(spoken).length <= 8 && target && (at >= 0 || isYes(spoken) || said(spoken, /\b(?:fon|call|kol|number|nambar|lagao|laga do)\b/))) return call(cmd, target, member);
    if (isNo(spoken) && words(spoken).length <= 2) return closing(cmd, 'Theek hai.');
    return null;
  }

  // Each returns the next command, or null when the answer was not understood.
  const lone = (text) => { const { sk } = normalise(text); return sk.length ? numAt(sk, 0) : null; };
  const yesOrNo = ({ value, spoken }) => (value === 'yes' || (spoken != null && isYes(spoken)) ? true : value === 'no' || (spoken != null && isNo(spoken)) ? false : null);
  const answers = {
    place(cmd, { value, spoken, member }) {
      const place = placeFrom(value, spoken);
      if (!place) return spoken == null ? { ...cmd, noGps: true } : null;
      store.setPlace(member, place);
      return { ...cmd, placed: true };
    },
    consent(cmd, a) {
      const agreed = yesOrNo(a);
      if (agreed) store.consent(a.member);
      return agreed === null ? null : { ...cmd, refused: !agreed };
    },
    direction(cmd, { value, text }) {
      const direction = ['buy', 'sell'].includes(value) ? value : said(text, /\b(?:bec|bik)/) ? 'sell' : said(text, /\b(?:karid|len|cahi)/) ? 'buy' : null;
      return direction && { ...cmd, direction };
    },
    ml(cmd, { text, details }) {
      const ml = details.ml ?? Math.round((lone(text) ?? 0) * 1000);
      return ml ? { ...cmd, ml } : null;
    },
    expiresAt(cmd, { text, details }) {
      const at = details.expiresAt ?? (lone(text) === null ? null : milkDetails(`${text} baje`, now()).expiresAt);
      return at && { ...cmd, expiresAt: at };
    },
    change: (cmd, { details: { ml, pricePaise, expiresAt } }) => (ml || pricePaise || expiresAt ? { ...cmd, ml, pricePaise, expiresAt } : null),
    wider(cmd, a) {
      const agreed = yesOrNo(a);
      return agreed === null ? null : agreed ? { ...cmd, km: 10, page: 'next' } : { ...cmd, intent: 'bazaar_info', say: 'Theek hai.' };
    },
    request(cmd, a) {
      const agreed = yesOrNo(a);
      if (!agreed) return agreed === null ? null : { ...cmd, intent: 'bazaar_info', say: 'Theek hai.' };
      return { text: cmd.text, intent: 'bazaar_post', customer: null, missing: [], operationId: cmd.operationId, direction: cmd.direction === 'sell' ? 'buy' : 'sell', milk: cmd.milk, ml: cmd.ml };
    },
    business(cmd, { value, spoken, member }) {
      if (spoken == null) return { ...cmd, business: value };
      const known = store.blocked(member).map((id) => ({ id, name: identityStore.business(id)?.name || '' }));
      const { customer } = matchCustomer(words(spoken), known);
      return customer && { ...cmd, business: customer.id };
    },
    post(cmd, { value, spoken, text, details, member }) {
      const offered = (preview(cmd, member).questions[0]?.options || []).map((o) => store.own(member, o.value));
      if (spoken == null) return offered.some((p) => p.id === value) ? { ...cmd, postId: value } : null;
      const at = details.ml ? -1 : ordinal(spoken);
      if (at >= 0) return offered[at] ? { ...cmd, postId: offered[at].id } : null;
      const fits = offered.filter((p) => (!details.ml || p.quantityMl === details.ml) && (!details.milk || p.milk === details.milk)
        && (!said(text, /\bbec/) || p.direction === 'sell') && (!said(text, /\bkarid/) || p.direction === 'buy'));
      return fits.length === 1 ? { ...cmd, postId: fits[0].id } : null;
    },
  };

  const saves = {
    bazaar_post(cmd, member) {
      if (!mayTrade(member)) throw new BazaarError('NO_PLAN', 'Post daalne ke liye Bazaar ka plan chahiye.');
      store.create(member, { ...cmd, quantityMl: cmd.ml });
      return { message: 'Bazaar mein post lag gayi.', search: { direction: cmd.direction === 'sell' ? 'buy' : 'sell', milk: cmd.milk ?? null } };
    },
    bazaar_pickup(cmd, member) {
      const { leftMl } = store.pickup(member, { postId: cmd.postId, version: cmd.version, ml: cmd.ml });
      return { message: `Bazaar mein likh diya. ${leftMl ? `${litres(leftMl)} baaki.` : 'Post poori ho gayi.'}` };
    },
    bazaar_undo: (cmd, member) => ({ message: `Wapas le liya. ${litres(store.undoPickup(member, cmd.pickup).leftMl)} baaki.` }),
    bazaar_hold(cmd, member) {
      store.hold(member, { postId: cmd.postId, version: cmd.version, kind: cmd.kind });
      return { message: { pause: 'Post rok di.', resume: 'Post phir se chalu hai.', close: 'Post band kar di.' }[cmd.kind] };
    },
    bazaar_edit(cmd, member) {
      store.edit(member, { postId: cmd.postId, version: cmd.version, quantityMl: cmd.ml, pricePaise: cmd.pricePaise, expiresAt: cmd.expiresAt });
      return { message: 'Post badal di.' };
    },
    bazaar_block(cmd, member) { store.block(member, store.posterOf(cmd.postId)); return { message: 'Block kar diya.' }; },
    bazaar_unblock(cmd, member) { store.unblock(member, cmd.business); return { message: 'Block hata diya.' }; },
    bazaar_report(cmd, member) { store.report(member, { postId: cmd.postId, text: cmd.text }); return { message: 'Shikayat likh li. Hum dekhenge.' }; },
    bazaar_leave(_cmd, member) { store.leave(member); return { message: 'Bazaar chhod diya. Khata waisa hi hai.' }; },
  };

  const signed = (req, shown) => ({ ...shown, command: draftProofs.sign(shown.command, req.sessionToken) });
  function understand(req, text) {
    const { member } = req;
    if (!text || parseFamily(text)) return null;
    const db = resolveDairy(member.businessId);
    let command = parseBazaar(text, { customers: db.prepare('SELECT id, name FROM customers').all(), openPosts: ownPosts(member), now: now() });
    if (!command && isBareUndo(text)) {
      // "Wapas lo" fits both books: the newer save wins.
      const last = store.lastPickup(member);
      const khata = db.prepare('SELECT at FROM audit WHERE actor = ? ORDER BY id DESC LIMIT 1').get(member.name);
      if (!last || (khata && Date.parse(`${khata.at.replace(' ', 'T')}Z`) > last.at)) return null;
      command = { text, intent: 'bazaar_undo', customer: null, missing: [], pickup: null };
    }
    return command && { ...command, operationId: randomUUID() };
  }
  // Hands the sentence to the khata's own voice routes, as if it had gone there first.
  const toKhata = (req, text, next) => { req.url = '/api/parse'; req.body = { text }; next('router'); };
  const open = (req, res, next) => {
    if (!String(req.body?.command?.intent).startsWith('bazaar_')) return next('router');
    req.draft = draftProofs.open(req.body.command, req.sessionToken);
    if (!req.draft) return res.status(409).json({ ok: false, error: 'Samay khatam ho gaya. Dobara boliye.' });
    next();
  };

  router.post('/api/parse', (req, res, next) => {
    const command = understand(req, String(req.body?.text || '').trim().slice(0, 500));
    if (!command) return next('router');
    res.json(signed(req, preview(command, req.member)));
  });

  router.post('/api/answer', open, (req, res, next) => {
    const { draft: cmd, member } = req;
    const { field, value, spoken } = req.body;
    if (!cmd.missing.includes(field)) return res.json(signed(req, preview(cmd, member)));
    const text = String(spoken ?? value ?? '').trim().slice(0, 500);
    let shown = null;
    if (field === 'match') shown = aboutMatch(cmd, value, spoken, member);
    else if (field === 'book') {
      const book = value ?? (said(spoken, /\b(?:bajar|mandi|market)\b/) ? 'bazaar' : said(spoken, /\b(?:grahak|kat[ae]|customer)/) ? 'khata' : null);
      if (book === 'khata') return toKhata(req, cmd.text, next);
      if (book === 'bazaar') shown = preview({ ...cmd.then, operationId: cmd.operationId }, member);
    } else {
      const then = answers[field](cmd, { value, spoken, text, details: milkDetails(text, now()), member });
      shown = then && preview(then, member);
    }
    if (shown) return res.json(signed(req, shown));
    // A longer reply that answers nothing is a new instruction, for the Bazaar or the khata.
    if (spoken != null && words(text).length > 3) {
      const command = understand(req, text);
      return command ? res.json(signed(req, preview(command, member))) : toKhata(req, text, next);
    }
    res.json({ ...signed(req, preview(cmd, member)), unresolved: text });
  });

  router.post('/api/commit', open, (req, res) => {
    const { draft: cmd, member } = req;
    if (cmd.missing.length || !saves[cmd.intent]) return res.status(400).json({ ok: false, error: 'Kuch details baaki hain.' });
    try {
      const { search: after, ...out } = saveOnce(store.db, cmd, () => ({ ok: true, ...saves[cmd.intent](cmd, member) }));
      // A new post: read out who is already on the other side.
      if (after && search(member, after).length) {
        out.next = signed(req, preview({ text: '', intent: 'bazaar_find', customer: null, ml: null, km: 5, seen: [], matches: [], focus: null, ...after }, member));
      }
      res.status(out.ok ? 200 : 400).json(out);
    } catch (error) {
      if (!(error instanceof BazaarError)) throw error;
      if (error.code !== 'STALE') return res.status(400).json({ ok: false, error: error.message });
      // Someone else in the family saved first: read out the new balance and ask again.
      const shown = signed(req, preview(cmd, member));
      res.status(409).json({ ok: false, error: error.message, preview: { ...shown, readback: `${error.message} ${shown.readback}` } });
    }
  });
  return router;
}
```

- [ ] **Step 6: Connect it, and answer politely in the open demo.**

`server/index.js`:

````diff
@@ -6,4 +6,7 @@
 import { createBusinessDbResolver } from './business-db.js';
 import { createFamilyVoice } from './family-voice.js';
+import { createBazaarStore } from './bazaar.js';
+import { createBazaarVoice } from './bazaar-voice.js';
+import { parseBazaar } from './voice-router.js';
 import { createIdentityStore, dairyName } from './identity.js';
 import { createPhoneVerifier, createTestVerifier } from './phone-verifier.js';
@@ -88,4 +91,8 @@
     if (!text) return res.status(400).json({ error: 'Kuch boliye.' });
     const customers = customersLite();
+    if (!privateMember && parseBazaar(text, { customers, now: Date.now() })) {
+      return res.json({ command: { text, intent: 'bazaar_info', missing: [], customer: null }, readback: 'Bazaar ke liye login kijiye.',
+        questions: [], ready: false, readOnly: true, warnings: [], conflicts: [] });
+    }
     let cmd = parseCommand(text, { customers, today: today() });
     // Not understood by the rules, or they could not tell which customer it is about: ask Sarvam AI
@@ -476,5 +483,5 @@
 const safeJson = (s) => { try { return JSON.parse(s); } catch { return { text: s }; } };
 
-export function createPrivateApp({ identityStore, resolveDairy, phoneVerifier, receiptShares, secureCookies = true, rephrase, now }) {
+export function createPrivateApp({ identityStore, resolveDairy, phoneVerifier, receiptShares, bazaar, secureCookies = true, rephrase, now }) {
   const app = express();
   app.set('trust proxy', 1);
@@ -485,4 +492,5 @@
   const applications = new WeakMap();
   const draftProofs = createDraftProofs();
+  if (bazaar) app.use(createBazaarVoice({ store: bazaar, identityStore, draftProofs, resolveDairy, now }));
   app.use(createFamilyVoice({ identityStore, draftProofs, resolveDairy }));
   app.use((req, res, next) => {
@@ -509,13 +517,14 @@
   const central = new DatabaseSync(path.join(root,'identity.sqlite'));
   const resolver = createBusinessDbResolver(path.join(root,'businesses'));
+  const market = new DatabaseSync(path.join(root,'bazaar.sqlite'));
   const {createReceiptShares} = await import('./receipt-shares.js');
   const app = createPrivateApp({
     identityStore:createIdentityStore(central), resolveDairy:id => resolver.resolve(id),
-    phoneVerifier, receiptShares:createReceiptShares(central), secureCookies: !testCode,
+    phoneVerifier, receiptShares:createReceiptShares(central), bazaar:createBazaarStore(market), secureCookies: !testCode,
   });
   const server = app.listen(PORT, testCode ? '127.0.0.1' : '0.0.0.0', () => {
     console.log('Private dairy service listening on port ' + PORT + (testCode ? ' (test SMS code, this computer only)' : ''));
   });
-  const shutdown = () => server.close(() => { resolver.close(); central.close(); });
+  const shutdown = () => server.close(() => { resolver.close(); market.close(); central.close(); });
   process.once('SIGTERM', shutdown);
   process.once('SIGINT', shutdown);
````

- [ ] **Step 7: See them pass**

Run: `node --test test/bazaar-voice.test.js` then `npm test`
Expected: all pass, then no failures.

- [ ] **Step 8: Commit**

```bash
git add server/bazaar-voice.js server/localities.json server/identity.js server/index.js test/bazaar-voice.test.js
git commit -m "Post, find, call and record Bazaar milk by voice" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: The screen

**Files:**
- Modify: `web/src/lib/types.ts`, `web/src/components/Understood.tsx`, `web/src/screens/Speak.tsx`, `web/src/styles.css`

**Interfaces:**
- Consumes: the preview additions from Task 3.

- [ ] **Step 1: Add the types.**

`web/src/lib/types.ts`:

````diff
@@ -6,5 +6,7 @@
   | 'cancel' | 'undo_last' | 'fix_payment' | 'stop' | 'restart' | 'update_customer' | 'query_customer'
   | 'query_customers' | 'query_list' | 'ask_ai' | 'finalize_bill'
-  | 'family_add' | 'family_remove' | 'family_logout';
+  | 'family_add' | 'family_remove' | 'family_logout'
+  | 'bazaar_info' | 'bazaar_which' | 'bazaar_post' | 'bazaar_find' | 'bazaar_pickup' | 'bazaar_undo' | 'bazaar_balance' | 'bazaar_hold'
+  | 'bazaar_edit' | 'bazaar_place' | 'bazaar_block' | 'bazaar_unblock' | 'bazaar_report' | 'bazaar_leave';
 
 export interface Command {
@@ -62,5 +64,5 @@
   question: string;
   options: { value: string | number; label: string }[];
-  kind?: 'select' | 'number' | 'text' | 'date';
+  kind?: 'select' | 'number' | 'text' | 'date' | 'place';
   soft?: boolean;
 }
@@ -103,5 +105,12 @@
 export interface PendingRow { id: number; name: string; phone?: string; due: number; running: number; balance: number; lastMonth: string; reminder?: string; waLink?: string | null }
 
+/** One Bazaar post as others see it. The server never sends coordinates, and a number only in `call`. */
+export interface Match { id: string; name: string; locality: string; distance: string; litres: string; milk: string; price: string | null; until: string; fat: string | null }
+
 export interface Preview {
+  /** Bazaar: what will be saved, already in words. */
+  details?: [string, string][];
+  matches?: Match[];
+  call?: { name: string; phone: string; label: string };
   command: Command;
   readback: string;
@@ -130,4 +139,6 @@
   ok: boolean; message?: string; error?: string; conflicts?: Conflict[];
   preview?: Preview;
+  /** A new Bazaar post: who is already on the other side. */
+  next?: Preview;
   /** The save's entry in the family log: "Wapas lo" takes back exactly what it did. */
   undo?: { audit?: number; events: number[]; payments: number[] };
````

- [ ] **Step 2: Show matches, the call button and the location button.**

`web/src/components/Understood.tsx`:

````diff
@@ -2,5 +2,5 @@
 import { Button } from '@/components/ui/button';
 import {
-  Ban, CalendarOff, CalendarCheck, Check, CircleAlert, Contact, PenLine, Send, Sparkles, Truck, IndianRupee, LogOut, Mic, MilkOff, PackagePlus, ReceiptText, Repeat, Sunrise, Tag, TriangleAlert, Undo2, UserCheck, UserMinus, UserPlus, Users, Wallet, HelpCircle,
+  Ban, CalendarOff, MapPin, Phone, Store, CalendarCheck, Check, CircleAlert, Contact, PenLine, Send, Sparkles, Truck, IndianRupee, LogOut, Mic, MilkOff, PackagePlus, ReceiptText, Repeat, Sunrise, Tag, TriangleAlert, Undo2, UserCheck, UserMinus, UserPlus, Users, Wallet, HelpCircle,
 } from 'lucide-react';
 import { addDays, fmtDate, fmtDateList, fmtSpan, qtyLabel, qtyShort, rs, slotLabel } from '../lib/format';
@@ -42,4 +42,18 @@
   family_remove: { label: 'App se hatana', icon: UserMinus },
   family_logout: { label: 'Sab phone se logout', icon: LogOut },
+  bazaar_info: { label: 'Bazaar', icon: Store },
+  bazaar_which: { label: 'Khata ya Bazaar?', icon: HelpCircle },
+  bazaar_post: { label: 'Bazaar mein post', icon: Store },
+  bazaar_find: { label: 'Bazaar mein paas ke log', icon: Store },
+  bazaar_pickup: { label: 'Bazaar ka doodh', icon: Store },
+  bazaar_undo: { label: 'Bazaar ki entry wapas', icon: Undo2 },
+  bazaar_balance: { label: 'Aapki Bazaar posts', icon: Store },
+  bazaar_hold: { label: 'Aapki Bazaar post', icon: Store },
+  bazaar_edit: { label: 'Bazaar post badalna', icon: PenLine },
+  bazaar_place: { label: 'Aapki jagah', icon: MapPin },
+  bazaar_block: { label: 'Block karna', icon: Ban },
+  bazaar_unblock: { label: 'Block hatana', icon: Undo2 },
+  bazaar_report: { label: 'Shikayat', icon: TriangleAlert },
+  bazaar_leave: { label: 'Bazaar chhodna', icon: LogOut },
   unknown: { label: 'Samajh nahi aaya', icon: HelpCircle },
 };
@@ -112,5 +126,5 @@
   const q = p.questions.find((x) => !x.soft) || p.questions[0];
   const canSave = p.ready && !p.readOnly && p.conflicts.length === 0;
-  const list = facts(c);
+  const list = p.details || facts(c);
   // "Sabko receipt bhej do" opens the one-by-one sending straight away; "haan" to the question does too.
   const [sending, setSending] = useState(Boolean(c.send));
@@ -132,4 +146,19 @@
 
       {p.unresolved && <div className="note warn"><CircleAlert />“{p.unresolved}” se jawab nahi mila. Neeche se chuniye ya dobara boliye.</div>}
+      {p.matches && (
+        <ul className="dues matches" aria-label="Bazaar mein mile log">
+          {p.matches.map((m) => (
+            <li key={m.id}>
+              <div>
+                <strong>{m.name}</strong>
+                <div className="faint small">{m.locality}, {m.distance}</div>
+                <div className="faint small">{m.until} tak{m.fat ? `. ${m.fat}` : ''}</div>
+              </div>
+              <div className="num">{m.litres}<div className="faint small">{[m.milk, m.price].filter(Boolean).join(', ')}</div></div>
+            </li>
+          ))}
+        </ul>
+      )}
+      {p.call && <Button asChild variant="success" size="lg" className="call-btn"><a href={`tel:${p.call.phone}`}><Phone />{p.call.name} ko phone lagaiye, {p.call.label}</a></Button>}
       {q && <Ask q={q} onAnswer={onAnswer} />}
       {p.warnings.map((w) => <div className="note warn" key={w}><TriangleAlert />{w}</div>)}
@@ -262,4 +291,14 @@
 }
 
+// The app's only use of the phone's location: "lat,lng,accuracy in metres", or "denied".
+function locate(done: (value: string) => void) {
+  if (!navigator.geolocation) { done('denied'); return; }
+  navigator.geolocation.getCurrentPosition(
+    ({ coords }) => done(`${coords.latitude},${coords.longitude},${Math.round(coords.accuracy)}`),
+    () => done('denied'),
+    { enableHighAccuracy: true, timeout: 15_000, maximumAge: 300_000 },
+  );
+}
+
 function Ask({ q, onAnswer }: { q: Question; onAnswer: Props['onAnswer'] }) {
   const [v, setV] = useState('');
@@ -268,4 +307,5 @@
     <div className="ask-block">
       <p>{q.question}</p>
+      {q.kind === 'place' && <Button onClick={() => locate((v) => onAnswer('place', v))}><MapPin />Phone ki location dijiye</Button>}
       {q.kind === 'select' ? (
         <select className="field" defaultValue="" onChange={(e) => e.target.value && onAnswer(q.field, e.target.value)} aria-label={q.question}>
````

- [ ] **Step 3: Follow the conversation.**

`web/src/screens/Speak.tsx`:

````diff
@@ -18,4 +18,5 @@
   'Sabka hisaab kar do',
   'Sabko receipt bhej do',
+  '20 litre doodh bechna hai, kal subah aath baje tak',
   'Amit ka 1000 wala payment cancel karo',
   'रमेश को आधा लीटर कंपनसेशन दिया',
@@ -90,5 +91,5 @@
     else if (canSave) say += ' Sahi hai?';
     speak(say, () => {
-      if (!handsFree.current || !canListen) return;
+      if (!handsFree.current || !canListen || p.call) return; // the phone call needs the mic now
       if (q) voice.listen(heard((t) => answerSpoken(q.field, t)));
       else if (canSave) voice.listen(heard(confirmSpoken));
@@ -164,6 +165,6 @@
         // A misheard name or date can be taken back in one tap. The record is voided, never erased.
         notify(msg, 'ok', undo ? { label: 'Wapas lo', run: () => takeBack(undo, taskId) } : undefined);
-        clear();
-        speak(msg);
+        if (out.next) show({ ...out.next, readback: `${msg} ${out.next.readback}` });
+        else { clear(); speak(msg); }
         refresh();
       } else if (out.preview) {
@@ -223,5 +224,6 @@
     const q = preview?.questions.find((x) => !x.soft);
     // A short reply while a question is open answers it; anything longer is a new instruction.
-    if (q && v.split(/\s+/).length <= 3) answerSpoken(q.field, v); else send(v);
+    // The match list takes any reply: "pehle wale ko phone lagao" needs to know who was first.
+    if (q && (q.field === 'match' || v.split(/\s+/).length <= 3)) answerSpoken(q.field, v); else send(v);
   }
 
````

- [ ] **Step 4: Style it.**

`web/src/styles.css`:

````diff
@@ -899,2 +899,7 @@
 
 } /* end @layer app */
+
+/* Bazaar matches: two columns, and one call button big enough for a thumb. */
+.matches li { grid-template-columns: 1fr auto; }
+.matches .num { color: var(--ink); font-size: 1.05rem; text-align: right; }
+.call-btn { width: 100%; min-height: 56px; margin-top: 14px; white-space: normal; height: auto; }
````

- [ ] **Step 5: Check**

Run: `npm run typecheck && npm run build`
Expected: both finish without errors.

- [ ] **Step 6: Try it in a browser at 390 px wide**

Start with `PRIVATE_MODE=true`, `TEST_SMS_CODE` set and a temporary `PRIVATE_DATA_DIR`, on localhost. Type instead of speaking, and confirm:
1. Asha signs in and says "20 litre gaay ka doodh bechna hai kal subah aath baje tak". The location question appears. Refuse location: the place list appears. Pick one, agree, save.
2. Sign in as Bina, with a place nearby. Post "15 litre doodh chahiye kal subah aath baje tak". Asha Dairy appears at once, with no number on the card.
3. "Pehle wale ko phone lagao" shows the number and a button whose link starts `tel:+91`.
4. "Nahi bani agla batao", "aath litre bik gaya", "wapas lo" and "meri post rok do" each read back correctly.
5. A khata payment and a bill still work. The console has no errors.

- [ ] **Step 7: Commit**

```bash
git add web
git commit -m "Match list, call button and location on the voice screen" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: Complaints, documents and the two-phone rehearsal

**Files:**
- Create: `scripts/bazaar-admin.js`
- Modify: `Dockerfile`, `README.md`
- Test: `test/bazaar-admin.test.js`

**Interfaces:**
- Consumes: `reports`, `suspend`, `suspended` from Task 1; `identityStore.business` from Task 3.

- [ ] **Step 1: Write the test.**

`test/bazaar-admin.test.js`:

```js
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createBazaarStore } from '../server/bazaar.js';
import { createIdentityStore } from '../server/identity.js';

test('the admin script lists reports, suspends and restores a business', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'doodh-admin-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const central = new DatabaseSync(path.join(root, 'identity.sqlite'));
  const market = new DatabaseSync(path.join(root, 'bazaar.sqlite'));
  const identity = createIdentityStore(central);
  const bazaar = createBazaarStore(market);
  const owner = (phone, shopName) => identity.signInVerifiedOwner(phone, { name: shopName, locality: 'Dehradun', shopName }).member;
  const [asha, bina] = [owner('+919876543210', 'Asha Dairy'), owner('+919876543211', 'Bina Chai')];
  bazaar.setPlace(asha, { lat: 30, lng: 78 });
  bazaar.consent(asha);
  const post = bazaar.create(asha, { direction: 'sell', quantityMl: 5000, expiresAt: Date.now() + 3600_000 });
  bazaar.report(bina, { postId: post.id, text: 'paani mila hua' });
  market.close();
  central.close();
  const run = (...args) => spawnSync(process.execPath, ['scripts/bazaar-admin.js', ...args], { encoding: 'utf8', env: { ...process.env, PRIVATE_DATA_DIR: root } });
  assert.match(run('reports').stdout, new RegExp(`Bina Chai reported Asha Dairy \\(${asha.businessId}\\): paani mila hua`));
  assert.match(run('suspend', asha.businessId).stdout, /Asha Dairy: suspended/);
  assert.match(run('reports').stdout, /\[suspended\]/);
  assert.match(run('restore', asha.businessId).stdout, /restored/);
  assert.equal(run('suspend', 'nobody').status, 1);
  assert.equal(run().status, 1);
});
```

- [ ] **Step 2: See it fail**

Run: `node --test test/bazaar-admin.test.js`
Expected: FAIL, the script does not exist.

- [ ] **Step 3: Write the script.**

`scripts/bazaar-admin.js`:

```js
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
```

- [ ] **Step 4: Ship the script and describe the Bazaar.**

`Dockerfile`:

````diff
@@ -15,4 +15,5 @@
 RUN npm ci --omit=dev && npm cache clean --force
 COPY server ./server
+COPY scripts ./scripts
 COPY --from=web /app/dist ./dist
 RUN mkdir -p /data && chown -R node:node /data
````

`README.md`:

````diff
@@ -82,4 +82,16 @@
 Family members share one khata. The owner says "Parivaar mein Suresh ko jodo" and gives the phone number; Suresh signs in with that number within 7 days. "Suresh ko app se hatao" ends that access at once, and "sab phone se logout karo" signs a person out everywhere.
 
+### Doodh Bazaar
+
+Signed-in businesses buy and sell milk from the same mic: "20 litre doodh bechna hai, kal subah aath baje tak", "kaun doodh bech raha hai", "aath litre bik gaya", "meri post rok do". Posts live in `bazaar.sqlite` beside `identity.sqlite`, never in a dairy's khata. Back up both. The phone's location works only over HTTPS or on localhost. Without it the owner picks from `server/localities.json`; check those places on a map before launch.
+
+Complaints ("iski report karo") are reviewed by hand:
+
+```bash
+node scripts/bazaar-admin.js reports
+node scripts/bazaar-admin.js suspend <business id>
+node scripts/bazaar-admin.js restore <business id>
+```
+
 ### The live link (Vercel)
 
````

- [ ] **Step 5: Run everything**

Run: `npm test && npm run typecheck && npm run build`
Expected: 157 tests, 0 failures; both others finish without errors.

- [ ] **Step 6: Commit**

```bash
git add scripts/bazaar-admin.js test/bazaar-admin.test.js Dockerfile README.md
git commit -m "Review Bazaar reports and suspend a business from the command line" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

- [ ] **Step 7: Rehearse on two phones (needs the owner)**

Needs the owner's Twilio account and an HTTPS address. Speak every line of spec section 8, steps 1 to 3, on two phones. Write down each tap that was needed and each sentence that was misheard. If those are not ready, report this step as **not done**.
