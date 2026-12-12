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
  restarted.releaseCode(phone);
  assert.equal(restarted.reserveCode(phone), true);
  assert.equal(restarted.reserveCode(phone), false);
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
  assert.throws(() => store.removePerson(a, b.accountId), { code: 'NOT_FAMILY' });
  assert.equal(store.family(b).length, 1);
  store.invite(a, { phone: guest, name: 'Suresh' });
  assert.deepEqual(store.family(a).map((p) => [p.name, p.role, p.pending]), [['Asha', 'owner', 0], ['Suresh', 'operator', 1]]);
  assert.throws(() => store.removePerson(b, guest), { code: 'NOT_FAMILY' });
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

test('removing an invited person still works if they joined a moment earlier', (t) => {
  const { store } = setup(t);
  const owner = store.signInVerifiedOwner(phone, profile).member;
  const guest = '+919876543212';
  store.invite(owner, { phone: guest, name: 'Mohan' });
  const [pending] = store.family(owner).filter((p) => p.pending);
  const joined = store.joinInvitedDairy(store.signInVerifiedPhone(guest).ticket);
  store.removePerson(owner, pending.key);
  assert.equal(store.resolveSession(joined.token), null);
  assert.equal(store.family(owner).length, 1);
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
