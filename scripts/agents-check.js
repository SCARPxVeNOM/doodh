// Checks the Sarvam agents with the real key: a few conversations and translations, printed one per line.
// Run: npm run agents:check   (reads SARVAM_API_KEY from .env; the key itself is never printed)
import { createAgents, rulesRead, trustLine } from '../server/agents/team.js';
import { createTranslator } from '../server/i18n.js';

const agents = createAgents();
if (!agents) { console.log('SARVAM_API_KEY is not set in .env'); process.exit(1); }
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
console.log(`calls ${agents.usage.calls}, tokens in ${agents.usage.input}, out ${agents.usage.output}`);
