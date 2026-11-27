import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, audit, getVersion, resetDb, tx } from './db.js';
import { todayIST, monthOf, monthEnd, eachDay } from './dates.js';
import { parseCommand, resolveSpoken, transliterate } from './parser.js';
import { preview, applyAnswer, commit, customerSummary, deliveryList, pendingList, pendingReadback, billReadback } from './actions.js';
import { loadCustomerContext, statementFor, dayPlan } from './ledger.js';
import { billLines, whatsappText, reminderText, waLink } from './bill.js';
import { seedDemo } from './seed.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);

export function createApp(db) {
  const app = express();
  app.use(express.json({ limit: '100kb' }));
  app.use(express.static(path.join(__dirname, '..', 'dist')));

  const actor = (req) => String(req.get('x-operator') || 'Family').slice(0, 40);
  const customersLite = () => db.prepare('SELECT id, name, phone FROM customers WHERE active=1 ORDER BY name').all();
  const today = () => todayIST();
  const wrap = (fn) => async (req, res) => {
    try { await fn(req, res); } catch (e) { console.error(e); res.status(500).json({ error: e.message }); }
  };

  app.get('/api/health', (_req, res) => res.json({ ok: true }));
  app.get('/api/meta', (_req, res) => res.json({
    today: today(), version: getVersion(),
    business: process.env.BUSINESS_NAME || 'DairySathi Doodh Seva',
  }));
  app.get('/api/version', (_req, res) => res.json({ version: getVersion() }));

  /* ---- Voice / text commands ---- */

  app.post('/api/parse', wrap(async (req, res) => {
    const text = String(req.body.text || '').trim().slice(0, 500);
    if (!text) return res.status(400).json({ error: 'Kuch boliye.' });
    const customers = customersLite();
    const cmd = parseCommand(text, { customers, today: today() });
    res.json(withReadOnlyData(preview(db, cmd, customers, today())));
  }));

  app.post('/api/answer', wrap((req, res) => {
    const { command, field, spoken } = req.body;
    let { value } = req.body;
    const customers = customersLite();
    if (spoken != null) {
      const q = (preview(db, command, customers, today()).questions || []).find((x) => x.field === field);
      value = transliterateName(field, spoken, () => resolveSpoken(field, spoken, { customers, today: today(), options: q?.options || [] }));
      if (value == null) return res.json({ ...withReadOnlyData(preview(db, command, customers, today())), unresolved: spoken });
    }
    const cmd = applyAnswer(command, field, value, customers, today());
    res.json(withReadOnlyData(preview(db, cmd, customers, today())));
  }));

  app.post('/api/commit', wrap((req, res) => {
    const { command, force } = req.body;
    const out = commit(db, command, actor(req), { force: !!force, today: today() });
    res.status(out.ok ? 200 : 409).json(out);
  }));

  // Bills and "who owes" are read-only: answer them straight away.
  function withReadOnlyData(p) {
    const cmd = p.command;
    if (cmd.intent === 'query_pending') {
      p.pending = pendingWithReminders();
      p.readback = pendingReadback(p.pending);
    }
    if (cmd.intent === 'bill' && cmd.customer) {
      p.bill = buildBill(cmd.customer.id, cmd.month);
      if (p.bill && !p.bill.empty) p.readback = billReadback(p.bill.customer.name, p.bill.statement);
    }
    return p;
  }

  /* ---- Customers ---- */

  app.get('/api/customers', wrap((_req, res) => {
    const ids = db.prepare('SELECT id FROM customers WHERE active=1 ORDER BY name').all();
    res.json(ids.map(({ id }) => customerSummary(db, id, today())));
  }));

  app.post('/api/customers', wrap((req, res) => {
    const { name, phone, qty, slot, rate, start_date } = req.body;
    if (!name || !(qty > 0) || !['morning', 'evening'].includes(slot) || !(rate > 0)) {
      return res.status(400).json({ error: 'Naam, quantity, subah/shaam aur rate zaroori hain.' });
    }
    const out = commit(db, { intent: 'add_customer', missing: [], name: String(name).trim(), phone, qty: Number(qty), slot, rate: Number(rate), start_date: start_date || today(), text: '(form)' }, actor(req), { today: today() });
    res.json(out);
  }));

  app.get('/api/customers/:id', wrap((req, res) => {
    const id = Number(req.params.id);
    const ctx = loadCustomerContext(db, id);
    if (!ctx) return res.status(404).json({ error: 'Customer nahi mila' });
    res.json({
      summary: customerSummary(db, id, today()),
      events: db.prepare('SELECT * FROM events WHERE customer_id=? ORDER BY date DESC, id DESC LIMIT 200').all(id),
      payments: db.prepare('SELECT * FROM payments WHERE customer_id=? ORDER BY date DESC, id DESC').all(id),
      rates: ctx.rates,
      schedules: ctx.schedules,
      bills: db.prepare('SELECT id, month, version, closing, finalized_by, created_at FROM bills WHERE customer_id=? ORDER BY month DESC, version DESC').all(id),
    });
  }));

  // Corrections never delete: the original record stays, marked void, in the audit trail.
  for (const table of ['events', 'payments']) {
    app.post(`/api/${table}/:id/void`, wrap((req, res) => {
      const row = db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(Number(req.params.id));
      if (!row || row.status !== 'confirmed') return res.status(404).json({ error: 'Record nahi mila' });
      db.prepare(`UPDATE ${table} SET status='voided', voided_by=?, voided_at=datetime('now') WHERE id=?`).run(actor(req), row.id);
      audit(db, actor(req), `void_${table === 'events' ? row.type : 'payment'}`, row.customer_id, { text: `Cancelled: ${row.note || row.source_text || ''}`, id: row.id });
      res.json({ ok: true });
    }));
  }

  // Cancel several records at once: an undo right after saving, or every day of one
  // instruction from the customer's timeline. One entry in the family log.
  app.post('/api/void', wrap((req, res) => {
    const pick = (v) => (Array.isArray(v) ? v.map(Number).filter(Number.isInteger).slice(0, 400) : []);
    const ids = { events: pick(req.body.events), payments: pick(req.body.payments) };
    const out = tx(db, () => {
      const done = [];
      for (const table of ['events', 'payments']) {
        for (const id of ids[table]) {
          const row = db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(id);
          if (!row || row.status !== 'confirmed') continue;
          db.prepare(`UPDATE ${table} SET status='voided', voided_by=?, voided_at=datetime('now') WHERE id=?`).run(actor(req), id);
          done.push(row);
        }
      }
      if (done.length) {
        const first = done[0];
        const what = first.note || first.source_text || '';
        audit(db, actor(req), req.body.undo ? 'undo' : 'void', first.customer_id, {
          text: `${req.body.undo ? 'Wapas liya' : 'Cancel kiya'}: ${what}${done.length > 1 ? ` (${done.length} entries)` : ''}`,
        });
      }
      return done.length;
    });
    res.status(out ? 200 : 404).json({ ok: out > 0, count: out });
  }));

  // One month of a customer's milk, day by day, from the same rules the bill uses.
  app.get('/api/customers/:id/calendar', wrap((req, res) => {
    const id = Number(req.params.id);
    const ctx = loadCustomerContext(db, id);
    if (!ctx) return res.status(404).json({ error: 'Customer nahi mila' });
    const month = /^\d{4}-\d{2}$/.test(String(req.query.month)) ? String(req.query.month) : monthOf(today());
    const days = [];
    for (const date of eachDay(`${month}-01`, monthEnd(month))) {
      const p = dayPlan(ctx, date);
      if (!p) { days.push({ date, none: true }); continue; }
      const extras = p.extras.map((e) => ({ qty: e.qty, purpose: e.purpose, by: e.recorded_by }));
      const litres = p.skip ? 0 : Math.round((p.qty + extras.reduce((s, e) => s + e.qty, 0)) * 1000) / 1000;
      days.push({
        date, litres, qty: p.qty, regularQty: p.regularQty, slot: p.slot, regularSlot: p.regularSlot,
        skip: Boolean(p.skip), skipBy: p.skip?.recorded_by || null,
        notReceived: Boolean(p.notReceived), extras, rate: p.rate,
      });
    }
    res.json({ month, today: today(), start: ctx.customer.start_date, days });
  }));

  /* ---- Delivery list ---- */

  app.get('/api/delivery', wrap((req, res) => res.json(deliveryList(db, String(req.query.date || today())))));

  /* ---- Bills ---- */

  function buildBill(id, month, full = false) {
    const ctx = loadCustomerContext(db, id);
    if (!ctx) return null;
    const through = full ? monthEnd(month) : (monthEnd(month) < today() ? monthEnd(month) : today());
    const st = statementFor(ctx, month, through);
    if (!st) return { customer: ctx.customer, month, empty: true };
    const text = whatsappText(ctx.customer, st);
    const versions = db.prepare('SELECT version, closing, finalized_by, created_at FROM bills WHERE customer_id=? AND month=? ORDER BY version DESC').all(id, month);
    return {
      customer: { id, name: ctx.customer.name, phone: ctx.customer.phone },
      month, through, partial: through < monthEnd(month), statement: st, lines: billLines(st),
      whatsapp: text, waLink: waLink(ctx.customer.phone, text), versions,
      changedSinceFinal: versions.length > 0 && Math.abs(versions[0].closing - st.closing) > 0.009,
    };
  }

  app.get('/api/bill/:id', wrap((req, res) => {
    const month = String(req.query.month || monthOf(today()));
    const b = buildBill(Number(req.params.id), month, req.query.full === '1');
    if (!b) return res.status(404).json({ error: 'Customer nahi mila' });
    res.json(b);
  }));

  app.post('/api/bill/:id/finalize', wrap((req, res) => {
    const id = Number(req.params.id);
    const month = String(req.body.month);
    if (!/^\d{4}-\d{2}$/.test(month)) return res.status(400).json({ error: 'Mahina galat hai' });
    const b = buildBill(id, month, true);
    if (!b || b.empty) return res.status(400).json({ error: 'Is mahine ka koi hisaab nahi hai' });
    const v = (db.prepare('SELECT MAX(version) v FROM bills WHERE customer_id=? AND month=?').get(id, month).v || 0) + 1;
    db.prepare('INSERT INTO bills (customer_id, month, version, closing, snapshot, finalized_by) VALUES (?,?,?,?,?,?)')
      .run(id, month, v, b.statement.closing, JSON.stringify(b.statement), actor(req));
    audit(db, actor(req), 'bill_final', id, { text: `${b.customer.name}: ${month} bill v${v} final (₹${b.statement.closing})` });
    res.json({ ok: true, version: v });
  }));

  function pendingWithReminders() {
    return pendingList(db, today()).map((p) => {
      const text = reminderText(p, p.due, p.lastMonth);
      return { ...p, reminder: text, waLink: p.phone ? waLink(p.phone, text) : null };
    });
  }

  app.get('/api/pending', wrap((_req, res) => {
    const list = pendingWithReminders();
    res.json({ total: Math.round(list.reduce((s, p) => s + p.due, 0) * 100) / 100, list });
  }));

  /* ---- Activity (shared family log) ---- */

  app.get('/api/activity', wrap((req, res) => {
    const rows = db.prepare(`SELECT a.*, c.name AS customer_name FROM audit a LEFT JOIN customers c ON c.id = a.customer_id
      ORDER BY a.id DESC LIMIT ?`).all(Math.min(200, Number(req.query.limit) || 50));
    res.json(rows.map((r) => ({ ...r, detail: safeJson(r.detail) })));
  }));

  app.post('/api/demo/reset', wrap((req, res) => {
    resetDb(db);
    seedDemo(db, today());
    audit(db, actor(req), 'demo_reset', null, { text: 'Demo data reset' });
    res.json({ ok: true });
  }));

  return app;
}

// Spoken names in Devanagari are stored in Latin script so search and WhatsApp text stay consistent.
function transliterateName(field, spoken, resolve) {
  if (field !== 'name') return resolve();
  return resolveSpoken('name', transliterate(spoken));
}

const safeJson = (s) => { try { return JSON.parse(s); } catch { return { text: s }; } };

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const db = openDb();
  const n = db.prepare('SELECT COUNT(*) n FROM customers').get().n;
  if (n === 0 && process.env.SEED_DEMO !== 'false') { seedDemo(db); console.log('Loaded demo data.'); }
  createApp(db).listen(PORT, '0.0.0.0', () => {
    console.log(`BolKar DairySathi running on http://localhost:${PORT}`);
  });
}
