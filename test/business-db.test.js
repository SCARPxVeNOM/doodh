import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createBusinessDbResolver } from '../server/business-db.js';

test('business ledgers start empty, remain separate and survive restart', (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), 'doodh-business-'));
  let resolver = createBusinessDbResolver(directory);
  t.after(() => {
    resolver.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const ids = [randomUUID(), randomUUID()];
  for (const [index, id] of ids.entries()) {
    const db = resolver.resolve(id);
    assert.equal(db, resolver.resolve(id));
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM customers').get().n, 0);
    const insert = db.prepare('INSERT INTO customers(name,start_date) VALUES (?,?)');
    assert.equal(insert.run('Ramu ' + index, '2026-12-01').lastInsertRowid, 1);
  }
  const first = resolver.resolve(ids[0]);
  resolver.close();
  assert.throws(() => first.prepare('SELECT 1'));
  assert.throws(() => resolver.resolve(ids[0]), /closed/);
  resolver = createBusinessDbResolver(directory);
  for (const [index, id] of ids.entries()) {
    assert.equal(resolver.resolve(id).prepare('SELECT name FROM customers WHERE id=1').get().name, 'Ramu ' + index);
  }
  for (const invalid of ['../other', 'identity.sqlite', 'A' + ids[0].slice(1), null]) {
    assert.throws(() => resolver.resolve(invalid), /Invalid business ID/);
  }
});
