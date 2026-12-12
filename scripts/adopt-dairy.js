import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { constants, copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { businessDbPath } from '../server/business-db.js';
import { openDb } from '../server/db.js';
import { monthEnd } from '../server/dates.js';
import { loadCustomerContext, statementFor } from '../server/ledger.js';

function withDb(db, action) {
  try { return action(db); } finally { db.close(); }
}

function verify(db) {
  if (db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok' ||
      db.prepare('PRAGMA foreign_key_check').get()) throw new Error('SQLite integrity check failed.');
}

function inventory(db) {
  verify(db);
  const schema = db.prepare('SELECT name, sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY name').all();
  const hash = createHash('sha256').update(JSON.stringify(schema));
  const counts = {};
  for (const { name } of db.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all()) {
    const identifier = '"' + name.replaceAll('"', '""') + '"';
    let count = 0;
    for (const row of db.prepare('SELECT * FROM ' + identifier + ' ORDER BY rowid').iterate()) {
      hash.update(JSON.stringify(row) + '\n');
      count++;
    }
    counts[name] = count;
  }
  return { digest: hash.digest('hex'), counts };
}

function reconcile(db, months) {
  const records = inventory(db);
  const balances = db.prepare('SELECT id FROM customers ORDER BY id').all().map(({ id }) => {
    const context = loadCustomerContext(db, id);
    return [id, ...months.map(month => statementFor(context, month, monthEnd(month))?.closing ?? null)];
  });
  return { ...records, balances };
}

const readOnly = file => new DatabaseSync(file, { readOnly: true });

function installOrCompare(staged, destination, expected, inspect) {
  try {
    copyFileSync(staged, destination, constants.COPYFILE_EXCL);
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    const existing = withDb(readOnly(destination), inspect);
    if (JSON.stringify(existing) !== JSON.stringify(expected)) {
      throw new Error('Existing file differs; refusing to replace ' + destination);
    }
    return false;
  }
  const installed = withDb(readOnly(destination), inspect);
  if (JSON.stringify(installed) !== JSON.stringify(expected)) {
    throw new Error('Installed file failed reconciliation: ' + destination);
  }
  return true;
}

// Run with both services offline. Keep the unmigrated snapshot for rollback.
export function adoptDairy({ source, backupFile, identityFile, businessId, directory, months }) {
  if (months?.length !== 2 || months[0] === months[1] ||
      !months.every(month => /^\d{4}-(0[1-9]|1[0-2])$/.test(month))) {
    throw new Error('Supply two distinct reconciliation months in YYYY-MM format.');
  }
  const target = businessDbPath(directory, businessId);
  if (new Set([source, backupFile, target, identityFile].map(file => path.resolve(file))).size !== 4) {
    throw new Error('Source, backup, identity and destination must be separate files.');
  }
  const member = withDb(readOnly(identityFile), db => db.prepare(
    "SELECT 1 FROM memberships WHERE business_id = ? AND role = 'owner'").get(businessId));
  if (!member) throw new Error('No registered owner for the specified business.');

  mkdirSync(directory, { recursive: true });
  mkdirSync(path.dirname(backupFile), { recursive: true });
  const staging = mkdtempSync(path.join(directory, '.adoption-'));
  const backupStage = mkdtempSync(path.join(path.dirname(backupFile), '.backup-'));
  try {
    const snapshot = path.join(backupStage, 'original.sqlite');
    const original = withDb(readOnly(source), db => {
      // Fail early on a mistyped or unrelated source.
      db.prepare('SELECT id, name, start_date FROM customers LIMIT 1').get();
      const records = inventory(db);
      db.prepare('VACUUM INTO ?').run(snapshot);
      return records;
    });
    if (withDb(readOnly(snapshot), inventory).digest !== original.digest) throw new Error('Backup reconciliation failed.');
    installOrCompare(snapshot, backupFile, original, inventory);

    const restore = path.join(staging, 'restored.sqlite');
    const baseline = path.join(staging, 'reference.sqlite');
    copyFileSync(snapshot, baseline);
    copyFileSync(backupFile, restore);
    const inspect = db => reconcile(db, months);
    const expected = withDb(openDb(baseline), inspect);
    const actual = withDb(openDb(restore), inspect);
    if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error('Restored khata reconciliation failed.');
    const installed = installOrCompare(restore, target, expected, inspect);
    return { installed, target, backupFile, counts: actual.counts, months, customersChecked: actual.balances.length };
  } finally {
    rmSync(backupStage, { recursive: true, force: true });
    rmSync(staging, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [source, backupFile, identityFile, businessId, directory, ...months] = process.argv.slice(2);
  try {
    if (!directory) throw new Error('Usage: node scripts/adopt-dairy.js SOURCE BACKUP IDENTITY BUSINESS_UUID DAIRY_DIRECTORY MONTH_1 MONTH_2');
    console.log(JSON.stringify(adoptDairy({ source, backupFile, identityFile, businessId, directory, months }), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
