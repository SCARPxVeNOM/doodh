import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import express from 'express';
import { openDb } from '../server/db.js';
import { finalizeBill } from '../server/final-bill.js';
import { createReceiptShares } from '../server/receipt-shares.js';

test('only shared final versions can be opened; revocation is scoped to the issuing dairy', async (t) => {
  const central = new DatabaseSync(':memory:');
  const shares = createReceiptShares(central);
  const app = express();
  app.use(express.json());
  app.get('/api/r/:token', shares.serve);
  const dbs = ['A', 'B'].map((businessId) => {
    const db = openDb(':memory:');
    db.prepare("INSERT INTO customers(name,start_date) VALUES (?, '2026-01-01')").run('Ramu ' + businessId);
    db.exec("INSERT INTO rates(customer_id,rate,effective_from) VALUES (1,60,'2026-01-01')");
    db.exec("INSERT INTO schedules(customer_id,qty,slot,effective_from) VALUES (1,1,'morning','2026-01-01')");
    app.use('/' + businessId, shares.router({ db, member: { businessId, shopName: 'Dairy ' + businessId } }));
    return db;
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    for (const db of dbs) db.close();
    central.close();
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const month = '2026-01';
  const change = (dairy, method, version = 1) => fetch(origin + '/' + dairy + '/api/bill/1/share', {
    method, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ month, version }),
  });
  assert.equal((await change('A', 'POST')).status, 404);
  for (const db of dbs) assert.ok(finalizeBill(db, { id: 1, month, today: '2026-02-01', actor: 'owner' }).ok);
  assert.equal(central.prepare('SELECT count(*) AS n FROM receipt_shares').get().n, 0);
  dbs[0].exec("INSERT INTO payments(customer_id,date,amount,mode) VALUES (1,'2026-01-15',800,'cash')");
  const a = await (await change('A', 'POST')).json();
  const b = await (await change('B', 'POST')).json();
  const read = (url) => fetch(origin + new URL(url).pathname);
  const response = await read(a.receiptUrl);
  assert.match(new URL(a.receiptUrl).pathname, /^\/api\/r\/[A-Za-z0-9_-]{43}$/);
  assert.match(response.headers.get('cache-control'), /no-store/);
  assert.match(response.headers.get('content-type'), /application\/pdf/);
  const pdf = await response.text();
  assert.match(pdf, /Ramu A/);
  assert.match(pdf, /1,860/); // frozen January close, before the later payment
  assert.doesNotMatch(pdf, /Ramu B/);
  assert.equal((await change('B', 'DELETE')).status, 200);
  assert.equal((await read(b.receiptUrl)).status, 404);
  assert.equal((await read(a.receiptUrl)).status, 200);
  assert.equal((await change('A', 'DELETE')).status, 200);
  assert.equal((await read(a.receiptUrl)).status, 404);
  assert.equal((await fetch(origin + '/api/r/invalid')).status, 404);
});
