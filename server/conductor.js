// Puts the agents (agents.js) in front of the app's own voice routes, without changing them.
//
// POST /api/parse: a sentence the rules read on their own, with nothing to lean on, goes straight through:
// no AI, no wait. Otherwise Sathi hears it with the last few turns. A full instruction it writes replaces
// the sentence and goes through the same routes as before (the Bazaar's, then the khata's), so the same
// rules, questions, read-back and "haan" apply. A chat reply or a question goes straight back.
//
// POST /api/answer: when the rules could not use a reply to their question, this dairy's remembered
// nicknames are tried first, then the answer helper turns it into a plain value, and the reply is tried
// once more.
//
// POST /api/commit: a nickname that settled who a reply meant is remembered only once the family has
// confirmed that save with "haan" (agents/memory.js).
import { cleanContext, leansBack, rulesRead, trustLine } from './agents/team.js';
import { memoryFor } from './agents/memory.js';

const reply = (text, intent, say) => ({
  command: { text, intent, customer: null, candidates: [], missing: [], answer: say },
  readback: say, questions: [], ready: false, readOnly: true, warnings: [], conflicts: [],
});

/**
 * agents: createAgents() or null. lookup(req): { db, customers, vendors, today } for this dairy, or null.
 * root(): the outermost app, to run an answer again with the helper's value.
 */
export function createConductor({ agents, lookup, root }) {
  // Nicknames waiting for "haan": the draft's operationId → what to remember. Forgotten after an hour.
  const waiting = new Map();
  return async function conductor(req, res, next) {
    if (!agents || req.method !== 'POST') return next();
    try {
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
    if (!leaning && !ctx.draft && rulesRead(said, book)) return next();

    const memory = book.db ? memoryFor(book.db) : null;
    const out = await agents.lead(said, ctx, { ...book, nicknames: memory?.promptLine() || '' });
    if (!out) return next(); // no answer in time: the rules and the older AI backup, as before
    if (out.kind === 'chat') return res.json(reply(said, 'agent_chat', out.reply));
    if (out.kind === 'ask') return res.json(reply(said, 'agent_ask', out.reply));
    // Only what the family said in this conversation: these turns, the draft, the new words.
    // A nickname this dairy uses counts as the person having said that name.
    const words = [said, ...ctx.turns.map(([u]) => u), ctx.draft || ''].join(' \n ');
    const heard = memory ? memory.expand(words) : words;
    if (!trustLine(out.line, heard, book)) return next();
    let line = out.line;
    // The business book and the app have their own specialist; the khata's and the Bazaar's run after this.
    if ((out.book === 'business' || out.book === 'app') && !rulesRead(line, book)) {
      const better = await agents.specialist(out.book, line);
      if (better && trustLine(better, heard, book)) line = better;
    }
    req.body = { ...req.body, text: line, heard: said, alts: undefined, context: undefined };
    req.agent = { kind: out.kind, book: out.book, said };
    // The read-back says what was taken from the conversation: "Samjha: Suresh ka bill dikhao".
    const send = res.json.bind(res);
    res.json = (body) => send(body && typeof body === 'object' && body.command && line !== said ? { ...body, agentLine: line, heard: said } : body);
    next();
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
