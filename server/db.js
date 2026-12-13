// SQLite storage using Node's built-in driver (no native build step, so Docker stays simple).
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  phone TEXT,
  start_date TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  notes TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Regular schedule is effective-dated: a new row never rewrites past history.
CREATE TABLE IF NOT EXISTS schedules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  qty REAL NOT NULL,
  slot TEXT NOT NULL CHECK (slot IN ('morning','evening')),
  effective_from TEXT NOT NULL,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Rate history is effective-dated too.
CREATE TABLE IF NOT EXISTS rates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  rate REAL NOT NULL,
  effective_from TEXT NOT NULL,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Date-specific exceptions. Corrections void a row; nothing is deleted.
-- type: skip | extra | temp_qty | slot_change | not_received
-- purpose (extra only): paid | compensation
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  type TEXT NOT NULL,
  date TEXT NOT NULL,
  qty REAL,
  slot TEXT,
  purpose TEXT,
  note TEXT,
  source_text TEXT,
  status TEXT NOT NULL DEFAULT 'confirmed',
  recorded_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  voided_by TEXT,
  voided_at TEXT
);

CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  date TEXT NOT NULL,
  amount REAL NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('cash','upi')),
  reference TEXT,
  source_text TEXT,
  status TEXT NOT NULL DEFAULT 'confirmed',
  recorded_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  voided_by TEXT,
  voided_at TEXT
);

-- Finalized bills are versioned snapshots; a correction creates a new version.
CREATE TABLE IF NOT EXISTS bills (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  month TEXT NOT NULL,
  version INTEGER NOT NULL,
  closing REAL NOT NULL,
  snapshot TEXT NOT NULL,
  finalized_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  actor TEXT,
  action TEXT NOT NULL,
  customer_id INTEGER,
  detail TEXT
);

-- User testing: how each task on the voice screen went. Kept across demo resets,
-- so a morning of testers adds up. 'spoken', 'typed', 'tapped' count the inputs it took.
CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  actor TEXT,
  intent TEXT,
  outcome TEXT NOT NULL CHECK (outcome IN ('saved','answered','cancelled')),
  spoken INTEGER NOT NULL DEFAULT 0,
  typed INTEGER NOT NULL DEFAULT 0,
  tapped INTEGER NOT NULL DEFAULT 0,
  questions INTEGER NOT NULL DEFAULT 0,
  retries INTEGER NOT NULL DEFAULT 0,
  ms INTEGER NOT NULL DEFAULT 0,
  undone INTEGER NOT NULL DEFAULT 0
);
-- The result of each voice save, so a save sent again after a lost reply counts once.
CREATE TABLE IF NOT EXISTS saves (
  operation_id TEXT PRIMARY KEY,
  digest TEXT NOT NULL,
  result TEXT NOT NULL,
  at TEXT NOT NULL DEFAULT (datetime('now'))
);
-- Business purchases and sales (another dairy, a chai shop). Never part of a household's bill.
CREATE TABLE IF NOT EXISTS trades (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('sale','purchase')),
  party TEXT NOT NULL,
  qty REAL NOT NULL,
  rate REAL NOT NULL,
  amount REAL NOT NULL,
  source_text TEXT,
  status TEXT NOT NULL DEFAULT 'confirmed',
  recorded_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  voided_by TEXT,
  voided_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_trades_date ON trades(date);
-- The businesses a dairy buys from or sells to. Never households.
CREATE TABLE IF NOT EXISTS vendors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  phone TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
-- Money between the dairy and a vendor: 'in' received, 'out' paid.
CREATE TABLE IF NOT EXISTS vendor_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  vendor_id INTEGER NOT NULL REFERENCES vendors(id),
  date TEXT NOT NULL,
  amount REAL NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('in','out')),
  mode TEXT NOT NULL CHECK (mode IN ('cash','upi')),
  source_text TEXT,
  status TEXT NOT NULL DEFAULT 'confirmed',
  recorded_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  voided_by TEXT,
  voided_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_events_cust_date ON events(customer_id, date);
CREATE INDEX IF NOT EXISTS idx_payments_cust_date ON payments(customer_id, date);

-- The two phones following this khata see a new revision only after a commit.
CREATE TABLE IF NOT EXISTS khata_revision (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  revision INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO khata_revision(id) VALUES (1);
CREATE TRIGGER IF NOT EXISTS khata_revision_after_audit AFTER INSERT ON audit
BEGIN
  UPDATE khata_revision SET revision = revision + 1 WHERE id = 1;
END;
`;

export function openDb(file = process.env.DB_PATH || './data/dairysathi.db') {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  migrate(db);
  return db;
}

// Columns added after the first release. A database from an older copy gains them on start.
function migrate(db) {
  const cols = (t) => new Set(db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name));
  // Rate and schedule changes can be cancelled by voice: like events, they are voided, never deleted.
  for (const t of ['schedules', 'rates']) {
    const c = cols(t);
    if (!c.has('status')) db.exec(`ALTER TABLE ${t} ADD COLUMN status TEXT NOT NULL DEFAULT 'confirmed'`);
    if (!c.has('voided_by')) db.exec(`ALTER TABLE ${t} ADD COLUMN voided_by TEXT`);
    if (!c.has('voided_at')) db.exec(`ALTER TABLE ${t} ADD COLUMN voided_at TEXT`);
  }
  // A save that was taken back ("Wapas lo", "abhi wala wapas lo") is marked, so it is not taken back twice.
  // A business entry names its vendor, once the vendor book exists.
  if (!cols('trades').has('vendor_id')) db.exec('ALTER TABLE trades ADD COLUMN vendor_id INTEGER REFERENCES vendors(id)');
  if (!cols('audit').has('undone')) db.exec('ALTER TABLE audit ADD COLUMN undone INTEGER NOT NULL DEFAULT 0');
}

// Wrap several writes so they land together or not at all. Inside another tx, the outer one decides.
export function tx(db, fn) {
  if (db.isTransaction) return fn();
  db.exec('BEGIN');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

export const getVersion = (db) => db.prepare('SELECT revision FROM khata_revision WHERE id = 1').get().revision;

export function audit(db, actor, action, customerId, detail) {
  const r = db.prepare('INSERT INTO audit (actor, action, customer_id, detail) VALUES (?,?,?,?)')
    .run(actor || null, action, customerId ?? null, typeof detail === 'string' ? detail : JSON.stringify(detail));
  return Number(r.lastInsertRowid);
}

export function resetDb(db) {
  db.exec("DELETE FROM saves; DELETE FROM vendor_payments; DELETE FROM trades; DELETE FROM vendors; DELETE FROM audit; DELETE FROM bills; DELETE FROM payments; DELETE FROM events; DELETE FROM rates; DELETE FROM schedules; DELETE FROM customers; DELETE FROM sqlite_sequence WHERE name IN ('audit', 'trades', 'vendors', 'vendor_payments', 'bills', 'payments', 'events', 'rates', 'schedules', 'customers'); UPDATE khata_revision SET revision = revision + 1 WHERE id = 1;");
}
