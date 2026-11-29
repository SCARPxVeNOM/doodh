import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, audit, getVersion, resetDb, tx } from './db.js';
import { todayIST, monthOf, monthEnd, eachDay, addDays, fmtMonth, fmtDate } from './dates.js';
import { parseCommand, resolveSpoken, transliterate } from './parser.js';
import { fmtRs, preview, applyAnswer, commit, undoSave, customerSummary, deliveryList, deliveryReadback, salesReport, salesReadback, isRealDate, pendingList, pendingReadback, billReadback, customersReport, customersReadback, listReport, businessFacts } from './actions.js';
import { loadCustomerContext, statementFor, dayPlan } from './ledger.js';
import { billLines, whatsappText, reminderText, waLink } from './bill.js';
import { receiptData, encodeReceipt, decodeReceipt, receiptPdf, receiptFileName } from './receipt.js';
import { seedDemo } from './seed.js';
import { createRephraser } from './ai.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);

// A task is done when it was saved or answered. "Voice only" means every input in it
// was spoken: the instruction, each answer and the final "haan".
export function taskSummary(rows) {
  const done = rows.filter((r) => r.outcome !== 'cancelled');
  const secs = done.map((r) => r.ms / 1000).sort((a, b) => a - b);
  const mid = secs.length >> 1;
  const median = !secs.length ? null : secs.length % 2 ? secs[mid] : (secs[mid - 1] + secs[mid]) / 2;
  return {
    total: rows.length,
    done: done.length,
    cancelled: rows.length - done.length,
    voiceOnly: done.filter((r) => r.spoken > 0 && !r.typed && !r.tapped).length,
    medianSeconds: median == null ? null : Math.round(median * 10) / 10,
    undone: rows.filter((r) => r.undone).length,
    testers: new Set(rows.map((r) => r.actor)).size,
    recent: rows.slice(0, 8),
  };
}

export function createApp(db, { rephrase = createRephraser() } = {}) {
  const app = express();
  app.set('trust proxy', true); // behind the demo host's proxy, links must keep https
  app.use(express.json({ limit: '100kb' }));
  // The background photo is AVIF, which this version of express.static does not know the type of.
  app.use(express.static(path.join(__dirname, '..', 'dist'), {
    setHeaders: (res, file) => { if (file.endsWith('.avif')) res.setHeader('Content-Type', 'image/avif'); },
  }));

  const actor = (req) => String(req.get('x-operator') || 'Family').slice(0, 40);
  const customersLite = () => db.prepare('SELECT id, name, phone FROM customers WHERE active=1 ORDER BY name').all();
  const today = () => todayIST();
  // Where receipt links point. PUBLIC_URL wins, so a phone outside the house can open them.
  const origin = (req) => (process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
  const business = () => process.env.BUSINESS_NAME || 'DairySathi Doodh Seva';
  const wrap = (fn) => async (req, res) => {
    try { await fn(req, res); } catch (e) { console.error(e); res.status(500).json({ error: e.message }); }
  };

  app.get('/api/health', (_req, res) => res.json({ ok: true }));
  app.get('/api/meta', (_req, res) => res.json({
    today: today(), version: getVersion(),
    business: process.env.BUSINESS_NAME || 'DairySathi Doodh Seva',
    ai: { enabled: Boolean(rephrase), provider: 'Sarvam AI', model: rephrase?.model ?? null, ...(rephrase?.today?.() || {}) },
  }));
  app.get('/api/version', (_req, res) => res.json({ version: getVersion() }));

  /* ---- Voice / text commands ---- */

  app.post('/api/parse', wrap(async (req, res) => {
    const text = String(req.body.text || '').trim().slice(0, 500);
    if (!text) return res.status(400).json({ error: 'Kuch boliye.' });
    const customers = customersLite();
    let cmd = parseCommand(text, { customers, today: today() });
    // Not understood by the rules, or they could not tell which customer it is about: ask Sarvam AI
    // (if a key is set) to restate it in plain Hinglish, then read that with the same rules. Sarvam's
    // reading is used only when it leaves fewer questions. The person's own words stay as the source.
    let aiStatus = null;
    const gaps = (c) => (c.intent === 'unknown' ? Infinity : c.missing.length);
    const unsure = cmd.intent === 'unknown' || (cmd.missing.includes('customer') && !cmd.candidates?.length);
    if (unsure) {
      const r = rephrase ? await rephrase(text, { customers, today: today() }) : { status: 'off' };
      const again = r.text && !r.status ? parseCommand(r.text, { customers, today: today() }) : null;
      if (again && gaps(again) < gaps(cmd)) cmd = { ...again, text, aiText: r.text };
      else if (r.status === 'question' && rephrase.answer) {
        // A question no form covers ("sabse purana grahak kaun hai?"): Sarvam answers it from the
        // records, and every number in the answer must be one the records (or the question) hold.
        const a = await rephrase.answer(text, { facts: businessFacts(db, today()), today: today() });
        if (a.text) cmd = { text, intent: 'ask_ai', missing: [], customer: null, candidates: [], answer: a.text };
        else if (cmd.intent === 'unknown') aiStatus = a.status || 'not-understood';
      } else if (cmd.intent === 'unknown') aiStatus = r.status === 'question' ? 'not-understood' : r.status || 'not-understood';
    }
    const out = withReadOnlyData(preview(db, cmd, customers, today(), { actor: actor(req) }), req);
    res.json(aiStatus ? { ...out, aiStatus } : out);
  }));

  app.post('/api/answer', wrap((req, res) => {
    const { command, field, spoken } = req.body;
    let { value } = req.body;
    if (!command || typeof command !== 'object' || typeof field !== 'string') return res.status(400).json({ error: 'Pehle instruction boliye.' });
    const customers = customersLite();
    const opts = { actor: actor(req) };
    if (spoken != null) {
      const q = (preview(db, command, customers, today(), opts).questions || []).find((x) => x.field === field);
      value = transliterateName(field, spoken, () => resolveSpoken(field, spoken, { customers, today: today(), options: q?.options || [] }));
      if (value == null) return res.json({ ...withReadOnlyData(preview(db, command, customers, today(), opts), req), unresolved: spoken });
    }
    const cmd = applyAnswer(command, field, value, customers, today());
    res.json(withReadOnlyData(preview(db, cmd, customers, today(), opts), req));
  }));

  app.post('/api/commit', wrap((req, res) => {
    const { command, force } = req.body;
    const out = commit(db, command, actor(req), { force: !!force, today: today() });
    res.status(out.ok ? 200 : out.invalid ? 400 : 409).json(out);
  }));

  // Bills, "who owes" and "how much milk goes out" are read-only: answer them straight away.
  function withReadOnlyData(p, req) {
    const cmd = p.command;
    if (cmd.intent === 'query_pending') {
      p.pending = pendingWithReminders();
      p.readback = pendingReadback(p.pending);
    }
    if (cmd.intent === 'query_delivery') {
      if (cmd.missing.includes('customer')) { /* the question names who was not found */ }
      else if (cmd.from) {
        p.sales = salesReport(db, { from: cmd.from, to: cmd.to, customerId: cmd.customer?.id, today: today() });
        p.readback = salesReadback(p.sales, { today: today(), customer: cmd.customer, label: cmd.period, measure: cmd.measure });
      } else {
        p.delivery = deliveryList(db, cmd.date);
        p.readback = deliveryReadback(p.delivery, { today: today(), slot: cmd.slot, customer: cmd.customer });
      }
    }
    if (cmd.intent === 'bill' && cmd.customer) {
      p.bill = buildBill(cmd.customer.id, cmd.month, false, req);
      if (p.bill && !p.bill.empty) p.readback = billReadback(p.bill.customer.name, p.bill.statement);
    }
    // "Kitne grahak hain", "subah wale kaun hain", "kaun kaun band hai".
    if (cmd.intent === 'query_customers') {
      p.customers = customersReport(db, today());
      p.readback = customersReadback(p.customers, { slot: cmd.slot, filter: cmd.filter, names: cmd.names });
    }
    // "Kis kis ka rate 60 se zyada hai", "sabse purana grahak kaun hai": worked out here, no AI.
    if (cmd.intent === 'query_list') {
      const r = listReport(db, cmd, today());
      p.found = r.rows;
      p.readback = r.readback;
    }
    // "Sabka hisaab kar do", "sabko receipt bhej do": every customer's bill for the month.
    if (cmd.intent === 'bill_all') {
      p.bills = billsFor(cmd.month, req);
      p.readback = billsReadback(p.bills);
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
    // "Wapas lo" right after a save: take back exactly what that save did, from its entry in the family log.
    if (req.body.audit != null) {
      const out = undoSave(db, actor(req), Number(req.body.audit));
      return res.status(out.ok ? 200 : 404).json({ ok: out.ok, count: out.count });
    }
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
    const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(String(req.query.month)) ? String(req.query.month) : monthOf(today());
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

  app.get('/api/delivery', wrap((req, res) => {
    const date = String(req.query.date || today());
    if (!isRealDate(date)) return res.status(400).json({ error: 'Tareekh sahi nahi hai.' });
    res.json(deliveryList(db, date));
  }));

  /* ---- Bills ---- */

  function buildBill(id, month, full = false, req = null) {
    const ctx = loadCustomerContext(db, id);
    if (!ctx) return null;
    const through = full ? monthEnd(month) : (monthEnd(month) < today() ? monthEnd(month) : today());
    const st = statementFor(ctx, month, through);
    if (!st) return { customer: ctx.customer, month, empty: true };
    // The receipt PDF link carries the bill as it is now, so what was sent stays what was sent.
    const receipt = receiptData(ctx.customer, st, { business: business(), upiId: process.env.UPI_ID, today: today() });
    const receiptUrl = req ? `${origin(req)}/api/r/${encodeReceipt(receipt)}` : null;
    const text = whatsappText(ctx.customer, st) + (receiptUrl ? `\n\nReceipt (PDF): ${receiptUrl}` : '');
    const versions = db.prepare('SELECT version, closing, finalized_by, created_at FROM bills WHERE customer_id=? AND month=? ORDER BY version DESC').all(id, month);
    return {
      customer: { id, name: ctx.customer.name, phone: ctx.customer.phone },
      month, through, partial: through < monthEnd(month), statement: st, lines: billLines(st),
      receiptUrl, receiptFile: receiptFileName(receipt), sentAt: sentOn(month).get(id) || null,
      whatsapp: text, waLink: waLink(ctx.customer.phone, text), versions,
      changedSinceFinal: versions.length > 0 && Math.abs(versions[0].closing - st.closing) > 0.009,
    };
  }

  // When each customer's receipt for a month was last sent (a later undo of the log row does not apply).
  const sentOn = (month) => new Map(db.prepare("SELECT customer_id, max(at) at FROM audit WHERE action = 'receipt_sent' AND json_extract(detail, '$.month') = ? GROUP BY customer_id")
    .all(month).map((r) => [r.customer_id, r.at]));

  // Every customer's bill for one month: what the milk came to, what was paid, what is left.
  function billsFor(month, req) {
    const list = customersLite().map((c) => {
      const b = buildBill(c.id, month, false, req);
      if (!b || b.empty) return null;
      const st = b.statement;
      return {
        id: c.id, name: c.name, phone: c.phone || null,
        opening: st.opening, charges: st.monthCharges, paid: st.totals.payments, closing: st.closing, litres: st.litresDelivered,
        waLink: c.phone ? b.waLink : null, receiptUrl: b.receiptUrl, receiptFile: b.receiptFile, sentAt: b.sentAt,
      };
    }).filter(Boolean);
    const sum = (k) => Math.round(list.reduce((s, x) => s + x[k], 0) * 100) / 100;
    const through = monthEnd(month) < today() ? monthEnd(month) : today();
    return {
      month, through, partial: through < monthEnd(month), list,
      totals: {
        customers: list.length, charges: sum('charges'), paid: sum('paid'),
        due: Math.round(list.reduce((s, x) => s + Math.max(0, x.closing), 0) * 100) / 100,
        owing: list.filter((x) => x.closing > 0.5).length,
        noPhone: list.filter((x) => !x.phone).length,
        sent: list.filter((x) => x.sentAt).length,
      },
    };
  }

  function billsReadback(b) {
    const t = b.totals;
    if (!t.customers) return `${fmtMonth(b.month)} ka koi hisaab nahi hai.`;
    const when = b.partial ? `${fmtMonth(b.month)} (${fmtDate(b.through)} tak)` : fmtMonth(b.month);
    return `${when} ka hisaab taiyaar: ${t.customers} grahak, ${fmtRs(t.charges)} ka doodh, ${fmtRs(t.paid)} payment aaye. `
      + (t.owing ? `Kul ${fmtRs(t.due)} baaki hai, ${t.owing} grahakon par.` : 'Kisi ka kuch baaki nahi.');
  }

  app.get('/api/bills', wrap((req, res) => {
    const month = String(req.query.month || monthOf(today()));
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return res.status(400).json({ error: 'Mahina sahi nahi hai.' });
    res.json(billsFor(month, req));
  }));

  // The receipt link a customer opens from WhatsApp. Its content is in the link itself.
  app.get('/api/r/:token', (req, res) => {
    const r = decodeReceipt(String(req.params.token).replace(/\.pdf$/, ''));
    if (!r) return res.status(404).type('text/plain').send('Yeh receipt link poora nahi hai. Dairy se nayi receipt mangiye.');
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `${req.query.download ? 'attachment' : 'inline'}; filename="${receiptFileName(r)}"`,
      'Cache-Control': 'public, max-age=31536000, immutable',
    });
    res.send(receiptPdf(r));
  });

  // The family tapped "Bhejiye": note it in the log, so the other phone knows it went.
  app.post('/api/receipts/sent', wrap((req, res) => {
    const id = Number(req.body?.customerId);
    const month = String(req.body?.month || '');
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return res.status(400).json({ error: 'Mahina sahi nahi hai.' });
    const b = buildBill(id, month);
    if (!b || b.empty) return res.status(404).json({ error: 'Is grahak ka is mahine ka hisaab nahi mila.' });
    const due = b.statement.closing;
    audit(db, actor(req), 'receipt_sent', id, {
      text: `${b.customer.name}: ${fmtMonth(month)} ki receipt WhatsApp par bheji (${due > 0.5 ? `${fmtRs(due)} baaki` : 'koi baaki nahi'}).`,
      month, closing: due,
    });
    res.json({ ok: true });
  }));

  app.get('/api/bill/:id', wrap((req, res) => {
    const month = String(req.query.month || monthOf(today()));
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return res.status(400).json({ error: 'Mahina sahi nahi hai.' });
    const b = buildBill(Number(req.params.id), month, req.query.full === '1', req);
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

  // The numbers on the home dashboard, all from the same ledger as the bills. Nothing estimated.
  app.get('/api/summary', wrap((req, res) => {
    const t = today();
    const n = Math.min(62, Math.max(2, Number(req.query.days) || 7));
    const r2 = (x) => Math.round(x * 100) / 100;
    const days = [];
    for (let i = n - 1; i >= 0; i--) {
      const date = addDays(t, -i);
      const rep = salesReport(db, { from: date, to: date, today: t });
      days.push({ date, litres: r2(rep.litres), amount: r2(rep.amount), received: r2(rep.received) });
    }
    const month = salesReport(db, { from: `${monthOf(t)}-01`, to: t, today: t });
    const pend = pendingList(db, t);
    const counts = db.prepare('SELECT count(*) total, sum(active) active FROM customers').get();
    res.json({
      today: t,
      milk: { today: days.at(-1).litres, yesterday: days.at(-2).litres },
      money: { today: days.at(-1).amount, yesterday: days.at(-2).amount },
      days,
      month: { from: `${monthOf(t)}-01`, to: t, litres: r2(month.litres), amount: r2(month.amount), received: r2(month.received) },
      pending: { total: r2(pend.reduce((s, p) => s + p.due, 0)), customers: pend.length },
      customers: { total: counts.total, active: counts.active || 0 },
    });
  }));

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

  /* ---- User testing: how each spoken task went ---- */

  app.post('/api/tasks', wrap((req, res) => {
    const b = req.body || {};
    if (!['saved', 'answered', 'cancelled'].includes(b.outcome)) return res.status(400).json({ error: 'Outcome chahiye' });
    const n = (v, max) => Math.max(0, Math.min(max, Math.round(Number(v) || 0)));
    const r = db.prepare('INSERT INTO tasks (actor, intent, outcome, spoken, typed, tapped, questions, retries, ms) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(actor(req), String(b.intent || 'unknown').slice(0, 30), b.outcome, n(b.spoken, 99), n(b.typed, 99), n(b.tapped, 99), n(b.questions, 99), n(b.retries, 99), n(b.ms, 3_600_000));
    res.json({ id: Number(r.lastInsertRowid) });
  }));

  app.post('/api/tasks/:id/undo', wrap((req, res) => {
    const r = db.prepare('UPDATE tasks SET undone=1 WHERE id=?').run(Number(req.params.id));
    res.status(r.changes ? 200 : 404).json({ ok: r.changes > 0 });
  }));

  app.get('/api/tasks', wrap((_req, res) => res.json(taskSummary(db.prepare('SELECT * FROM tasks ORDER BY id DESC').all()))));

  app.post('/api/tasks/reset', wrap((_req, res) => {
    db.exec("DELETE FROM tasks; DELETE FROM sqlite_sequence WHERE name = 'tasks';");
    res.json({ ok: true });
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
