// Puts the agents (agents.js) in front of the app's own voice routes, without changing them.
//
// Two pipelines, chosen by AGENT_PIPELINE (or createConductor's pipeline):
//
//   rules (default)  A sentence the rules read on their own, with nothing to lean on, goes straight
//                    through: no AI, no wait. Only the rest is heard by Sathi.
//   agents           Every sentence goes through the agents first, on Hermes when it is set up:
//                      1. Sathi preprocesses it with the last few turns (pronouns, corrections, any
//                         language) into one plain instruction;
//                      2. the rules read that instruction and look it up in this dairy's database
//                         (the same routes, questions, read-back and "haan" as before);
//                      3. for an answer to a question, the Narrator says it in natural words from the
//                         rows the rules found, checked so that every number and name is in those rows;
//                      4. the Speaker puts it in the family's language (i18n.js) and the phone has
//                         Sarvam (Bulbul) speak it (POST /api/tts).
//                    Whenever an agent is slow, says nothing, or fails a check, the rules' own words are
//                    used, so the app never says less than it did before.
//
// POST /api/parse: Sathi hears the sentence. A full instruction it writes replaces the sentence and goes
// through the same routes as before (the Bazaar's, then the khata's). A chat reply or a question goes
// straight back.
//
// POST /api/answer: when the rules could not use a reply to their question, this dairy's remembered
// nicknames are tried first, then the answer helper turns it into a plain value, and the reply is tried
// once more.
//
// POST /api/commit: a nickname that settled who a reply meant is remembered only once the family has
// confirmed that save with "haan" (agents/memory.js).
import { cleanContext, leansBack, numbersIn, readingOf, rulesRead, trustLine } from './agents/team.js';
import { memoryFor } from './agents/memory.js';

// Answers the Narrator may say in its own words: questions only, never a draft waiting for "haan".
export const NARRATED = new Set(['bill', 'bill_all', 'query_pending', 'query_delivery', 'query_customer', 'query_customers', 'query_list',
  'query_trades', 'query_vendor', 'query_vendors', 'query_briefing']);
// What the phone gets beside an answer, as the Narrator's records. Links, tokens and ids stay out.
const DATA = ['bill', 'bills', 'sales', 'delivery', 'customers', 'pending', 'trades', 'found', 'details'];
const HIDDEN = /phone|token|url|link|whatsapp|upi|operation|hash|pdf|share|signature|proof|reminder|^wa$/i;
const hidden = (k) => HIDDEN.test(k) || k === 'id' || /[a-z]Id$/.test(k) || /_id$/.test(k);

/** The rows the rules read for this answer, as the Narrator's facts: their own read-back, then the data. */
export function factsOf(body, limit = 3500) {
  const clean = (v, depth = 0) => {
    if (depth > 6) return undefined;
    if (Array.isArray(v)) return v.slice(0, 40).map((x) => clean(x, depth + 1)).filter((x) => x !== undefined);
    if (v && typeof v === 'object') {
      const o = {};
      for (const [k, x] of Object.entries(v)) {
        if (hidden(k)) continue;
        const c = clean(x, depth + 1);
        if (c !== undefined && c !== null && c !== '' && !(Array.isArray(c) && !c.length)) o[k] = c;
      }
      return Object.keys(o).length ? o : undefined;
    }
    return typeof v === 'function' ? undefined : v;
  };
  const data = {};
  for (const k of DATA) if (body[k] != null) data[k] = body[k];
  const json = JSON.stringify(clean(data) || {});
  return [`App's own answer: ${body.readback}`, json !== '{}' ? json.slice(0, limit) : ''].filter(Boolean).join('\n');
}

export const pipelineOf = (value = process.env.AGENT_PIPELINE) => (String(value || '').toLowerCase() === 'agents' ? 'agents' : 'rules');

const reply = (text, intent, say) => ({
  command: { text, intent, customer: null, candidates: [], missing: [], answer: say },
  readback: say, questions: [], ready: false, readOnly: true, warnings: [], conflicts: [],
});

/**
 * agents: createAgents() or null. lookup(req): { db, customers, vendors, today } for this dairy, or null.
 * root(): the outermost app, to run an answer again with the helper's value.
 */
export function createConductor({ agents, lookup, root, pipeline = pipelineOf() }) {
  const agentFirst = pipelineOf(pipeline) === 'agents';
  // Nicknames waiting for "haan": the draft's operationId → what to remember. Forgotten after an hour.
  const waiting = new Map();
  // The Narrator's lines, by question and records: the same answer is not asked for twice.
  const narrated = new Map();
  return async function conductor(req, res, next) {
    if (!agents || req.method !== 'POST') return next();
    try {
      if (agentFirst && (req.path === '/api/parse' || req.path === '/api/answer') && !req.narrating) narrateAnswers(req, res);
      if (req.path === '/api/parse') return await onParse(req, res, next);
      if (req.path === '/api/answer') return onAnswer(req, res, next);
      if (req.path === '/api/commit') return onCommit(req, res, next);
    } catch (e) { console.error('agents', e); }
    next();
  };

  async function onParse(req, res, next) {
    const said = String(req.body?.text || '').trim().slice(0, 500);
    const ctx = cleanContext(req.body?.context);
    if (!said || req.body?.book) return next(); // a reply to "which book?" stays with the rules
    const book = lookup(req);
    if (!book) return next();
    const leaning = (ctx.turns.length || ctx.draft) && leansBack(said);
    const readAlone = rulesRead(said, book);
    if (!agentFirst && !leaning && !ctx.draft && readAlone) return next();

    const memory = book.db ? memoryFor(book.db) : null;
    const out = await agents.lead(said, ctx, { ...book, nicknames: memory?.promptLine() || '' });
    if (!out) return next(); // no answer in time: the rules and the older AI backup, as before
    // Only what the family said in this conversation: these turns, the draft, the new words.
    // A nickname this dairy uses counts as the person having said that name.
    const words = [said, ...ctx.turns.map(([u]) => u), ctx.draft || ''].join(' \n ');
    const heard = memory ? memory.expand(words) : words;
    if (out.kind === 'chat' || out.kind === 'ask') {
      // A sentence the rules can read is answered from the records, never with small talk (Sathi may still
      // ask what was meant); and a reply may not carry a figure nobody said.
      if (agentFirst && readAlone && out.kind === 'chat') return next();
      const said$ = numbersIn(heard);
      if ([...numbersIn(out.reply)].some((n) => !said$.has(n))) return next();
      return res.json(reply(said, out.kind === 'chat' ? 'agent_chat' : 'agent_ask', out.reply));
    }
    if (!trustLine(out.line, heard, book)) return next();
    let line = out.line;
    // The business book and the app have their own specialist; the khata's and the Bazaar's run after this.
    if ((out.book === 'business' || out.book === 'app') && !rulesRead(line, book)) {
      const better = await agents.specialist(out.book, line);
      if (better && trustLine(better, heard, book)) line = better;
    }
    // The person's own words were clear and Sathi's line is not: keep the person's words. Otherwise, with
    // AGENT_PIPELINE=agents, Sathi's reading wins even where the rules read the words another way: the
    // rules spot keywords, Sathi understands the sentence. (With the rules pipeline Sathi only hears what
    // the rules could not read, so this does not arise.)
    if (readAlone && line !== said && !rulesRead(line, book)) return next();
    const was = readAlone ? readingOf(said, book) : null;
    const now = readingOf(line, book);
    if (agentFirst) console.log(`[sathi] "${said}" → ${out.book}: "${line}"${was && was !== now ? ` (the rules alone read it as ${was}; Sathi's ${now} is used)` : ''}`);
    req.body = { ...req.body, text: line, heard: said, alts: undefined, context: undefined };
    req.agent = { kind: out.kind, book: out.book, said };
    // The read-back says what was taken from the conversation: "Samjha: Suresh ka bill dikhao".
    const send = res.json.bind(res);
    res.json = (body) => send(body && typeof body === 'object' && body.command && line !== said ? { ...body, agentLine: line, heard: said } : body);
    next();
  }

  // Steps 3 and 4 of the agent pipeline: an answer from the records, said by the Narrator. The language
  // layer (outside this) then puts it in the family's language, and the phone speaks it through Sarvam.
  function narrateAnswers(req, res) {
    req.narrating = true;
    const said = String(req.path === '/api/answer' ? req.body?.command?.text || '' : req.body?.text || '').trim().slice(0, 500);
    const { turns } = cleanContext(req.body?.context);
    const send = res.json.bind(res);
    res.json = (body) => {
      const c = body?.command;
      const book = said && lookup(req);
      if (!book || !c || !body.readOnly || body.lang || body.unresolved || body.questions?.length || !body.readback
        || body.bill?.empty || !NARRATED.has(c.intent)) return send(body);
      const facts = factsOf(body);
      const key = `${said.toLowerCase()}\n${facts}`;
      const ready = narrated.has(key) ? Promise.resolve(narrated.get(key))
        : agents.narrate({ said, facts, turns, customers: book.customers, vendors: book.vendors });
      ready
        .then((line) => {
          if (!narrated.has(key)) { narrated.set(key, line); if (narrated.size > 200) narrated.delete(narrated.keys().next().value); }
          send(line ? { ...body, readback: line, rulesReadback: body.readback, narrated: true } : body);
        })
        .catch(() => send(body));
      return res;
    };
  }

  function onAnswer(req, res, next) {
    const spoken = req.body?.spoken;
    if (spoken == null || req.agentTried) return next();
    const original = structuredClone(req.body);
    const url = req.url;
    const send = res.json.bind(res);
    const book = lookup(req);
    const memory = book?.db ? memoryFor(book.db) : null;
    // The reply that was used, and the person it settled on: remembered after "haan" (onCommit).
    const learn = (body, value) => {
      const c = body?.command;
      const who = original.field === 'customer' ? c?.customer : null;
      if (!who?.id || !c.operationId || /^\d+$/.test(String(spoken).trim())) return;
      if (normalised(spoken) === normalised(who.name) || normalised(spoken) === normalised(value)) return; // nothing new to learn
      waiting.set(c.operationId, { db: book.db, phrase: String(spoken), id: who.id, at: Date.now(), by: req.member?.name || null });
      for (const [k, v] of waiting) if (Date.now() - v.at > 3600_000) waiting.delete(k);
    };
    res.json = (body) => {
      if (!body?.unresolved || !book) return send(body);
      const q = (body.questions || []).find((x) => x.field === original.field);
      const remembered = original.field === 'customer' ? memory?.lookup(String(spoken)) : null;
      const helper = remembered ? Promise.resolve(remembered.name)
        : agents.answer({ question: q?.question, field: original.field, options: q?.options || [], reply: String(spoken), nicknames: memory?.promptLine() || '' });
      helper
        .then((value) => {
          // A number the helper puts in must be one the person said, and so must a name, when the reply is
          // in English letters. (A reply in another script is checked by the read-back before "haan".)
          const latin = !/[\u0900-\u0D7F]/.test(String(spoken));
          if (!value || (!remembered && latin && !trustLine(value, String(spoken), book))) return send(body);
          res.json = (again) => { learn(again, value); return send(again); };
          req.url = url;
          req.body = { ...original, spoken: value };
          req.agentTried = true;
          root().handle(req, res, () => send(body));
        })
        .catch(() => send(body));
      return res;
    };
    next();
  }

  function onCommit(req, res, next) {
    const id = req.body?.command?.operationId;
    const hint = id && waiting.get(id);
    if (!hint) return next();
    const send = res.json.bind(res);
    res.json = (body) => {
      if (body?.ok) { memoryFor(hint.db).remember(hint.phrase, { kind: 'customer', id: hint.id }, hint.by); waiting.delete(id); }
      return send(body);
    };
    next();
  }
}

const normalised = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
