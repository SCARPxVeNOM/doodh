import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { audit, getVersion, openDb, tx } from '../server/db.js';
import { useTestDairy } from './helpers/test-dairy.js';

const dairy = useTestDairy({ rephrase: null });

test('a regular khata does not expose either demo reset route', async () => {
  const meta = await (await fetch(dairy.base + '/api/meta')).json();
  assert.equal(meta.demoTools, false);
  const version = await (await fetch(dairy.base + '/api/version')).json();
  for (const route of ['/api/demo/reset', '/api/tasks/reset']) {
    const response = await fetch(dairy.base + route, { method: 'POST' });
    assert.equal(response.status, 404);
  }
  assert.deepEqual(await (await fetch(dairy.base + '/api/version')).json(), version);
});

test('only committed changes in this dairy advance its revision, including across a restart', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'doodh-revision-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const filename = join(dir, 'khata.sqlite');
  const other = openDb(':memory:');
  t.after(() => other.close());
  const first = openDb(filename);
  let committed;
  try {
    const before = getVersion(first);
    const otherBefore = getVersion(other);
    assert.throws(() => tx(first, () => {
      audit(first, 'Maa', 'skip', null, {});
      throw new Error('cancel transaction');
    }), /cancel transaction/);
    assert.equal(getVersion(first), before);
    audit(first, 'Maa', 'skip', null, {});
    committed = getVersion(first);
    assert.ok(committed > before);
    assert.equal(getVersion(other), otherBefore);
  } finally {
    first.close();
  }
  const reopened = openDb(filename);
  try {
    assert.equal(getVersion(reopened), committed);
  } finally {
    reopened.close();
  }
});
