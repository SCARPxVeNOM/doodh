import { randomUUID } from 'node:crypto';
import express from 'express';
import { audit } from './db.js';
import { resolveSpoken, transliterate } from './parser.js';
import { saveOnce } from './save-once.js';

// The mic may write "app" as ऍप; transliterate() does not know that first letter.
const plain = (text) => transliterate(String(text).replace(/ऍ/g, 'ऐ')).toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
// One spelling for "Pooja" and "Poojaa", "meri" and "meree", so names and words compare across scripts.
const flat = (word) => word.replace(/ph/g, 'f').replace(/w/g, 'v').replace(/z/g, 'j').replace(/ee/g, 'i').replace(/oo/g, 'u').replace(/([a-z])\1+/g, '$1');
const flatWords = (text) => plain(text).split(' ').map(flat);
const cap = (name) => name.replace(/\b[a-z]/g, (c) => c.toUpperCase());

// All word lists below are in flat() spelling.
const FAMILY = /^(?:pari?var|family|f[ae]i?mili)$/;
const APP = /^(?:aps?|aip|eip|ep|apli[ck]ation|ai?plikeshan)$/;
const IN = /^(?:mein?|men|mai|main)$/;
const ADD = /^(?:jod\w*|jor\w*|ad|aid|ed|shamil|dal\w*)$/;
const REMOVE = /^(?:hata\w*|nika\w*|remove|rimuv|rimove|delete|dilit|blo[ck]+|band)$/;
const PHONE = /^(?:fon\w*|mob[ai]\w*|device\w*|divais)$/;
const ALL = /^(?:sab|sabhi|sare|har|al)$/;
// Milk, money and bills: the sentence is for the khata.
const KHATA = /^(?:l|li?t(?:re?|er|ar)?s?|kilo\w*|kg|pav|dudh|milk|rup(?:ay\w*|ae|ai|iya|iye|ye|is?)|rs|pais[ae]|cash|kaish|nakad|upi|bil|rate|ret|hisab|entr[iy]|payment|pement|extra|ekstra|jama|bhej\w*|delivery|order)$/;
const TIME = /^(?:kal|aj|parso|val[aei]|subah|sham|din|hafte|mahine|month)$/;
const FILLER = /^(?:mer[aei]|apn[aei]|hamar[aei]|please|plij|ab|jara|abhi|ji|k[aei]|aur|nam|number|na[mn]bar|do|de|dijiye|dena|den|dein|kar\w*|kijiye|lo|lena|chahiye|hai)$/;
const RELATION = /^(?:bet[aei]|bhai|bhaiya|behen|bahan|patni|pati|pita|mata|ma|papa)$/;

// "parivaar mein" (in), "parivaar se" / "app se" / "app mein se" (from).
function findPlace(words) {
  for (let at = 0; at < words.length; at++) {
    const app = APP.test(words[at]);
    if (!app && !FAMILY.test(words[at])) continue;
    const inside = IN.test(words[at + 1] || '');
    if (words[at + (inside ? 2 : 1)] === 'se') return { from: true, app, at, end: at + (inside ? 3 : 2) };
    if (inside && !app) return { from: false, app, at, end: at + 2 };
  }
  return null;
}

// The words left once helpers, verbs and "mere bete" are gone. "Maa ko jodo" keeps "Maa".
function nameFrom(words) {
  const kept = words.filter((w) => !/\d/.test(w) && ![FILLER, ADD, REMOVE, PHONE].some((list) => list.test(flat(w))));
  const own = kept.filter((w) => !RELATION.test(flat(w)));
  const name = own.length ? own : kept.slice(-1);
  return name.length && name.length <= 3 ? cap(name.join(' ')) : null;
}

// Returns null for every sentence that is not about who may open this khata.
export function parseFamily(text) {
  const words = plain(text).split(' ');
  const said = words.map(flat);
  const command = (intent, more) => ({ text, intent, customer: null, candidates: [], missing: [], person: null, ...more });
  if (/\blog ?[aou]+t\b/.test(said.join(' ')) && said.some((w) => ALL.test(w)) && said.some((w) => PHONE.test(w))) return command('family_logout');

  const place = findPlace(said);
  if (!place || said.some((w) => KHATA.test(w))) return null;
  const digits = words.join('').replace(/\D/g, '').replace(/^(?:91|0)(?=\d{10}$)/, '');
  if (digits && digits.length < 7) return null; // "500 jodo" is money, a phone number is longer
  const before = words.slice(0, place.at);
  const after = words.slice(place.end);
  const ko = said.indexOf('ko');
  let name;
  if (ko >= 0) name = nameFrom(ko < place.at ? words.slice(0, ko) : words.slice(place.end, ko));
  else {
    // "Sharma parivaar mein ... jodo" names a household, and "kal wali" an entry.
    if (said.some((w) => TIME.test(w)) || (!place.app && nameFrom(before))) return null;
    name = nameFrom([...before, ...after]);
  }
  // "Suresh ko app se <anything>" is answered here: the khata would take it for "undo my last entry".
  if (place.from) return (place.app && ko >= 0) || said.some((w) => REMOVE.test(w)) ? command('family_remove', { name }) : null;
  return said.some((w) => ADD.test(w)) ? command('family_add', { name, phone: /^[6-9]\d{9}$/.test(digits) ? digits : null }) : null;
}

const mobile = (phone) => '+91' + phone;
const spaced = (phone) => phone.split('').join(' ');

// Everyone the spoken name could mean. Only one full match is sure; anything else is a question.
function matching(people, name) {
  const said = flatWords(name);
  const has = (p, test) => said[test]((w) => flatWords(p.name).includes(w));
  const full = people.filter((p) => has(p, 'every'));
  let found = full.length ? full : people.filter((p) => has(p, 'some'));
  if (found.length > 1) found = found.filter((p) => p.role !== 'owner');
  return { found, sure: full.length > 0 && found.length === 1 };
}

const DIGIT = { shuny: 0, shunya: 0, jero: 0, ek: 1, do: 2, tin: 3, char: 4, panch: 5, che: 6, chah: 6, sat: 7, ath: 8, nau: 9 };
const digitsIn = (text) => flatWords(text).map((w) => DIGIT[w] ?? w).join('').replace(/\D/g, '');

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
    const { found, sure } = matching(people, cmd.name);
    if (!found.length) {
      const joined = people.filter((p) => p.role !== 'owner').map((p) => p.name).join(', ');
      return tell(`${cmd.name} is app mein nahi jude hain.${joined ? ` Jude hain: ${joined}.` : ''} Grahak ka doodh band karna ho to boliye: ${cmd.name} ka doodh band karo.`);
    }
    if (!sure) {
      return ask('person', `Kaunse ${cmd.name}? Poora naam ya number ke aakhri chaar ank boliye.`,
        found.map((p) => ({ value: p.key, label: `${p.name}, number ke aakhri ank ${p.phone.slice(-4)}` })));
    }
    cmd.person = found[0].key;
  }
  const chosen = people.find((p) => p.key === cmd.person);
  if (!chosen) return tell('Yeh vyakti ab app mein nahi hain.');
  if (chosen.role === 'owner') return tell('Dairy ke maalik ko nahi hata sakte.');
  cmd.name = chosen.name;
  return { ...out, ready: true, readback: `${chosen.name}, number ke aakhri ank ${spaced(chosen.phone.slice(-4))}, ab is khate ko nahi khol payenge. Unki purani entries rahengi.` };
}

function answered(command, field, value, spoken, people) {
  if (!command.missing.includes(field)) return null;
  const said = String(spoken ?? value ?? '');
  if (field === 'name') {
    const name = nameFrom(plain(said).replace(/ ko$/, '').split(' ').filter(Boolean));
    return name ? { ...command, name } : null;
  }
  if (field === 'phone') {
    const phone = resolveSpoken('phone', said);
    return phone && /^[6-9]/.test(phone) ? { ...command, phone } : null;
  }
  // Only the people just offered can be the answer, and it must fit exactly one of them.
  const { found } = matching(people, command.name);
  const digits = digitsIn(said);
  const fits = found.filter((p) => p.key === value || (digits.length === 4 && p.phone.endsWith(digits)));
  if (fits.length === 1) return { ...command, person: fits[0].key };
  const named = matching(found, said);
  return !digits && named.sure ? { ...command, person: named.found[0].key } : null;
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
      if (!['OWNER_ONLY', 'OWNER_STAYS', 'PHONE_TAKEN', 'NOT_FAMILY'].includes(error.code)) throw error;
      res.status(400).json({ ok: false, error: error.message });
    }
  });
  return router;
}
