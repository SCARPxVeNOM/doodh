// Checks the Sarvam agents with the real key: a few conversations and translations, printed one per line.
// Run: npm run agents:check   (reads SARVAM_API_KEY from .env; the key itself is never printed)
import { createAgents, rulesRead, trustLine } from '../server/agents/team.js';
import { createTranslator } from '../server/i18n.js';

const agents = createAgents();
if (!agents) { console.log('No agent provider: set SARVAM_API_KEY, or run scripts/hermes-dairysathi.command for Hermes'); process.exit(1); }
const book = {
  customers: [{ id: 1, name: 'Ramesh Kumar' }, { id: 2, name: 'Suresh Yadav' }, { id: 3, name: 'Pooja Singh' }],
  vendors: [{ id: 1, name: 'Gupta Dairy' }],
  today: new Date().toISOString().slice(0, 10),
};
const talks = [
  ['aur Suresh ka?', { turns: [['Ramesh ka bill dikhao', 'Ramesh ka bill ₹1,540.']] }],
  ['usko kal doodh mat dena', { turns: [['Pooja ki details batao', 'Pooja roz 1 litre subah.']] }],
  ['nahi 600 the, cash mein', { turns: [['Pooja ne 500 UPI se diye', 'Sahi hai?']], draft: 'Pooja ne 500 UPI se diye' }],
  ['Ramesh paid five hundred rupees in cash today', {}],
  ['Gupta Dairy wale ko paanch hazaar online bhej diye', {}],
  ['namaste, kaise ho?', {}],
  ['woh kar do na', {}],
  ['রমেশকে কাল দুধ দিও না', {}],
];
for (const [said, ctx] of talks) {
  const started = Date.now();
  const out = await agents.lead(said, { turns: ctx.turns || [], draft: ctx.draft || null }, book);
  const heard = [said, ...(ctx.turns || []).map(([u]) => u), ctx.draft || ''].join(' ');
  const verdict = !out ? 'no answer' : out.line ? `${out.kind}/${out.book}: "${out.line}" ${trustLine(out.line, heard, book) ? (rulesRead(out.line, book) ? 'rules read it' : 'to the specialist') : 'REFUSED'}` : `${out.kind}: "${out.reply}"`;
  console.log(`${String(Date.now() - started).padStart(5)} ms  ${said}  →  ${verdict}`);
}
const value = await agents.answer({ question: 'Kis grahak ka?', field: 'customer', options: book.customers.map((c) => ({ label: c.name })), reply: 'సురేష్ గారు' });
console.log(`answer helper: సురేష్ గారు → ${value}`);
const tr = createTranslator({ agents, cacheDir: '/tmp/dairysathi-i18n-check' });
for (const lang of ['en', 'hi', 'ta']) {
  const started = Date.now();
  const [a, b] = await tr.many(['Pooja ne ₹600 cash diye, 13 Dec ko. Sahi hai?', 'Kis grahak ka?'], lang);
  console.log(`${String(Date.now() - started).padStart(5)} ms  ${lang}: ${a} | ${b}`);
}

// The whole pipeline on a demo book in memory: Sathi → the rules read the database → the Narrator's answer.
{
  const { openDb } = await import('../server/db.js');
  const { createApp } = await import('../server/index.js');
  const { seedDemo } = await import('../server/seed.js');
  const db = openDb(':memory:');
  seedDemo(db, book.today);
  const server = createApp(db, { voice: null, agents, translator: null, agentPipeline: 'agents' }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  console.log(`\npipeline (agents), provider order: ${agents.providers().map((p) => `${p.name}${p.safe === false ? ` [not used: ${p.reason}]` : ''}`).join(' → ')}`);
  for (const text of ['Ramesh ka kitna baaki hai?', 'kal kitna doodh jaana hai', 'kal ki delivery list kholo', 'kiska payment pending hai', 'aaj ka haal batao', 'Ramesh ne 500 cash diye']) {
    const started = Date.now();
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/parse`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) });
    const out = await res.json();
    const how = out.narrated ? `Narrator (${agents.lastProvider()})` : out.readOnly ? 'rules\' words' : 'draft, waits for haan';
    console.log(`${String(Date.now() - started).padStart(5)} ms  ${text}  →  [${out.command?.intent}, ${how}] ${out.readback}`);
    const no = agents.lastRefused();
    if (no && !out.narrated && out.readOnly) console.log(`         Narrator's line not used (${no.check}): ${no.line || '(empty)'}`);
  }
  server.close();
}
console.log(`calls ${agents.usage.calls}, tokens in ${agents.usage.input}, out ${agents.usage.output}, by ${JSON.stringify(agents.usage.by)}`);
