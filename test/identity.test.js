import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createIdentityStore } from '../server/identity.js';

const phone = '+919876543210';
const profile = { name: 'Asha', locality: 'Mothrowala' };

function setup(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  let time = 1000;
  const store = createIdentityStore(db, { now: () => time, sessionTtlMs: 100 });
  return { db, store, setTime(value) { time = value; } };
}

test('verified owners get distinct businesses and repeated sign-in reuses the original membership', (t) => {
  const { db, store } = setup(t);
  const first = store.signInVerifiedOwner(phone, profile);
  const second = store.signInVerifiedOwner('+919876543211', { ...profile, businessId: first.member.businessId });
  const again = store.signInVerifiedOwner(phone);
  assert.notEqual(first.member.businessId, second.member.businessId);
  assert.deepEqual(again.member, first.member);
  assert.notEqual(again.token, first.token);
  assert.equal(first.member.role, 'owner');
  assert.deepEqual(store.resolveSession(first.token), first.member);
  assert.deepEqual(store.resolveSession(second.token), second.member);
  assert.equal(db.prepare('SELECT count(*) AS n FROM businesses').get().n, 2);
  assert.equal(db.prepare('SELECT count(*) AS n FROM sessions WHERE token_hash=?').get(first.token).n, 0);
});

test('expiry, sign-out and a membership change invalidate the corresponding session', (t) => {
  const { db, store, setTime } = setup(t);
  const first = store.signInVerifiedOwner(phone, profile);
  const another = store.signInVerifiedOwner(phone);
  store.revokeSession(another.token);
  assert.equal(store.resolveSession(another.token), null);
  setTime(first.expiresAt - 1);
  assert.deepEqual(store.resolveSession(first.token), first.member);
  setTime(first.expiresAt);
  assert.equal(store.resolveSession(first.token), null);
  const fresh = store.signInVerifiedOwner(phone);
  const second = store.signInVerifiedOwner('+919876543211', profile);
  db.prepare('UPDATE memberships SET business_id=? WHERE account_id=?')
    .run(second.member.businessId, fresh.member.accountId);
  assert.equal(store.resolveSession(fresh.token), null);
  assert.equal(store.resolveSession(undefined), null);
});

test('incomplete registrations leave no identity or session records', (t) => {
  const { db, store } = setup(t);
  assert.throws(() => store.signInVerifiedOwner('9876543210', profile), { code: 'INVALID_INPUT' });
  assert.throws(() => store.signInVerifiedOwner(phone, { name: 'Asha' }), { code: 'INVALID_INPUT' });
  assert.throws(() => store.signInVerifiedOwner(phone), { code: 'INVALID_INPUT' });
  for (const table of ['accounts', 'businesses', 'memberships', 'sessions']) {
    assert.equal(db.prepare('SELECT count(*) AS n FROM ' + table).get().n, 0);
  }
});
