// Puts the agents (agents.js) in front of the app's own voice routes, without changing them.
//
// POST /api/parse: a sentence the rules read on their own, with nothing to lean on, goes straight through:
// no AI, no wait. Otherwise Sathi hears it with the last few turns. A full instruction it writes replaces
// the sentence and goes through the same routes as before (the Bazaar's, then the khata's), so the same
// rules, questions, read-back and "haan" apply. A chat reply or a question goes straight back.
//
// POST /api/answer: when the rules could not use a reply to their question, the answer helper turns it
// into a plain value and the reply is tried once more.
import { cleanContext, leansBack, rulesRead, trustLine } from './agents.js';

const reply = (text, intent, say) => ({
  command: { text, intent, customer: null, candidates: [], missing: [], answer: say },
  readback: say, questions: [], ready: false, readOnly: true, warnings: [], conflicts: [],
});

/**
 * agents: createAgents() or null. lookup(req): { customers, vendors, today } for this dairy, or null.
 * root(): the outermost app, to run an answer again with the helper's value.
 */
export function createConductor({ agents, lookup, root }) {
  return async function conductor(req, res, next) {
    if (!agents || req.method !== 'POST') return next();
    try {
      if (req.path === '/api/parse') return await onParse(req, res, next);
      if (req.path === '/api/answer') return onAnswer(req, res, next);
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

    const out = await agents.lead(said, ctx, book);
    if (!out) return next(); // no answer in time: the rules and the older AI backup, as before
    if (out.kind === 'chat') return res.json(reply(said, 'agent_chat', out.reply));
    if (out.kind === 'ask') return res.json(reply(said, 'agent_ask', out.reply));
    // Only what the family said in this conversation: these turns, the draft, the new words.
    const heard = [said, ...ctx.turns.map(([u]) => u), ctx.draft || ''].join(' \n ');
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
    res.json = (body) => {
      if (!body?.unresolved) return send(body);
      const q = (body.questions || []).find((x) => x.field === original.field);
      agents.answer({ question: q?.question, field: original.field, options: q?.options || [], reply: String(spoken) })
        .then((value) => {
          // A number the helper puts in must be one the person said, and so must a name, when the reply is
          // in English letters. (A reply in another script is checked by the read-back before "haan".)
          const latin = !/[\u0900-\u0D7F]/.test(String(spoken));
          if (!value || (latin && !trustLine(value, String(spoken), lookup(req) || {}))) return send(body);
          res.json = send;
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
}
