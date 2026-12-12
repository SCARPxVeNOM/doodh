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
