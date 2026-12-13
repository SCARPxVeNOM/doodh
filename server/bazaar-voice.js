import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import express from 'express';
import { BazaarError, kmBetween } from './bazaar.js';
import { CAUTION, lastSave } from './actions.js';
import { askAi, isDoubtful, isException, needsAi } from './ai-help.js';
import { todayIST } from './dates.js';
import { parseFamily } from './family-voice.js';
import { normalise, parseCommand, transliterate } from './parser.js';
import { saveOnce } from './save-once.js';
import { parseTrade } from './trade.js';
import { parseDairyWide } from './briefing.js';
import { parseAppCommand } from './app-voice.js';
import { parseVendor } from './vendors.js';
import { dealFacts, dealWords, MAX_DEALS_PER_POST, negotiate } from './bazaar-deals.js';
import { changeBy, heard, isBareUndo, milkDetails, namedIn, numberAt, parseBazaar, someone } from './voice-router.js';

const LOCALITIES = JSON.parse(readFileSync(new URL('./localities.json', import.meta.url), 'utf8'));
const PAGE = 3;
const MILK = { cow: 'gaay', buffalo: 'bhains' };
const ORDINAL = ['Pehla', 'Doosra', 'Teesra'];
const DAYS = ['Ravivar', 'Somvar', 'Mangalvar', 'Budhvar', 'Guruvar', 'Shukravar', 'Shanivar'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const YES_NO = [{ value: 'yes', label: 'Haan' }, { value: 'no', label: 'Nahi' }];

const litres = (ml) => (ml === 500 ? 'aadha litre' : ml === 250 ? 'paav litre' : `${(ml / 1000).toLocaleString('en-IN')} litre`);
const rupees = (paise) => `₹${(paise / 100).toLocaleString('en-IN')} litre`;
const otherSide = (direction) => (direction === 'sell' ? 'buy' : 'sell');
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
const said = (text, re) => heard(text).says(re);
const isNo = (text) => !said(text, /\bkoi bat nahin?\b/) && said(text, /\b(?:nahi|nahin|na|no|mat|rehne|cancel)\b/);
const isYes = (text) => !isNo(text) && said(text, /^(?:han|ha|haan|ji|yes|ok|okay|tik|sahi|bilkul)\b/);
const PHONE = /\b(?:fon|call|kol|number|nambar|lagao|laga do)\b/;
const ABOUT = /\b(?:blo[ck]|report|riport|sikayat|shikayat)/;
function ordinal(text) {
  const { sk, any } = heard(text);
  const i = [/^(?:pehl[aei]|pahal[aei]|pahl[aei]|first)$/, /^(?:dusr[aei]|dusar[aei]|second)$/, /^(?:tisr[aei]|tisar[aei]|third)$/].findIndex(any);
  if (i >= 0) return i;
  const n = sk.length <= 2 ? numberAt(sk, 0)?.n : null; // "do", "do number"
  return n >= 1 && n <= PAGE ? n - 1 : -1;
}
// Shop names as people say them: "Dev Dairy" is asked for as "Dev".
const shopNamed = (text, shops) => namedIn(words(text), shops).customer?.id ?? null;

// "राजपुर" is rajapur and "क्लॉक" is klok: compare the sounds, not the spelling.
const sound = (text) => transliterate(text).toLowerCase().replace(/[^a-z]/g, '').replace(/ck|c(?!h)/g, 'k').replace(/y/g, 'i').replace(/w/g, 'v').replace(/oo/g, 'u').replace(/ee/g, 'i')
  .replace(/([bcdgjkpst])h/g, '$1').replace(/a/g, '').replace(/(.)\1+/g, '$1').replace(/^.?ies?biti$|^eiesbiti$/, 'isbt');

// "30.28,78.01,40" from the phone (the last number is its accuracy in metres), or a locality's name.
function placeFrom(value, spoken) {
  if (spoken == null && /^-?\d/.test(String(value))) {
    const [lat, lng, accuracy] = String(value).split(',').map(Number);
    if (![lat, lng, accuracy].every(Number.isFinite) || accuracy > 1000) return null;
    const nearest = LOCALITIES.map((l) => ({ ...l, km: kmBetween({ lat, lng }, l) })).sort((a, b) => a.km - b.km)[0];
    return { lat, lng, locality: nearest?.km <= 3 ? nearest.name : null };
  }
  const place = sound(String(spoken ?? value));
  const l = LOCALITIES.find((x) => x.name === value) || LOCALITIES.find((x) => place.includes(sound(x.name.split(' ')[0])));
  return l ? { lat: l.lat, lng: l.lng, locality: l.name } : null;
}

// Runs before the family and khata voice routes, and passes on everything that is not for the Bazaar.
// mayTrade is the one place a paid plan will be checked: posting, and seeing a number.
export function createBazaarVoice({ store, identityStore, draftProofs, resolveDairy, now = Date.now, mayTrade = () => true, aiFor = () => null, push = null, agents = null, moreAlerts = () => null }) {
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
      meet: p.meet ? `milna ${p.meet} par` : null,
    };
  };
  const aloud = (m) => [m.name, m.distance, `${m.litres} ${m.milk}`, m.price, m.fat, m.meet].filter(Boolean).join(', ');
  // Comparing: the rate first, so the person hears the prices side by side.
  const byPrice = (m) => [m.price || 'rate nahi bataya', m.name, m.distance, `${m.litres} ${m.milk}`, m.meet].filter(Boolean).join(', ');

  /* ---- Sathi's deals (bazaar-deals.js): the arithmetic there, the words from the negotiator agent ---- */
  const kmApart = (a, b) => { const x = store.place({ businessId: a }); const y = store.place({ businessId: b }); return x && y ? kmBetween(x, y) : null; };
  const nameOf = (businessId) => identityStore.business(businessId)?.name || 'Ek dukaan';
  function factsFor(d, side) {
    const sell = store.postById(d.sellPost);
    const buy = store.postById(d.buyPost);
    return dealFacts(d, side, { other: nameOf(side === 'seller' ? d.buyerId : d.sellerId), km: kmApart(d.sellerId, d.buyerId), meet: sell?.meet || buy?.meet });
  }
  // Each owner's message, said once by the negotiator agent and kept; plain words if it cannot.
  async function phrase(id) {
    const d = store.deal(id);
    for (const side of ['seller', 'buyer']) {
      const facts = factsFor(d, side);
      const said = agents ? await agents.negotiator(facts).catch(() => null) : null;
      store.setDealWords(id, side, said || dealWords(facts));
    }
  }
  // A post Sathi may bargain for: talks with nearby posts on the other side that allow it too.
  function startDeals(member, post) {
    if (!post?.agent || post.status !== 'open') return 0;
    let started = 0;
    const others = search(member, { direction: post.direction === 'sell' ? 'buy' : 'sell', milk: post.milk, km: 5 }).filter((p) => p.agent);
    for (const other of others) {
      if (store.dealsOfPost(post.id) >= MAX_DEALS_PER_POST) break;
      if (store.dealsOfPost(other.id) >= MAX_DEALS_PER_POST) continue;
      const [sell, buy] = post.direction === 'sell' ? [post, other] : [other, post];
      if (store.dealBetween(sell.id, buy.id)) continue;
      const terms = negotiate(sell, buy);
      const id = terms && store.openDeal({ sell, buy, ...terms });
      if (!id) continue;
      started++;
      phrase(id).catch((e) => console.warn('deal words', e?.message || e));
    }
    return started;
  }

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
    const chosen = cmd.postId ? posts.find((p) => p.id === cmd.postId) : posts.length === 1 ? posts[0] : null;
    if (chosen) {
      cmd.postId = chosen.id;
      cmd.version = chosen.version;
      return { post: chosen };
    }
    // The post they chose has closed. Never move what they said to another one.
    if (cmd.postId) return { reply: tell(cmd, 'Woh post ab khuli nahi hai. Dobara boliye.') };
    if (!posts.length) return { reply: tell(cmd, none) };
    return { reply: ask(cmd, 'post', 'Kaunsi post?', posts.map((p) => ({ value: p.id, label: `${describe(p)}, ${litres(p.leftMl)} baaki` }))) };
  }

  const steps = {
    bazaar_info: (cmd) => tell(cmd, cmd.say),
    // "Gupta ko 8 litre bik gaya": a named business may be a month-end business entry too.
    bazaar_which(cmd) {
      const named = cmd.past && someone(words(cmd.text));
      const question = cmd.past === 'sell' ? (named ? 'Grahak ko diya, Bazaar mein, ya vyapar ki entry?' : 'Grahak ko diya ya Bazaar mein?')
        : named ? 'Yeh grahak ke khate ka hai, Bazaar ka, ya vyapar ki entry?' : 'Yeh grahak ke khate ka hai ya Bazaar ka?';
      return ask(cmd, 'book', question, [{ value: 'khata', label: 'Grahak ka khata' }, { value: 'bazaar', label: 'Bazaar' }, ...(named ? [{ value: 'trade', label: 'Vyapar ki entry' }] : [])]);
    },
    bazaar_leave: (cmd) => save(cmd, 'Aapki sab Bazaar posts band hongi, aur jagah aur number ki ijazat hat jayegi. Khata waisa hi rahega.'),
    bazaar_place: (cmd) => (cmd.placed ? tell(cmd, 'Aapki jagah badal gayi.') : askPlace(cmd)),

    bazaar_post(cmd, member) {
      if (!store.place(member)) return askPlace(cmd);
      if (!mayTrade(member)) return tell(cmd, 'Post daalne ke liye Bazaar ka plan chahiye.');
      if (cmd.refused) return tell(cmd, 'Ijazat ke bina post nahi daal sakte. Aap Bazaar mein doodh dhoondh sakte hain.');
      if (!store.consented(member)) return ask(cmd, 'consent', 'Bazaar sirf vendors ko milwata hai. Doodh, paisa aur delivery aap aapas mein tay karenge, hum na kharidte hain na bechte. Aapka number Bazaar ke members ko call ke liye milega. Theek hai?', YES_NO);
      if (!cmd.direction) return ask(cmd, 'direction', 'Doodh bechna hai ya kharidna hai?', [{ value: 'sell', label: 'Bechna hai' }, { value: 'buy', label: 'Kharidna hai' }]);
      if (!cmd.ml) return ask(cmd, 'ml', 'Kitne litre?', [], 'number');
      if (cmd.ml < 500 || cmd.ml > 2_000_000) return ask(cmd, 'ml', 'Doodh aadha litre se 2,000 litre tak ho sakta hai. Kitne litre?', [], 'number');
      if (!cmd.expiresAt) return ask(cmd, 'expiresAt', 'Kab tak? Jaise: kal subah aath baje.', [], 'text');
      if (cmd.expiresAt <= now() || cmd.expiresAt > now() + 48 * 3600_000) return ask(cmd, 'expiresAt', 'Samay agle 48 ghante ke andar ka hona chahiye. Kab tak?', [], 'text');
      // With a rate said, Sathi may bargain for it within a limit the owner gives (bazaar-deals.js).
      if (cmd.pricePaise && cmd.agent === undefined) {
        const selling = cmd.direction === 'sell';
        return ask(cmd, 'agent', selling
          ? `Sathi paas ke kharidaron se aapki taraf se rate tay kare? Aap ${rupees(cmd.pricePaise)} maang rahe hain. Kam se kam kitne tak de sakte hain? Ya boliye: nahi.`
          : `Sathi paas ke bechne walon se aapki taraf se rate tay kare? Aap ${rupees(cmd.pricePaise)} de rahe hain. Zyada se zyada kitne tak le sakte hain? Ya boliye: nahi.`,
          [{ value: 'same', label: `Haan, ${rupees(cmd.pricePaise)} par hi` }, { value: 'no', label: 'Nahi, main khud baat karunga' }], 'number');
      }
      const twin = ownPosts(member, (p) => p.status !== 'expired' && p.direction === cmd.direction && p.milk === (cmd.milk ?? null))[0];
      const kaam = cmd.direction === 'sell' ? 'bechna' : 'kharidna';
      const details = [['Kaam', `Doodh ${kaam}`], ['Doodh', litres(cmd.ml)]];
      if (cmd.milk) details.push(['Kiska', cmd.milk === 'cow' ? 'Gaay' : 'Bhains']);
      if (cmd.slot) details.push(['Kab ka', cmd.slot === 'morning' ? 'Subah' : 'Shaam']);
      if (cmd.fat) details.push(['Fat', `${cmd.fat} (aapne bataya)`]);
      if (cmd.pricePaise) details.push(['Rate', rupees(cmd.pricePaise)]);
      details.push(['Kab tak', when(cmd.expiresAt)]);
      if (cmd.meet) details.push(['Milna', cmd.meet]);
      if (cmd.agent) details.push(['Sathi', `rate tay karega, ${cmd.direction === 'sell' ? 'kam se kam' : 'zyada se zyada'} ${rupees(cmd.limitPaise)}`]);
      return {
        ...save(cmd, `Bazaar mein: ${litres(cmd.ml)} ${milkOf(cmd)} ${kaam} hai, ${when(cmd.expiresAt)} tak${cmd.pricePaise ? `, ${rupees(cmd.pricePaise)}` : ''}${cmd.meet ? `, milna ${cmd.meet} par` : ''}.`, details),
        warnings: twin ? [`Aapki aisi ek post pehle se hai: ${describe(twin)}.`] : [],
      };
    },

    bazaar_alert(cmd, member) {
      const set = store.alerts(member);
      const name = (wants, milk) => `${milkOf({ milk })} ${wants === 'sell' ? 'bikne aaye' : 'kharidne wala aaye'}`;
      if (cmd.on === null) return tell(cmd, set.length ? `Bazaar ke alert chalu hain: ${set.map((a) => name(a.wants, a.milk)).join(', aur ')}.` : 'Bazaar ke alert band hain.');
      if (!cmd.on) return set.length ? save(cmd, 'Bazaar ke alert band honge.') : tell(cmd, 'Bazaar ke alert pehle se band hain.');
      if (!store.place(member)) return askPlace(cmd);
      if (!cmd.direction) return ask(cmd, 'direction', 'Doodh bechna hai ya kharidna hai?', [{ value: 'sell', label: 'Bechna hai' }, { value: 'buy', label: 'Kharidna hai' }]);
      return save(cmd, `5 km ke andar ${name(otherSide(cmd.direction), cmd.milk)} to yahin bataya jayega. App khuli rakhiye.`);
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
        store.tell(member, cmd.matches); // read out now, so never an alert later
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
        matches: cards,
        readback: focus ? `${(cmd.sort ? byPrice : aloud)(focus)}.`
          : cmd.sort ? `${cmd.sort === 'price' ? 'Sabse sasta' : 'Sabse zyada rate'}: ${cards.map((m, i) => `${i ? `${ORDINAL[i]}: ` : ''}${byPrice(m)}`).join('. ')}.`
            : `${cards.map((m, i) => `${ORDINAL[i]}: ${aloud(m)}`).join('. ')}.`,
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
      const which = fits.length > 1 ? ` (${litres(post.quantityMl)} ${milkOf(post)} wali post)` : '';
      return save(cmd, `Bazaar mein${which}: ${done}. ${left ? `${litres(left)} baaki rahega.` : 'Post band ho jayegi.'}`,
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
      if (!cmd.ml && !cmd.pricePaise && !cmd.expiresAt && !cmd.meet) return ask(cmd, 'change', 'Kya badalna hai? Litre, rate, samay ya milne ki jagah boliye.', [], 'text');
      if (cmd.by && !(cmd.pricePaise && !post.pricePaise)) { // "5 litre badha do": work out the new total
        if (cmd.ml) cmd.ml = post.quantityMl + cmd.by * cmd.ml;
        if (cmd.pricePaise) cmd.pricePaise = post.pricePaise + cmd.by * cmd.pricePaise;
      }
      cmd.by = 0;
      const gone = post.quantityMl - post.leftMl;
      const wrong = cmd.ml != null && cmd.ml < gone ? `${litres(gone)} pehle hi ja chuka hai.`
        : cmd.ml != null && (cmd.ml < 500 || cmd.ml > 2_000_000) ? 'Doodh aadha litre se 2,000 litre tak ho sakta hai.'
          : cmd.pricePaise != null && (cmd.pricePaise <= 0 || cmd.pricePaise > 100_000) ? 'Rate ₹1 se ₹1,000 litre tak ho sakta hai.'
            : cmd.expiresAt && (cmd.expiresAt <= now() || cmd.expiresAt > now() + 48 * 3600_000) ? 'Samay agle 48 ghante ke andar ka hona chahiye.' : null;
      if (wrong) return ask({ ...cmd, ml: null, pricePaise: null, expiresAt: null }, 'change', `${wrong} Kya karna hai?`, [], 'text');
      const rate = (p) => (p.pricePaise ? `, ${rupees(p.pricePaise)}` : '');
      const next = { ...post, quantityMl: cmd.ml ?? post.quantityMl, pricePaise: cmd.pricePaise ?? post.pricePaise, expiresAt: cmd.expiresAt ?? post.expiresAt, meet: cmd.meet ?? post.meet };
      const at = (p) => (p.meet ? `, milna ${p.meet} par` : '');
      return save(cmd, `Bazaar mein: ab ${describe(next)}${rate(next)}${at(next)}.`, [['Pehle', describe(post) + rate(post) + at(post)]]);
    },

    // A deal Sathi worked out: read out with how the bargaining went; the owner's haan is the save.
    bazaar_deal(cmd, member) {
      const d = store.deal(cmd.dealId);
      if (!d || (d.sellerId !== member.businessId && d.buyerId !== member.businessId)) return tell(cmd, 'Yeh deal ab nahi hai.');
      const side = d.sellerId === member.businessId ? 'seller' : 'buyer';
      const f = factsFor(d, side);
      const details = [['Kisse', f.other], ['Doodh', f.litres], ['Rate', f.price], ['Kul', f.total], ...(f.distance ? [['Doori', f.distance]] : []),
        ...(f.meet ? [['Milna', f.meet]] : []), ['Baat-cheet', f.rounds.join(', ')]];
      if (d.status === 'agreed') {
        const theirs = store.postById(side === 'seller' ? d.buyPost : d.sellPost);
        const who = theirs && contact(theirs);
        const number = who?.phone?.replace(/^\+91(?=\d{10}$)/, '');
        return { ...tell(cmd, `Deal pakki: ${f.other}, ${f.litres}, ${f.price}, kul ${f.total}.${number ? ` Unka number ${number.split('').join(' ')}.` : ''} Doodh aur paisa aap aapas mein tay kariye.`),
          details, ...(who && { call: { name: who.name, phone: who.phone, label: number } }) };
      }
      if (d.status === 'declined') return tell(cmd, `${f.other} ke saath deal nahi hui.`);
      if (d.status === 'gone') return tell(cmd, `${f.other} ke saath deal nahi ho payi: doodh kahin aur chala gaya.`);
      if (side === 'seller' ? d.sellerOk : d.buyerOk) return { ...tell(cmd, `Aapki haan likhi hai. ${f.other} ki haan aate hi bataenge.`), details };
      return save(cmd, (side === 'seller' ? d.saySeller : d.sayBuyer) || dealWords(f), details);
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
    const shown = steps[cmd.intent](cmd, member);
    return cmd.unsure && shown.ready ? { ...shown, readback: CAUTION + shown.readback } : shown;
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
        questions: [{ field: 'match', question: 'Baat na bane to boliye: agla batao.',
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
    const shops = [...new Set([...cmd.matches, cmd.focus].filter(Boolean))].map((id) => ({ id, name: identityStore.business(store.posterOf(id))?.name || '' }));
    const named = shopNamed(spoken, shops);
    const few = words(spoken).length <= 8;
    const at = ordinal(spoken);
    const wantsCall = said(spoken, PHONE);
    if (!named && someone(words(spoken), /^(?:ko|ka|ki|ke|ne|se)$/)) { // somebody who was not read out
      return wantsCall || said(spoken, ABOUT) ? { ...preview(cmd, member), readback: 'Yeh naam list mein nahi hai.' } : null;
    }
    const target = named || (at >= 0 ? cmd.matches[at] : cmd.focus || (cmd.matches.length === 1 ? cmd.matches[0] : null));
    if (target && said(spoken, /\bblo[ck]/)) return preview({ ...cmd, intent: 'bazaar_block', text: spoken, postId: target }, member);
    if (target && said(spoken, /\b(?:report|riport|sikayat|shikayat)/)) return preview({ ...cmd, intent: 'bazaar_report', text: spoken, postId: target }, member);
    if (said(spoken, /\baur (?:bata|dika|log|koi)/)) return preview({ ...cmd, page: 'next' }, member);
    const days = said(spoken, /\b(?:din|dino|mahin[aei]|haft[aei]|tarik)\b/); // "agle 3 din" is a date
    if (few && !days && said(spoken, /\b(?:agl[aei]|bus[iy]|biji|bisi|vyast|viast|next)\b|nahin? ban|\bkat[ae]?m\b|nahin? uta/)) return preview(advance(cmd), member);
    if (said(spoken, /\b(?:bat ho ga|bat ban ga|ban gai|ho gai|pakka|done)/)) return aboutMatch(cmd, 'done', null, member);
    const chosen = at >= 0 && (words(spoken).length <= 2 || said(spoken, /\bval[aei]\b/)); // "pehle wala", not "pehle hisaab batao"
    if (few && target && (wantsCall || chosen || (named && words(spoken).length <= 3) || isYes(spoken))) return call(cmd, target, member);
    if (isNo(spoken) && words(spoken).length <= 2) return closing(cmd, 'Theek hai.');
    return null;
  }

  // Each returns the next command, or null when the answer was not understood.
  const lone = (text) => { const sk = words(text); return sk.length > 4 ? null : sk.map((_, i) => numberAt(sk, i)).find(Boolean)?.n ?? null; };
  const brief = (text) => words(text).length <= 6 && !said(text, /\b(?:dud|litre|liter)\b/); // a longer "nahi" is about something else
  const yesOrNo = ({ value, spoken }) => {
    if (spoken == null) return value === 'yes' ? true : value === 'no' ? false : null;
    return !brief(spoken) ? null : isYes(spoken) ? true : isNo(spoken) ? false : null;
  };
  const answers = {
    agent(cmd, { value, spoken, text, details }) {
      const selling = cmd.direction === 'sell';
      if (value === 'no' || (spoken != null && brief(spoken) && isNo(spoken) && !lone(text))) return { ...cmd, agent: false, limitPaise: null };
      if (value === 'same' || (spoken != null && brief(spoken) && isYes(spoken) && !lone(text))) return { ...cmd, agent: true, limitPaise: cmd.pricePaise };
      const rupee = spoken == null ? Number(value) : (details.pricePaise ? details.pricePaise / 100 : lone(text));
      const paise = Math.round(Number(rupee) * 100);
      if (!(paise >= 100 && paise <= 100_000)) return null;
      if (selling ? paise > cmd.pricePaise : paise < cmd.pricePaise) return null; // a limit on the wrong side of their own rate
      return { ...cmd, agent: true, limitPaise: paise };
    },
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
      if (cmd.intent === 'bazaar_pickup' && said(text, /^(?:sab|sar[ai]|pur[ai])\b/) && !details.ml) return { ...cmd, all: true };
      const ml = details.ml ?? Math.round((lone(text) ?? 0) * 1000);
      return ml ? { ...cmd, ml } : null;
    },
    expiresAt(cmd, { text, details }) {
      const at = details.expiresAt ?? (lone(text) === null ? null : milkDetails(`${text} baje`, now()).expiresAt);
      return at && { ...cmd, expiresAt: at };
    },
    change: (cmd, { text, details: { ml, pricePaise, expiresAt, meet } }) => (ml || pricePaise || expiresAt || meet ? { ...cmd, ml, pricePaise, expiresAt, meet, by: changeBy(text) } : null),
    wider(cmd, a) {
      const agreed = yesOrNo(a);
      return agreed === null ? null : agreed ? { ...cmd, km: 10, page: 'next' } : { ...cmd, intent: 'bazaar_info', say: 'Theek hai.' };
    },
    request(cmd, a) {
      const agreed = yesOrNo(a);
      if (!agreed) return agreed === null ? null : { ...cmd, intent: 'bazaar_info', say: 'Theek hai.' };
      return { text: cmd.text, intent: 'bazaar_post', customer: null, missing: [], operationId: cmd.operationId, direction: cmd.direction === 'sell' ? 'buy' : 'sell', milk: cmd.milk, ml: cmd.ml, unsure: cmd.unsure };
    },
    business(cmd, { value, spoken, member }) {
      if (spoken == null) return { ...cmd, business: value };
      const known = store.blocked(member).map((id) => ({ id, name: identityStore.business(id)?.name || '' }));
      const id = shopNamed(spoken, known);
      return id && { ...cmd, business: id };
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
      const post = store.create(member, { ...cmd, quantityMl: cmd.ml, agent: Boolean(cmd.agent), limitPaise: cmd.limitPaise ?? null });
      const talks = startDeals(member, post);
      return { message: `Bazaar mein post lag gayi.${talks ? ` Sathi ne paas ke ${talks} ${cmd.direction === 'sell' ? 'kharidaron' : 'bechne walon'} se baat shuru ki. Deal banegi to aapki haan maangega.` : ''}`, search: { direction: cmd.direction === 'sell' ? 'buy' : 'sell', milk: cmd.milk ?? null } };
    },
    bazaar_alert(cmd, member) {
      if (!cmd.on) { store.clearAlerts(member); return { message: 'Alert band kar diye.' }; }
      const wants = otherSide(cmd.direction);
      store.setAlert(member, { wants, milk: cmd.milk });
      // This phone has not said yes to notifications yet: the app offers it, for when the app is closed.
      return { message: 'Alert chalu kar diya.', search: { direction: wants, milk: cmd.milk ?? null }, ...(push && !push.has(member) && { offerPush: true }) };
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
      store.edit(member, { postId: cmd.postId, version: cmd.version, quantityMl: cmd.ml, pricePaise: cmd.pricePaise, expiresAt: cmd.expiresAt, meet: cmd.meet });
      return { message: 'Post badal di.' };
    },
    bazaar_block(cmd, member) { store.block(member, store.posterOf(cmd.postId)); return { message: 'Block kar diya.' }; },
    bazaar_unblock(cmd, member) { store.unblock(member, cmd.business); return { message: 'Block hata diya.' }; },
    bazaar_report(cmd, member) { store.report(member, { postId: cmd.postId, text: cmd.text }); return { message: 'Shikayat likh li. Hum dekhenge.' }; },
    bazaar_deal(cmd, member) {
      const d = store.answerDeal(member, cmd.dealId, true);
      const other = nameOf(d.sellerId === member.businessId ? d.buyerId : d.sellerId);
      return d.status === 'agreed'
        ? { message: 'Deal pakki.', show: { intent: 'bazaar_deal', dealId: d.id } }
        : { message: `Aapki haan likh li. ${other} ki haan aate hi bataenge.` };
    },
    bazaar_leave(_cmd, member) { store.leave(member); push?.forget(member.businessId); return { message: 'Bazaar chhod diya. Khata waisa hi hai.' }; },
  };

  const signed = (req, shown) => ({ ...shown, command: draftProofs.sign(shown.command, req.sessionToken) });
  const grahaks = (member) => resolveDairy(member.businessId).prepare('SELECT id, name FROM customers').all();

  // A reply that is really a new instruction: it names a grahak, or is complete on its own.
  // Checked before the reply is read, so "Ramesh ko kal doodh mat dena" is never a "nahi" to our question.
  const YES_NO_FIELDS = new Set(['consent', 'wider', 'request', 'place', 'book', 'business']);
  const KHATA_WHOLE = new Set(['bill_all', 'query_customers', 'query_delivery', 'query_pending', 'query_list', 'query_sales', 'add_customer']);
  function isNewInstruction(cmd, field, text, member) {
    if (words(text).length < 2) return false;
    if (parseFamily(text)) return true;
    if (words(text).length > 3 && parseTrade(text, { customers: grahaks(member), today: todayIST() })) return true;
    if (field === 'book' && words(text).length <= 4 && said(text, /\b(?:bajar|mandi|market|grahak|kat[ae]|customer)\b/)) return false;
    if (field === 'place' && words(text).length <= 4 && placeFrom(null, text)) return false; // Prem Nagar, not Prem
    if (field === 'match' && (said(text, PHONE) || said(text, ABOUT) || words(text).length <= 2)) {
      const shops = cmd.matches.map((id) => ({ id, name: identityStore.business(store.posterOf(id))?.name || '' }));
      if (shopNamed(text, shops)) return false;
    }
    if (field === 'business' && shopNamed(text, store.blocked(member).map((id) => ({ id, name: identityStore.business(id)?.name || '' })))) return false;
    const customers = grahaks(member);
    const named = namedIn(words(text), customers);
    if (named.customer || named.candidates.length) return true;
    const intent = parseBazaar(text, { customers, openPosts: ownPosts(member), now: now() })?.intent;
    if (field === 'match') return ['bazaar_hold', 'bazaar_edit', 'bazaar_balance', 'bazaar_pickup', 'bazaar_which', 'bazaar_undo', 'bazaar_leave', 'bazaar_place', 'bazaar_unblock', 'bazaar_alert'].includes(intent);
    if (intent && intent !== cmd.intent && intent !== 'bazaar_info' && (intent !== 'bazaar_post' || YES_NO_FIELDS.has(field))) return true;
    return KHATA_WHOLE.has(parseCommand(text, { customers, today: new Date(now() + 5.5 * 3600_000).toISOString().slice(0, 10) }).intent);
  }

  function understand(req, text) {
    const { member } = req;
    if (!text || parseFamily(text)) return null;
    const db = resolveDairy(member.businessId);
    let command = parseBazaar(text, { customers: grahaks(member), openPosts: ownPosts(member), now: now() });
    if (!command && isBareUndo(text)) {
      // "Wapas lo" fits both books: the newer save wins.
      const last = store.lastPickup(member);
      const khata = lastSave(db, { actor: member.name })?.row; // what the khata itself would take back
      if (!last || (khata && Date.parse(`${khata.at.replace(' ', 'T')}Z`) > last.at)) return null;
      command = { text, intent: 'bazaar_undo', customer: null, missing: [], pickup: null };
    }
    return command && { ...command, operationId: randomUUID() };
  }
  // Hands the sentence to the khata's own voice routes, as if it had gone there first.
  const toKhata = (req, text, next, book) => {
    const alts = Array.isArray(req.body?.alts) ? req.body.alts : undefined; // the recogniser's other guesses go along
    req.url = '/api/parse'; req.body = { text, ...(book && { book }), ...(alts && { alts }) }; next('router');
  };
  const open = (req, res, next) => {
    if (!String(req.body?.command?.intent).startsWith('bazaar_')) return next('router');
    req.draft = draftProofs.open(req.body.command, req.sessionToken);
    if (!req.draft) return res.status(409).json({ ok: false, error: 'Samay khatam ho gaya. Dobara boliye.' });
    next();
  };

  // A new sentence: the Bazaar's, or on to the khata. Only one the rules cannot read goes to the AI.
  async function begin(req, res, next, text) {
    const { member } = req;
    // A business purchase or sale is the dairy's own record, not the Bazaar's.
    if (text && (parseTrade(text, { customers: grahaks(member), today: todayIST() }) || parseDairyWide(text, { today: todayIST() })
      || parseAppCommand(text, { customers: grahaks(member), today: todayIST(), privateMode: true })
      || parseVendor(text, { customers: grahaks(member), vendors: resolveDairy(member.businessId).prepare('SELECT id, name FROM vendors WHERE active=1').all(), today: todayIST() }))) return toKhata(req, text, next);
    let command = understand(req, text);
    if (command && isException(text)) command = null; // "gaay ka doodh chhod kar": never gaay ka
    // "Agar doodh aaye to batana": the "agar" is the alert itself.
    if (text && !parseFamily(text) && command?.intent !== 'bazaar_alert' && (!command || isDoubtful(text))) {
      const db = resolveDairy(member.businessId);
      const customers = db.prepare('SELECT id, name, phone FROM customers WHERE active=1 ORDER BY name').all();
      const today = todayIST();
      const looking = ['bazaar_find', 'bazaar_balance', 'bazaar_info'].includes(command?.intent); // changes nothing
      if (command ? !looking : needsAi(text, parseCommand(text, { customers, today }))) {
        req.ai = await askAi(text, { rephrase: aiFor(db), customers, known: grahaks(member), openPosts: ownPosts(member), today, now: now() });
        if (req.ai.book === 'bazaar') command = { ...req.ai.command, operationId: randomUUID() };
      }
      if (command && req.ai?.book !== 'bazaar') command.unsure = true;
    }
    if (!command) return toKhata(req, text, next);
    res.json(signed(req, preview(command, member)));
  }

  // The open app asks for this. One thing at a time, each told to a shop only once: a match it asked for, or its own post running out.
  function nextAlert(member) {
    if (store.suspended(member)) return null;
    // Sathi's bargaining: start talks for this shop's posts, then any deal it has not heard about yet.
    for (const post of ownPosts(member, (p) => p.agent && p.status === 'open')) startDeals(member, post);
    const deal = store.untoldDeal(member);
    if (deal) {
      const shown = preview({ text: '', intent: 'bazaar_deal', customer: null, missing: [], dealId: deal.id, operationId: randomUUID() }, member);
      store.toldDeal(member, deal.id);
      return shown;
    }
    for (const { wants, milk } of store.alerts(member)) {
      const [post] = store.untold(member, search(member, { direction: wants, milk }));
      if (!post) continue;
      store.tell(member, [post.id]);
      const shown = preview({ text: '', intent: 'bazaar_find', customer: null, direction: wants, milk, ml: null, km: 5, seen: [post.id], matches: [post.id], focus: post.id, page: 'keep', operationId: randomUUID() }, member);
      const { name, price } = card(post);
      return { ...shown, readback: `Paas mein ${litres(post.leftMl)} ${milkOf(post)} ${wants === 'sell' ? 'bik raha hai' : 'chahiye'}, ${about(post.km)} door. ${name}${price ? `, ${price}` : ''}.` };
    }
    const [over] = store.untold(member, ownPosts(member, (p) => p.status === 'expired'));
    if (!over) return null;
    store.tell(member, [over.id]);
    const say = `Aapki ${litres(over.quantityMl)} wali post ka time khatam. ${litres(over.leftMl)} ${over.direction === 'sell' ? 'bacha tha' : 'aur chahiye tha'}.`;
    return tell({ text: '', intent: 'bazaar_info', customer: null, missing: [], say }, say);
  }
  router.post('/api/alerts', (req, res) => {
    const alert = nextAlert(req.member) ?? moreAlerts(req.member);
    const hour = new Date(now() + 5.5 * 3600_000).getUTCHours();
    res.json({ alert: alert && { ...signed(req, alert), quiet: hour >= 21 || hour < 5 } });
  });

  // Notifications for a closed app. The phone sends its push subscription; the key is the server's public one.
  router.get('/api/push/key', (req, res) => res.json({ key: push?.publicKey ?? null, on: Boolean(push?.has(req.member)) }));
  router.post('/api/push/subscribe', (req, res) => {
    if (!push) return res.status(404).json({ ok: false, error: 'Notification abhi chalu nahi hain.' });
    const ok = push.subscribe(req.member, req.body?.subscription);
    res.status(ok ? 200 : 400).json(ok ? { ok, message: 'App band ho tab bhi Bazaar ke alert phone par aayenge.' } : { ok, error: 'Notification chalu nahi ho paye.' });
  });
  router.post('/api/push/unsubscribe', (req, res) => res.json({ ok: Boolean(push?.unsubscribe(req.member, req.body?.endpoint)) }));
  router.nextAlert = nextAlert;

  router.post('/api/parse', (req, res, next) => {
    begin(req, res, next, String(req.body?.text || '').trim().slice(0, 500)).catch(next);
  });

  router.post('/api/answer', open, (req, res, next) => {
    const { draft: cmd, member } = req;
    const { field, value, spoken } = req.body;
    if (!cmd.missing.includes(field)) return res.json(signed(req, preview(cmd, member)));
    const text = String(spoken ?? value ?? '').trim().slice(0, 500);
    const startOver = () => begin(req, res, next, text).catch(next);
    if (spoken != null && isNewInstruction(cmd, field, text, member)) return startOver();
    let shown = null;
    if (field === 'match') shown = aboutMatch(cmd, value, spoken, member);
    else if (field === 'book') {
      const book = value ?? (said(spoken, /\b(?:bajar|mandi|market)\b/) ? 'bazaar' : said(spoken, /\b(?:grahak|kat[ae]|customer)/) ? 'khata'
        : said(spoken, /\b(?:v?[yi]apar|b[yi]apar|busines+|bijnes|danda|dande|karobar)\b/) ? 'trade' : null);
      if (book === 'khata') return toKhata(req, cmd.text, next);
      if (book === 'trade') return toKhata(req, cmd.text, next, 'trade');
      if (book === 'bazaar') shown = preview({ ...cmd.then, unsure: cmd.unsure || cmd.then.unsure, operationId: cmd.operationId }, member);
    } else {
      const then = answers[field](cmd, { value, spoken, text, details: milkDetails(text, now()), member });
      shown = then && preview(then, member);
    }
    if (shown) return res.json(signed(req, shown));
    // A longer reply that answers nothing is a new instruction, for the Bazaar or the khata.
    if (spoken != null && words(text).length > 3) return startOver();
    res.json({ ...signed(req, preview(cmd, member)), unresolved: text });
  });

  router.post('/api/commit', open, (req, res) => {
    const { draft: cmd, member } = req;
    if (cmd.missing.length || !saves[cmd.intent]) return res.status(400).json({ ok: false, error: 'Kuch details baaki hain.' });
    try {
      const { search: after, ...out } = saveOnce(store.db, cmd, () => ({ ok: true, ...saves[cmd.intent](cmd, member) }));
      // An agreed deal: straight on to the card with the other shop's number.
      if (out.show) { out.next = signed(req, preview({ text: '', customer: null, missing: [], ...out.show, operationId: randomUUID() }, member)); delete out.show; }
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
