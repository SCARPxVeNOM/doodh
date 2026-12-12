import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createBazaarStore } from '../server/bazaar.js';
import { openDb } from '../server/db.js';
import { loadCustomerContext, statementFor } from '../server/ledger.js';
import { seedDemo } from '../server/seed.js';

const chai = { businessId: 'chai-shop' };
const dairy = { businessId: 'home-dairy' };
const morning = Date.parse('2026-12-09T07:00:00+05:30');
const expiry = morning + 3_600_000;
const request = {
  operationId: 'post-1', direction: 'buy', locality: 'Mothrowala',
  quantityMl: 15_000, pricePaisePerLitre: 5_500, expiresAt: expiry,
};
const command = (post, quantityMl, operationId) => ({
  listingId: post.id, expectedVersion: post.version, quantityMl, operationId,
});

function memory(t) {
  const db = openDb(':memory:');
  t.after(() => db.close());
  let time = morning;
  return { db, store: createBazaarStore(db, { now: () => time }), until: (at) => { time = at; } };
}

test('buyer and seller record independent physical pickups without changing the household bill', (t) => {
  const { store, db } = memory(t);
  seedDemo(db, '2026-12-09');
  const customer = db.prepare('SELECT id FROM customers WHERE name = ?').get('Ramesh Kumar');
  const bill = () => statementFor(loadCustomerContext(db, customer.id), '2026-12', '2026-12-09');
  const householdBefore = bill();

  const need = store.createListing(chai, request);
  const offer = store.createListing(dairy, { ...request, direction: 'sell', quantityMl: 20_000, pricePaisePerLitre: null });
  const partial = store.confirmPickup(chai, command(need, 8_000, 'first'));
  assert.equal(partial.remainingMl, 7_000);
  assert.deepEqual(store.listOwnActive(chai), [partial]);
  assert.equal(store.getOwnListing(dairy, offer.id).remainingMl, 20_000);
  const partialOffer = store.confirmPickup(dairy, command(offer, 8_000, 'first'));
  assert.equal(partialOffer.remainingMl, 12_000);
  const filled = store.confirmPickup(chai, command(partial, 7_000, 'second'));
  assert.equal(filled.remainingMl, 0);
  assert.equal(filled.status, 'fulfilled');
  assert.deepEqual(store.listOwnActive(chai), []);
  assert.deepEqual(store.listOwnActive(dairy), [partialOffer]);
  assert.throws(() => store.confirmPickup(chai, command(filled, 1, 'third')), { code: 'LISTING_CLOSED' });
  assert.deepEqual(bill(), householdBefore);
});

test('one business cannot read or change another business listing even with its ID and operation key', (t) => {
  const { store } = memory(t);
  const post = store.createListing(chai, request);
  const pickup = command(post, 10_000, 'collect');
  store.confirmPickup(chai, pickup);
  assert.equal(store.getOwnListing(dairy, post.id), null);
  assert.deepEqual(store.listOwnActive(dairy), []);
  assert.throws(() => store.confirmPickup(dairy, { ...pickup, businessId: chai.businessId }), { code: 'LISTING_NOT_FOUND' });
  assert.throws(() => store.createListing({}, { ...request, businessId: chai.businessId }), { code: 'INVALID_INPUT' });
});

test('deadline hides the post at the exact instant and a retry returns its original committed result', (t) => {
  const { store, until } = memory(t);
  const post = store.createListing(chai, request);
  const pickup = command(post, 500, 'collect');
  const original = store.confirmPickup(chai, pickup);
  store.confirmPickup(chai, command(original, 750, 'collect-again'));
  until(expiry - 1);
  assert.equal(store.listOwnActive(chai)[0].remainingMl, 13_750);
  until(expiry);
  assert.deepEqual(store.listOwnActive(chai), []);
  assert.equal(store.getOwnListing(chai, post.id).status, 'expired');
  assert.throws(() => store.createListing(chai, { ...request, operationId: 'fresh' }), { code: 'INVALID_INPUT' });
  assert.throws(() => store.confirmPickup(chai, { ...pickup, operationId: 'late', expectedVersion: 3 }), { code: 'LISTING_CLOSED' });
  assert.deepEqual(store.createListing(chai, request), post);
  assert.deepEqual(store.confirmPickup(chai, pickup), original);
  assert.throws(() => store.createListing(chai, { ...request, direction: 'sell' }), { code: 'OPERATION_CONFLICT' });
  assert.throws(() => store.confirmPickup(chai, { ...pickup, quantityMl: 250 }), { code: 'OPERATION_CONFLICT' });
});

test('invalid quantities, stale readbacks and over-collection leave the balance and operation key untouched', (t) => {
  const { store } = memory(t);
  for (const quantityMl of [0, -1, 0.25, '2', Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => store.createListing(chai, { ...request, quantityMl }), { code: 'INVALID_INPUT' });
  }
  const post = store.createListing(chai, request);
  const first = store.confirmPickup(chai, command(post, 1_000, 'first'));
  const retry = command(post, 2_000, 'second');
  assert.throws(() => store.confirmPickup(chai, retry), { code: 'STALE_VERSION' });
  assert.throws(() => store.confirmPickup(chai, command(first, 14_001, 'second')), { code: 'EXCEEDS_REMAINING' });
  assert.deepEqual(store.getOwnListing(chai, post.id), first);
  const saved = store.confirmPickup(chai, { ...retry, expectedVersion: first.version });
  assert.equal(saved.remainingMl, 12_000);
  assert.equal(saved.version, 3);
});

test('independent SQLite connections cannot overwrite a pickup and its confirmation survives reopening', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'doodh-bazaar-'));
  const file = path.join(dir, 'community.sqlite');
  const connections = [];
  function connect() {
    const db = openDb(file);
    connections.push(db);
    return { db, store: createBazaarStore(db, { now: () => morning }) };
  }
  try {
    const a = connect();
    const b = connect();
    const listing = a.store.createListing(chai, request);
    const pickup = command(listing, 8_000, 'first');
    a.db.exec('BEGIN IMMEDIATE');
    try {
      assert.throws(() => b.store.confirmPickup(chai, pickup), { errcode: 5 }); // SQLITE_BUSY
    } finally {
      a.db.exec('ROLLBACK');
    }
    const confirmed = a.store.confirmPickup(chai, pickup);
    assert.throws(() => b.store.confirmPickup(chai, command(listing, 8_000, 'competing')), { code: 'STALE_VERSION' });
    while (connections.length) connections.pop().close();
    const reopened = connect().store;
    assert.deepEqual(reopened.confirmPickup(chai, pickup), confirmed);
    assert.deepEqual(reopened.listOwnActive(chai), [confirmed]);
  } finally {
    while (connections.length) connections.pop().close();
    for (const name of [file, file + '-wal', file + '-shm']) rmSync(name, { force: true });
    rmdirSync(dir);
  }
});
