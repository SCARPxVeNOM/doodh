import { randomUUID } from 'node:crypto';
import express from 'express';
import { audit } from './db.js';
import { resolveSpoken, transliterate } from './parser.js';
import { saveOnce } from './save-once.js';

// Spellings include what transliterate() makes of Hindi script: "joro", "hataao", "logaaaut".
const FAMILY = '\\b(?:pari?[vw]a+r|family|faimili|femili)\\s+';
const INTO = new RegExp(FAMILY + '(?:mein|men|me|main|mai)\\b');
// "App se hatao" is what the app teaches. "Parivaar se" still works, because the khata would read it as an undo.
const FROM = /\b(?:a+p+|aip|ep|eip|pari?[vw]a+r|family|faimili|femili)\s+se\b/;
const ADD = /\b(?:jod\w*|jor\w*|add|aid|sha+mil)\b/;
const REMOVE = /\b(?:hata\w*|nika+l\w*|remove|rimu+v)\b/;
const LOGOUT = /\blog\s?[aou]+t\b/;
const ALL_PHONES = /\b(?:sab|sabhi|sa+re|har)\b.*\b(?:phon\w*|fon\w*|mobile|mobail)\b/;
// "Sharma parivaar mein 1 litre extra jodo" is milk for a grahak, not a new family member.
const KHATA = /\b(?:litre|liter|litar|li+tar|ltr|kilo|kg|pa+v|doodh|dudh|du+dh|rupa?ye|rupees|rs|bill|rate|extra|payment)\b/;
const FILLER = /\b(?:mere|meri|mera|apne|apni|hama+re|bete|beti|beta|bha+i|behen|patni|pati|pita|ma+ta|ka|ki|ke|number|nambar|nanbar|phone|phon)\b/g;

const plain = (text) => transliterate(String(text)).toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
const cap = (name) => name.replace(/\b[a-z]/g, (c) => c.toUpperCase());
const person = (key) => ({ customer: null, candidates: [], missing: [], person: key });
const mobile = (phone) => '+91' + phone;
const spaced = (phone) => phone.split('').join(' ');

function nameIn(said) {
  const words = said.replace(INTO, ' ').replace(FROM, ' ').replace(/\d+/g, ' ').replace(FILLER, ' ').replace(/\s+/g, ' ').trim();
  return cap(words.match(/^((?:[a-z]+ ){0,2}[a-z]+) ko\b/)?.[1] || '') || null;
}

// Returns null for every sentence that is not about who may open this khata.
export function parseFamily(text) {
  const said = plain(text);
  if (KHATA.test(said)) return null;
  if (LOGOUT.test(said) && ALL_PHONES.test(said)) return { text, intent: 'family_logout', ...person(null) };
  if (INTO.test(said) && ADD.test(said)) {
    const digits = said.replace(/\D/g, '').replace(/^(?:91|0)(?=\d{10}$)/, '');
    return { text, intent: 'family_add', ...person(null), name: nameIn(said), phone: /^[6-9]\d{9}$/.test(digits) ? digits : null };
  }
  if (FROM.test(said) && REMOVE.test(said)) return { text, intent: 'family_remove', ...person(null), name: nameIn(said) };
  return null;
}

function preview(command, people, member) {
  const cmd = { ...command, missing: [] };
  const out = { command: cmd, readback: '', questions: [], ready: false, readOnly: false, warnings: [], conflicts: [] };
  const tell = (readback) => ({ ...out, readback, readOnly: true });
  const ask = (field, question, options = [], kind = 'text') => {
    cmd.missing = [field];
    return { ...out, questions: [{ field, question, options, kind }] };
  };
  if (cmd.intent === 'family_logout') {
    return { ...out, ready: true, readback: 'Aap sab phone se logout ho jayenge, is phone se bhi.' };
  }
  if (member.role !== 'owner') return tell('Yeh sirf dairy ke maalik kar sakte hain.');
  if (cmd.intent === 'family_add') {
    if (!cmd.name) return ask('name', 'Kiska naam jodna hai?');
    if (!cmd.phone) return ask('phone', `${cmd.name} ka 10 ank ka phone number boliye.`);
    return { ...out, ready: true, readback: `${cmd.name}, number ${spaced(cmd.phone)}, aapki dairy ka poora khata dekh aur badal sakenge.` };
  }
  if (!cmd.person) {
    if (!cmd.name) return ask('name', 'Kisko hatana hai?');
    const named = people.filter((p) => p.name.toLowerCase().split(' ')[0] === cmd.name.toLowerCase().split(' ')[0]);
    if (!named.length) return tell(`${cmd.name} is app mein nahi jude hain. Grahak ka doodh band karna ho to boliye: ${cmd.name} ka doodh band karo.`);
    if (named.length > 1) {
      return ask('person', `Kaunse ${cmd.name}?`, named.map((p) => ({ value: p.key, label: `${p.name}, number ke aakhri ank ${p.phone.slice(-4)}` })), undefined);
    }
    cmd.person = named[0].key;
  }
  const chosen = people.find((p) => p.key === cmd.person);
  if (!chosen) return tell('Yeh vyakti ab app mein nahi hain.');
  if (chosen.role === 'owner') return tell('Dairy ke maalik ko nahi hata sakte.');
  cmd.name = chosen.name;
  return { ...out, ready: true, readback: `${chosen.name} ab is khate ko nahi khol payenge. Unki purani entries rahengi.` };
}

function answered(command, field, value, spoken, people) {
  if (!command.missing.includes(field)) return null;
  if (field === 'name') {
    const name = cap(plain(spoken ?? value).replace(/ ko$/, ''));
    return /^[A-Za-z]+(?: [A-Za-z]+){0,2}$/.test(name) ? { ...command, name } : null;
  }
  if (field === 'phone') {
    const phone = resolveSpoken('phone', String(spoken ?? value));
    return phone && /^[6-9]/.test(phone) ? { ...command, phone } : null;
  }
  const last = String(spoken ?? '').replace(/\D/g, '').slice(-4);
  const key = spoken == null ? value : people.filter((p) => last.length === 4 && p.phone.endsWith(last))[0]?.key;
  return people.some((p) => p.key === key) ? { ...command, person: key } : null;
}

// Runs before the khata's own voice routes and passes on everything that is not about family access.
export function createFamilyVoice({ identityStore, draftProofs, resolveDairy }) {
  const router = express.Router();
  const reply = (req, res, command, extra) => {
    const shown = preview(command, identityStore.family(req.member), req.member);
    res.json({ ...shown, ...extra, command: draftProofs.sign(shown.command, req.sessionToken) });
  };
  const open = (req, res, next) => {
    if (!String(req.body?.command?.intent).startsWith('family_')) return next('router');
    req.draft = draftProofs.open(req.body.command, req.sessionToken);
    if (!req.draft) return res.status(409).json({ ok: false, error: 'This voice draft expired. Please repeat the instruction.' });
    next();
  };
  router.post('/api/parse', (req, res, next) => {
    const command = parseFamily(String(req.body?.text || '').slice(0, 500));
    if (!command) return next('router');
    reply(req, res, { ...command, operationId: randomUUID() });
  });
  router.post('/api/answer', open, (req, res) => {
    const { field, value, spoken } = req.body;
    const next = answered(req.draft, field, value, spoken, identityStore.family(req.member));
    reply(req, res, next || req.draft, next ? {} : { unresolved: String(spoken ?? value ?? '') });
  });
  router.post('/api/commit', open, (req, res) => {
    const { draft: command, member } = req;
    if (command.missing.length) return res.status(400).json({ ok: false, error: 'Kuch details baaki hain.' });
    const db = resolveDairy(member.businessId);
    try {
      res.json(saveOnce(db, command, () => {
        let message;
        if (command.intent === 'family_add') {
          identityStore.invite(member, { phone: mobile(command.phone), name: command.name });
          message = `${command.name} ko joda. Wo 7 din ke andar apne number se login karein.`;
        } else if (command.intent === 'family_remove') {
          identityStore.removePerson(member, command.person);
          message = `${command.name} ko app se hataya.`;
        } else {
          identityStore.signOutEverywhere(member);
          message = 'Sab phone se logout ho gaya.';
        }
        audit(db, member.name, command.intent, null, { text: message });
        return { ok: true, message };
      }));
    } catch (error) {
      if (!['OWNER_ONLY', 'OWNER_STAYS', 'PHONE_TAKEN'].includes(error.code)) throw error;
      res.status(400).json({ ok: false, error: error.message });
    }
  });
  return router;
}
