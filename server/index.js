import express from 'express';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createBusinessDbResolver } from './business-db.js';
import { createFamilyVoice } from './family-voice.js';
import { createBazaarStore } from './bazaar.js';
import { createBazaarVoice } from './bazaar-voice.js';
import { parseBazaar } from './voice-router.js';
import { createIdentityStore, dairyName } from './identity.js';
import { createMockVerifier, createPhoneVerifier, createTestVerifier } from './phone-verifier.js';
import { createDraftProofs, createSessionRouter } from './session-http.js';
import { fileURLToPath } from 'node:url';
import { openDb, audit, getVersion, tx } from './db.js';
import { todayIST, monthOf, monthEnd, eachDay, addDays, fmtMonth, fmtDate } from './dates.js';
import { normalise, parseCommand, resolveSpoken, transliterate } from './parser.js';
import { fmtRs, preview, applyAnswer, commit, undoSave, customerSummary, deliveryList, deliveryReadback, salesReport, salesReadback, isRealDate, pendingList, pendingReadback, billReadback, customersReport, customersReadback, listReport, businessFacts } from './actions.js';
import { loadCustomerContext, statementFor, dayPlan, deliveredLitres } from './ledger.js';
import { billLines, whatsappText, reminderText, waLink } from './bill.js';
import { receiptData, encodeReceipt, decodeReceipt, receiptPdf, receiptFileName } from './receipt.js';
import { seedDemo } from './seed.js';
import { createRephraser } from './ai.js';
import { askAi, isException, mayAnswer, mayMisread, needsAi } from './ai-help.js';
import { finalizeBill } from './final-bill.js';
import { parseTrade, tradeAnswer, tradeReport, tradeReportReadback, reportRows } from './trade.js';
import { saveOnce } from './save-once.js';
import { createPush, sweep } from './push.js';
import { createVoice, isEcho, isWav, wavSeconds } from './voice.js';
import { parseAppCommand } from './app-voice.js';
import { parseVendor, vendorAnswer, vendorBalances, vendorReport } from './vendors.js';
import { createAgents } from './agents/team.js';
import { createConductor } from './conductor.js';
import { memoryFor } from './agents/memory.js';
import { listAgents } from './agents/loader.js';
import { createLanguageLayer, createTranslator, LANGUAGES } from './i18n.js';
import { briefing, closeMonth, closeMonthDraft, helpReadback, HELP_LINES, parseDairyWide } from './briefing.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LOCALITY_NAMES = JSON.parse(readFileSync(new URL('./localities.json', import.meta.url), 'utf8')).map((l) => l.name);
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

// With the agents on, ai.js's khata and records agents use the team's providers (Hermes first when chosen).
const agentRephraser = (team) => (team ? createRephraser({ client: team.client, label: team.providers()[0]?.name }) : createRephraser());

const customersLiteOf = (db) => db.prepare('SELECT id, name, phone FROM customers WHERE active=1 ORDER BY name').all();

export function createApp(db, { rephrase, voice = createVoice(), demoTools = false, privateMember = null, draftProofs, extraNames = null,
  agents = privateMember ? null : createAgents(), translator = privateMember ? null : createTranslator({ agents }), metaAgents = null } = {}) {
  // The khata and records agents (ai.js) go through the same providers as the rest of the team.
  if (rephrase === undefined) rephrase = agentRephraser(agents ?? metaAgents);
  const app = express();
  app.set('trust proxy', true); // behind the demo host's proxy, links must keep https
  app.use(express.json({ limit: '100kb' }));
  // The open app: the language layer and the agents sit in front of its own routes. (A private dairy's
  // sit in front of the whole private server instead: createPrivateApp.)
  if (!privateMember) {
    app.use(createLanguageLayer({ translator }));
    app.use(createConductor({ agents, root: () => app,
      lookup: () => ({ db, customers: customersLiteOf(db), vendors: db.prepare('SELECT id, name FROM vendors WHERE active=1 ORDER BY name').all(), today: todayIST() }) }));
  }
  // The background photo is AVIF, which this version of express.static does not know the type of.
  app.use(express.static(path.join(__dirname, '..', 'dist'), {
    setHeaders: (res, file) => { if (file.endsWith('.avif')) res.setHeader('Content-Type', 'image/avif'); },
  }));

  const actor = (req) => String(req.member?.name || req.get('x-operator') || 'Family').slice(0, 40);
  const customersLite = () => db.prepare('SELECT id, name, phone FROM customers WHERE active=1 ORDER BY name').all();
  const vendorsLite = () => db.prepare('SELECT id, name FROM vendors WHERE active=1 ORDER BY name').all();
  const today = () => todayIST();
  // Where receipt links point. PUBLIC_URL wins, so a phone outside the house can open them.
  const origin = (req) => (process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
  const business = () => privateMember ? dairyName(privateMember) : (process.env.BUSINESS_NAME || 'DairySathi Doodh Seva');
  // Who a bill or message is from. One dairy's customers must never be sent the server's UPI ID.
  const sender = () => ({ business: business(), upiId: privateMember ? null : process.env.UPI_ID });
  const wrap = (fn) => async (req, res) => {
    try { await fn(req, res); } catch (e) { console.error(e); res.status(500).json({ error: e.message }); }
  };

  app.get('/api/health', (_req, res) => res.json({ ok: true }));
  if (!privateMember) app.get('/api/session', (_req, res) => res.json({privateMode:false, member:null}));
  if (draftProofs) {
    app.post(['/api/answer', '/api/commit'], (req, res, next) => {
      const command = draftProofs.open(req.body?.command, req.sessionToken);
      if (!command) return res.status(409).json({ok:false, error:'This voice draft expired. Please repeat the instruction.'});
      req.body.command = command;
      next();
    });
  }
  app.get('/api/meta', (_req, res) => res.json({
    today: today(), version: getVersion(db), demoTools,
    customers: db.prepare('SELECT COUNT(*) n FROM customers WHERE active=1').get().n, // 0: the first screen says how to add one
    business: business(),
    ai: { enabled: Boolean(rephrase), provider: rephrase?.provider ?? null, model: rephrase?.model ?? null, ...(rephrase?.today?.() || {}) },
    // Sarvam speech in and out. Off: the phone's own browser speech, as before.
    voice: { cloud: Boolean(voice), ...(voice ? voice.model : {}) },
    // The Sarvam agents (conversation, follow-ups) and the languages the app can switch to.
    agents: { enabled: Boolean(agents ?? metaAgents), model: (agents ?? metaAgents)?.model ?? null },
    languages: Object.keys(LANGUAGES),
  }));

  /* ---- Speech in and out ---- */

  // The phone's cleaned, trimmed 16 kHz WAV. The customers' names help the recogniser spell them.
  app.post('/api/stt', express.raw({ type: ['audio/wav', 'audio/x-wav', 'audio/wave'], limit: '2mb' }), wrap(async (req, res) => {
    if (!voice) return res.status(503).json({ error: 'Awaaz pehchanne ki service band hai.', fallback: true });
    if (!isWav(req.body)) return res.status(400).json({ error: 'Awaaz sahi format mein nahi aayi.' });
    const secs = wavSeconds(req.body);
    if (secs < 0.25 || secs > 29) return res.status(400).json({ error: secs < 0.25 ? 'Kuch sunai nahi diya.' : 'Itni lambi baat ek saath nahi. Chhota karke boliye.' });
    const lang = String(req.get('x-speech-lang') || 'hi-IN').slice(0, 8);
    // Hints for the recogniser: this dairy's customers and vendors, then the Bazaar's shops and places.
    const names = [...customersLite().map((c) => c.name), ...vendorsLite().map((v) => v.name), ...memoryFor(db).nicknames(15).map((n) => n.phrase), ...(extraNames?.() || [])];
    const out = await voice.transcribe(req.body, { lang, names });
    if (out.status !== 'ok') return res.status(503).json({ error: out.status === 'limit' ? 'Aaj ki awaaz ki seema poori ho gayi.' : 'Awaaz pehchanne ki service se jud nahi paaye.', fallback: true });
    // Recorded while the app was talking: if it is only the app's own words, say so and act on nothing.
    let saying = '';
    try { saying = decodeURIComponent(String(req.get('x-echo-of') || '')).slice(0, 600); } catch { /* not ours */ }
    if (saying && isEcho(out.text, saying, (t) => normalise(t).sk)) return res.json({ text: '', echo: true, ms: out.ms });
    res.set('x-stt-ms', String(out.ms)).json({ text: out.text, language: out.language, ms: out.ms });
  }));

  // The read-back in a natural Hindi voice. 204: speak it with the phone's own voice.
  app.post('/api/tts', wrap(async (req, res) => {
    const text = String(req.body?.text || '').trim().slice(0, 1200);
    if (!voice || !text) return res.status(204).end();
    const audio = await voice.speak(text, { lang: req.lang || 'hinglish' });
    if (!audio) return res.status(204).end();
    res.set({ 'Content-Type': 'audio/mpeg', 'Cache-Control': 'private, max-age=86400' }).send(audio);
  }));
  app.get('/api/version', (_req, res) => res.json({ version: getVersion(db) }));

  /* ---- The agents: who they are, and what they remember about this dairy ---- */
  app.get('/api/agents', (_req, res) => {
    const team = agents ?? metaAgents;
    res.json({
      enabled: Boolean(team), model: team?.model ?? null, today: team?.today?.() ?? null,
      providers: team?.providers?.() ?? [], last: team?.lastProvider?.() ?? null,
      agents: listAgents().map(({ name, title, role, when, model, checks, memory, handsTo }) => ({ name, title, role, when, model, checks, memory, handsTo })),
      nicknames: memoryFor(db).nicknames(60),
    });
  });
  app.post('/api/agents/forget', wrap((req, res) => res.json({ ok: memoryFor(db).forget(req.body?.id) })));

  /* ---- Voice / text commands ---- */

  app.post('/api/parse', wrap(async (req, res) => {
    const text = String(req.body.text || '').trim().slice(0, 500);
    if (!text) return res.status(400).json({ error: 'Kuch boliye.' });
    const customers = customersLite();
    const bazaarNeedsLogin = () => res.json({ command: { text, intent: 'bazaar_info', missing: [], customer: null }, readback: 'Bazaar ke liye login kijiye.',
        questions: [], ready: false, readOnly: true, warnings: [], conflicts: [] });
    // The vendor book: a new vendor, money to or from one, balances.
    const vendor = parseVendor(text, { customers, vendors: vendorsLite(), today: today() });
    if (vendor) { vendor.operationId = randomUUID(); return res.json(withReadOnlyData(preview(db, vendor, customers, today(), { actor: actor(req) }), req)); }
    // A business purchase or sale ("Gupta Dairy se 200 litre kharida, 48 rupaye"): its own book, before the Bazaar.
    const trade = parseTrade(text, { customers, today: today(), force: req.body.book === 'trade' });
    if (trade) {
      trade.operationId = randomUUID();
      return res.json(withReadOnlyData(preview(db, trade, customers, today(), { actor: actor(req) }), req));
    }
    // The whole dairy at once: the morning summary, what can be said, closing the month.
    const wide = parseDairyWide(text, { today: today() });
    if (wide) { wide.operationId = randomUUID(); return res.json(withReadOnlyData(dairyWide(wide), req)); }
    // The app itself: pages, settings, sign-out, the two resets. The phone carries it out.
    const appCmd = parseAppCommand(text, { customers, today: today(), demoTools, privateMode: Boolean(privateMember) });
    if (appCmd) {
      appCmd.operationId = randomUUID();
      return res.json(withReadOnlyData({ command: appCmd, readback: appCmd.say, questions: [], ready: Boolean(appCmd.save), readOnly: !appCmd.save, warnings: [], conflicts: [] }, req));
    }
    if (!privateMember && parseBazaar(text, { customers, now: Date.now() })) return bazaarNeedsLogin();
    let cmd = parseCommand(text, { customers, today: today() });
    // The phone's own recogniser also sends its other guesses ("Ramesh" / "Rameshwar"): the first one the
    // rules understand is used, before asking the AI. The read-back shows which words were taken.
    const alts = Array.isArray(req.body.alts) ? req.body.alts.map((a) => String(a).trim().slice(0, 500)).filter((a) => a && a !== text).slice(0, 3) : [];
    for (const alt of cmd.intent === 'unknown' ? alts : []) {
      const other = parseCommand(alt, { customers, today: today() });
      if (other.intent !== 'unknown') { cmd = other; break; }
    }
    // Not understood, no clear customer, or a word the rules skip ("agar", "lekin"): ask the AI, if a key
    // is set, to restate it. Its reading is used when it leaves fewer questions, or when ours is doubtful.
    // The person's own words stay as the source.
    let aiStatus = null;
    const gaps = (c) => (c.intent === 'unknown' ? Infinity : c.missing.length);
    if (needsAi(text, cmd)) {
      const doubtful = mayMisread(text, cmd);
      const open = mayAnswer(cmd);
      if (isException(text)) cmd = { text, intent: 'unknown', missing: [], customer: null, candidates: [] }; // "Ramesh ko chhod kar sabko": never Ramesh
      else if (doubtful) cmd.unsure = true;
      const ai = req.ai ?? await askAi(text, { rephrase, customers, today: today(), now: Date.now() }); // the Bazaar may have asked already
      if (ai.book === 'bazaar' && !privateMember) return bazaarNeedsLogin();
      if (ai.book === 'khata' && (doubtful || gaps(ai.command) < gaps(cmd))) cmd = ai.command;
      else if (ai.status === 'question' && rephrase.answer && open) {
        // A question no form covers ("sabse purana grahak kaun hai?"): answered from the records,
        // and every number in the answer must be one the records (or the question) hold.
        const a = await rephrase.answer(text, { facts: businessFacts(db, today()), today: today() });
        if (a.text) cmd = { text, intent: 'ask_ai', missing: [], customer: null, candidates: [], answer: a.text };
        else if (cmd.intent === 'unknown') aiStatus = a.status || 'not-understood';
      } else if (cmd.intent === 'unknown') aiStatus = ai.status === 'question' ? 'not-understood' : ai.status || 'not-understood';
    }
    cmd.operationId = randomUUID(); // kept through every question, so this draft can be saved only once
    const out = withReadOnlyData(preview(db, cmd, customers, today(), { actor: actor(req) }), req);
    res.json(aiStatus ? { ...out, aiStatus } : out);
  }));

  app.post('/api/answer', wrap((req, res) => {
    const { command, field, spoken } = req.body;
    let { value } = req.body;
    if (!command || typeof command !== 'object' || typeof field !== 'string') return res.status(400).json({ error: 'Pehle instruction boliye.' });
    const customers = customersLite();
    const opts = { actor: actor(req) };
    if (command.intent === 'add_vendor' || command.intent === 'vendor_payment') {
      const next = command.missing?.includes(field) ? vendorAnswer(command, field, value, spoken) : command;
      const shown = withReadOnlyData(preview(db, next || command, customers, today(), opts), req);
      return res.json(next ? shown : { ...shown, unresolved: String(spoken ?? value ?? '') });
    }
    if (command.intent === 'add_trade') {
      const next = command.missing?.includes(field) ? tradeAnswer(command, field, value, spoken, today()) : command;
      const shown = withReadOnlyData(preview(db, next || command, customers, today(), opts), req);
      return res.json(next ? shown : { ...shown, unresolved: String(spoken ?? value ?? '') });
    }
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
    // "Ginti saaf karo", "demo data reset karo": after "haan", the same as their buttons.
    if (command?.intent === 'app_nav') {
      if (command.action === 'reset_counts' && demoTools) {
        tx(db, () => db.exec("DELETE FROM tasks; DELETE FROM sqlite_sequence WHERE name = 'tasks';"));
        return res.json({ ok: true, message: 'Testing ki ginti saaf ho gayi.' });
      }
      if (command.action === 'demo_reset' && demoTools) {
        seedDemo(db, today(), { reset: true, actor: actor(req) });
        return res.json({ ok: true, message: 'Demo data naya ho gaya.' });
      }
      return res.status(400).json({ ok: false, error: 'Is kaam ko save nahi kar sakte.' });
    }
    // "Mahina band karo": every bill at once, then straight on to sending the receipts.
    if (command?.intent === 'close_month') {
      const out = closeMonth(db, command, { actor: actor(req), today: today(), tx });
      if (out.stale) {
        const fresh = dairyWide(command); // read again, with the new figures
        return res.status(409).json({ ...out, preview: withReadOnlyData({ ...fresh, readback: `${out.error} ${fresh.readback}` }, req) });
      }
      if (!out.ok) return res.status(400).json(out);
      const bills = { text: '', intent: 'bill_all', month: out.month, missing: [], customer: null, candidates: [] };
      return res.json({ ...out, next: withReadOnlyData(preview(db, bills, customersLite(), today(), { actor: actor(req) }), req) });
    }
    const save = () => commit(db, command, actor(req), { force: !!force, today: today() });
    // Finalizing has its own retry rule: it reads the bill again and refuses one that changed.
    const out = command?.intent === 'finalize_bill' ? save() : saveOnce(db, command, save);
    if (out.stale && command.intent === 'finalize_bill') {
      const next = preview(db, command, customersLite(), today(), { actor: actor(req) });
      if (draftProofs) next.command = draftProofs.sign(next.command, req.sessionToken);
      return res.status(409).json({ ...out, preview: { ...next, readback: out.error + ' ' + next.readback } });
    }
    res.status(out.ok ? 200 : out.invalid ? 400 : 409).json(out);
  }));

  function dairyWide(cmd) {
    const card = (more) => ({ command: cmd, questions: [], ready: false, readOnly: true, warnings: [], conflicts: [], ...more });
    if (cmd.intent === 'query_help') return card({ readback: helpReadback(), found: HELP_LINES.map(([name, value], id) => ({ id, name, value: `“${value}”` })) });
    if (cmd.intent === 'query_briefing') {
      const b = briefing(db, today(), { deliveryList, deliveryReadback, pendingList });
      return card({ readback: b.readback, found: b.lines.map(([name, value], id) => ({ id, name, value })) });
    }
    const draft = closeMonthDraft(db, cmd.month, today());
    if (draft.error) return card({ readback: draft.error });
    const t = draft.totals;
    return card({ command: { ...cmd, tokens: draft.tokens }, readback: draft.readback, ready: true, readOnly: false,
      details: [['Mahina', fmtMonth(cmd.month)], ['Grahak', String(t.customers)], ['Doodh', `${t.litres} litre`], ['Kul', fmtRs(t.charges)], ['Payment aaye', fmtRs(t.paid)], ['Baaki', fmtRs(t.due)]] });
  }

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
    // "Is mahine vyapar ka hisaab": business sales and purchases, apart from the households.
    if (cmd.intent === 'query_vendor' || cmd.intent === 'query_vendors') {
      const r = vendorReport(db, cmd);
      p.found = r.rows;
      p.readback = r.readback;
    }
    if (cmd.intent === 'query_trades') {
      p.trades = tradeReport(db, { from: cmd.from, to: cmd.to, direction: cmd.direction });
      p.found = reportRows(p.trades);
      p.readback = tradeReportReadback(p.trades, cmd.period);
    }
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
    if (draftProofs) p.command = draftProofs.sign(cmd, req.sessionToken);
    return p;
  }

  /* ---- Customers ---- */

  // Vendors and what is owed either way, for the Hisaab page.
  app.get('/api/vendors', wrap((_req, res) => res.json(vendorBalances(db))));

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
      const litres = deliveredLitres(p);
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
    const receipt = receiptData(ctx.customer, st, { ...sender(), today: today() });
    const receiptUrl = req && !privateMember ? `${origin(req)}/api/r/${encodeReceipt(receipt)}` : null;
    const text = whatsappText(ctx.customer, st, sender()) + (receiptUrl ? `\n\nReceipt (PDF): ${receiptUrl}` : '');
    const versions = db.prepare('SELECT version, closing, finalized_by, created_at, snapshot = ? AS matches FROM bills WHERE customer_id=? AND month=? ORDER BY version DESC').all(JSON.stringify(st), id, month);
    return {
      customer: { id, name: ctx.customer.name, phone: ctx.customer.phone },
      month, through, partial: through < monthEnd(month), statement: st, lines: billLines(st),
      receiptUrl, receiptFile: receiptFileName(receipt), sentAt: sentOn(month).get(id) || null,
      whatsapp: text, waLink: waLink(ctx.customer.phone, text), versions: versions.map(({ matches, ...version }) => version),
      changedSinceFinal: versions.length > 0 && !versions[0].matches,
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
  if (!privateMember) app.get('/api/r/:token', (req, res) => {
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
    const out = finalizeBill(db, { id, month, today: today(), actor: actor(req) });
    res.status(out.ok ? 200 : 400).json(out);
  }));

  function pendingWithReminders() {
    return pendingList(db, today()).map((p) => {
      const text = reminderText(p, p.due, p.lastMonth, sender());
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
      days.push({ date, litres: rep.litres, amount: r2(rep.amount), received: r2(rep.received) });
    }
    const month = salesReport(db, { from: `${monthOf(t)}-01`, to: t, today: t });
    const pend = pendingList(db, t);
    const counts = db.prepare('SELECT count(*) total, sum(active) active FROM customers').get();
    res.json({
      today: t,
      milk: { today: days.at(-1).litres, yesterday: days.at(-2).litres },
      money: { today: days.at(-1).amount, yesterday: days.at(-2).amount },
      days,
      month: { from: `${monthOf(t)}-01`, to: t, litres: month.litres, amount: r2(month.amount), received: r2(month.received) },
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

  if (demoTools) {
    app.post('/api/tasks/reset', wrap((_req, res) => {
      tx(db, () => db.exec("DELETE FROM tasks; DELETE FROM sqlite_sequence WHERE name = 'tasks';"));
      res.json({ ok: true });
    }));
    app.post('/api/demo/reset', wrap((req, res) => {
      seedDemo(db, today(), { reset: true, actor: actor(req) });
      res.json({ ok: true });
    }));
  }

  return app;
}

// Spoken names in Devanagari are stored in Latin script so search and WhatsApp text stay consistent.
function transliterateName(field, spoken, resolve) {
  if (field !== 'name') return resolve();
  return resolveSpoken('name', transliterate(spoken));
}

const safeJson = (s) => { try { return JSON.parse(s); } catch { return { text: s }; } };

export function createPrivateApp({ identityStore, resolveDairy, phoneVerifier, receiptShares, bazaar, push = null, secureCookies = true, rephrase, now,
  agents = createAgents(), translator = createTranslator({ agents }) }) {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({limit:'100kb'}));
  app.get('/api/health', (_req,res) => res.json({ok:true}));
  if (receiptShares) app.get('/api/r/:token', receiptShares.serve);
  app.use(createLanguageLayer({ translator })); // sign-in messages too
  app.use('/api', createSessionRouter({identityStore, phoneVerifier, secureCookies, now}));
  // The agents hear a sentence before the Bazaar and the khata do, with this dairy's own names.
  app.use(createConductor({ agents, root: () => app, lookup: (req) => {
    if (!req.member) return null;
    const db = resolveDairy(req.member.businessId);
    return { db, customers: customersLiteOf(db), vendors: db.prepare('SELECT id, name FROM vendors WHERE active=1 ORDER BY name').all(), today: todayIST() };
  } }));
  const applications = new WeakMap();
  // One helper for each dairy: its own daily limit, shared by its khata and its Bazaar.
  const helpers = new WeakMap();
  const aiFor = (db) => {
    if (rephrase !== undefined) return rephrase;
    if (!helpers.has(db)) helpers.set(db, agentRephraser(agents));
    return helpers.get(db);
  };
  const draftProofs = createDraftProofs();
  // Shops with open posts and the localities, as hints for the speech recogniser.
  const bazaarNames = () => [
    ...(bazaar ? bazaar.db.prepare('SELECT DISTINCT business_id AS b FROM posts WHERE expires_at > ?').all(Date.now()).map((r) => identityStore.business(r.b)?.name).filter(Boolean).slice(0, 15) : []),
    ...LOCALITY_NAMES,
  ];
  if (bazaar) {
    const voice = createBazaarVoice({ store: bazaar, identityStore, draftProofs, resolveDairy, now, aiFor, push, agents });
    app.locals.nextAlert = voice.nextAlert; // the background sweep asks the same question the open app does
    app.use(voice);
  }
  app.use(createFamilyVoice({ identityStore, draftProofs, resolveDairy }));
  app.use((req, res, next) => {
    if (!/^\/api(?:\/|$)/i.test(req.path)) return next();
    const db = resolveDairy(req.member.businessId);
    let dairy = applications.get(db);
    if (!dairy) {
      dairy = express();
      if (receiptShares) dairy.use(receiptShares.router({db,member:req.member}));
      dairy.use(createApp(db, {privateMember:req.member, draftProofs, rephrase:aiFor(db), extraNames:bazaarNames, metaAgents:agents}));
      applications.set(db, dairy);
    }
    dairy(req,res,next);
  });
  app.use(express.static(path.join(__dirname, '..', 'dist')));
  return app;
}

async function startPrivateServer() {
  // A fixed test code, or a pretend SMS: both only on this computer.
  const mock = process.env.MOCK_SMS === 'true';
  const testCode = process.env.TEST_SMS_CODE || mock;
  const phoneVerifier = mock ? createMockVerifier(process.env) : process.env.TEST_SMS_CODE ? createTestVerifier(process.env) : createPhoneVerifier();
  const root = path.resolve(process.env.PRIVATE_DATA_DIR || './data/private');
  mkdirSync(root, {recursive:true});
  const central = new DatabaseSync(path.join(root,'identity.sqlite'));
  const resolver = createBusinessDbResolver(path.join(root,'businesses'));
  const market = new DatabaseSync(path.join(root,'bazaar.sqlite'));
  const {createReceiptShares} = await import('./receipt-shares.js');
  const identityStore = createIdentityStore(central);
  const bazaar = createBazaarStore(market);
  const push = createPush(market);
  const app = createPrivateApp({
    identityStore, resolveDairy:id => resolver.resolve(id),
    phoneVerifier, receiptShares:createReceiptShares(central), bazaar, push, secureCookies: !testCode,
  });
  // Once a minute: alerts for phones whose app is closed. Each is told once, open app or not.
  const still = (accountId, businessId) => Boolean(identityStore.phoneOf(accountId, businessId));
  const sweeper = setInterval(() => { sweep({ push, nextAlert: app.locals.nextAlert, still }).catch((e) => console.error('push sweep', e)); }, 60_000);
  sweeper.unref();
  const server = app.listen(PORT, testCode ? '127.0.0.1' : '0.0.0.0', () => {
    console.log('Private dairy service listening on port ' + PORT + (mock ? ' (mock SMS: codes appear in the app and here, this computer only)' : testCode ? ' (test SMS code, this computer only)' : ''));
  });
  const shutdown = () => { clearInterval(sweeper); server.close(() => { resolver.close(); market.close(); central.close(); }); };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.env.PRIVATE_MODE === 'true') {
  await startPrivateServer();
} else if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const db = openDb();
  const n = db.prepare('SELECT COUNT(*) n FROM customers').get().n;
  if (n === 0 && process.env.SEED_DEMO === 'true') { seedDemo(db); console.log('Loaded demo data.'); }
  createApp(db, { demoTools: process.env.DEMO_TOOLS === 'true' }).listen(PORT, '0.0.0.0', () => {
    console.log(`BolKar DairySathi running on http://localhost:${PORT}`);
  });
}
