import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import express from 'express';
import { BazaarError, kmBetween } from './bazaar.js';
import { parseFamily } from './family-voice.js';
import { matchCustomer, normalise, numAt, skel } from './parser.js';
import { saveOnce } from './save-once.js';
import { isBareUndo, milkDetails, parseBazaar } from './voice-router.js';

const LOCALITIES = JSON.parse(readFileSync(new URL('./localities.json', import.meta.url), 'utf8'));
const PAGE = 3;
const MILK = { cow: 'gaay', buffalo: 'bhains' };
const ORDINAL = ['Pehla', 'Doosra', 'Teesra'];
const DAYS = ['Ravivar', 'Somvar', 'Mangalvar', 'Budhvar', 'Guruvar', 'Shukravar', 'Shanivar'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const YES_NO = [{ value: 'yes', label: 'Haan' }, { value: 'no', label: 'Nahi' }];

const litres = (ml) => (ml === 500 ? 'aadha litre' : ml === 250 ? 'paav litre' : `${(ml / 1000).toLocaleString('en-IN')} litre`);
const rupees = (paise) => `₹${(paise / 100).toLocaleString('en-IN')} litre`;
const about = (km) => (km < 1 ? '1 km se kam' : `lagbhag ${Math.round(km)} km`);
const milkOf = (p) => `${p.milk ? `${MILK[p.milk]} ka ` : ''}doodh${p.slot ? ` (${p.slot === 'morning' ? 'subah' : 'shaam'} ka)` : ''}`;
// "Mangalvar 15 Dec, subah 8 baje", always in India time.
export function when(ms) {
  const d = new Date(ms + 5.5 * 3600_000);
  const h = d.getUTCHours();
  const part = h < 4 || h >= 20 ? 'raat' : h < 12 ? 'subah' : h < 16 ? 'dopahar' : 'shaam';
  const minutes = d.getUTCMinutes() ? `:${String(d.getUTCMinutes()).padStart(2, '0')}` : '';
  return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}, ${part} ${h % 12 || 12}${minutes} baje`;
}
const describe = (p) => `${litres(p.quantityMl)} ${milkOf(p)} ${p.direction === 'sell' ? 'bechne' : 'kharidne'} ki post, ${when(p.expiresAt)} tak`;

// Spoken replies, compared in skel() spelling.
const words = (text) => normalise(text).sk;
const said = (text, re) => re.test(words(text).join(' '));
const isNo = (text) => said(text, /\b(?:nahi|nahin|na|no|mat|rehne|cancel)\b/);
const isYes = (text) => !isNo(text) && said(text, /^(?:han|ha|haan|ji|yes|ok|okay|tik|sahi|bilkul)\b/);
function ordinal(text) {
  const sk = words(text);
  const i = [/^(?:pehl[aei]|pahal[aei]|pahl[aei]|first)$/, /^(?:dusr[aei]|dusar[aei]|second)$/, /^(?:tisr[aei]|tisar[aei]|third)$/].findIndex((re) => sk.some((w) => re.test(w)));
  if (i >= 0) return i;
  const n = sk.length && sk.length <= 2 ? numAt(sk, 0) : null; // "do", "do number"
  return n >= 1 && n <= PAGE ? n - 1 : -1;
}

// "30.28,78.01,40" from the phone (the last number is its accuracy in metres), or a locality's name.
function placeFrom(value, spoken) {
  if (spoken == null && /^-?\d/.test(String(value))) {
    const [lat, lng, accuracy] = String(value).split(',').map(Number);
    if (![lat, lng, accuracy].every(Number.isFinite) || accuracy > 1000) return null;
    const nearest = LOCALITIES.map((l) => ({ ...l, km: kmBetween({ lat, lng }, l) })).sort((a, b) => a.km - b.km)[0];
    return { lat, lng, locality: nearest?.km <= 3 ? nearest.name : null };
  }
  const heard = words(String(spoken ?? value)).join(' ');
  const l = LOCALITIES.find((x) => x.name === value) || LOCALITIES.find((x) => heard.includes(skel(x.name.split(' ')[0])));
  return l ? { lat: l.lat, lng: l.lng, locality: l.name } : null;
}

// Runs before the family and khata voice routes, and passes on everything that is not for the Bazaar.
// mayTrade is the one place a paid plan will be checked: posting, and seeing a number.
export function createBazaarVoice({ store, identityStore, draftProofs, resolveDairy, now = Date.now, mayTrade = () => true }) {
  const router = express.Router();
  const ownPosts = (member, test = () => true) => store.ownPosts(member).filter(test);
  const contact = (post) => {
    const phone = identityStore.phoneOf(post.accountId, post.businessId);
    return phone && { ...identityStore.business(post.businessId), phone };
  };
  // Someone removed from a business leaves no number to call, so their post is not shown.
  const search = (member, c) => store.find(member, c).filter((p) => contact(p));
  const card = (p) => {
    const { name, locality } = identityStore.business(p.businessId);
    return {
      id: p.id, name, locality: store.place({ businessId: p.businessId })?.locality || locality, distance: about(p.km),
      litres: litres(p.leftMl), milk: milkOf(p), price: p.pricePaise ? rupees(p.pricePaise) : null, until: when(p.expiresAt),
      fat: p.fat ? `${p.fat} fat, ${p.direction === 'sell' ? 'seller' : 'buyer'} ne bataya` : null,
    };
  };
  const aloud = (m) => [m.name, m.distance, `${m.litres} ${m.milk}`, m.price, m.fat].filter(Boolean).join(', ');

  const blank = (cmd) => ({ command: cmd, readback: '', questions: [], ready: false, readOnly: false, warnings: [], conflicts: [], details: [] });
  const tell = (cmd, readback) => ({ ...blank(cmd), readback, readOnly: true });
  const save = (cmd, readback, details = []) => ({ ...blank(cmd), ready: true, readback, details });
  function ask(cmd, field, question, options = [], kind = undefined) {
    cmd.missing = [field];
    return { ...blank(cmd), questions: [{ field, question, options, ...(kind && { kind }) }] };
  }
  const askPlace = (cmd) => ask(cmd, 'place',
    cmd.noGps ? 'Aapki dukaan kis jagah par hai? Chuniye ya boliye.' : 'Aapki dukaan kahan hai? Phone ki location dijiye, ya jagah boliye.',
    LOCALITIES.map((l) => ({ value: l.name, label: l.name })), cmd.noGps ? undefined : 'place');

  // One of this business's posts: the only one that fits, or ask which.
  function pick(cmd, posts, none) {
    const chosen = posts.find((p) => p.id === cmd.postId) || (posts.length === 1 ? posts[0] : null);
    if (chosen) {
      cmd.postId = chosen.id;
      cmd.version = chosen.version;
      return { post: chosen };
    }
    if (!posts.length) return { reply: tell(cmd, none) };
    return { reply: ask(cmd, 'post', 'Kaunsi post?', posts.map((p) => ({ value: p.id, label: `${describe(p)}, ${litres(p.leftMl)} baaki` }))) };
  }

  const steps = {
    bazaar_info: (cmd) => tell(cmd, cmd.say),
    bazaar_which: (cmd) => ask(cmd, 'book', cmd.past === 'sell' ? 'Grahak ko diya ya Bazaar mein?' : 'Yeh grahak ke khate ka hai ya Bazaar ka?',
      [{ value: 'khata', label: 'Grahak ka khata' }, { value: 'bazaar', label: 'Bazaar' }]),
    bazaar_leave: (cmd) => save(cmd, 'Aapki sab Bazaar posts band hongi, aur jagah aur number ki ijazat hat jayegi. Khata waisa hi rahega.'),
    bazaar_place: (cmd) => (cmd.placed ? tell(cmd, 'Aapki jagah badal gayi.') : askPlace(cmd)),

    bazaar_post(cmd, member) {
      if (!store.place(member)) return askPlace(cmd);
      if (!mayTrade(member)) return tell(cmd, 'Post daalne ke liye Bazaar ka plan chahiye.');
      if (cmd.refused) return tell(cmd, 'Ijazat ke bina post nahi daal sakte. Aap Bazaar mein doodh dhoondh sakte hain.');
      if (!store.consented(member)) return ask(cmd, 'consent', 'Aapka number Bazaar ke members ko call ke liye milega. Theek hai?', YES_NO);
      if (!cmd.direction) return ask(cmd, 'direction', 'Doodh bechna hai ya kharidna hai?', [{ value: 'sell', label: 'Bechna hai' }, { value: 'buy', label: 'Kharidna hai' }]);
      if (!cmd.ml) return ask(cmd, 'ml', 'Kitne litre?', [], 'number');
      if (cmd.ml < 500 || cmd.ml > 2_000_000) return ask(cmd, 'ml', 'Doodh aadha litre se 2,000 litre tak ho sakta hai. Kitne litre?', [], 'number');
      if (!cmd.expiresAt) return ask(cmd, 'expiresAt', 'Kab tak? Jaise: kal subah aath baje.', [], 'text');
      if (cmd.expiresAt <= now() || cmd.expiresAt > now() + 48 * 3600_000) return ask(cmd, 'expiresAt', 'Samay agle 48 ghante ke andar ka hona chahiye. Kab tak?', [], 'text');
      const twin = ownPosts(member, (p) => p.status !== 'expired' && p.direction === cmd.direction && p.milk === (cmd.milk ?? null))[0];
      const kaam = cmd.direction === 'sell' ? 'bechna' : 'kharidna';
      const details = [['Kaam', `Doodh ${kaam}`], ['Doodh', litres(cmd.ml)]];
      if (cmd.milk) details.push(['Kiska', cmd.milk === 'cow' ? 'Gaay' : 'Bhains']);
      if (cmd.slot) details.push(['Kab ka', cmd.slot === 'morning' ? 'Subah' : 'Shaam']);
      if (cmd.fat) details.push(['Fat', `${cmd.fat} (aapne bataya)`]);
      if (cmd.pricePaise) details.push(['Rate', rupees(cmd.pricePaise)]);
      details.push(['Kab tak', when(cmd.expiresAt)]);
      return {
        ...save(cmd, `Bazaar mein: ${litres(cmd.ml)} ${milkOf(cmd)} ${kaam} hai, ${when(cmd.expiresAt)} tak${cmd.pricePaise ? `, ${rupees(cmd.pricePaise)}` : ''}.`, details),
        warnings: twin ? [`Aapki aisi ek post pehle se hai: ${describe(twin)}.`] : [],
      };
    },

    // cmd.matches: the posts just read out. cmd.focus: the one being talked about. The app sends both back.
    bazaar_find(cmd, member) {
      if (!store.place(member)) return askPlace(cmd);
      const all = search(member, cmd);
      if (cmd.page !== 'keep') {
        cmd.matches = all.filter((p) => !cmd.seen.includes(p.id)).slice(0, PAGE).map((p) => p.id);
        cmd.seen = [...cmd.seen, ...cmd.matches];
        cmd.focus = cmd.matches.length === 1 ? cmd.matches[0] : null;
        cmd.page = 'keep';
      }
      if (!cmd.matches.length) {
        const more = cmd.seen.length ? 'Aur koi' : 'Abhi koi';
        const who = cmd.direction === 'sell' ? 'bechne wala' : 'kharidne wala';
        if (cmd.km < 10) return ask(cmd, 'wider', `${more} ${who} 5 km mein nahi mila. 10 km tak dekhun?`, YES_NO);
        return ask(cmd, 'request', `${more} ${who} 10 km mein bhi nahi mila. Aapki post Bazaar mein daal dun?`, YES_NO);
      }
      const cards = cmd.matches.map((id) => all.find((p) => p.id === id)).filter(Boolean).map(card);
      const more = { value: 'more', label: 'Aur batao' };
      if (!cards.length) return ask(cmd, 'match', 'Yeh posts ab nahi hain. Aur dekhun?', [more]);
      const options = [...cards.map((m) => ({ value: m.id, label: `${m.name} ko phone` })), more];
      const focus = cards.find((m) => m.id === cmd.focus);
      return {
        ...ask(cmd, 'match', focus ? `${focus.name} ko phone lagaun?` : 'Kisko phone lagaun?', options),
        matches: cards, readback: focus ? `${aloud(focus)}.` : `${cards.map((m, i) => `${ORDINAL[i]}: ${aloud(m)}`).join('. ')}.`,
      };
    },

    bazaar_pickup(cmd, member) {
      const selling = cmd.direction === 'sell';
      const fits = ownPosts(member, (p) => p.direction === cmd.direction && (!cmd.milk || !p.milk || p.milk === cmd.milk));
      const { post, reply } = pick(cmd, fits, `Aapki ${selling ? 'bechne' : 'kharidne'} ki koi post khuli nahi hai. Grahak ka doodh ho to naam ke saath boliye.`);
      if (reply) return reply;
      if (cmd.all) cmd.ml = post.leftMl; // "sab bik gaya"
      if (!cmd.ml) return ask(cmd, 'ml', selling ? 'Kitne litre bika?' : 'Kitne litre mila?', [], 'number');
      const took = Math.min(cmd.ml, post.leftMl);
      const left = post.leftMl - took;
      const done = cmd.ml > post.leftMl ? `sirf ${litres(took)} baaki tha, utna hi likhenge` : `${litres(took)} ${selling ? 'bik gaya' : 'mil gaya'}`;
      return save(cmd, `Bazaar mein: ${done}. ${left ? `${litres(left)} baaki rahega.` : 'Post band ho jayegi.'}`,
        [['Post', describe(post)], [selling ? 'Bika' : 'Mila', litres(took)], ['Baaki', litres(left)]]);
    },

    bazaar_undo(cmd, member) {
      const last = cmd.pickup || store.lastPickup(member);
      if (!last) return tell(cmd, 'Bazaar mein aapki koi entry nahi mili jo wapas li ja sake.');
      cmd.pickup = { postId: last.postId, version: last.version, ml: last.ml };
      return save(cmd, `Bazaar mein: ${litres(last.ml)} wali entry wapas hogi.`, [['Post', describe(store.own(member, last.postId))]]);
    },

    bazaar_balance(cmd, member) {
      const posts = ownPosts(member, (p) => p.status !== 'expired');
      if (!posts.length) return tell(cmd, 'Bazaar mein aapki koi post khuli nahi hai.');
      const line = (p) => `${describe(p)}: ${litres(p.quantityMl - p.leftMl)} ${p.direction === 'sell' ? 'bika' : 'mila'}, ${litres(p.leftMl)} baaki${p.status === 'paused' ? ', ruki hui hai' : ''}`;
      return tell(cmd, `Bazaar mein: ${posts.map(line).join('. ')}.`);
    },

    bazaar_hold(cmd, member) {
      const from = { pause: ['open'], resume: ['paused'], close: ['open', 'paused'] }[cmd.kind];
      const { post, reply } = pick(cmd, ownPosts(member, (p) => from.includes(p.status) && (!cmd.milk || p.milk === cmd.milk)),
        cmd.kind === 'resume' ? 'Koi ruki hui post nahi hai.' : 'Bazaar mein aapki koi post khuli nahi hai.');
      const then = { pause: 'ruk jayegi. Kisi ko nahi dikhegi', resume: 'phir se chalu hogi', close: 'hamesha ke liye band hogi' }[cmd.kind];
      return reply || save(cmd, `Bazaar mein: ${describe(post)} ${then}.`);
    },

    bazaar_edit(cmd, member) {
      const { post, reply } = pick(cmd, ownPosts(member, (p) => p.status !== 'expired' && (!cmd.milk || p.milk === cmd.milk)), 'Bazaar mein aapki koi post khuli nahi hai.');
      if (reply) return reply;
      if (!cmd.ml && !cmd.pricePaise && !cmd.expiresAt) return ask(cmd, 'change', 'Kya badalna hai? Litre, rate ya samay boliye.', [], 'text');
      const rate = (p) => (p.pricePaise ? `, ${rupees(p.pricePaise)}` : '');
      const next = { ...post, quantityMl: cmd.ml ?? post.quantityMl, pricePaise: cmd.pricePaise ?? post.pricePaise, expiresAt: cmd.expiresAt ?? post.expiresAt };
      return save(cmd, `Bazaar mein: ab ${describe(next)}${rate(next)}.`, [['Pehle', describe(post) + rate(post)]]);
    },

    bazaar_unblock(cmd, member) {
      const blocked = store.blocked(member).map((id) => ({ value: id, label: identityStore.business(id)?.name || 'Purani dukaan' }));
      if (!blocked.length) return tell(cmd, 'Aapne kisi ko block nahi kiya hai.');
      const chosen = blocked.find((b) => b.value === cmd.business) || (blocked.length === 1 ? blocked[0] : null);
      if (!chosen) return ask(cmd, 'business', 'Kiska block hatana hai?', blocked);
      cmd.business = chosen.value;
      return save(cmd, `${chosen.label} ka block hatega.`);
    },

    // Block and report are about someone just read out.
    bazaar_block: (cmd) => aboutPoster(cmd, (name) => `${name} ko block karenge. Na unki post aapko dikhegi, na aapki unko.`),
    bazaar_report: (cmd) => aboutPoster(cmd, (name) => `${name} ki shikayat likhi jayegi: “${cmd.text}”.`),
  };
  function aboutPoster(cmd, readback) {
    const name = cmd.postId && identityStore.business(store.posterOf(cmd.postId))?.name;
    return name ? save(cmd, readback(name)) : tell(cmd, 'Pehle Bazaar mein dhoondhiye, phir boliye: pehle wale ko block karo.');
  }
  const OPEN_TO_ALL = new Set(['bazaar_info', 'bazaar_which', 'bazaar_leave']);
  function preview(command, member) {
    const cmd = { ...command, missing: [] };
    if (!OPEN_TO_ALL.has(cmd.intent) && store.suspended(member)) return tell(cmd, 'Aapka Bazaar abhi band hai. Khata chalta rahega.');
    return steps[cmd.intent](cmd, member);
  }
  const closing = (cmd, say) => tell({ ...cmd, intent: 'bazaar_info', missing: [], say }, say);

  // Reveals a number only now, after checking the post again.
  function call(cmd, postId, member) {
    if (!mayTrade(member)) return closing(cmd, 'Number dekhne ke liye Bazaar ka plan chahiye.');
    const at = { ...cmd, focus: postId };
    try {
      if (!search(member, { ...cmd, km: 10 }).some((p) => p.id === postId)) throw new BazaarError('GONE', 'Yeh post ab nahi hai.');
      const post = store.call(member, postId);
      const who = contact(post);
      const number = who.phone.replace(/^\+91(?=\d{10}$)/, '');
      at.missing = ['match'];
      return {
        ...blank(at), matches: [card(post)], call: { name: who.name, phone: who.phone, label: number },
        readback: `${who.name} ka number ${number.split('').join(' ')}. Button dabakar phone lagaiye.`,
        questions: [{ field: 'match', question: 'Baat na bane to boliye: agla batao.', soft: true,
          options: [{ value: 'next', label: 'Nahi bani, agla batao' }, { value: 'done', label: 'Baat ho gayi' }] }],
      };
    } catch (error) {
      if (!(error instanceof BazaarError)) throw error;
      if (error.code !== 'GONE') return closing(cmd, error.message);
      const shown = preview(advance(at), member);
      return { ...shown, readback: `${error.message} ${shown.readback}`.trim() };
    }
  }
  function advance(cmd) {
    const next = cmd.matches[cmd.matches.indexOf(cmd.focus) + 1];
    return next && cmd.focus ? { ...cmd, focus: next } : { ...cmd, page: 'next' };
  }

  // What the person meant about the matches on screen. null: it was something else.
  function aboutMatch(cmd, value, spoken, member) {
    if (value === 'more') return preview({ ...cmd, page: 'next' }, member);
    if (value === 'next') return preview(advance(cmd), member);
    if (value === 'done') return closing(cmd, 'Badhiya. Doodh mil jaye ya bik jaye to mujhe litre bata dijiye.');
    if (spoken == null) return cmd.matches.includes(value) ? call(cmd, value, member) : null;
    const at = ordinal(spoken);
    const target = at >= 0 ? cmd.matches[at] : cmd.focus || (cmd.matches.length === 1 ? cmd.matches[0] : null);
    if (target && said(spoken, /\bblo[ck]/)) return preview({ ...cmd, intent: 'bazaar_block', text: spoken, postId: target }, member);
    if (target && said(spoken, /\b(?:report|riport|sikayat|shikayat)/)) return preview({ ...cmd, intent: 'bazaar_report', text: spoken, postId: target }, member);
    if (said(spoken, /\baur (?:bata|dika|log|koi)/)) return preview({ ...cmd, page: 'next' }, member);
    if (said(spoken, /\b(?:agl[aei]|busy|biji|bisi|next)\b|nahi ban|katam|nahi uta/)) return preview(advance(cmd), member);
    if (said(spoken, /\b(?:bat ho ga|bat ban ga|ban gai|ho gai|pakka|done)/)) return aboutMatch(cmd, 'done', null, member);
    if (words(spoken).length <= 8 && target && (at >= 0 || isYes(spoken) || said(spoken, /\b(?:fon|call|kol|number|nambar|lagao|laga do)\b/))) return call(cmd, target, member);
    if (isNo(spoken) && words(spoken).length <= 2) return closing(cmd, 'Theek hai.');
    return null;
  }

  // Each returns the next command, or null when the answer was not understood.
  const lone = (text) => { const { sk } = normalise(text); return sk.length ? numAt(sk, 0) : null; };
  const yesOrNo = ({ value, spoken }) => (value === 'yes' || (spoken != null && isYes(spoken)) ? true : value === 'no' || (spoken != null && isNo(spoken)) ? false : null);
  const answers = {
    place(cmd, { value, spoken, member }) {
      const place = placeFrom(value, spoken);
      if (!place) return spoken == null ? { ...cmd, noGps: true } : null;
      store.setPlace(member, place);
      return { ...cmd, placed: true };
    },
    consent(cmd, a) {
      const agreed = yesOrNo(a);
      if (agreed) store.consent(a.member);
      return agreed === null ? null : { ...cmd, refused: !agreed };
    },
    direction(cmd, { value, text }) {
      const direction = ['buy', 'sell'].includes(value) ? value : said(text, /\b(?:bec|bik)/) ? 'sell' : said(text, /\b(?:karid|len|cahi)/) ? 'buy' : null;
      return direction && { ...cmd, direction };
    },
    ml(cmd, { text, details }) {
      const ml = details.ml ?? Math.round((lone(text) ?? 0) * 1000);
      return ml ? { ...cmd, ml } : null;
    },
    expiresAt(cmd, { text, details }) {
      const at = details.expiresAt ?? (lone(text) === null ? null : milkDetails(`${text} baje`, now()).expiresAt);
      return at && { ...cmd, expiresAt: at };
    },
    change: (cmd, { details: { ml, pricePaise, expiresAt } }) => (ml || pricePaise || expiresAt ? { ...cmd, ml, pricePaise, expiresAt } : null),
    wider(cmd, a) {
      const agreed = yesOrNo(a);
      return agreed === null ? null : agreed ? { ...cmd, km: 10, page: 'next' } : { ...cmd, intent: 'bazaar_info', say: 'Theek hai.' };
    },
    request(cmd, a) {
      const agreed = yesOrNo(a);
      if (!agreed) return agreed === null ? null : { ...cmd, intent: 'bazaar_info', say: 'Theek hai.' };
      return { text: cmd.text, intent: 'bazaar_post', customer: null, missing: [], operationId: cmd.operationId, direction: cmd.direction === 'sell' ? 'buy' : 'sell', milk: cmd.milk, ml: cmd.ml };
    },
    business(cmd, { value, spoken, member }) {
      if (spoken == null) return { ...cmd, business: value };
      const known = store.blocked(member).map((id) => ({ id, name: identityStore.business(id)?.name || '' }));
      const { customer } = matchCustomer(words(spoken), known);
      return customer && { ...cmd, business: customer.id };
    },
    post(cmd, { value, spoken, text, details, member }) {
      const offered = (preview(cmd, member).questions[0]?.options || []).map((o) => store.own(member, o.value));
      if (spoken == null) return offered.some((p) => p.id === value) ? { ...cmd, postId: value } : null;
      const at = details.ml ? -1 : ordinal(spoken);
      if (at >= 0) return offered[at] ? { ...cmd, postId: offered[at].id } : null;
      const fits = offered.filter((p) => (!details.ml || p.quantityMl === details.ml) && (!details.milk || p.milk === details.milk)
        && (!said(text, /\bbec/) || p.direction === 'sell') && (!said(text, /\bkarid/) || p.direction === 'buy'));
      return fits.length === 1 ? { ...cmd, postId: fits[0].id } : null;
    },
  };

  const saves = {
    bazaar_post(cmd, member) {
      if (!mayTrade(member)) throw new BazaarError('NO_PLAN', 'Post daalne ke liye Bazaar ka plan chahiye.');
      store.create(member, { ...cmd, quantityMl: cmd.ml });
      return { message: 'Bazaar mein post lag gayi.', search: { direction: cmd.direction === 'sell' ? 'buy' : 'sell', milk: cmd.milk ?? null } };
    },
    bazaar_pickup(cmd, member) {
      const { leftMl } = store.pickup(member, { postId: cmd.postId, version: cmd.version, ml: cmd.ml });
      return { message: `Bazaar mein likh diya. ${leftMl ? `${litres(leftMl)} baaki.` : 'Post poori ho gayi.'}` };
    },
    bazaar_undo: (cmd, member) => ({ message: `Wapas le liya. ${litres(store.undoPickup(member, cmd.pickup).leftMl)} baaki.` }),
    bazaar_hold(cmd, member) {
      store.hold(member, { postId: cmd.postId, version: cmd.version, kind: cmd.kind });
      return { message: { pause: 'Post rok di.', resume: 'Post phir se chalu hai.', close: 'Post band kar di.' }[cmd.kind] };
    },
    bazaar_edit(cmd, member) {
      store.edit(member, { postId: cmd.postId, version: cmd.version, quantityMl: cmd.ml, pricePaise: cmd.pricePaise, expiresAt: cmd.expiresAt });
      return { message: 'Post badal di.' };
    },
    bazaar_block(cmd, member) { store.block(member, store.posterOf(cmd.postId)); return { message: 'Block kar diya.' }; },
    bazaar_unblock(cmd, member) { store.unblock(member, cmd.business); return { message: 'Block hata diya.' }; },
    bazaar_report(cmd, member) { store.report(member, { postId: cmd.postId, text: cmd.text }); return { message: 'Shikayat likh li. Hum dekhenge.' }; },
    bazaar_leave(_cmd, member) { store.leave(member); return { message: 'Bazaar chhod diya. Khata waisa hi hai.' }; },
  };

  const signed = (req, shown) => ({ ...shown, command: draftProofs.sign(shown.command, req.sessionToken) });
  function understand(req, text) {
    const { member } = req;
    if (!text || parseFamily(text)) return null;
    const db = resolveDairy(member.businessId);
    let command = parseBazaar(text, { customers: db.prepare('SELECT id, name FROM customers').all(), openPosts: ownPosts(member), now: now() });
    if (!command && isBareUndo(text)) {
      // "Wapas lo" fits both books: the newer save wins.
      const last = store.lastPickup(member);
      const khata = db.prepare('SELECT at FROM audit WHERE actor = ? ORDER BY id DESC LIMIT 1').get(member.name);
      if (!last || (khata && Date.parse(`${khata.at.replace(' ', 'T')}Z`) > last.at)) return null;
      command = { text, intent: 'bazaar_undo', customer: null, missing: [], pickup: null };
    }
    return command && { ...command, operationId: randomUUID() };
  }
  // Hands the sentence to the khata's own voice routes, as if it had gone there first.
  const toKhata = (req, text, next) => { req.url = '/api/parse'; req.body = { text }; next('router'); };
  const open = (req, res, next) => {
    if (!String(req.body?.command?.intent).startsWith('bazaar_')) return next('router');
    req.draft = draftProofs.open(req.body.command, req.sessionToken);
    if (!req.draft) return res.status(409).json({ ok: false, error: 'Samay khatam ho gaya. Dobara boliye.' });
    next();
  };

  router.post('/api/parse', (req, res, next) => {
    const command = understand(req, String(req.body?.text || '').trim().slice(0, 500));
    if (!command) return next('router');
    res.json(signed(req, preview(command, req.member)));
  });

  router.post('/api/answer', open, (req, res, next) => {
    const { draft: cmd, member } = req;
    const { field, value, spoken } = req.body;
    if (!cmd.missing.includes(field)) return res.json(signed(req, preview(cmd, member)));
    const text = String(spoken ?? value ?? '').trim().slice(0, 500);
    let shown = null;
    if (field === 'match') shown = aboutMatch(cmd, value, spoken, member);
    else if (field === 'book') {
      const book = value ?? (said(spoken, /\b(?:bajar|mandi|market)\b/) ? 'bazaar' : said(spoken, /\b(?:grahak|kat[ae]|customer)/) ? 'khata' : null);
      if (book === 'khata') return toKhata(req, cmd.text, next);
      if (book === 'bazaar') shown = preview({ ...cmd.then, operationId: cmd.operationId }, member);
    } else {
      const then = answers[field](cmd, { value, spoken, text, details: milkDetails(text, now()), member });
      shown = then && preview(then, member);
    }
    if (shown) return res.json(signed(req, shown));
    // A longer reply that answers nothing is a new instruction, for the Bazaar or the khata.
    if (spoken != null && words(text).length > 3) {
      const command = understand(req, text);
      return command ? res.json(signed(req, preview(command, member))) : toKhata(req, text, next);
    }
    res.json({ ...signed(req, preview(cmd, member)), unresolved: text });
  });

  router.post('/api/commit', open, (req, res) => {
    const { draft: cmd, member } = req;
    if (cmd.missing.length || !saves[cmd.intent]) return res.status(400).json({ ok: false, error: 'Kuch details baaki hain.' });
    try {
      const { search: after, ...out } = saveOnce(store.db, cmd, () => ({ ok: true, ...saves[cmd.intent](cmd, member) }));
      // A new post: read out who is already on the other side.
      if (after && search(member, after).length) {
        out.next = signed(req, preview({ text: '', intent: 'bazaar_find', customer: null, ml: null, km: 5, seen: [], matches: [], focus: null, ...after }, member));
      }
      res.status(out.ok ? 200 : 400).json(out);
    } catch (error) {
      if (!(error instanceof BazaarError)) throw error;
      if (error.code !== 'STALE') return res.status(400).json({ ok: false, error: error.message });
      // Someone else in the family saved first: read out the new balance and ask again.
      const shown = signed(req, preview(cmd, member));
      res.status(409).json({ ok: false, error: error.message, preview: { ...shown, readback: `${error.message} ${shown.readback}` } });
    }
  });
  return router;
}
