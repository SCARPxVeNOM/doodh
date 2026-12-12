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
