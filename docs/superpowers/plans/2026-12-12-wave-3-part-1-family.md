# Wave 3 Part 1: Safe Saves, Sign-in and Family Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A voice save counts once even on a bad network, a new user needs one SMS code, and an owner can add or remove family members by voice.

**Architecture:** Every understood instruction gets an ID, and the khata stores that ID with the save in one transaction. The central identity database gains sign-in tickets, SMS counts and invitations. Family sentences are handled by their own router, mounted before the khata's voice routes, so `parser.js` stays khata only.

**Tech Stack:** Node 24, Express 4, `node:sqlite`, `node:test`, React 19, TypeScript 5.9, Vite. No new dependencies.

**Spec:** [wave-3-bazaar-spec.md](../../wave-3-bazaar-spec.md), sections 2, 5, 6 and step 1 of section 8. The Bazaar (sections 3 and 4) gets its own plan after this one ships.

## Global Constraints

- Litres everywhere. Khata wording, bills and receipts do not change.
- Anything that changes the khata or family access is read back, then saved only after "haan".
- Spoken text is Hinglish in Latin script, like the rest of the app.
- Only an owner can add or remove people, and an owner cannot be removed.
- One phone number belongs to one business.
- A sign-in ticket lasts ten minutes. An invitation lasts 7 days.
- Five SMS codes per number per day, on top of the current limits. The count survives a restart.
- The fixed test SMS code works only when the server listens on localhost.
- The business ID always comes from the session, never from the request body.

## Review Focus

1. Two family members with the same name: removal must ask which one, never guess. (Task 4)
2. A household called "Sharma Parivaar": milk and money sentences must stay in the khata. (Task 4)
3. Retrying a draft that was changed after it was saved: refuse it, do not return the old result. (Task 1)
4. A removed member's phone still showing the khata: the next request must be refused. (Tasks 2 and 4)
5. A missing name during registration: must not use up the ticket and force a new SMS. (Task 2)

## File Map

| File | Change |
| --- | --- |
| `server/save-once.js` | New. Runs a save once per instruction ID. |
| `server/db.js` | `saves` table; `tx` can be nested. |
| `server/identity.js` | Tickets, SMS count, invitations, removal, sign out everywhere, `dairyName`. |
| `server/session-http.js` | `/auth/register`, `/auth/join`, daily SMS limit. |
| `server/phone-verifier.js` | `createTestVerifier` for one-computer testing. |
| `server/family-voice.js` | New. Understands and runs family sentences. |
| `server/index.js`, `server/receipt-shares.js` | Wiring; one dairy name on every receipt. |
| `web/src/...` | Resend after a lost reply, four-step sign-in, family card labels. |

---

### Task 0: Save the current work

All Wave 3 work is uncommitted on `main`. Commit it on a branch so each later task is a clean change.

- [ ] **Step 1: Check the starting point**

Run: `npm test` and `npm run typecheck`
Expected: 110 tests pass, no type errors.

- [ ] **Step 2: Check that no secret is about to be committed**

Run: `git status --short` and `git diff .gitignore .env.example`
Expected: no `.env`, `.db` or `.sqlite` file is listed.

- [ ] **Step 3: Branch and commit**

```bash
git switch -c wave-3
git add -A
git commit -m "Wave 3 base: private khata per dairy, receipt sharing, Bazaar store, spec and plan"
```

---

### Task 1: A save counts once

**Files:**
- Create: `server/save-once.js`
- Modify: `server/db.js`, `server/index.js`, `web/src/lib/api.ts`, `web/src/screens/Speak.tsx`
- Test: `test/save-once.test.js`

**Interfaces:**
- Produces: `saveOnce(db, command, run)`, where `run()` returns `{ ok, ... }`. It returns the first successful result for `command.operationId`. `tx(db, fn)` may now be called inside another `tx`. `NoAnswer` is the error `api()` throws when no reply arrives.

- [ ] **Step 1: Write the failing test** in `test/save-once.test.js`

```js
import assert from 'node:assert/strict';
import test from 'node:test';
import { openDb, tx } from '../server/db.js';
import { saveOnce } from '../server/save-once.js';
import { useTestDairy } from './helpers/test-dairy.js';

const dairy = useTestDairy({ rephrase: null });
const { db } = dairy;
const post = async (path, body) => {
  const res = await fetch(dairy.base + '/api' + path, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  return { status: res.status, data: await res.json() };
};
const payments = () => db.prepare('SELECT count(*) AS n FROM payments').get().n;

test('a payment sent again after a lost reply counts once and keeps its undo', async () => {
  const before = payments();
  let draft = (await post('/parse', { text: 'Ramesh ne 350 rupaye diye' })).data;
  const { operationId } = draft.command;
  assert.match(operationId, /^[0-9a-f-]{36}$/);
  draft = (await post('/answer', { command: draft.command, field: 'mode', value: 'upi' })).data;
  assert.equal(draft.command.operationId, operationId);
  const first = await post('/commit', { command: draft.command });
  const again = await post('/commit', { command: draft.command });
  assert.equal(first.status, 200, JSON.stringify(first.data));
  assert.deepEqual(again, first);
  assert.equal(payments(), before + 1);
  const changed = await post('/commit', { command: { ...draft.command, amount: 999 } });
  assert.equal(changed.status, 400);
  assert.equal(payments(), before + 1);
});

test('saying the same sentence again is a new instruction', async () => {
  const one = (await post('/parse', { text: 'Ramesh ne 350 rupaye UPI se diye' })).data;
  const two = (await post('/parse', { text: 'Ramesh ne 350 rupaye UPI se diye' })).data;
  assert.notEqual(one.command.operationId, two.command.operationId);
});

test('a refused or failed save is not remembered, so it can be tried again', () => {
  const own = openDb(':memory:');
  const command = { operationId: 'a'.repeat(8) + '-aaaa-4aaa-8aaa-' + 'a'.repeat(12) };
  const add = () => own.prepare("INSERT INTO customers(name,start_date) VALUES ('Ramu','2026-12-01')").run();
  assert.deepEqual(saveOnce(own, command, () => ({ ok: false, conflicts: [1] })), { ok: false, conflicts: [1] });
  assert.throws(() => saveOnce(own, command, () => tx(own, () => { add(); throw new Error('disk'); })), /disk/);
  assert.equal(own.prepare('SELECT count(*) AS n FROM customers').get().n, 0);
  assert.deepEqual(saveOnce(own, command, () => tx(own, () => { add(); return { ok: true }; })), { ok: true });
  assert.deepEqual(saveOnce(own, command, () => assert.fail('ran twice')), { ok: true });
  assert.equal(saveOnce(own, { operationId: 'x' }, () => assert.fail('ran')).ok, false);
  own.close();
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `node --test test/save-once.test.js`
Expected: FAIL, cannot find module `server/save-once.js`.

- [ ] **Step 3: Create `server/save-once.js`**

```js
import { createHash } from 'node:crypto';
import { tx } from './db.js';

const refused = (error) => ({ ok: false, invalid: true, error });

// A reply can be lost after the khata has saved. The same spoken draft sent again returns
// the first result. The result row and the save land in one transaction.
export function saveOnce(db, command, run) {
  const id = command?.operationId;
  if (id === undefined) return run();
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)) return refused('Pehle instruction boliye.');
  // Digest first: run() may tidy the command it is given.
  const digest = createHash('sha256').update(JSON.stringify(command)).digest('hex');
  return tx(db, () => {
    const earlier = db.prepare('SELECT digest, result FROM saves WHERE operation_id=?').get(id);
    if (earlier) {
      return earlier.digest === digest ? JSON.parse(earlier.result)
        : refused('Yeh instruction pehle hi save ho chuki hai. Naya kaam dobara boliye.');
    }
    const result = run();
    if (result.ok) db.prepare('INSERT INTO saves (operation_id, digest, result) VALUES (?,?,?)').run(id, digest, JSON.stringify(result));
    return result;
  });
}
```

- [ ] **Step 4: Change `server/db.js`**

```diff
@@ -108,6 +108,13 @@
   ms INTEGER NOT NULL DEFAULT 0,
   undone INTEGER NOT NULL DEFAULT 0
 );
+-- The result of each voice save, so a save sent again after a lost reply counts once.
+CREATE TABLE IF NOT EXISTS saves (
+  operation_id TEXT PRIMARY KEY,
+  digest TEXT NOT NULL,
+  result TEXT NOT NULL,
+  at TEXT NOT NULL DEFAULT (datetime('now'))
+);
 CREATE INDEX IF NOT EXISTS idx_events_cust_date ON events(customer_id, date);
 CREATE INDEX IF NOT EXISTS idx_payments_cust_date ON payments(customer_id, date);
@@ -146,8 +153,9 @@
   if (!cols('audit').has('undone')) db.exec('ALTER TABLE audit ADD COLUMN undone INTEGER NOT NULL DEFAULT 0');
 }
 
-// Wrap several writes so they land together or not at all.
+// Wrap several writes so they land together or not at all. Inside another tx, the outer one decides.
 export function tx(db, fn) {
+  if (db.isTransaction) return fn();
   db.exec('BEGIN');
   try {
     const out = fn();
@@ -168,5 +176,5 @@
 }
 
 export function resetDb(db) {
-  db.exec("DELETE FROM audit; DELETE FROM bills; DELETE FROM payments; DELETE FROM events; DELETE FROM rates; DELETE FROM schedules; DELETE FROM customers; DELETE FROM sqlite_sequence WHERE name IN ('audit', 'bills', 'payments', 'events', 'rates', 'schedules', 'customers'); UPDATE khata_revision SET revision = revision + 1 WHERE id = 1;");
+  db.exec("DELETE FROM saves; DELETE FROM audit; DELETE FROM bills; DELETE FROM payments; DELETE FROM events; DELETE FROM rates; DELETE FROM schedules; DELETE FROM customers; DELETE FROM sqlite_sequence WHERE name IN ('audit', 'bills', 'payments', 'events', 'rates', 'schedules', 'customers'); UPDATE khata_revision SET revision = revision + 1 WHERE id = 1;");
 }
```

- [ ] **Step 5: Use it in `server/index.js`**

In the import block, add:

```js
import { randomUUID } from 'node:crypto';
import { saveOnce } from './save-once.js';
```

In `POST /api/parse`, just before `const out = withReadOnlyData(...)`:

```js
    cmd.operationId = randomUUID(); // kept through every question, so this draft can be saved only once
```

In `POST /api/commit`, replace the `const out = commit(...)` line:

```js
    const save = () => commit(db, command, actor(req), { force: !!force, today: today() });
    // Finalizing has its own retry rule: it reads the bill again and refuses one that changed.
    const out = command?.intent === 'finalize_bill' ? save() : saveOnce(db, command, save);
```

- [ ] **Step 6: Run the tests**

Run: `npm test`
Expected: PASS, 113 tests.

- [ ] **Step 7: Tell a lost reply apart from a refusal** in `web/src/lib/api.ts`

```diff
@@ -4,6 +4,11 @@
 export const privateBusinessActive = () => Boolean(businessId);
 export function setBusinessContext(value?: string) { businessId = value; }
 
+// The request may have reached the server even though no answer came back.
+export class NoAnswer extends Error {
+  constructor() { super('Server ka jawab nahi mila. Phir koshish kariye.'); }
+}
+
 export async function api<T = unknown>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
   const res = await fetch(path, {
     method: opts.method || 'GET',
@@ -11,7 +16,8 @@
     headers: { 'content-type': 'application/json', 'x-operator': storage.get('operator') || 'Family',
       ...(businessId && { 'x-dairy-business': businessId }) },
     body: opts.body ? JSON.stringify(opts.body) : undefined,
-  });
+  }).catch(() => { throw new NoAnswer(); });
+  if (res.status >= 502 && res.status <= 504) throw new NoAnswer();
   const data = await res.json().catch(() => ({}));
   if (res.status === 401 && businessId) window.dispatchEvent(new Event('dairy-session-expired'));
   // Voice routes return structured conflicts the family can resolve in the app.
```

- [ ] **Step 8: Offer to send again** in `web/src/screens/Speak.tsx`

```diff
@@ -2,7 +2,7 @@
 import { Button } from '@/components/ui/button';
 import { KeyRound, Keyboard, Languages, MicOff, Mic, Square, SendHorizontal, Sparkles } from 'lucide-react';
 import type { Shared } from '../App';
-import { api } from '../lib/api';
+import { api, NoAnswer } from '../lib/api';
 import { fmtDate, storage, weekday } from '../lib/format';
 import { canListen, speak, stopSpeaking, useVoice, yesNo } from '../lib/speech';
 import type { CommitResult, Preview } from '../lib/types';
@@ -135,6 +135,22 @@
     else send(text); // something new entirely: treat it as a fresh instruction
   }
 
+  // The save may have landed. Sending the same draft again is safe: the server counts it once.
+  function offerResend() {
+    voice.setState('idle');
+    const ask = 'Server ka jawab nahi mila. Dobara bhejein?';
+    notify(ask, 'error');
+    speak(ask, () => {
+      if (!handsFree.current || !canListen) return;
+      voice.listen(heard((t) => {
+        const v = yesNo(t);
+        if (v === 'yes') save(false);
+        else if (v === 'no') { clear(); speak('Theek hai. Khata dekh lijiye, ho sakta hai save ho gaya ho.'); }
+        else offerResend();
+      }));
+    });
+  }
+
   async function save(force: boolean) {
     const p = previewRef.current;
     if (!p) return;
@@ -160,7 +176,8 @@
         speak(message);
       }
     } catch (e) {
-      const message = e instanceof TypeError ? 'Server ka jawab nahi mila. Dobara save karne se pehle khata dekhiye.' : (e as Error).message;
+      if (e instanceof NoAnswer) { offerResend(); return; }
+      const message = (e as Error).message;
       voice.setState('idle');
       notify(message, 'error');
       speak(message);
```

- [ ] **Step 9: Check by hand**

Run `npm run typecheck` and `npm run build`, then start the app. Say or type a payment, stop the server, and press save.
Expected: the card stays and the app says "Server ka jawab nahi mila. Dobara bhejein?". Start the server and press save again: the payment is in the khata once.

- [ ] **Step 10: Commit**

```bash
git add server/save-once.js server/db.js server/index.js test/save-once.test.js web/src/lib/api.ts web/src/screens/Speak.tsx
git commit -m "A voice save counts once, even when it is sent again after a lost reply"
```

---

### Task 2: Tickets, SMS limit and family in the identity store

**Files:**
- Modify: `server/identity.js` (whole file below)
- Test: `test/identity.test.js`

**Interfaces:**
- Produces, on the store from `createIdentityStore`:
  - `signInVerifiedPhone(phone)` returns `{ status: 'signed_in', token, expiresAt, member }`, `{ status: 'new', ticket }` or `{ status: 'invited', ticket, dairy, name }`
  - `register(ticket, { name, locality, shopName })` and `joinInvitedDairy(ticket)` return `{ token, expiresAt, member }`
  - `reserveCode(phone)` returns a boolean
  - `family(member)` returns `[{ key, name, phone, role, pending }]`
  - `invite(member, { phone, name })`, `removePerson(member, key)`, `signOutEverywhere(member)`
  - Error codes: `INVALID_INPUT`, `TICKET_EXPIRED`, `INVITE_EXPIRED`, `OWNER_ONLY`, `OWNER_STAYS`, `PHONE_TAKEN`
- Produces: `dairyName({ shopName, locality })`
- Keeps: `signInVerifiedOwner`, `resolveSession`, `revokeSession` unchanged for callers.

- [ ] **Step 1: Add the failing tests** to the end of `test/identity.test.js`

```js

const DAY = 86400_000;

test('a verified new phone registers with a ticket that works once and only for ten minutes', (t) => {
  const { db, store, setTime } = setup(t);
  const first = store.signInVerifiedPhone(phone);
  assert.equal(first.status, 'new');
  assert.equal(db.prepare('SELECT count(*) AS n FROM tickets WHERE token_hash=?').get(first.ticket).n, 0);
  // A missing name must not use the ticket up.
  assert.throws(() => store.register(first.ticket, { locality: 'Mothrowala' }), { code: 'INVALID_INPUT' });
  const session = store.register(first.ticket, profile);
  assert.equal(session.member.role, 'owner');
  assert.throws(() => store.register(first.ticket, profile), { code: 'TICKET_EXPIRED' });
  assert.equal(store.signInVerifiedPhone(phone).status, 'signed_in');
  const late = store.signInVerifiedPhone('+919876543211');
  setTime(1000 + 10 * 60_000);
  assert.throws(() => store.register(late.ticket, profile), { code: 'TICKET_EXPIRED' });
  assert.throws(() => store.register(undefined, profile), { code: 'TICKET_EXPIRED' });
});

test('a phone gets five SMS codes in a day, counted across restarts', (t) => {
  const { db, store, setTime } = setup(t);
  for (let i = 0; i < 5; i++) assert.equal(store.reserveCode(phone), true);
  const restarted = createIdentityStore(db, { now: () => 1000 });
  assert.equal(restarted.reserveCode(phone), false);
  assert.equal(restarted.reserveCode('+919876543211'), true);
  setTime(1000 + DAY);
  assert.equal(store.reserveCode(phone), true);
});

test('an invited person joins the same dairy, and removal ends every session at once', (t) => {
  const { store } = setup(t);
  const owner = store.signInVerifiedOwner(phone, profile).member;
  const sonPhone = '+919876543211';
  store.invite(owner, { phone: sonPhone, name: 'Suresh' });
  const offer = store.signInVerifiedPhone(sonPhone);
  assert.deepEqual([offer.status, offer.dairy, offer.name], ['invited', 'Mothrowala Dairy', 'Suresh']);
  const son = store.joinInvitedDairy(offer.ticket);
  const tablet = store.signInVerifiedPhone(sonPhone);
  assert.equal(son.member.businessId, owner.businessId);
  assert.equal(son.member.role, 'operator');
  assert.throws(() => store.invite(son.member, { phone: '+919876543212', name: 'Koi' }), { code: 'OWNER_ONLY' });
  assert.throws(() => store.removePerson(son.member, owner.accountId), { code: 'OWNER_ONLY' });
  assert.throws(() => store.removePerson(owner, owner.accountId), { code: 'OWNER_STAYS' });
  store.removePerson(owner, son.member.accountId);
  assert.equal(store.resolveSession(son.token), null);
  assert.equal(store.resolveSession(tablet.token), null);
  // The same number can later open its own khata.
  const own = store.register(store.signInVerifiedPhone(sonPhone).ticket, { name: 'Suresh', locality: 'Clement Town' });
  assert.notEqual(own.member.businessId, owner.businessId);
});

test('an invitation can be declined, withdrawn or run out, and never crosses dairies', (t) => {
  const { store, setTime } = setup(t);
  const a = store.signInVerifiedOwner(phone, profile).member;
  const b = store.signInVerifiedOwner('+919876543211', { name: 'Bina', locality: 'Raipur' }).member;
  const guest = '+919876543212';
  assert.throws(() => store.invite(a, { phone: '+919876543211', name: 'Bina' }), { code: 'PHONE_TAKEN' });
  store.removePerson(a, b.accountId);
  assert.equal(store.family(b).length, 1);
  store.invite(a, { phone: guest, name: 'Suresh' });
  assert.deepEqual(store.family(a).map((p) => [p.name, p.role, p.pending]), [['Asha', 'owner', 0], ['Suresh', 'operator', 1]]);
  store.removePerson(b, guest);
  assert.equal(store.family(a).length, 2);
  const offer = store.signInVerifiedPhone(guest);
  store.removePerson(a, guest);
  assert.throws(() => store.joinInvitedDairy(offer.ticket), { code: 'INVITE_EXPIRED' });
  store.invite(a, { phone: guest, name: 'Suresh' });
  setTime(1000 + 7 * DAY);
  assert.equal(store.signInVerifiedPhone(guest).status, 'new');
  setTime(1000);
  store.invite(a, { phone: guest, name: 'Suresh' });
  const declined = store.register(store.signInVerifiedPhone(guest).ticket, { name: 'Suresh', locality: 'Raipur' });
  assert.equal(declined.member.role, 'owner');
  assert.equal(store.family(a).length, 1);
});

test('signing out everywhere ends only that person\'s sessions', (t) => {
  const { store } = setup(t);
  const one = store.signInVerifiedOwner(phone, profile);
  const two = store.signInVerifiedOwner(phone);
  const other = store.signInVerifiedOwner('+919876543211', profile);
  store.signOutEverywhere(one.member);
  assert.equal(store.resolveSession(one.token), null);
  assert.equal(store.resolveSession(two.token), null);
  assert.ok(store.resolveSession(other.token));
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `node --test test/identity.test.js`
Expected: the five new tests FAIL with "is not a function". The three old ones pass.

- [ ] **Step 3: Replace `server/identity.js`**

```js
import { createHash, randomBytes, randomUUID } from 'node:crypto';

const DAY = 86400_000;
const TICKET_MS = 10 * 60_000;
const INVITE_MS = 7 * DAY;
const CODES_PER_DAY = 5;

const schema = `
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS accounts (
    id TEXT PRIMARY KEY, verified_phone TEXT NOT NULL UNIQUE, name TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS businesses (
    id TEXT PRIMARY KEY, locality TEXT NOT NULL, shop_name TEXT
  ) STRICT;
  CREATE TABLE IF NOT EXISTS memberships (
    account_id TEXT PRIMARY KEY REFERENCES accounts(id),
    business_id TEXT NOT NULL REFERENCES businesses(id),
    role TEXT NOT NULL CHECK (role IN ('owner','operator'))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES memberships(account_id) ON DELETE CASCADE,
    business_id TEXT NOT NULL REFERENCES businesses(id), expires_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);
  CREATE TABLE IF NOT EXISTS tickets (
    token_hash TEXT PRIMARY KEY, verified_phone TEXT NOT NULL, expires_at INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS sms_codes (
    phone TEXT NOT NULL, requested_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS sms_codes_phone ON sms_codes(phone, requested_at);
  CREATE TABLE IF NOT EXISTS invites (
    phone TEXT NOT NULL, business_id TEXT NOT NULL REFERENCES businesses(id),
    name TEXT NOT NULL, expires_at INTEGER NOT NULL,
    PRIMARY KEY (phone, business_id)
  ) STRICT;
`;

const memberQuery = `SELECT a.id AS accountId, b.id AS businessId, a.name,
  b.locality, b.shop_name AS shopName, m.role
  FROM accounts a JOIN memberships m ON m.account_id = a.id
  JOIN businesses b ON b.id = m.business_id`;

// One name for the business on every screen and receipt, whoever in the family is signed in.
export const dairyName = ({ shopName, locality }) => shopName || `${locality} Dairy`;

function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}
const invalid = (message) => fail('INVALID_INPUT', message);

function profileText(value, field) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 200) {
    invalid('Expected ' + field + ' to contain 1 to 200 characters.');
  }
  return value.trim();
}

function checkPhone(phone) {
  if (typeof phone !== 'string' || !/^\+[1-9]\d{7,14}$/.test(phone)) {
    invalid('Expected a verified phone number in international format.');
  }
}

const newToken = () => randomBytes(32).toString('base64url');
function tokenHash(token) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  return createHash('sha256').update(token).digest('hex');
}

// Use a separate central database. verifiedPhone must be supplied by the server's
// trusted phone verifier after checking proof, never taken from a submitted profile.
export function createIdentityStore(db, { now = Date.now, sessionTtlMs = 7 * DAY } = {}) {
  if (!Number.isSafeInteger(sessionTtlMs) || sessionTtlMs <= 0) invalid('Invalid session lifetime.');
  db.exec(schema);
  const byPhone = db.prepare(memberQuery + ' WHERE a.verified_phone = ?');
  const bySession = db.prepare(memberQuery + ` JOIN sessions s
    ON s.account_id = m.account_id AND s.business_id = m.business_id
    WHERE s.token_hash = ? AND s.expires_at > ?`);
  const inviteFor = db.prepare(`SELECT i.business_id AS businessId, i.name, b.locality, b.shop_name AS shopName
    FROM invites i JOIN businesses b ON b.id = i.business_id
    WHERE i.phone = ? AND i.expires_at > ? ORDER BY i.expires_at DESC LIMIT 1`);

  function write(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function openSession(member) {
    const issuedAt = now();
    const expiresAt = issuedAt + sessionTtlMs;
    const token = newToken();
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(issuedAt);
    db.prepare('INSERT INTO sessions(token_hash,account_id,business_id,expires_at) VALUES (?,?,?,?)')
      .run(tokenHash(token), member.accountId, member.businessId, expiresAt);
    return { token, expiresAt, member: { ...member } };
  }

  // Someone removed from a dairy keeps their account row, so their number can be used again.
  function addMember(phone, name, businessId, role) {
    const { id } = db.prepare(`INSERT INTO accounts(id,verified_phone,name) VALUES (?,?,?)
      ON CONFLICT(verified_phone) DO UPDATE SET name = excluded.name RETURNING id`).get(randomUUID(), phone, name);
    db.prepare('INSERT INTO memberships(account_id,business_id,role) VALUES (?,?,?)').run(id, businessId, role);
    db.prepare('DELETE FROM invites WHERE phone = ?').run(phone);
    return byPhone.get(phone);
  }

  function addOwner(phone, profile) {
    const name = profileText(profile?.name, 'name');
    const locality = profileText(profile?.locality, 'locality');
    const shopName = profile.shopName == null || profile.shopName === ''
      ? null : profileText(profile.shopName, 'shop name');
    const businessId = randomUUID();
    db.prepare('INSERT INTO businesses(id,locality,shop_name) VALUES (?,?,?)').run(businessId, locality, shopName);
    return addMember(phone, name, businessId, 'owner');
  }

  // A ticket proves its holder verified a phone in the last ten minutes. It works once.
  function useTicket(ticket) {
    const row = db.prepare('DELETE FROM tickets WHERE token_hash = ? AND expires_at > ? RETURNING verified_phone AS phone')
      .get(tokenHash(ticket), now());
    return row?.phone ?? fail('TICKET_EXPIRED', 'Samay khatam ho gaya. Naya SMS code mangaiye.');
  }

  function ownerOnly(member) {
    const role = db.prepare('SELECT role FROM memberships WHERE account_id = ? AND business_id = ?')
      .get(member.accountId, member.businessId)?.role;
    if (role !== 'owner') fail('OWNER_ONLY', 'Yeh sirf dairy ke maalik kar sakte hain.');
  }

  return {
    signInVerifiedOwner(phone, profile) {
      checkPhone(phone);
      return write(() => openSession(byPhone.get(phone) || addOwner(phone, profile)));
    },
    signInVerifiedPhone(phone) {
      checkPhone(phone);
      return write(() => {
        const member = byPhone.get(phone);
        if (member) return { status: 'signed_in', ...openSession(member) };
        const at = now();
        const ticket = newToken();
        db.prepare('DELETE FROM tickets WHERE expires_at <= ? OR verified_phone = ?').run(at, phone);
        db.prepare('INSERT INTO tickets(token_hash,verified_phone,expires_at) VALUES (?,?,?)').run(tokenHash(ticket), phone, at + TICKET_MS);
        const invite = inviteFor.get(phone, at);
        return invite ? { status: 'invited', ticket, dairy: dairyName(invite), name: invite.name } : { status: 'new', ticket };
      });
    },
    register(ticket, profile) {
      return write(() => {
        const phone = useTicket(ticket);
        return openSession(byPhone.get(phone) || addOwner(phone, profile));
      });
    },
    joinInvitedDairy(ticket) {
      return write(() => {
        const phone = useTicket(ticket);
        const invite = inviteFor.get(phone, now());
        if (!invite) fail('INVITE_EXPIRED', 'Yeh nyota ab nahi chalega. Dairy ke maalik se dobara jodne ko kahiye.');
        return openSession(addMember(phone, invite.name, invite.businessId, 'operator'));
      });
    },
    reserveCode(phone) {
      return write(() => {
        const at = now();
        db.prepare('DELETE FROM sms_codes WHERE requested_at <= ?').run(at - DAY);
        if (db.prepare('SELECT count(*) AS n FROM sms_codes WHERE phone = ?').get(phone).n >= CODES_PER_DAY) return false;
        db.prepare('INSERT INTO sms_codes(phone,requested_at) VALUES (?,?)').run(phone, at);
        return true;
      });
    },
    // People and pending invitations in the caller's own dairy. `key` names one of them for removal.
    family(member) {
      return db.prepare(`SELECT a.id AS key, a.name, a.verified_phone AS phone, m.role, 0 AS pending
          FROM memberships m JOIN accounts a ON a.id = m.account_id WHERE m.business_id = ?
        UNION ALL SELECT phone, name, phone, 'operator', 1 FROM invites WHERE business_id = ? AND expires_at > ?
        ORDER BY 2`).all(member.businessId, member.businessId, now()).map((row) => ({ ...row }));
    },
    invite(member, { phone, name }) {
      checkPhone(phone);
      const called = profileText(name, 'name');
      write(() => {
        ownerOnly(member);
        const existing = byPhone.get(phone);
        if (existing) {
          fail('PHONE_TAKEN', existing.businessId === member.businessId
            ? 'Yeh number pehle se aapki dairy mein hai.' : 'Yeh number kisi aur khate mein hai, isliye nahi jud sakta.');
        }
        db.prepare(`INSERT INTO invites(phone,business_id,name,expires_at) VALUES (?,?,?,?)
          ON CONFLICT(phone,business_id) DO UPDATE SET name = excluded.name, expires_at = excluded.expires_at`)
          .run(phone, member.businessId, called, now() + INVITE_MS);
      });
    },
    // Deleting the membership also deletes that person's sessions.
    removePerson(member, key) {
      write(() => {
        ownerOnly(member);
        const role = db.prepare('SELECT role FROM memberships WHERE account_id = ? AND business_id = ?').get(key, member.businessId)?.role;
        if (role === 'owner') fail('OWNER_STAYS', 'Dairy ke maalik ko nahi hata sakte.');
        db.prepare('DELETE FROM memberships WHERE account_id = ? AND business_id = ?').run(key, member.businessId);
        db.prepare('DELETE FROM invites WHERE phone = ? AND business_id = ?').run(key, member.businessId);
      });
    },
    signOutEverywhere(member) {
      db.prepare('DELETE FROM sessions WHERE account_id = ?').run(member.accountId);
    },
    resolveSession(token) {
      const member = bySession.get(tokenHash(token), now());
      return member ? { ...member } : null;
    },
    revokeSession(token) {
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash(token));
    },
  };
}
```

- [ ] **Step 4: Run the tests**

Run: `npm test`
Expected: PASS, 118 tests.

- [ ] **Step 5: Commit**

```bash
git add server/identity.js test/identity.test.js
git commit -m "Identity store: one-code sign-up, daily SMS limit, family invitations"
```

---

### Task 3: One-code sign-in on the phone

**Files:**
- Modify: `server/session-http.js`, `server/phone-verifier.js`, `server/index.js`, `server/receipt-shares.js`, `web/src/components/SessionGate.tsx`, `.env.example`
- Test: `test/private-api.test.js`, `test/phone-verifier.test.js`

**Interfaces:**
- Consumes: everything Task 2 produces.
- Produces: `POST /api/auth/login` `{ phone, code }` returns a `status` as in Task 2. `POST /api/auth/register` `{ ticket, name, locality, shopName }` and `POST /api/auth/join` `{ ticket }` set the session cookie. `createTestVerifier(env)`.

- [ ] **Step 1: Update the sign-in helper** in `test/private-api.test.js`

```diff
@@ -56,13 +56,17 @@
   }
   async function login(phone, name) {
     await ok('/auth/code', null, { phone });
-    const response = await request('/auth/login', null, { phone, code: '123456', name, locality: 'Dehradun' });
-    assert.equal(response.status, 200, await response.text());
+    let response = await request('/auth/login', null, { phone, code: '123456' });
+    const result = await response.json();
+    assert.equal(response.status, 200, JSON.stringify(result));
+    if (result.status === 'new') response = await request('/auth/register', null, { ticket: result.ticket, name, locality: 'Dehradun' });
+    if (result.status === 'invited') response = await request('/auth/join', null, { ticket: result.ticket });
+    assert.equal(response.status, 200);
     const cookie = response.headers.get('set-cookie');
     assert.match(cookie, /HttpOnly/i);
     return cookie.split(';')[0];
   }
   return { request, ok, login, advance(ms) { now += ms; } };
```

- [ ] **Step 2: Add the failing tests**

To the end of `test/private-api.test.js`:

```js
test('a first sign-in needs one SMS code, and the sixth code in a day is refused', async (t) => {
  const { request, ok, advance } = await startPrivateService(t);
  await ok('/auth/code', null, { phone: firstPhone });
  const { status, ticket } = await ok('/auth/login', null, { phone: firstPhone, code: '123456' });
  assert.equal(status, 'new');
  assert.equal((await request('/auth/register', null, { ticket, name: 'Asha' })).status, 400);
  assert.equal((await ok('/auth/register', null, { ticket, name: 'Asha', locality: 'Dehradun' })).member.name, 'Asha');
  assert.equal((await request('/auth/register', null, { ticket, name: 'Asha', locality: 'Dehradun' })).status, 401);
  for (let i = 0; i < 4; i++) { advance(60_000); await ok('/auth/code', null, { phone: firstPhone }); }
  advance(60_000);
  assert.equal((await request('/auth/code', null, { phone: firstPhone })).status, 429);
});
```

To the end of `test/phone-verifier.test.js`, and add `createTestVerifier` to its import:

```js

test('the test SMS code is refused on a public server', async () => {
  assert.throws(() => createTestVerifier({ TEST_SMS_CODE: '123' }), /6 digits/);
  assert.throws(() => createTestVerifier({ TEST_SMS_CODE: '123456', NODE_ENV: 'production' }), /public server/);
  assert.throws(() => createTestVerifier({ TEST_SMS_CODE: '123456', PUBLIC_URL: 'https://doodh.example.com' }), /public server/);
  const verifier = createTestVerifier({ TEST_SMS_CODE: '123456' });
  assert.equal(await verifier.verify('+919876543210', '123456'), true);
  assert.equal(await verifier.verify('+919876543210', '000000'), false);
});
```

- [ ] **Step 3: Run them to see them fail**

Run: `node --test test/private-api.test.js test/phone-verifier.test.js`
Expected: FAIL. `/auth/login` answers 503 and `createTestVerifier` is not exported.

- [ ] **Step 4: Change `server/session-http.js`**

```diff
@@ -2,6 +2,7 @@
 import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
 
 const cookieName = 'doodh_session';
+const ticketErrors = new Set(['TICKET_EXPIRED', 'INVITE_EXPIRED']);
 const validPhone = (value) => typeof value === 'string' && /^\+[1-9]\d{7,14}$/.test(value);
 const cookieToken = (req) => req.get('cookie')?.split(/;\s*/).find(s => s.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
@@ -28,6 +29,7 @@
     const requestedAt = now();
     for (const [key, at] of issued) if (at <= requestedAt - 60_000) issued.delete(key);
     if (issued.has(phone) || issued.size >= 30) return res.status(429).json({error:'Please wait before requesting another code.'});
+    if (!identityStore.reserveCode(phone)) return res.status(429).json({error:'Is number ke aaj ke SMS code poore ho gaye. Kal phir koshish kariye.'});
     issued.set(phone, requestedAt);
     try {
       await phoneVerifier.start(phone);
@@ -36,19 +38,34 @@
       res.status(error.status === 429 ? 429 : 503).json({error:'Could not send the verification code. Try again later.'});
     }
   });
+  function startSession(req, res, session) {
+    identityStore.revokeSession(req.sessionToken);
+    res.cookie(cookieName, session.token, {...cookies, expires:new Date(session.expiresAt)});
+    res.json({status:'signed_in', privateMode:true, member:session.member});
+  }
+  // The second half of a first sign-in: the phone is already verified, so no second SMS code.
+  const withTicket = (finish) => (req, res) => {
+    try {
+      startSession(req, res, finish(req.body || {}));
+    } catch (error) {
+      if (ticketErrors.has(error.code)) return res.status(401).json({error:error.message});
+      if (error.code === 'INVALID_INPUT') return res.status(400).json({error:error.message});
+      throw error;
+    }
+  };
+  router.post('/auth/register', withTicket(({ticket, name, locality, shopName}) => identityStore.register(ticket, {name, locality, shopName})));
+  router.post('/auth/join', withTicket(({ticket}) => identityStore.joinInvitedDairy(ticket)));
   router.post('/auth/login', async (req, res) => {
-    const {phone, code, name, locality, shopName} = req.body || {};
+    const {phone, code} = req.body || {};
     if (!validPhone(phone) || typeof code !== 'string' || !/^\d{4,10}$/.test(code)) {
       return res.status(400).json({error:'Enter your phone number and verification code.'});
     }
     try {
       if (!(await phoneVerifier.verify(phone, code))) return res.status(401).json({error:'Invalid or expired verification code.'});
-      const session = identityStore.signInVerifiedOwner(phone, {name, locality, shopName});
-      identityStore.revokeSession(req.sessionToken);
-      res.cookie(cookieName, session.token, {...cookies, expires:new Date(session.expiresAt)});
-      res.json({privateMode:true, member:session.member});
+      const result = identityStore.signInVerifiedPhone(phone);
+      if (result.status === 'signed_in') return startSession(req, res, result);
+      res.json(result);
     } catch (error) {
-      if (error.code === 'INVALID_INPUT') return res.status(400).json({error:error.message});
       res.status(error.status === 429 ? 429 : 503).json({error:'Sign-in is temporarily unavailable.'});
     }
   });
```

- [ ] **Step 5: Add to the end of `server/phone-verifier.js`**

```js
/** A fixed code for trying the app on one computer. The caller must listen on 127.0.0.1 only. */
export function createTestVerifier({ TEST_SMS_CODE: code, NODE_ENV, PUBLIC_URL }) {
  if (!/^\d{6}$/.test(code || '')) throw new Error('TEST_SMS_CODE must be 6 digits.');
  if (NODE_ENV === 'production' || PUBLIC_URL) throw new Error('TEST_SMS_CODE cannot be used on a public server.');
  return {
    async start() {},
    async verify(_phone, entered) { return entered === code; },
  };
}
```

- [ ] **Step 6: Wire it in `server/index.js`**

Import `dairyName` from `./identity.js` and `createTestVerifier` from `./phone-verifier.js`, then:

```diff
@@ -54,7 +57,7 @@
   const today = () => todayIST();
   // Where receipt links point. PUBLIC_URL wins, so a phone outside the house can open them.
   const origin = (req) => (process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
-  const business = () => privateMember ? (privateMember.shopName || privateMember.locality + ' Dairy') : (process.env.BUSINESS_NAME || 'DairySathi Doodh Seva');
+  const business = () => privateMember ? dairyName(privateMember) : (process.env.BUSINESS_NAME || 'DairySathi Doodh Seva');
   const wrap = (fn) => async (req, res) => {
     try { await fn(req, res); } catch (e) { console.error(e); res.status(500).json({ error: e.message }); }
   };
@@ -493,7 +500,8 @@
 }
 
 async function startPrivateServer() {
-  const phoneVerifier = createPhoneVerifier();
+  const testCode = process.env.TEST_SMS_CODE;
+  const phoneVerifier = testCode ? createTestVerifier(process.env) : createPhoneVerifier();
   const root = path.resolve(process.env.PRIVATE_DATA_DIR || './data/private');
   mkdirSync(root, {recursive:true});
   const central = new DatabaseSync(path.join(root,'identity.sqlite'));
@@ -501,9 +509,11 @@
   const {createReceiptShares} = await import('./receipt-shares.js');
   const app = createPrivateApp({
     identityStore:createIdentityStore(central), resolveDairy:id => resolver.resolve(id),
-    phoneVerifier, receiptShares:createReceiptShares(central),
+    phoneVerifier, receiptShares:createReceiptShares(central), secureCookies: !testCode,
+  });
+  const server = app.listen(PORT, testCode ? '127.0.0.1' : '0.0.0.0', () => {
+    console.log('Private dairy service listening on port ' + PORT + (testCode ? ' (test SMS code, this computer only)' : ''));
   });
-  const server = app.listen(PORT,'0.0.0.0', () => console.log('Private dairy service listening on port ' + PORT));
   const shutdown = () => server.close(() => { resolver.close(); central.close(); });
   process.once('SIGTERM', shutdown);
   process.once('SIGINT', shutdown);
```

- [ ] **Step 7: Use the dairy's name on shared receipts** in `server/receipt-shares.js`

Without a shop name, receipts used the name of whichever family member opened the app first.

```diff
@@ -2,6 +2,7 @@
 import express from 'express';
 import { waLink, whatsappText } from './bill.js';
 import { todayIST } from './dates.js';
+import { dairyName } from './identity.js';
 import { receiptData, receiptFileName, receiptPdf } from './receipt.js';
 
 const hash = (token) => createHash('sha256').update(token).digest('hex');
@@ -49,7 +50,7 @@
         if (!row) return res.status(404).json({ error: 'Final bill nahi mila.' });
         const statement = JSON.parse(row.snapshot);
         const customer = { id, name: row.name, phone: row.phone };
-        const settings = { business: member.shopName || member.name, upiId: member.upiId || '', today: todayIST() };
+        const settings = { business: dairyName(member), upiId: member.upiId || '', today: todayIST() };
         const receipt = receiptData(customer, statement, settings);
         const token = randomBytes(32).toString('base64url');
         const origin = process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`;
```

- [ ] **Step 8: Document the test code** in `.env.example`, after `TWILIO_VERIFY_SERVICE_SID=`

```dotenv

# Try private mode on this computer without Twilio: a fixed 6-digit code. The server then listens only
# on localhost, and refuses to start with NODE_ENV=production or PUBLIC_URL set.
TEST_SMS_CODE=
```

- [ ] **Step 9: Run the tests**

Run: `npm test`
Expected: PASS, 120 tests.

- [ ] **Step 10: Replace `PhoneLogin`** in `web/src/components/SessionGate.tsx`, from `function PhoneLogin()` to the end of the file

```tsx
type Verified = { status: 'signed_in' } | { status: 'new'; ticket: string } | { status: 'invited'; ticket: string; dairy: string; name: string };
type Step = { at: 'phone' } | { at: 'code' } | { at: 'invited'; ticket: string; dairy: string; name: string } | { at: 'profile'; ticket: string };

function PhoneLogin() {
  const [step, setStep] = useState<Step>({ at: 'phone' });
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [locality, setLocality] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const digits = phone.replace(/[\s()-]/g, '');
  const international = /^\d{10}$/.test(digits) ? '+91' + digits : digits;
  const post = <T,>(path: string, body: unknown) => api<T>('/api/auth/' + path, { method: 'POST', body });
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      if (step.at === 'phone') {
        await post('code', { phone: international });
        setStep({ at: 'code' });
      } else if (step.at === 'code') {
        const result = await post<Verified>('login', { phone: international, code });
        if (result.status === 'new') setStep({ at: 'profile', ticket: result.ticket });
        else if (result.status === 'invited') setStep({ at: 'invited', ticket: result.ticket, dairy: result.dairy, name: result.name });
        else announceSessionChange();
      } else {
        if (step.at === 'invited') await post('join', { ticket: step.ticket });
        else await post('register', { ticket: step.ticket, name, locality });
        announceSessionChange();
      }
    } catch (e) { setError(e instanceof Error ? e.message : 'Phir koshish karein.'); }
    finally { setBusy(false); }
  }
  function restart() { setStep({ at: 'phone' }); setCode(''); setError(''); }
  const field = 'rounded-lg border border-input bg-background p-2 text-base text-foreground';
  const go = { phone: 'SMS code mangaiye', code: 'Aage badhein', invited: 'Haan, judna hai', profile: 'Khata kholein' }[step.at];
  return <main className="mx-auto my-12 w-full max-w-md rounded-2xl border border-border bg-card p-6 text-card-foreground">
    <div className="wordmark"><Logo /><span className="wordmark-text">Dairy<span>Sathi</span></span></div>
    <h1 className="page-title">{step.at === 'invited' ? `${step.name}, ${step.dairy} mein judna hai?` : 'Apna khata kholein'}</h1>
    <form className="grid gap-4" onSubmit={submit}>
      {(step.at === 'phone' || step.at === 'code') && <label className="grid gap-1">Mobile number<input className={field} autoComplete="tel" type="tel" placeholder="98765 43210" required readOnly={step.at === 'code'} value={phone} onChange={e => setPhone(e.target.value)} /></label>}
      {step.at === 'code' && <label className="grid gap-1">SMS ka code<input className={field} inputMode="numeric" autoComplete="one-time-code" autoFocus required value={code} onChange={e => setCode(e.target.value.trim())} /></label>}
      {step.at === 'invited' && <p>Aap is dairy ka poora khata dekh aur badal sakenge.</p>}
      {step.at === 'profile' && <>
        <label className="grid gap-1">Aapka naam<input className={field} autoComplete="name" autoFocus required maxLength={200} value={name} onChange={e => setName(e.target.value)} /></label>
        <label className="grid gap-1">Gaon ya mohalla<input className={field} required maxLength={200} value={locality} onChange={e => setLocality(e.target.value)} /></label>
      </>}
      {error && <p role="alert">{error}</p>}
      <Button type="submit" disabled={busy}>{busy ? 'Rukiye…' : go}</Button>
      {step.at === 'invited' && <Button variant="ghost" type="button" disabled={busy} onClick={() => { setError(''); setStep({ at: 'profile', ticket: step.ticket }); }}>Nahi, apna alag khata kholein</Button>}
      {step.at !== 'phone' && <Button variant="ghost" type="button" disabled={busy} onClick={restart}>Number badlein ya naya code mangayein</Button>}
    </form>
  </main>;
}
```

- [ ] **Step 11: Check by hand**

Run `npm run typecheck` and `npm run build`. Start the server in PowerShell:

```powershell
$env:PRIVATE_MODE='true'; $env:TEST_SMS_CODE='123456'; $env:PRIVATE_DATA_DIR='./data/try'; npm start
```

Open `http://localhost:3000`, enter a new number and the code 123456.
Expected: the app asks for name and locality after the code, then opens an empty khata. Signing out and in again asks for neither.

- [ ] **Step 12: Commit**

```bash
git add server web test .env.example
git commit -m "First sign-in needs one SMS code; test code for one computer; dairy name on receipts"
```

---

### Task 4: Family by voice

**Files:**
- Create: `server/family-voice.js`
- Modify: `server/index.js`, `web/src/lib/types.ts`, `web/src/components/Understood.tsx`, `README.md`
- Test: `test/family-voice.test.js`, `test/private-api.test.js`

**Interfaces:**
- Consumes: `saveOnce` (Task 1); `family`, `invite`, `removePerson`, `signOutEverywhere` (Task 2); `createDraftProofs` (existing).
- Produces: `parseFamily(text)` returns a command or `null`. `createFamilyVoice({ identityStore, draftProofs, resolveDairy })` returns an Express router. Intents: `family_add`, `family_remove`, `family_logout`. The Bazaar router in part 2 follows the same shape.

The app teaches "Suresh ko app se hatao". Today "Suresh ko parivaar se hatao" is understood as "undo my last entry". This router must therefore run before the khata's.

- [ ] **Step 1: Write the failing tests**

`test/family-voice.test.js`:

```js
import assert from 'node:assert/strict';
import test from 'node:test';
import { parseFamily } from '../server/family-voice.js';

test('family sentences are understood in Hinglish and Hindi script', () => {
  for (const [text, intent, name, phone] of [
    ['Parivaar mein Suresh ko jodo, number 98765 43212', 'family_add', 'Suresh', '9876543212'],
    ['parivar mein mere bete Suresh Kumar ko add karo', 'family_add', 'Suresh Kumar', null],
    ['परिवार में सुरेश को जोड़ो नंबर 98765 43212', 'family_add', 'Suresh', '9876543212'],
    ['Parivaar mein Suresh ko jodo +91 98765 43212', 'family_add', 'Suresh', '9876543212'],
    ['family mein jodo', 'family_add', null, null],
    ['Suresh ko app se hatao', 'family_remove', 'Suresh', undefined],
    ['सुरेश को ऐप से हटाओ', 'family_remove', 'Suresh', undefined],
    ['सुरेश को एप से हटाओ', 'family_remove', 'Suresh', undefined],
    ['सुरेश को आप से हटाओ', 'family_remove', 'Suresh', undefined], // how the mic may write "app"
    ['Suresh ko parivaar se hatao', 'family_remove', 'Suresh', undefined],
    ['sab phone se log out karo', 'family_logout', undefined, undefined],
    ['सब फोन से लॉगआउट करो', 'family_logout', undefined, undefined],
  ]) {
    const command = parseFamily(text);
    assert.deepEqual([command?.intent, command?.name, command?.phone], [intent, name, phone], text);
  }
});

test('khata sentences are left alone, even for a household called Parivaar', () => {
  for (const text of [
    'Sharma Parivaar ko 1 litre extra diya', 'Sharma parivaar mein 1 litre extra jodo',
    'शर्मा परिवार में एक लीटर दूध जोड़ो', 'Sharma parivaar se 500 rupaye aaye',
    'Naya grahak jodo naam Suresh, 1 litre subah, 60 rupaye litre', 'Suresh ko hatao', 'abhi wala wapas lo', 'logout karo', '',
  ]) assert.equal(parseFamily(text), null, text);
});
```

To the end of `test/private-api.test.js`:

```js
test('family access works by voice: add, share one khata, remove', async (t) => {
  const { request, ok, login } = await startPrivateService(t);
  const owner = await login(firstPhone, 'Asha');
  await ok('/customers', owner, { name: 'Ramu', qty: 1, slot: 'morning', start_date: '2026-01-01', rate: 60 });

  let draft = await ok('/parse', owner, { text: 'Parivaar mein Suresh ko jodo' });
  assert.equal(draft.questions[0].field, 'phone');
  assert.equal((await request('/commit', owner, { command: draft.command })).status, 400);
  draft = await ok('/answer', owner, { command: draft.command, field: 'phone', spoken: 'pata nahi' });
  assert.equal(draft.unresolved, 'pata nahi');
  draft = await ok('/answer', owner, { command: draft.command, field: 'phone', spoken: secondPhone.slice(3) });
  assert.match(draft.readback, /Suresh.*9 8 7 6 5 4 3 2 1 1/);
  await ok('/commit', owner, { command: draft.command });
  await ok('/commit', owner, { command: draft.command });

  const son = await login(secondPhone);
  const payment = await ok('/parse', son, { text: 'Ramu ne 500 rupaye cash diye' });
  await ok('/commit', son, { command: payment.command });
  assert.deepEqual(await ok('/customers/1', owner), await ok('/customers/1', son));
  const activity = await ok('/activity', owner);
  assert.deepEqual(activity.filter((a) => a.action === 'family_add').length, 1);
  assert.equal(activity[0].actor, 'Suresh');

  const refused = await ok('/parse', son, { text: 'Asha ko app se hatao' });
  assert.equal(refused.ready, false);
  assert.match(refused.readback, /maalik/);
  assert.equal((await ok('/parse', owner, { text: 'Asha ko app se hatao' })).ready, false);

  const removal = await ok('/parse', owner, { text: 'Suresh ko app se hatao' });
  assert.equal(removal.ready, true);
  await ok('/commit', owner, { command: removal.command });
  assert.equal((await request('/customers', son)).status, 401);
  assert.equal((await ok('/customers/1', owner)).payments.length, 1);
  // "Aakhri entry wapas lo" must still find milk and money, not a family change.
  assert.notEqual((await ok('/parse', owner, { text: 'abhi wala wapas lo' })).command.intent, 'family_remove');
});

test('signing out of every phone by voice ends this session too', async (t) => {
  const { request, ok, login, advance } = await startPrivateService(t);
  const phone = await login(firstPhone, 'Asha');
  advance(60_000);
  const tablet = await login(firstPhone);
  const draft = await ok('/parse', phone, { text: 'sab phone se logout karo' });
  await ok('/commit', phone, { command: draft.command });
  assert.equal((await request('/customers', phone)).status, 401);
  assert.equal((await request('/customers', tablet)).status, 401);
});

test('with two people of the same name, removal asks which one', async (t) => {
  const { ok, login } = await startPrivateService(t);
  const owner = await login(firstPhone, 'Asha');
  for (const number of ['9876543212', '9876543213']) {
    const { command } = await ok('/parse', owner, { text: 'Parivaar mein Suresh ko jodo number ' + number });
    await ok('/commit', owner, { command });
  }
  const asked = await ok('/parse', owner, { text: 'Suresh ko app se hatao' });
  assert.equal(asked.ready, false);
  assert.deepEqual(asked.questions[0].options.map((o) => o.label.slice(-4)).sort(), ['3212', '3213']);
  const chosen = await ok('/answer', owner, { command: asked.command, field: 'person', spoken: '3213' });
  assert.equal(chosen.ready, true);
  await ok('/commit', owner, { command: chosen.command });
  const left = await ok('/parse', owner, { text: 'Suresh ko app se hatao' });
  assert.equal(left.ready, true);
  const stranger = await ok('/parse', owner, { text: 'Mohan ko app se hatao' });
  assert.equal(stranger.ready, false);
  assert.match(stranger.readback, /Mohan ka doodh band karo/);
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `node --test test/family-voice.test.js test/private-api.test.js`
Expected: FAIL, cannot find module `server/family-voice.js`, and the family sentences are not understood.

- [ ] **Step 3: Create `server/family-voice.js`**

```js
import { randomUUID } from 'node:crypto';
import express from 'express';
import { audit } from './db.js';
import { resolveSpoken, transliterate } from './parser.js';
import { saveOnce } from './save-once.js';

// Spellings include what transliterate() makes of Hindi script: "joro", "hataao", "logaaaut".
const FAMILY = '\\b(?:pari?[vw]a+r|family|faimili|femili)\\s+';
const INTO = new RegExp(FAMILY + '(?:mein|men|me|main|mai)\\b');
// "App se hatao" is what the app teaches. "Parivaar se" still works, because the khata would read it as an undo.
const FROM = /\b(?:a+p+|aip|ep|eip|pari?[vw]a+r|family|faimili|femili)\s+se\b/;
const ADD = /\b(?:jod\w*|jor\w*|add|aid|sha+mil)\b/;
const REMOVE = /\b(?:hata\w*|nika+l\w*|remove|rimu+v)\b/;
const LOGOUT = /\blog\s?[aou]+t\b/;
const ALL_PHONES = /\b(?:sab|sabhi|sa+re|har)\b.*\b(?:phon\w*|fon\w*|mobile|mobail)\b/;
// "Sharma parivaar mein 1 litre extra jodo" is milk for a grahak, not a new family member.
const KHATA = /\b(?:litre|liter|litar|li+tar|ltr|kilo|kg|pa+v|doodh|dudh|du+dh|rupa?ye|rupees|rs|bill|rate|extra|payment)\b/;
const FILLER = /\b(?:mere|meri|mera|apne|apni|hama+re|bete|beti|beta|bha+i|behen|patni|pati|pita|ma+ta|ka|ki|ke|number|nambar|nanbar|phone|phon)\b/g;

const plain = (text) => transliterate(String(text)).toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
const cap = (name) => name.replace(/\b[a-z]/g, (c) => c.toUpperCase());
const person = (key) => ({ customer: null, candidates: [], missing: [], person: key });
const mobile = (phone) => '+91' + phone;
const spaced = (phone) => phone.split('').join(' ');

function nameIn(said) {
  const words = said.replace(INTO, ' ').replace(FROM, ' ').replace(/\d+/g, ' ').replace(FILLER, ' ').replace(/\s+/g, ' ').trim();
  return cap(words.match(/^((?:[a-z]+ ){0,2}[a-z]+) ko\b/)?.[1] || '') || null;
}

// Returns null for every sentence that is not about who may open this khata.
export function parseFamily(text) {
  const said = plain(text);
  if (KHATA.test(said)) return null;
  if (LOGOUT.test(said) && ALL_PHONES.test(said)) return { text, intent: 'family_logout', ...person(null) };
  if (INTO.test(said) && ADD.test(said)) {
    const digits = said.replace(/\D/g, '').replace(/^(?:91|0)(?=\d{10}$)/, '');
    return { text, intent: 'family_add', ...person(null), name: nameIn(said), phone: /^[6-9]\d{9}$/.test(digits) ? digits : null };
  }
  if (FROM.test(said) && REMOVE.test(said)) return { text, intent: 'family_remove', ...person(null), name: nameIn(said) };
  return null;
}

function preview(command, people, member) {
  const cmd = { ...command, missing: [] };
  const out = { command: cmd, readback: '', questions: [], ready: false, readOnly: false, warnings: [], conflicts: [] };
  const tell = (readback) => ({ ...out, readback, readOnly: true });
  const ask = (field, question, options = [], kind = 'text') => {
    cmd.missing = [field];
    return { ...out, questions: [{ field, question, options, kind }] };
  };
  if (cmd.intent === 'family_logout') {
    return { ...out, ready: true, readback: 'Aap sab phone se logout ho jayenge, is phone se bhi.' };
  }
  if (member.role !== 'owner') return tell('Yeh sirf dairy ke maalik kar sakte hain.');
  if (cmd.intent === 'family_add') {
    if (!cmd.name) return ask('name', 'Kiska naam jodna hai?');
    if (!cmd.phone) return ask('phone', `${cmd.name} ka 10 ank ka phone number boliye.`);
    return { ...out, ready: true, readback: `${cmd.name}, number ${spaced(cmd.phone)}, aapki dairy ka poora khata dekh aur badal sakenge.` };
  }
  if (!cmd.person) {
    if (!cmd.name) return ask('name', 'Kisko hatana hai?');
    const named = people.filter((p) => p.name.toLowerCase().split(' ')[0] === cmd.name.toLowerCase().split(' ')[0]);
    if (!named.length) return tell(`${cmd.name} is app mein nahi jude hain. Grahak ka doodh band karna ho to boliye: ${cmd.name} ka doodh band karo.`);
    if (named.length > 1) {
      return ask('person', `Kaunse ${cmd.name}?`, named.map((p) => ({ value: p.key, label: `${p.name}, number ke aakhri ank ${p.phone.slice(-4)}` })), undefined);
    }
    cmd.person = named[0].key;
  }
  const chosen = people.find((p) => p.key === cmd.person);
  if (!chosen) return tell('Yeh vyakti ab app mein nahi hain.');
  if (chosen.role === 'owner') return tell('Dairy ke maalik ko nahi hata sakte.');
  cmd.name = chosen.name;
  return { ...out, ready: true, readback: `${chosen.name} ab is khate ko nahi khol payenge. Unki purani entries rahengi.` };
}

function answered(command, field, value, spoken, people) {
  if (!command.missing.includes(field)) return null;
  if (field === 'name') {
    const name = cap(plain(spoken ?? value).replace(/ ko$/, ''));
    return /^[A-Za-z]+(?: [A-Za-z]+){0,2}$/.test(name) ? { ...command, name } : null;
  }
  if (field === 'phone') {
    const phone = resolveSpoken('phone', String(spoken ?? value));
    return phone && /^[6-9]/.test(phone) ? { ...command, phone } : null;
  }
  const last = String(spoken ?? '').replace(/\D/g, '').slice(-4);
  const key = spoken == null ? value : people.filter((p) => last.length === 4 && p.phone.endsWith(last))[0]?.key;
  return people.some((p) => p.key === key) ? { ...command, person: key } : null;
}

// Runs before the khata's own voice routes and passes on everything that is not about family access.
export function createFamilyVoice({ identityStore, draftProofs, resolveDairy }) {
  const router = express.Router();
  const reply = (req, res, command, extra) => {
    const shown = preview(command, identityStore.family(req.member), req.member);
    res.json({ ...shown, ...extra, command: draftProofs.sign(shown.command, req.sessionToken) });
  };
  const open = (req, res, next) => {
    if (!String(req.body?.command?.intent).startsWith('family_')) return next('router');
    req.draft = draftProofs.open(req.body.command, req.sessionToken);
    if (!req.draft) return res.status(409).json({ ok: false, error: 'This voice draft expired. Please repeat the instruction.' });
    next();
  };
  router.post('/api/parse', (req, res, next) => {
    const command = parseFamily(String(req.body?.text || '').slice(0, 500));
    if (!command) return next('router');
    reply(req, res, { ...command, operationId: randomUUID() });
  });
  router.post('/api/answer', open, (req, res) => {
    const { field, value, spoken } = req.body;
    const next = answered(req.draft, field, value, spoken, identityStore.family(req.member));
    reply(req, res, next || req.draft, next ? {} : { unresolved: String(spoken ?? value ?? '') });
  });
  router.post('/api/commit', open, (req, res) => {
    const { draft: command, member } = req;
    if (command.missing.length) return res.status(400).json({ ok: false, error: 'Kuch details baaki hain.' });
    const db = resolveDairy(member.businessId);
    try {
      res.json(saveOnce(db, command, () => {
        let message;
        if (command.intent === 'family_add') {
          identityStore.invite(member, { phone: mobile(command.phone), name: command.name });
          message = `${command.name} ko joda. Wo 7 din ke andar apne number se login karein.`;
        } else if (command.intent === 'family_remove') {
          identityStore.removePerson(member, command.person);
          message = `${command.name} ko app se hataya.`;
        } else {
          identityStore.signOutEverywhere(member);
          message = 'Sab phone se logout ho gaya.';
        }
        audit(db, member.name, command.intent, null, { text: message });
        return { ok: true, message };
      }));
    } catch (error) {
      if (!['OWNER_ONLY', 'OWNER_STAYS', 'PHONE_TAKEN'].includes(error.code)) throw error;
      res.status(400).json({ ok: false, error: error.message });
    }
  });
  return router;
}
```

- [ ] **Step 4: Mount it** in `server/index.js`

```js
import { createFamilyVoice } from './family-voice.js';
```

In `createPrivateApp`, right after `const draftProofs = createDraftProofs();`:

```js
  app.use(createFamilyVoice({ identityStore, draftProofs, resolveDairy }));
```

- [ ] **Step 5: Name the new cards** in `web/src/lib/types.ts` and `web/src/components/Understood.tsx`

```diff
@@ -4,7 +4,8 @@
   | 'skip' | 'extra' | 'temp_qty' | 'ongoing_qty' | 'qty_change' | 'slot_change' | 'ongoing_slot'
   | 'rate' | 'not_received' | 'payment' | 'add_customer' | 'bill' | 'bill_all' | 'query_pending' | 'query_delivery' | 'resume' | 'unknown'
   | 'cancel' | 'undo_last' | 'fix_payment' | 'stop' | 'restart' | 'update_customer' | 'query_customer'
-  | 'query_customers' | 'query_list' | 'ask_ai' | 'finalize_bill';
+  | 'query_customers' | 'query_list' | 'ask_ai' | 'finalize_bill'
+  | 'family_add' | 'family_remove' | 'family_logout';
 
 export interface Command {
   text?: string;
```

```diff
@@ -1,7 +1,7 @@
 import { useEffect, useState } from 'react';
 import { Button } from '@/components/ui/button';
 import {
-  Ban, CalendarOff, CalendarCheck, Check, CircleAlert, Contact, PenLine, Send, Sparkles, Truck, IndianRupee, Mic, MilkOff, PackagePlus, ReceiptText, Repeat, Sunrise, Tag, TriangleAlert, Undo2, UserCheck, UserMinus, UserPlus, Users, Wallet, HelpCircle,
+  Ban, CalendarOff, CalendarCheck, Check, CircleAlert, Contact, PenLine, Send, Sparkles, Truck, IndianRupee, LogOut, Mic, MilkOff, PackagePlus, ReceiptText, Repeat, Sunrise, Tag, TriangleAlert, Undo2, UserCheck, UserMinus, UserPlus, Users, Wallet, HelpCircle,
 } from 'lucide-react';
 import { addDays, fmtDate, fmtDateList, fmtSpan, qtyLabel, qtyShort, rs, slotLabel } from '../lib/format';
 import type { Command, Intent, Preview, Question } from '../lib/types';
@@ -38,6 +38,9 @@
   query_customers: { label: 'Grahakon ki list', icon: Users },
   query_list: { label: 'Grahakon mein se', icon: Users },
   ask_ai: { label: 'Sarvam AI ka jawab', icon: Sparkles },
+  family_add: { label: 'Parivaar mein jodna', icon: UserPlus },
+  family_remove: { label: 'App se hatana', icon: UserMinus },
+  family_logout: { label: 'Sab phone se logout', icon: LogOut },
   unknown: { label: 'Samajh nahi aaya', icon: HelpCircle },
 };
@@ -51,6 +54,7 @@
 // The confirm button says what will happen. On a cancel card a plain "Cancel" next to it would be ambiguous.
 const SAVE_LABEL: Partial<Record<Intent, string>> = {
   finalize_bill: 'Haan, bill final kariye',
+  family_add: 'Haan, jodiye', family_remove: 'Haan, hataiye', family_logout: 'Haan, logout kariye',
   cancel: 'Haan, cancel kariye', undo_last: 'Haan, wapas lo', stop: 'Haan, doodh band kariye', restart: 'Haan, phir shuru kariye', fix_payment: 'Haan, theek kariye', update_customer: 'Haan, badal dijiye',
 };
```

- [ ] **Step 6: Run everything**

Run: `npm test`, `npm run typecheck`, `npm run build`
Expected: PASS, 125 tests. No type errors. The build succeeds.

- [ ] **Step 7: Add to `README.md`**, after the paragraph about replacing the sample domain

```markdown
To try private mode on one computer without Twilio, set `TEST_SMS_CODE` to any six digits. The server then listens only on localhost.

Family members share one khata. The owner says "Parivaar mein Suresh ko jodo" and gives the phone number; Suresh signs in with that number within 7 days. "Suresh ko app se hatao" ends that access at once, and "sab phone se logout karo" signs a person out everywhere.
```

- [ ] **Step 8: Check by hand with two browsers**

Start the server as in Task 3. Sign in as the owner in one browser and, after adding a second number by voice, join with it in a private window.
Expected: both see the same balance after either adds a payment. After "app se hatao", the second window returns to sign-in on its next action. "Sab phone se logout karo" returns the owner to sign-in.

- [ ] **Step 9: Commit**

```bash
git add server web test README.md
git commit -m "Owners add and remove family members by voice"
```

---

## After This Plan

Two real phones still need Twilio Verify and an HTTPS address. Then write the part 2 plan for the Bazaar.
