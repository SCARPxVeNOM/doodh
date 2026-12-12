// Rule-based parser for Hindi / Hinglish dairy instructions.
//
// Input can be Latin ("Ramesh ko agle 3 din doodh mat dena") or Devanagari
// ("रमेश को अगले तीन दिन दूध मत देना"), which is what hi-IN speech recognition returns.
// Output is a structured command. Anything unclear is listed in `missing`
// so the UI asks instead of guessing (PRD §7, §16).

import { addDays, dateRange, parseISO, monthOf, monthEnd, prevMonth, fmtMonth } from './dates.js';

/* ---------------- Devanagari → Latin ---------------- */

const CONS = {
  'क': 'k', 'ख': 'kh', 'ग': 'g', 'घ': 'gh', 'ङ': 'n', 'च': 'ch', 'छ': 'chh', 'ज': 'j', 'झ': 'jh', 'ञ': 'n',
  'ट': 't', 'ठ': 'th', 'ड': 'd', 'ढ': 'dh', 'ण': 'n', 'त': 't', 'थ': 'th', 'द': 'd', 'ध': 'dh', 'न': 'n',
  'प': 'p', 'फ': 'ph', 'ब': 'b', 'भ': 'bh', 'म': 'm', 'य': 'y', 'र': 'r', 'ल': 'l', 'व': 'v', 'श': 'sh',
  'ष': 'sh', 'स': 's', 'ह': 'h', 'क़': 'k', 'ख़': 'kh', 'ग़': 'g', 'ज़': 'z', 'ड़': 'r', 'ढ़': 'rh', 'फ़': 'f', 'य़': 'y',
};
const VOWELS = {
  'अ': 'a', 'आ': 'aa', 'इ': 'i', 'ई': 'ee', 'उ': 'u', 'ऊ': 'oo', 'ऋ': 'ri', 'ए': 'e', 'ऐ': 'ai', 'ओ': 'o', 'औ': 'au', 'ऑ': 'o',
};
const MATRAS = {
  'ा': 'aa', 'ि': 'i', 'ी': 'ee', 'ु': 'u', 'ू': 'oo', 'ृ': 'ri', 'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au', 'ॉ': 'o',
};
const HALANT = '्';
const NUKTA = '़';

export function transliterate(text) {
  let out = '';
  const chars = [...text.normalize('NFC')];
  for (let i = 0; i < chars.length; i++) {
    let c = chars[i];
    if (chars[i + 1] === NUKTA) { c += NUKTA; i++; }
    if (CONS[c] !== undefined) {
      const next = chars[i + 1];
      out += CONS[c];
      if (next === HALANT) { i++; continue; }
      if (MATRAS[next] !== undefined) { out += MATRAS[next]; i++; continue; }
      // Inherent 'a' – dropped at word end (schwa deletion: रमेश → ramesh, not ramesha).
      const atWordEnd = next === undefined || !/[ऀ-ॿ]/.test(next) || next === 'ं' || next === 'ँ';
      if (!(atWordEnd && next !== 'ं' && next !== 'ँ')) out += 'a';
      continue;
    }
    if (VOWELS[c] !== undefined) { out += VOWELS[c]; continue; }
    if (c === 'ं' || c === 'ँ') { out += 'n'; continue; }
    if (c === 'ः') { out += 'h'; continue; }
    if (c === '।') { out += '.'; continue; }
    if (c >= '०' && c <= '९') { out += String(c.charCodeAt(0) - 0x0966); continue; }
    out += c;
  }
  return out;
}

// Phonetic "skeleton" so doodh / dudh / दूध, shaam / sham / शाम all compare equal.
export function skel(word) {
  return word.toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .replace(/ph/g, 'f')
    .replace(/w/g, 'v')
    .replace(/z/g, 'j')
    .replace(/ee|ii|y(?=$)/g, 'i')
    .replace(/oo|uu/g, 'u')
    .replace(/([bcdgjklmnprstv])h/g, '$1')
    .replace(/(.)\1+/g, '$1')
    .replace(/aa/g, 'a')
    // Spoken Hindi comes back as चाहिए / दिए / लिए (→ "cahie", "die"); typed Hinglish as chahiye / diye.
    .replace(/iye$/, 'ie');
}

/* ---------------- Vocabulary ---------------- */

const NUM_WORDS = {
  ek: 1, one: 1, do: 2, two: 2, teen: 3, tin: 3, three: 3, char: 4, chaar: 4, four: 4, paanch: 5, panch: 5, five: 5,
  chhe: 6, chhah: 6, chah: 6, che: 6, six: 6, saat: 7, sat: 7, seven: 7, aath: 8, ath: 8, eight: 8, nau: 9, nine: 9,
  das: 10, dus: 10, ten: 10, gyarah: 11, barah: 12, terah: 13, chaudah: 14, pandrah: 15, solah: 16, satrah: 17,
  atharah: 18, unnees: 19, bees: 20, ikkees: 21, baaees: 22, bais: 22, teis: 23, chaubees: 24, pachchees: 25,
  chhabbees: 26, sattaees: 27, atthaees: 28, untees: 29, tees: 30, ikattees: 31,
  // Rates and amounts are said in words too: "rate pachpan", "pachaas rupaye". "saath" (60) is handled in
  // normalise(), because it is spelt like "saath" (with) and skeletonises like "saat" (7).
  battis: 32, battees: 32, taintis: 33, tentis: 33, chautis: 34, chauntis: 34, paintis: 35, chhattis: 36, saintis: 37, adtis: 38,
  artis: 38, untalis: 39, untaalees: 39, chalis: 40, chaalees: 40, iktalis: 41, iktaalees: 41, bayalis: 42, bayaalees: 42,
  tentalis: 43, taintaalees: 43, chavalis: 44, chavaalees: 44, paintalis: 45, paintaalees: 45, chhiyalis: 46, chhiyaalees: 46,
  saintalis: 47, saintaalees: 47, adtalis: 48, artaalees: 48, unchas: 49, unachaas: 49, pachas: 50, pachaas: 50, ikyavan: 51,
  ikyaavan: 51, bavan: 52, baavan: 52, tirpan: 53, tirapan: 53, chauvan: 54, chauvaan: 54, pachpan: 55, pachapan: 55,
  chhappan: 56, chhapan: 56, sattavan: 57, sattaavan: 57, atthavan: 58, athavan: 58, atthaavan: 58, unsath: 59, unasath: 59,
  iksath: 61, ikasath: 61, basath: 62, baasath: 62, tirsath: 63, tirasath: 63, chausath: 64, chaunsath: 64, painsath: 65,
  chhiyasath: 66, chhiyaasath: 66, sarsath: 67, sadsath: 67, adsath: 68, arsath: 68, arasath: 68, unhattar: 69, sattar: 70,
  ikhattar: 71, bahattar: 72, tihattar: 73, chauhattar: 74, pachhattar: 75, chhihattar: 76, satattar: 77, athattar: 78,
  unasi: 79, unaasi: 79, assi: 80, assee: 80, ikyasi: 81, bayasi: 82, tirasi: 83, chaurasi: 84, pachasi: 85, pachaasi: 85,
  chhiyasi: 86, sattasi: 87, atthasi: 88, navasi: 89, nabbe: 90,
};
const NUM_SKEL = new Map(Object.entries(NUM_WORDS).map(([w, n]) => [skel(w), n]));
// 'do' (two) clashes with 'do' (give, as in "kar do"); only treat it as a number before a unit/din/tareekh.
const AMBIGUOUS_NUM = new Set(['do', 'sat', 'tin']);

const FRACTIONS = { aadha: 0.5, adha: 0.5, half: 0.5, paav: 0.25, pav: 0.25, pao: 0.25, pau: 0.25, quarter: 0.25, dedh: 1.5, derh: 1.5, dhai: 2.5, dhaai: 2.5, dhaee: 2.5 };
const FRACTION_SKEL = new Map(Object.entries(FRACTIONS).map(([w, n]) => [skel(w), n]));
const MODIFIERS = { sava: 0.25, sawa: 0.25, sadhe: 0.5, saadhe: 0.5, paune: -0.25 };
const MODIFIER_SKEL = new Map(Object.entries(MODIFIERS).map(([w, n]) => [skel(w), n]));

const UNIT_L = new Set(['litre', 'liter', 'litr', 'ltr', 'lt', 'l', 'leetar', 'litar', 'kilo', 'kg', 'litres', 'liters', 'ltrs', 'kilos'].map(skel));
const UNIT_ML = new Set(['ml', 'mili', 'millilitre', 'milliliter'].map(skel));

const MONTHS = [
  ['january', 'jan', 'janvari', 'janavari'], ['february', 'feb', 'farvari', 'pharavari'], ['march', 'mar', 'march'],
  ['april', 'apr', 'aprail', 'aprel'], ['may', 'mai', 'mee'], ['june', 'jun', 'joon'], ['july', 'jul', 'julai'],
  ['august', 'aug', 'agast'], ['september', 'sep', 'sept', 'sitambar', 'sitanbar'], ['october', 'oct', 'aktubar', 'aktoobar'],
  ['november', 'nov', 'navambar', 'navanbar'], ['december', 'dec', 'disambar', 'disanbar'],
];
const MONTH_SKEL = new Map();
MONTHS.forEach((names, i) => names.forEach((n) => MONTH_SKEL.set(skel(n), i + 1)));

// Sunday first, as Date.getUTCDay() counts. Short forms ("mangal", "shani") only count before ko / se / tak.
const WEEKDAYS = [
  ['ravivar', 'ravivaar', 'raviwar', 'itvar', 'itwar', 'etwar', 'itwaar', 'sunday'],
  ['somvar', 'somavaar', 'somwar', 'somvaar', 'monday'],
  ['mangalvar', 'mangalavaar', 'mangalwar', 'tuesday'],
  ['budhvar', 'budhavaar', 'budhwar', 'wednesday'],
  ['guruvar', 'guruvaar', 'guruwar', 'brihaspativar', 'veervar', 'virvar', 'thursday'],
  ['shukravar', 'shukravaar', 'shukrawar', 'friday'],
  ['shanivar', 'shanivaar', 'shaniwar', 'saturday'],
];
const WEEKDAY_SHORT = [null, 'som', 'mangal', 'budh', 'guru', 'shukra', 'shani'];
const WEEKDAY_SKEL = new Map();
WEEKDAYS.forEach((names, i) => names.forEach((n) => WEEKDAY_SKEL.set(skel(n), i)));
const WEEKDAY_SHORT_SKEL = new Map(WEEKDAY_SHORT.map((n, i) => [n && skel(n), i]).filter(([n]) => n));

const phrases = (list) => list.map((p) => p.split(/\s+/).map(skel).join(' '));
const P = {
  skip: phrases(['mat dena', 'mat dena', 'mat do', 'na dena', 'nahi dena', 'nahin dena', 'nhi dena', 'mat bhejna', 'nahi bhejna', 'mat dalna', 'nahi chahiye', 'nahin chahiye', 'nhi chahiye', 'band', 'band karo', 'band kar do', 'skip', 'cancel', 'chhutti', 'chutti', 'bahar ja', 'nahi lenge', 'nahi lena', 'nahi liya', 'nahin liya', 'nahi liye', 'nhi liya', 'nahi chahiye tha',
    'doodh chhod do', 'doodh chod do', 'doodh chhodna', 'doodh chhod dena', 'doodh roko', 'doodh rok do',
    'nahi jayega', 'nahin jayega', 'nahi jaega', 'nahi jaana', 'nahi bhejna hai',
    'dont give', 'do not give', 'dont send', 'do not send', 'dont deliver', 'do not deliver', 'no milk', 'stop milk', 'not needed', 'dont need', 'do not need', 'dont want']),
  // Nobody home, so no milk: "Rakesh ji ke ghar parso koi nahi rahega", "Kavita mayke ja rahi hai", "kal mat aana".
  away: phrases(['koi nahi rahega', 'koi nahi rahegi', 'koi nahi rahenge', 'koi nahi hoga', 'koi nahi hogi', 'koi nahi honge', 'koi nahi hai', 'koi nahi milega',
    'ghar pe nahi', 'ghar par nahi', 'ghar nahi honge', 'ghar nahi hoga', 'ghar nahi rahenge', 'ghar band', 'ghar pe tala', 'tala laga', 'tala lagega', 'tala lagenge',
    'tala rahega', 'tala hai', 'lock rahega', 'lock hai', 'nahi honge', 'nahin honge', 'nahi hongi', 'nahi hoga', 'nahi hogi', 'nahi rahenge', 'nahi rahega', 'nahi rahegi',
    'bahar hain', 'bahar hai', 'bahar honge', 'bahar hoga', 'bahar hogi', 'bahar rahenge', 'bahar rahega', 'bahar rahegi', 'bahar gaye', 'bahar gayi', 'bahar gaya',
    'gaon ja', 'gaon gaye', 'gaon gayi', 'gaon gaya', 'mayke ja', 'mayke gayi', 'mayke gai', 'sasural ja', 'sasural gayi', 'shaadi mein ja', 'shadi me ja',
    'tour pe', 'tour par', 'safar pe', 'yatra pe', 'yatra par', 'teerth', 'out of town', 'not at home', 'not home', 'away', 'travelling', 'traveling', 'on leave',
    'mat jaana', 'mat jana', 'mat aana', 'mat ana', 'mat aaiye', 'mat jaiye', 'mat aaye', 'mat aayein', 'mat aana hai',
    'rok dena', 'rok do', 'roko', 'rokna', 'rok dijiye', 'rok ke rakhna', 'doodh nahi', 'dudh nahi', 'no delivery', 'band rakhna', 'band rakho',
    'zarurat nahi', 'zaroorat nahi', 'jarurat nahi', 'jaroorat nahi', 'need nahi', 'doodh rehne do', 'doodh rahne do', 'doodh rehne dena']),
  // "...nahi diya": with "doodh" it is milk not delivered; with paise / "X ne" it is money not paid.
  notGiven: phrases(['nahi diya', 'nahin diya', 'nhi diya', 'nahi diye', 'nahin diye', 'nhi diye', 'nahi bheja', 'nahi bheje', 'nahi kiya', 'nahi kiye',
    'nahi mile', 'nahin mile', 'nahi aaye', 'nahi chukaya', 'nahi chukaye', 'nahi jama', 'not paid', 'didnt pay', 'did not pay']),
  sales: phrases(['kamai', 'kamaai', 'kamaee', 'kamaya', 'kamaaya', 'kamaye', 'income', 'earning', 'earnings', 'bikri', 'sale', 'sales', 'dhanda', 'dhandha', 'business']),
  // "Kitna paisa aaya?": money received, not milk.
  collected: phrases(['aaya', 'aaye', 'aya', 'aye', 'mila', 'mile', 'jama', 'collection', 'vasool', 'wasool', 'vasooli', 'wasooli', 'received']),
  notReceived: phrases(['nahi mila', 'nahin mila', 'nhi mila', 'nahi aaya', 'nahin aaya', 'nhi aaya', 'mila hi nahi', 'missing', 'gayab', 'chori', 'nahi pahuncha', 'not received', 'did not get', 'didnt get', 'gaya hi nahi', 'nahi gaya', 'nahin gaya', 'pahuncha hi nahi', 'aaya hi nahi']),
  extra: phrases(['extra', 'ekstra', 'eksatra', 'zyada', 'jyada', 'jada', 'adhik', 'aur', 'more', 'additional', 'alag se']),
  comp: phrases(['compensation', 'muavza', 'muavaza', 'badle', 'badle mein', 'bharpai', 'bharpaai', 'free', 'muft', 'chhoota', 'choota', 'chhute', 'chute', 'adjust', 'kami', 'bina paise']),
  paid: phrases(['paid', 'paise wala', 'paise lagenge', 'charge', 'bill mein', 'bill me', 'bill main', 'kharid', 'paisa lena', 'paise lena', 'paise lenge', 'paisa lenge',
    'paise lene', 'paise denge', 'paise dega', 'paise degi', 'hisaab mein jod', 'hisab me jod', 'khate mein', 'khate me', 'khata mein']),
  pastVerb: phrases(['diya', 'diye', 'de diya', 'de diye', 'diya tha', 'gaya', 'mila', 'mile', 'aaya', 'received', 'liya', 'liye', 'tha', 'thi', 'the', 'bheja', 'bheje', 'ho gaya', 'kiya', 'kiye', 'gave', 'paid', 'becha', 'beche', 'bechi', 'bika', 'bike', 'biki', 'sold']),
  payment: phrases(['rupaye', 'rupae', 'rupye', 'kaish', 'kesh', 'yupiai', 'rupay', 'rupees', 'rupee', 'rupiya', 'rs', 'inr', 'payment', 'paisa', 'paise', 'jama', 'cash', 'nakad', 'nagad', 'upi', 'gpay', 'google pay', 'phonepe', 'phone pe', 'paytm', 'online']),
  cash: phrases(['cash', 'kaish', 'kesh', 'kash', 'nakad', 'nagad', 'haath mein', 'hath me']),
  upi: phrases(['upi', 'yupiai', 'yu pi ai', 'yupi', 'gpay', 'google pay', 'phonepe', 'phone pe', 'paytm', 'online', 'onalaain', 'onlain', 'transfer', 'account mein', 'qr', 'scan']),
  rate: phrases(['rate', 'ret', 'bhav', 'bhaav', 'daam', 'dam', 'keemat', 'kimat', 'price', 'per litre']),
  pending: phrases(['pending', 'baaki', 'baki', 'bakaya', 'bakaaya', 'udhaar', 'udhar', 'outstanding', 'due', 'kitna dena', 'kisne nahi diya', 'kiska payment', 'kis ka payment', 'balance',
    'not paid', 'has not paid', 'havent paid', 'hasnt paid', 'unpaid', 'owes', 'owe', 'dues']),
  bill: phrases(['parchi', 'parchee', 'bill', 'hisab', 'hisaab', 'invoice', 'statement', 'receipt', 'reciept', 'rasid', 'raseed', 'rasheed', 'risit', 'riseet', 'khata', 'khaata', 'khate', 'account', 'ledger', 'udhaar', 'udhar',
    'reminder', 'remind', 'yaad dila', 'yaad dilao', 'yaad dilana', 'yad dilao', 'tagada', 'takaza', 'taqaza']),
  send: phrases(['bhej', 'bhejo', 'bhej do', 'bhejna', 'bhejiye', 'bhejdo', 'send', 'share', 'forward', 'de do', 'pahuncha do']),
  addCustomer: phrases(['naya customer', 'new customer', 'naya grahak', 'naye customer', 'naya graahak', 'add customer', 'customer add', 'customer jodo', 'grahak jodo']),
  evening: phrases(['shaam', 'sham', 'shyam', 'shyaam', 'evening', 'raat', 'sanjh', 'shamko']),
  morning: phrases(['subah', 'subha', 'subh', 'subeh', 'morning', 'savere', 'sawere', 'savera', 'prabhat']),
  ongoing: phrases(['hamesha', 'humesha', 'roz', 'rozana', 'daily', 'permanent', 'ab se', 'aage se', 'regular', 'har din', 'har roz', 'is mahine se', 'aaj se hamesha']),
  qtyChangeVerb: phrases(['kar do', 'kardo', 'kar dena', 'kar diya', 'karna', 'dena', 'do', 'bhejna', 'chahiye', 'set']),
  // Questions about the delivery list need a question word, so "Ramesh ki delivery shaam ko kar do" stays a change.
  ask: phrases(['kisne', 'kisane', 'kitna', 'kitana', 'kitne', 'kitane', 'kitni', 'kitani', 'kiske', 'kisake', 'kis kis', 'kisko', 'kisako', 'kise', 'kinke', 'kinake', 'kaun', 'kon', 'batao', 'bataao', 'bataiye', 'bata do', 'dikhao', 'dikhaao', 'dikhaiye', 'sunao', 'sunaao', 'list', 'how much', 'how many', 'who is', 'who are', 'who all']),
  milkWord: phrases(['doodh', 'dudh', 'milk', 'litre', 'liter', 'litar', 'ghar', 'jaana', 'jana', 'jayega', 'jaayega', 'jaega', 'jaenge', 'delivery', 'list', 'deliveri', 'dilivari', 'dilivery', 'route', 'bhejna', 'kamai', 'kamaai', 'kamaee', 'kamaya', 'kamaaya', 'kamaye', 'income', 'earning', 'becha', 'beche', 'bechi', 'bika', 'bike', 'biki', 'bikri', 'sold', 'sale']),
  allCustomers: phrases(['sabka', 'sab ka', 'sabhi', 'sab customer', 'sab customers', 'sabhi customers', 'sab grahak', 'sabhi grahak', 'saare grahak',
    'saare customers', 'sare customers', 'sab ke', 'sabke', 'all', 'everyone', 'common', 'sabaka', 'sabako', 'sabake', 'sabko', 'sabhee', 'sabhi grahakon', 'grahakon', 'customers']),
  // "Skip hata do", "phir se shuru karo": a stop the family no longer wants.
  resume: phrases(['skip cancel', 'skip hata', 'skip hatao', 'skip hata do', 'skip mat karo', 'skip band', 'band hata', 'band hatao', 'band hata do',
    'band khatam', 'phir se shuru', 'fir se shuru', 'dobara shuru', 'wapas shuru', 'vapas shuru', 'shuru karo', 'shuru kar do', 'shuru kardo',
    'chalu karo', 'chalu kar do', 'resume', 'restart', 'start again', 'wapas aa gaye', 'vapas aa gaye', 'laut aaye', 'laut aaye hain',
    'wapas aa gayi', 'vapas aa gayi', 'wapas aa gaya', 'vapas aa gaya', 'laut aayi', 'laut aaya', 'laut aa gaye', 'laut aa gayi', 'laut aa gaya',
    'aa gaye wapas', 'aa gayi wapas', 'doodh shuru', 'dudh shuru', 'phir se dena', 'fir se dena', 'dobara dena', 'phir se bhejna', 'fir se bhejna', 'came back', 'is back', 'back home']),
  less: phrases(['kam', 'kum', 'less', 'ghata', 'ghatao', 'ghata do']),
  // Taking back something already saved: "payment cancel karo", "extra hata do", "abhi wala wapas lo".
  // Devanagari "कैंसल / कैंसिल" comes back as "kainsal / kainsil".
  undo: phrases(['cancel', 'kainsal', 'kainsil', 'kensal', 'kensil', 'cancil', 'hata', 'hatao', 'hata do', 'hata dena', 'hatana', 'hataiye', 'mita', 'mitao', 'mita do', 'delete', 'remove', 'radd',
    'nikal do', 'nikalo', 'wapas lo', 'wapas le lo', 'vapas lo', 'vapas le lo', 'wapas karo', 'vapas karo', 'wapas le', 'undo', 'galat', 'galti', 'mistake', 'wrong']),
  lastOne: phrases(['abhi wala', 'abhi wali', 'abhi jo', 'jo abhi', 'abhi abhi', 'aakhri', 'akhri', 'aakhiri', 'last', 'pichhla', 'pichla', 'pichhli', 'pichli', 'latest', 'recent']),
  entry: phrases(['entry', 'entri', 'record']),
  // A customer who stops taking milk until told otherwise: moved away, or "jab tak na bolein".
  stop: phrases(['list se hata', 'list se hatao', 'list se nikal', 'list se nikalo', 'list se delete', 'customer hata', 'customer hatao', 'grahak hata', 'grahak hatao',
    'customer delete', 'grahak delete', 'customer band', 'grahak band', 'naam hata', 'naam hatao', 'naam kaat', 'naam kat', 'naam kato', 'khata band', 'account band',
    'connection band', 'hamesha ke liye band', 'hamesha band', 'doodh lena band', 'lena band kar diya', 'lena band kar diye', 'ab doodh nahi lenge', 'ab doodh nahi lega',
    'ab doodh nahi legi', 'ab nahi lenge', 'doodh chhod diya', 'doodh chod diya', 'shift ho gaye', 'shift ho gaya', 'shift ho gayi', 'ghar chhod diya', 'ghar badal liya',
    'shahar chhod', 'shehar chhod', 'sheher chhod', 'city chhod', 'colony chhod', 'mohalla chhod', 'muhalla chhod', 'gali chhod', 'society chhod', 'chhod ke chale', 'chhod kar chale',
    'chhodke chale', 'ghar khali', 'makaan khali', 'ab yahan nahi rehte', 'ab yahan nahi rahte', 'moved out', 'moved away', 'left town', 'left the city',
    'jab tak na bolein', 'jab tak na bole', 'jab tak na kahein', 'agle order tak', 'agla order tak']),
  restart: phrases(['wapas jodo', 'vapas jodo', 'wapas jod do', 'vapas jod do', 'dobara jodo', 'phir se jodo', 'fir se jodo', 'wapas add', 'vapas add', 'dobara add',
    'list mein wapas', 'list me wapas', 'wapas list', 'phir se doodh lena', 'dobara doodh lena', 'doodh lena shuru', 'lena shuru', 'phir se lenge', 'dobara lenge', 'wapas lenge']),
  phoneWord: phrases(['phone', 'fone', 'mobile', 'mobail', 'number', 'nambar', 'numbar', 'contact', 'whatsapp']),
  change: phrases(['badal', 'badlo', 'badle', 'badal do', 'badalke', 'badalkar', 'badal ke', 'badal kar', 'change', 'galat', 'sahi', 'theek', 'thik', 'update',
    'kar do', 'kardo', 'karo', 'kar dena', 'rakho', 'rakh do', 'likho', 'likh do', 'save']),
  // "Amit ka hisaab clear kar do", "sab baaki chuka diya": the customer paid everything that was due.
  settle: phrases(['clear', 'klear', 'kliyar', 'cliyar', 'settle', 'setal', 'chukta', 'chuka diya', 'chuka diye', 'chuka diyaa', 'chukaya', 'chukaye', 'chuka do',
    'bhar diya', 'bhar diye', 'bhar do', 'saaf', 'paid in full', 'full payment', 'pura payment', 'poora payment',
    'hisaab barabar', 'hisab barabar', 'sab barabar', 'barabar ho gaya', 'barabar kar diya', 'barabar kar do', 'hisaab khatam', 'hisab khatam', 'nil ho gaya']),
  // Questions about the customer list: "total kitne log hain", "subah wale kaun hain", "grahakon ke naam".
  people: phrases(['grahak', 'graahak', 'grahakon', 'grahako', 'customer', 'customers', 'kastamar', 'log', 'logon', 'logo', 'wale', 'members', 'naam', 'names']),
  // "Amit ki details", "Amit ka sab kuch batao": everything about one customer.
  details: phrases(['details', 'detail', 'jaankari', 'jankari', 'info', 'information', 'sab kuch', 'sabkuch', 'profile', 'poori jaankari']),
};
// Stop words for a stop that is not for a few days: "hamesha ke liye doodh mat dena", "ab se doodh band".
const STOP_ONGOING = phrases(['hamesha', 'humesha', 'permanent', 'ab se', 'aage se']);
const SKIP_NEG = phrases(['mat dena', 'mat do', 'na dena', 'nahi dena', 'nahin dena', 'nhi dena', 'mat bhejna', 'nahi bhejna', 'nahi chahiye', 'nahin chahiye', 'nhi chahiye']);
const SKIP_TARGET = phrases(['skip', 'chhutti', 'chutti', 'band', 'naga', 'nagha']);
const EXTRA_TARGET = phrases(['extra', 'ekstra', 'eksatra', 'zyada wala', 'jyada wala', 'zyada wali', 'jyada wali']);
const PAY_TARGET = phrases(['payment', 'pement', 'paisa', 'paise', 'rupaye', 'rupae', 'rupees', 'rupiya', 'rs', 'jama', 'cash', 'kaish', 'nakad', 'upi', 'gpay', 'phonepe', 'paytm']);
const QTY_TARGET = phrases(['quantity', 'matra', 'maatra', 'badlav', 'badlaav', 'change']);
const MILK_TALK = phrases(['doodh', 'dudh', 'milk', 'delivery']);
// Words that make a sentence a question. A question is answered from the records, never saved.
// ("kaha" is left out: "maine kaha" is "I said".)
const QWORD = phrases(['kitna', 'kitne', 'kitni', 'kitana', 'kitane', 'kitani', 'kaun', 'kon', 'kaunsa', 'kaunse', 'konsa', 'kiska', 'kiski', 'kiske', 'kisko', 'kise', 'kisne',
  'kis kis', 'kab', 'kahan', 'kyun', 'kyon', 'kya hai', 'hai kya', 'hain kya', 'kya hua', 'batao', 'bataao', 'bataiye', 'bata do', 'dikhao', 'dikhaao', 'dikhaiye', 'sunao',
  'how many', 'how much', 'who', 'when', 'what']);
// An order, not a question, even with a question word in it: "jitna kaha utna de do".
const IMPERATIVE = phrases(['mat dena', 'mat do', 'kar do', 'kardo', 'kar dena', 'de dena', 'de do', 'bhej do', 'hata do', 'jodo', 'likho', 'likh do', 'band karo', 'band kar do']);
// "Paid everything due": poora / saara with money words and a past verb.
const FULL = phrases(['poora', 'pura', 'poori', 'puri', 'poore', 'pure', 'saara', 'sara', 'saari', 'sari', 'saare', 'sare', 'full', 'total', 'jitna baaki', 'sab baaki', 'sab paisa', 'sab paise']);
const SETTLE_DONE = phrases(['kar diya', 'kar diye', 'de diya', 'de diye', 'aa gaya', 'aa gaye', 'mil gaya', 'mil gaye', 'ho gaya', 'ho gaye', 'kar do', 'kardo', 'kar dena']);
// What a customer owes, asked in other words: "Amit se kitna lena hai", "Amit ka kitna hua".
const OWE_Q = phrases(['hua', 'hue', 'bana', 'bane', 'banta', 'bante', 'lena', 'lene', 'nikalta', 'nikla']);
// Days off or customers who stopped: "kaun kaun band hai", "kal kiski chhutti hai".
const OFF_WORDS = phrases(['band', 'chhutti', 'chutti', 'skip', 'naga', 'nagha', 'nahi jayega', 'nahi jaega', 'nahi jaata']);
const SABSE = phrases(['sabse', 'sab se', 'most', 'highest']);
// "Sabse purana grahak kaun hai", "kitne grahak UPI se dete hain": more than a count of the list.
// listQuestion() below picks these out of the records.
const LIST_QUALIFIER = phrases(['sabse', 'sab se', 'purana', 'purane', 'purani', 'naya', 'naye', 'nayi', 'zyada', 'jyada', 'kam', 'upar', 'neeche', 'pehle', 'baad',
  'upi', 'cash', 'phone', 'number', 'mobile', 'advance', 'most', 'least', 'oldest', 'newest']);

/* ---------------- Questions that pick customers out of the list ---------------- */

// "Kis kis ka rate 60 se zyada hai", "sabse purana grahak kaun hai", "kaun UPI se deta hai", "kisne advance
// diya hai", "sabse kam doodh kisko jaata hai", "kiska number nahi likha". Answered from the records.
const WHO_Q = phrases(['kaun', 'kon', 'kis kis', 'kisne', 'kisane', 'kiska', 'kiski', 'kiske', 'kisko', 'kise', 'kinka', 'kinki', 'kinke', 'kinhone', 'kitne', 'kitane',
  'kaunse', 'kaunsa', 'konse', 'konsa', 'kaun kaun', 'who', 'whose', 'which', 'how many', 'list', 'naam', 'names', 'batao', 'bataiye', 'bata do', 'dikhao']);
// Something done every day: "kaun shaam ko leta hai", "kisko 2 litre jaata hai".
const HABIT = phrases(['leta', 'leti', 'lete', 'lenge', 'jata', 'jati', 'jate', 'mangta', 'mangti', 'mangte', 'mangate', 'chahiye', 'takes', 'gets']);
const COUNT_Q = phrases(['kitne', 'kitane', 'kitni', 'how many']);
const MOST = phrases(['sabse zyada', 'sab se zyada', 'sabse adhik', 'sabse upar', 'sabse bada', 'sabse badi', 'sabse mehnga', 'sabse mehenga', 'sabse uncha', 'sabse unchi',
  'most', 'highest', 'maximum', 'max', 'top']);
const LEAST = phrases(['sabse kam', 'sab se kam', 'sabse kum', 'sabse neeche', 'sabse chhota', 'sabse chhoti', 'sabse sasta', 'sabse sasti', 'least', 'lowest', 'minimum', 'min']);
const OLDEST = phrases(['sabse purana', 'sabse purane', 'sabse purani', 'sab se purana', 'sab se purane', 'oldest', 'sabse pehle jude', 'sabse pehle juda', 'sabse pehle judi',
  'pehla grahak', 'purana grahak', 'purane grahak', 'purana customer', 'purane customer']);
const NEWEST = phrases(['sabse naya', 'sabse naye', 'sabse nayi', 'sab se naya', 'sab se naye', 'newest', 'sabse baad mein', 'sabse latest', 'naye grahak', 'naya grahak',
  'naye customer', 'naya customer', 'nayi grahak', 'haal mein jude', 'abhi jude', 'recently', 'latest grahak']);
const ADVANCE = phrases(['advance', 'advans', 'edvans', 'adwans', 'agrim', 'pehle se jama', 'zyada paise diye', 'zyada paisa diya', 'paise pehle diye']);
const NO_WORD = phrases(['nahi', 'nahin', 'nhi', 'bina', 'missing', 'no', 'without']);
const MORE_W = phrases(['zyada', 'adhik', 'upar', 'oopar', 'above', 'more', 'jada', 'greater', 'over']);
const LESS_W = phrases(['kam', 'kum', 'neeche', 'niche', 'below', 'less', 'under']);

// "60 se zyada", "1 litre se kam", "60 ya usse upar", "above 60".
function compareAt(sk, index, len) {
  const after = sk.slice(index + len, index + len + 4);
  const before = sk.slice(Math.max(0, index - 2), index);
  const orEqual = has(after, phrases(['ya', 'or', 'aur']));
  if (has(after, MORE_W) || has(before, phrases(['above', 'over', 'more than', 'greater than']))) return orEqual ? 'gte' : 'gt';
  if (has(after, LESS_W) || has(before, phrases(['below', 'under', 'less than']))) return orEqual ? 'lte' : 'lt';
  return 'eq';
}

function listQuestion(sk, { today, q, pastTense, slot, addSaid }) {
  if (!has(sk, WHO_Q)) return null;
  const out = { intent: 'query_list', missing: [], customer: null, candidates: [], slot, count: has(sk, COUNT_Q) };
  const pick = has(sk, MOST) ? 'max' : has(sk, LEAST) ? 'min' : null;
  // A day or a stretch of days narrows what is looked at: "aaj kisne UPI se diya", "is mahine sabse zyada doodh kisne liya".
  const period = findPeriod(sk, today);
  const when = findDates(sk, today, pastTense ? 'past' : 'future');
  const day = when.dates.length === 1 ? when.dates[0] : null;
  const dateIdx = explicitDates(sk, today, pastTense ? 'past' : 'future').map((e) => e.index);
  const amt = findAmount(sk, { exclude: [...dateIdx, ...(q ? Array.from({ length: q.len }, (_, k) => q.index + k) : [])] });
  const withAmount = (o) => (amt ? { ...o, value: amt.amount, op: compareAt(sk, amt.index, amt.len) } : o);

  if (has(sk, OLDEST) || has(sk, NEWEST)) return { ...out, metric: 'since', pick: has(sk, OLDEST) ? 'min' : 'max' };
  if (addSaid) return null;
  if (has(sk, ADVANCE)) return { ...out, metric: 'advance', pick };
  if (has(sk, P.phoneWord) && has(sk, NO_WORD)) return { ...out, metric: 'nophone' };
  if (has(sk, P.rate)) return withAmount({ ...out, metric: 'rate', pick });
  if (has(sk, P.upi) !== has(sk, P.cash)) {
    const span = period || (day ? { from: day, to: day, label: day === today ? 'Aaj' : day === addDays(today, -1) ? 'Kal' : null } : null);
    return { ...out, metric: 'mode', mode: has(sk, P.upi) ? 'upi' : 'cash', ...(span ? { from: span.from, to: span.to, period: span.label } : {}) };
  }
  // "Sabse zyada kiska baaki hai" is the list of dues; with a figure it picks some out.
  if (has(sk, P.pending)) return amt || pick === 'min' ? withAmount({ ...out, metric: 'balance', pick: amt ? null : pick }) : null;
  if ((has(sk, MILK_TALK) || q) && (pick || q)) {
    const o = { ...out, metric: 'qty', pick, ...(q ? { value: q.qty, op: compareAt(sk, q.index, q.len) } : {}) };
    const span = period || (pastTense && !day ? { from: `${monthOf(today)}-01`, to: today, label: 'Is mahine' } : null);
    if (span) return { ...o, from: span.from, to: span.to, period: span.label };
    if (day) return { ...o, date: day };
    return o;
  }
  return null;
}

const STOP_FOR_NAME = new Set(['ko', 'ka', 'ki', 'ke', 'ne', 'se', 'ji', 'bhaiya', 'bhai', 'aunty', 'anti', 'uncle', 'didi', 'wale', 'vale', 'wali', 'sahab', 'saab', 'madam', 'mam', 'sir', 'ghar', 'yahan', 'yaha', 'agar', 'lekin'].map(skel));

// Words that sit before "ko / ka / ne / se" but are never a person: "kal ko", "13 tareekh ko", "UPI se".
export const NOT_A_NAME = new Set([
  'agar', 'yadi', 'lekin',
  ...Object.values(P).flatMap((list) => list.flatMap((ph) => ph.split(' '))),
  ...Object.keys(NUM_WORDS).map(skel),
  ...MONTH_SKEL.keys(),
  ...WEEKDAY_SKEL.keys(), ...WEEKDAY_SHORT_SKEL.keys(),
  ...['aaj', 'kal', 'parso', 'parson', 'tareekh', 'tarikh', 'tarik', 'date', 'din', 'dino', 'hafta', 'hafte', 'mahina', 'mahine', 'month',
    'week', 'subah', 'shaam', 'sham', 'raat', 'doodh', 'dudh', 'litre', 'paav', 'aadha', 'adha', 'dedh', 'dhai', 'sab', 'sabhi', 'is', 'iss',
    'us', 'uss', 'in', 'un', 'kis', 'kisi', 'maine', 'mai', 'main', 'hum', 'ham', 'humne', 'hamne', 'unhone', 'usne', 'inhone', 'aap',
    'aapne', 'mujhe', 'rate', 'abhi', 'ab', 'phir', 'fir', 'pehle', 'baad', 'roz', 'rozana', 'har', 'agle', 'agla', 'pichle', 'pichhle',
    'pichla', 'total', 'kul', 'unke', 'uske', 'iske', 'inke', 'apne', 'apna', 'koi', 'kuch', 'yahan', 'wahan', 'log', 'logon', 'mehman',
    'mehmaan', 'function', 'shaadi', 'gaon', 'bahar', 'time', 'samay', 'waqt', 'bhi', 'to', 'toh', 'na', 'hi', 'haan', 'nahi', 'arre', 'suno'].map(skel),
]);

/* ---------------- Tokenising ---------------- */

export function normalise(text) {
  let t = transliterate(String(text || '')).slice(0, 600);
  // Speech keyboards may emit either 29/11/2026 or 2026-11-29.
  t = t.replace(/\b(\d{4}|\d{1,2})[-/](\d{1,2})[-/](\d{4}|\d{1,2})\b/g, (_, a, m, b) => {
    const [year, day] = a.length === 4 ? [a, b] : [b, a];
    if (year.length !== 4 || !MONTHS[Number(m) - 1] || Number(day) < 1 || Number(day) > daysIn(Number(year), Number(m))) return ' invaliddate ';
    return ` ${Number(day)} ${MONTHS[Number(m) - 1][0]} ${year} `;
  });
  t = t.replace(/(\p{L})['’](\p{L})/gu, '$1$2')
    .replace(/₹\s*/g, ' rs ')
    .replace(/(\d),(\d{3})/g, '$1$2')
    .replace(/(\d+(?:\.\d+)?)\s*(?:st|nd|rd|th)\b/gi, '$1')
    .replace(/(\d)([a-zA-Z])/g, '$1 $2')
    .replace(/([a-zA-Z])(\d)/g, '$1 $2')
    .replace(/[^\p{L}\p{N}.\s]/gu, ' ')
    .replace(/\.(?!\d)/g, ' ');
  // "साढ़े" comes back as "saarhe", one sound away from "saare" (all).
  const raw = t.replace(/(\d+)\s+(?:point|poaint|poinat|paint)\s+(\d)\b/gi, '$1.$2').split(/\s+/).filter(Boolean).map((w) => (/^saarhe$/i.test(w) ? 'sadhe' : w));
  // "saath" is 60 only beside money: "rate saath", "saath rupaye". Elsewhere it means "with".
  const MONEYISH = /^(rupaye|rupaye|rupay|rupaiye|rupiya|rupees|rs|per|ka|ki|ke|kar|karo|ho)$/i;
  raw.forEach((w, i) => {
    if (/^(saath|sath|saathh)$/i.test(w) && (MONEYISH.test(raw[i + 1] || '') || /^(rate|ret|bhav|bhaav|daam)$/i.test(raw[i - 1] || ''))) raw[i] = '60';
  });
  return { raw, sk: raw.map((w) => (/^\d+(\.\d+)?$/.test(w) ? w : skel(w))) };
}

const joined = (sk) => ` ${sk.join(' ')} `;
const has = (sk, list) => { const j = joined(sk); return list.some((p) => j.includes(` ${p} `)); };
const findPhrase = (sk, list) => {
  const j = joined(sk);
  for (const p of list) {
    const at = j.indexOf(` ${p} `);
    if (at >= 0) return j.slice(0, at).trim().split(' ').filter(Boolean).length; // token index
  }
  return -1;
};

export function numAt(sk, i) {
  const w = sk[i];
  if (w === undefined) return null;
  if (/^\d+(\.\d+)?$/.test(w)) return Number(w);
  if (NUM_SKEL.has(w)) return NUM_SKEL.get(w);
  return null;
}

/* ---------------- Quantities ---------------- */

const HUNDRED = /^(sau|so|hundred)$/;
const THOUSAND = /^(hajar|hazar|thousand|k)$/;
const MONEY_UNIT = new Set(['rupaye', 'rupae', 'rupye', 'rupay', 'rupees', 'rs', 'rupiya'].map(skel));

// Returns { qty, index } for the first milk quantity in the sentence.
export function findQuantity(sk) {
  for (let i = 0; i < sk.length; i++) {
    const mod = MODIFIER_SKEL.get(sk[i]);
    // "sawa do litre" = 2.25, "sadhe teen" = 3.5, "paune do" = 1.75
    if (mod !== undefined) {
      const n = numAt(sk, i + 1);
      if (n !== null) return { qty: n + mod, index: i, len: UNIT_L.has(sk[i + 2]) ? 3 : 2 };
      if (UNIT_L.has(sk[i + 1]) && mod !== 0.5) return { qty: 1 + mod, index: i, len: 2 }; // "sawa litre", "paune litre"
    }
    if (FRACTION_SKEL.has(sk[i])) {
      const f = FRACTION_SKEL.get(sk[i]);
      if (HUNDRED.test(sk[i + 1] || '') && UNIT_ML.has(sk[i + 2])) return { qty: (f * 100) / 1000, index: i, len: 3 };
      if (HUNDRED.test(sk[i + 1] || '') || THOUSAND.test(sk[i + 1] || '') || MONEY_UNIT.has(sk[i + 1])) continue; // money, not milk
      return { qty: f, index: i, len: UNIT_L.has(sk[i + 1]) ? 2 : 1, fractionWord: sk[i] };
    }
    const n = numAt(sk, i);
    if (n !== null) {
      if (UNIT_L.has(sk[i + 1])) return { qty: n, index: i, len: 2 };
      if (UNIT_ML.has(sk[i + 1])) return { qty: n / 1000, index: i, len: 2 };
      if (HUNDRED.test(sk[i + 1] || '') && UNIT_ML.has(sk[i + 2])) return { qty: (n * 100) / 1000, index: i, len: 3 };
      // "1 aur 1/2" style is rare; "2 packet" is not used for loose milk. Unitless numbers are not litres.
    }
  }
  return null;
}

/* ---------------- Amounts ---------------- */

export function findAmount(sk, { exclude = [] } = {}) {
  const skipIdx = new Set(exclude);
  for (let i = 0; i < sk.length; i++) {
    if (skipIdx.has(i)) continue;
    let n = numAt(sk, i);
    if (n === null) continue;
    if (/^\d{8,}$/.test(sk[i])) continue; // a phone number
    if (AMBIGUOUS_NUM.has(sk[i]) && !/^(sau|hajar|hazar|thousand|hundred)$/.test(sk[i + 1] || '')) continue;
    let len = 1;
    // "paanch sau", "dedh hazaar", "2 hazaar 5 sau"
    if (/^(sau|hundred)$/.test(sk[i + 1] || '')) { n *= 100; len = 2; }
    else if (/^(hajar|hazar|thousand|k)$/.test(sk[i + 1] || '')) {
      n *= 1000; len = 2;
      const m = numAt(sk, i + 2);
      if (m !== null && /^(sau|hundred)$/.test(sk[i + 3] || '')) { n += m * 100; len = 4; }
    }
    if (UNIT_L.has(sk[i + len]) || UNIT_ML.has(sk[i + len])) continue; // that's milk, not money
    return { amount: n, index: i, len };
  }
  // "dedh hazaar"
  for (let i = 0; i < sk.length; i++) {
    if (skipIdx.has(i) || !FRACTION_SKEL.has(sk[i])) continue;
    if (THOUSAND.test(sk[i + 1] || '')) return { amount: FRACTION_SKEL.get(sk[i]) * 1000, index: i, len: 2 };
    if (HUNDRED.test(sk[i + 1] || '') && !UNIT_ML.has(sk[i + 2])) return { amount: FRACTION_SKEL.get(sk[i]) * 100, index: i, len: 2 };
  }
  return null;
}

// Every number a sentence says, in any form: "500", "paanch sau", "dedh hazaar", "aadha", "sawa do".
// Used to check that a restated sentence did not add a number the person never said.
const NUMBER_NEXT = new Set(['din', 'dino', 'days', 'tareekh', 'tarikh', 'tarik', 'hafte', 'hafta', 'mahine', 'ml', 'rupaye', 'rupees', 'rs', 'baje', 'aur', 'or', 'se', 'tak'].map(skel));
export function spokenNumbers(text) {
  const { sk } = normalise(text);
  const val = (w) => (w === undefined ? null : /^\d+(\.\d+)?$/.test(w) ? Number(w) : NUM_SKEL.get(w) ?? FRACTION_SKEL.get(w) ?? null);
  const out = new Set();
  for (let i = 0; i < sk.length; i++) {
    if (HUNDRED.test(sk[i])) out.add(100);
    if (THOUSAND.test(sk[i])) out.add(1000);
    const mod = MODIFIER_SKEL.get(sk[i]);
    if (mod !== undefined && val(sk[i + 1]) !== null) out.add(val(sk[i + 1]) + mod);
    if (mod !== undefined && UNIT_L.has(sk[i + 1])) out.add(1 + mod); // "sawa litre"
    const v = val(sk[i]);
    if (v === null) continue;
    // "hata do", "kar do": "do" is a number only before a unit, "sau", "din", "tareekh"...
    if (AMBIGUOUS_NUM.has(sk[i]) && !NUMBER_NEXT.has(sk[i + 1]) && !UNIT_L.has(sk[i + 1]) && !HUNDRED.test(sk[i + 1] || '') && !THOUSAND.test(sk[i + 1] || '')) continue;
    out.add(v);
    const m = HUNDRED.test(sk[i + 1] || '') ? 100 : THOUSAND.test(sk[i + 1] || '') ? 1000 : 0;
    if (!m) continue;
    out.add(v * m);
    const rest = val(sk[i + 2]);
    if (rest !== null && rest < m) out.add(v * m + rest);
  }
  return out;
}

/* ---------------- Dates ---------------- */

const AGO = new Set(['pehle', 'pahale', 'pahle', 'pehele', 'ago', 'before', 'purana'].map(skel));
const LATER = new Set(['baad', 'bad', 'later', 'after'].map(skel)); // not "mein": "pichhle 7 din mein" is a span

const daysIn = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

// "31 tareekh" on 28 Nov is 31 Dec, not 1 Dec; "30 February" is no date at all (null), so the app asks.
function resolveDay(day, month, today, direction, year = null) {
  const t = parseISO(today);
  let y = year ?? t.getUTCFullYear();
  let m = month ?? t.getUTCMonth() + 1;
  const iso = () => `${y}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  if (month == null) {
    const dir = direction === 'past' ? -1 : 1;
    for (let k = 0; k < 13; k++) {
      if (day <= daysIn(y, m)) {
        const d = iso();
        if (direction === 'future' ? d >= today : direction === 'past' ? d <= today : true) return d;
      }
      m += dir;
      if (m > 12) { m = 1; y += 1; }
      if (m < 1) { m = 12; y -= 1; }
    }
    return null;
  }
  let d = iso();
  if (year == null && direction === 'future' && d < addDays(today, -31)) y += 1;
  if (year == null && direction === 'past' && d > today) y -= 1;
  if (day > daysIn(y, m)) return null;
  d = iso();
  return d;
}

// Explicit calendar dates mentioned: "13 tareekh", "13 November", "1 December se", "13 se 15 tak".
function explicitDates(sk, today, direction) {
  const found = [];
  for (let i = 0; i < sk.length; i++) {
    const n = numAt(sk, i);
    if (n === null || n < 1 || n > 31 || !Number.isInteger(n)) continue;
    const next = sk[i + 1];
    const prev = sk[i - 1];
    let month = null;
    if (MONTH_SKEL.has(next)) month = MONTH_SKEL.get(next);
    else if (MONTH_SKEL.has(prev)) month = MONTH_SKEL.get(prev);
    const isDateWord = /^(tarik|tarika|tarikh|tarik|tarikha|date|tarik)$/.test(next || '') || /^tari/.test(next || '');
    const isRangeWord = next === 'se' || next === 'tak' || next === 'ko' || next === 'and' || next === 'aur' || next === 'or';
    if (AMBIGUOUS_NUM.has(sk[i]) && month == null && !isDateWord) continue;
    if (UNIT_L.has(next) || UNIT_ML.has(next) || next === 'din' || next === 'days' || next === 'day') continue;
    if (month != null || isDateWord || (isRangeWord && (findRangePartner(sk, i) || next === 'ko'))) {
      // "1 December se", "13 tareekh se": the word after the month or "tareekh" says whether a range starts here.
      let after = MONTH_SKEL.has(next) || isDateWord ? i + 2 : i + 1;
      const year = month != null && /^\d{4}$/.test(sk[after]) ? Number(sk[after++]) : null;
      found.push({ index: i, day: n, month, year, word: sk[after] });
    }
  }
  // "13, 14 aur 15 tareekh": a list of bare numbers that ends in a date word / month.
  const listMonth = found.find((f) => f.month != null)?.month ?? null;
  return found.map((f) => ({ ...f, iso: resolveDay(f.day, f.month ?? listMonth, today, direction, f.year) })).filter((f) => f.iso);
}

function findRangePartner(sk, i) {
  // "13 se 15 tak" → i points at 13, look for "N tak" after.
  for (let j = i + 2; j < Math.min(sk.length, i + 6); j++) if (numAt(sk, j) !== null && (sk[j + 1] === 'tak' || MONTH_SKEL.has(sk[j + 1]) || /^tari/.test(sk[j + 1] || ''))) return true;
  for (let j = i - 4; j < i; j++) if (j >= 0 && numAt(sk, j) !== null && sk[j + 1] === 'se') return true;
  return false;
}

// Relative words: aaj, kal, parson, and "agle N din" / "N din".
// English "from tomorrow", "starting Monday": the same as "kal se".
const FROM_WORD = /^(from|starting|frm)$/;
export function findDates(sk, today, direction) {
  const past = direction === 'past';
  const rel = Object.fromEntries(Object.entries({ aaj: 0, today: 0, kal: past ? -1 : 1, tomorrow: 1, yesterday: -1, parson: past ? -2 : 2, parso: past ? -2 : 2, parason: past ? -2 : 2 })
    .map(([w, n]) => [skel(w), n]));
  const out = { dates: [], start: null, end: null, days: null, explicit: false };

  // "2 din pehle" / "3 din baad" / "ek hafte baad": one day, counted from today.
  const offsetAt = new Set();
  for (let i = 0; i < sk.length; i++) {
    const unit = /^(din|dino|days|day)$/.test(sk[i]) ? 1 : /^(hafta|hafte|week|weeks)$/.test(sk[i]) ? 7 : 0;
    const dir = AGO.has(sk[i + 1]) ? -1 : LATER.has(sk[i + 1]) ? 1 : 0;
    if (!unit || !dir) continue;
    const n = numAt(sk, i - 1) ?? (unit === 7 ? 1 : null);
    if (n === null) continue;
    out.dates.push(addDays(today, dir * n * unit));
    out.explicit = true;
    offsetAt.add(i);
  }
  // duration: "agle 3 din", "3 din tak", "next 3 days", "ek hafta"
  for (let i = 0; i < sk.length; i++) {
    if (offsetAt.has(i)) continue;
    if (sk[i] === 'din' || sk[i] === 'days' || sk[i] === 'day' || sk[i] === 'dino') {
      const n = numAt(sk, i - 1);
      if (n !== null) out.days = n;
    }
    if (/^(hafta|hafte|week)$/.test(sk[i])) out.days = (numAt(sk, i - 1) ?? 1) * 7;
  }
  // "agle mahine se": from the 1st of next month
  if (has(sk, phrases(['agle mahine se', 'agale mahine se', 'next month se', 'naye mahine se', 'agle mahine ki 1', 'from next month']))) {
    out.start = `${monthOf(addDays(`${monthOf(today)}-28`, 5))}-01`;
    out.explicit = true;
  }

  const ex = explicitDates(sk, today, direction);
  // range "X se Y tak"
  const seIdx = ex.findIndex((e) => e.word === 'se');
  if (seIdx >= 0) {
    out.start = ex[seIdx].iso;
    out.explicit = true;
    const endE = ex[seIdx + 1];
    if (endE) {
      let end = endE.iso;
      if (end < out.start) end = resolveDay(endE.day, endE.month, out.start, 'future');
      if (end) out.end = end;
    }
  } else if (ex.length) {
    out.dates = [...new Set(ex.map((e) => e.iso))].sort();
    out.explicit = true;
  }

  // relative start: "kal se", "aaj se"
  for (let i = 0; i < sk.length; i++) {
    if (rel[sk[i]] !== undefined) {
      const d = addDays(today, rel[sk[i]]);
      if (sk[i + 1] === 'se' || sk[i + 2] === 'se' || FROM_WORD.test(sk[i - 1] || '')) {
        if (out.start && out.start !== d) out.dates.push(d);
        else out.start = d;
      }
      else if (!out.dates.includes(d)) out.dates.push(d);
      out.explicit = true;
    }
  }
  // "somvar ko", "Monday ko", "agle budhvar": the next such day ("pichhle somvar" / past tense: the last one).
  const wdToday = parseISO(today).getUTCDay();
  for (let i = 0; i < sk.length; i++) {
    let wd = WEEKDAY_SKEL.get(sk[i]);
    if (wd === undefined && /^(ko|se|tak)$/.test(sk[i + 1] || '')) wd = WEEKDAY_SHORT_SKEL.get(sk[i]);
    if (wd === undefined || sk[i - 1] === 'har') continue; // "har somvar" is a routine, not a date
    const back = past || LAST_WORD.has(sk[i - 1]);
    const d = back ? addDays(today, -(((wdToday - wd + 7) % 7) || 7)) : addDays(today, ((wd - wdToday + 7) % 7) || 7);
    if (sk[i + 1] === 'se' || sk[i + 2] === 'se' || FROM_WORD.test(sk[i - 1] || '')) out.start = out.start ?? d;
    else if (!out.dates.includes(d)) out.dates.push(d);
    out.explicit = true;
  }
  if (has(sk, phrases(['agle', 'agale', 'next', 'aane wale'])) && out.days && !out.start) {
    out.start = addDays(today, 1);
  }

  if (out.start && out.end) out.dates = rangeDates(out.start, out.end);
  else if (out.start && out.days) out.dates = dateRange(out.start, Math.min(63, out.days));
  else if (!out.dates.length && out.days && !out.start) out.needsStart = true;
  out.dates.sort();
  return out;
}

function rangeDates(a, b) {
  const list = [];
  for (let d = a; d <= b && list.length < 62; d = addDays(d, 1)) list.push(d);
  return list;
}

// A new household has one first delivery day. An unclear date must be asked
// about before this recurring charge starts. Omitted dates keep today's default.
function firstDeliveryDate(sk, today, defaultDate = null) {
  if (sk.includes(skel('invaliddate'))) return null;
  const dates = findDates(sk, today, 'future');
  const candidates = new Set([dates.start, ...dates.dates].filter(Boolean));
  if (dates.end || dates.days || candidates.size > 1) return null;
  if (candidates.size) return [...candidates][0];
  if (has(sk, phrases(['agle mahine', 'agale mahine', 'next month']))) return `${monthOf(addDays(`${monthOf(today)}-28`, 5))}-01`;
  const mentionsDate = sk.some((w) => MONTH_SKEL.has(w) || /^(tari|date$)/.test(w))
    || has(sk, phrases(['mahine', 'mahina', 'month']));
  return mentionsDate ? null : defaultDate;
}

/* ---------------- Customers ---------------- */

export function lev(a, b) {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return dp[a.length][b.length];
}

// Match spoken words against customer names. Returns best match and any ties.
export function matchCustomer(sk, customers) {
  const scored = [];
  for (const c of customers) {
    const parts = normalise(c.name).sk.filter((p) => !STOP_FOR_NAME.has(p));
    if (!parts.length) continue;
    let score = 0;
    let firstHit = false;
    let exact = false;
    parts.forEach((p, pi) => {
      for (let i = 0; i < sk.length; i++) {
        const w = sk[i];
        if (w.length < 2 || STOP_FOR_NAME.has(w)) continue;
        if (w === p) { score += 3; exact = true; if (pi === 0) firstHit = true; break; }
        if (p.length >= 4 && w.length >= 3 && lev(w, p) <= 1) { score += 2; if (pi === 0) firstHit = true; break; }
      }
    });
    if (score > 0) scored.push({ id: c.id, name: c.name, score: score + (firstHit ? 1 : 0), exact });
  }
  scored.sort((a, b) => b.score - a.score);
  if (!scored.length) return { customer: null, candidates: [] };
  const top = scored.filter((s) => s.score === scored[0].score);
  // Two different people said by name ("Ramesh aur Suresh dono ko") vs one name that sounds like two customers.
  if (top.length > 1) return { customer: null, candidates: top.map(({ id, name }) => ({ id, name })), several: top.every((t) => t.exact) };
  return { customer: { id: scored[0].id, name: scored[0].name }, candidates: [] };
}

// Respect words are not part of a new customer's name: "Gopal bhaiya" is saved as Gopal.
const NEW_NAME_SKIP = new Set(['ji', 'jee', 'bhaiya', 'bhaiyya', 'bhai', 'didi', 'behen', 'behan', 'aunty', 'anty', 'uncle', 'babu', 'sahab', 'saheb', 'madam', 'chacha', 'chachi', 'hai', 'he', 'h', 'is', 'jodo', 'joro', 'jod', 'jodna', 'jodiye', 'add', 'karo', 'kar', 'kardo', 'likho', 'naam', 'name', 'ka', 'hain',
  'naya', 'nayi', 'naye', 'new', 'ek', 'grahak', 'graahak', 'customer', 'kastamar', 'banao', 'bana', 'banaiye', 'do', 'dijiye', 'please', 'mera', 'hamara', 'unka', 'inka', 'wala', 'wali'].map(skel));
const NEW_NAME_STOP = new Set(['rate', 'ret', 'fon', 'phone', 'mobile', 'number', 'nambar', 'roz', 'daily', 'litre', 'doodh', 'aaj', 'kal', 'parso', 'parson', 'agle', 'agale', 'today', 'tomorrow', 'yesterday', 'from', 'starting', 'next', 'invaliddate'].map(skel));
const MONEY_CAME = phrases(['aaye', 'aaye hain', 'aayi', 'aa gaye', 'aa gaya', 'aa gayi', 'de gaya', 'de gaye', 'de gayi', 'de gai', 'de ke gaye', 'de ke gayi', 'de ke gaya',
  'dekar gaye', 'mil gaya', 'mil gaye', 'mil gayi', 'pakda gaye', 'pakda gayi', 'pakda gaya', 'thama gaye', 'thama gayi', 'jama kar gaye', 'jama kar gayi', 'jama kiye', 'jama kiya']);
const GRAHAK_WORD = phrases(['grahak', 'graahak', 'gharak', 'customer', 'kastamar', 'costumer', 'client']);
const ADD_WORD = phrases(['add', 'jodo', 'joro', 'jod do', 'jor do', 'jodna', 'jodiye', 'banao', 'bana do', 'banaiye', 'naya', 'nayi', 'naye', 'new', 'register']);
// "Naya grahak ...", "grahak add karo ...", "Ramu ko naya grahak bana do": a customer to add. Not "wapas jodo" or "list se hata".
// Said of someone not yet on the list: "naye aaye hain", "unko bhi doodh dena shuru karo".
const REMIND = phrases(['reminder', 'remind', 'yaad dila', 'yaad dilao', 'yaad dilana', 'yad dilao', 'tagada', 'takaza', 'taqaza']);
const NEW_HERE = phrases(['naye aaye', 'naya aaya', 'nayi aayi', 'naye aaye hain', 'naye padosi', 'naya padosi', 'nayi padosan', 'abhi aaye hain', 'shift hue hain',
  'naye shift', 'bhi doodh dena', 'bhi dena', 'dena shuru', 'lena shuru', 'shuru karo', 'shuru kar do', 'chalu karo', 'chalu kar do', 'lagana hai', 'laga do', 'lagwana hai',
  'start karo', 'start kar do', 'start']);
const isAddCustomer = (sk) => has(sk, P.addCustomer) || (has(sk, GRAHAK_WORD) && has(sk, ADD_WORD) && !has(sk, P.restart) && !has(sk, P.stop));

const nameWord = (sk, i) => !(numAt(sk, i) !== null || FRACTION_SKEL.has(sk[i]) || WEEKDAY_SKEL.has(sk[i]) || has([sk[i]], P.morning) || has([sk[i]], P.evening) || NEW_NAME_STOP.has(sk[i]));
const skipWord = (w) => STOP_FOR_NAME.has(w) || NEW_NAME_SKIP.has(w);
const cap = (w) => w[0].toUpperCase() + w.slice(1);
// Up to three name words from i onwards (or backwards), past words like "naya grahak add karo".
function nameAt(raw, sk, i, step) {
  const name = [];
  for (; i >= 0 && i < raw.length && name.length < 3; i += step) {
    if (skipWord(sk[i])) { if (name.length) break; continue; }
    if (!nameWord(sk, i)) break;
    name.push(cap(raw[i]));
  }
  if (step < 0) name.reverse();
  return name.length ? name.join(' ') : null;
}

function guessNewName(raw, sk) {
  const ni = sk.findIndex((w) => w === 'nam' || w === 'name');
  if (ni >= 0) {
    // "Ramu naam ka naya grahak jodo": the name is before "naam". "naam Ramu": after it.
    if (/^(ka|ke|ki|se)$/.test(sk[ni + 1] || '')) return nameAt(raw, sk, ni - 1, -1) || nameAt(raw, sk, ni + 1, 1);
    return nameAt(raw, sk, ni + 1, 1) || nameAt(raw, sk, ni - 1, -1);
  }
  const gi = sk.findIndex((w) => has([w], GRAHAK_WORD));
  if (gi < 0) return null;
  // "grahak add karo Ramu ...", or "Ramu ko naya grahak bana do".
  return nameAt(raw, sk, gi + 1, 1) || nameAt(raw, sk, gi - 1, -1);
}

// A name the family said that is not on the customer list: "Mohit ko kitna doodh becha?".
// Without this the question would be answered for everyone, which is worse than asking.
function strangerName(raw, sk) {
  const POST = new Set(['ko', 'ka', 'ki', 'ke', 'ne', 'se', 'ji'].map(skel));
  for (let i = 0; i < sk.length - 1; i++) {
    const w = sk[i];
    if (!POST.has(sk[i + 1]) || w.length < 3 || !/^[a-z]+$/.test(w)) continue;
    if (NOT_A_NAME.has(w) || STOP_FOR_NAME.has(w) || FRACTION_SKEL.has(w) || numAt(sk, i) !== null) continue;
    return raw[i][0].toUpperCase() + raw[i].slice(1);
  }
  return null;
}

// A stretch of days to add up: "is mahine", "pichhle mahine", "October mein", "is hafte", "pichhle 7 din".
const LAST_WORD = new Set(['pichle', 'pichhle', 'pichla', 'pichhla', 'pichale', 'pichhale', 'last', 'beete', 'bite'].map(skel));
const CURRENT_MONTH = phrases(['is mahine', 'iss mahine', 'isi mahine', 'is mahina', 'ye mahina', 'yeh mahina', 'is month', 'this month', 'current month']);
const PREVIOUS_MONTH = phrases(['pichle mahine', 'pichhle mahine', 'pichla mahina', 'pichhla mahina', 'pichle mahina', 'last month', 'previous month', 'guzre mahine', 'beete mahine']);
export function findPeriod(sk, today) {
  const month = monthOf(today);
  const monday = addDays(today, -((parseISO(today).getUTCDay() + 6) % 7));
  if (has(sk, PREVIOUS_MONTH)) {
    const m = prevMonth(month);
    return { from: `${m}-01`, to: monthEnd(m), label: 'Pichhle mahine' };
  }
  if (has(sk, CURRENT_MONTH) || has(sk, phrases(['ab tak', 'abhi tak']))) {
    return { from: `${month}-01`, to: today, label: 'Is mahine' };
  }
  if (has(sk, phrases(['pichle hafte', 'pichhle hafte', 'pichla hafta', 'pichhla hafta', 'last week']))) {
    return { from: addDays(monday, -7), to: addDays(monday, -1), label: 'Pichhle hafte' };
  }
  if (has(sk, phrases(['is hafte', 'iss hafte', 'is hafta', 'this week']))) return { from: monday, to: today, label: 'Is hafte' };
  for (let i = 0; i < sk.length - 2; i++) {
    const n = numAt(sk, i + 1);
    if (LAST_WORD.has(sk[i]) && n && n <= 92 && /^(din|dino|days|day)$/.test(sk[i + 2])) {
      return { from: addDays(today, -(n - 1)), to: today, label: `Pichhle ${n} din` };
    }
  }
  // A month named without a day: "October mein", "november ka". Short forms like "mai" are left out.
  for (let i = 0; i < sk.length; i++) {
    const m = MONTH_SKEL.get(sk[i]);
    if (m == null || sk[i].length < 4 || numAt(sk, i - 1) !== null || numAt(sk, i + 1) !== null) continue;
    const y = Number(today.slice(0, 4)) - (m > Number(today.slice(5, 7)) ? 1 : 0);
    const mm = `${y}-${String(m).padStart(2, '0')}`;
    return { from: `${mm}-01`, to: mm === month ? today : monthEnd(mm), label: `${fmtMonth(mm)} mein` };
  }
  return null;
}

// "Kal mat dena, nahi nahi, parso": what follows the correction replaces the date (or name) said before it.
const CORRECTION = ['nahi nahi', 'nahin nahin', 'nhi nhi', 'no no', 'matlab', 'i mean', 'sorry', 'galti se', 'balki'].map((p) => p.split(' ').map(skel));
const REL_DAY = new Set(['aaj', 'kal', 'parso', 'parson', 'today', 'tomorrow', 'yesterday'].map(skel));
function isDateWord(w) { return /^tari/.test(w || '') || w === 'date'; }
function applyCorrection(raw, sk, customers, today) {
  let at = -1;
  let len = 0;
  for (const m of CORRECTION) {
    for (let i = 0; i + m.length <= sk.length; i++) if (i > at && m.every((w, k) => sk[i + k] === w)) { at = i; len = m.length; }
  }
  if (at <= 0) return { raw, sk };
  const tail = sk.slice(at + len);
  const keep = sk.map(() => true);
  for (let k = at; k < at + len; k++) keep[k] = false;
  if (findDates(tail, today, 'future').explicit) {
    for (let i = 0; i < at; i++) {
      const w = sk[i];
      const n = numAt(sk, i);
      if (REL_DAY.has(w) || WEEKDAY_SKEL.has(w) || isDateWord(w) || (MONTH_SKEL.has(w) && w.length >= 3)) keep[i] = false;
      if (n !== null && (isDateWord(sk[i + 1]) || MONTH_SKEL.has(sk[i + 1]))) keep[i] = false;
    }
  }
  if (matchCustomer(tail, customers).customer) {
    for (let i = 0; i < at; i++) if (sk[i].length >= 3 && !STOP_FOR_NAME.has(sk[i]) && matchCustomer([sk[i]], customers).customer) keep[i] = false;
  }
  return { raw: raw.filter((_, i) => keep[i]), sk: sk.filter((_, i) => keep[i]) };
}

/* ---------------- Changing what was already saved ---------------- */

// The new name in "Ramesh ka naam badal ke Ramesh Yadav kar do", "naam galat hai, Gopi hai".
const RENAME_SKIP = new Set(['badal', 'badlo', 'badle', 'badalke', 'badalkar', 'change', 'galat', 'sahi', 'thik', 'theek', 'naya', 'nayi', 'ke', 'kar',
  'se', 'ko', 'hai', 'he', 'h', 'to', 'toh', 'nahi', 'asli', 'pura', 'poora', 'ab', 'matlab', 'yeh', 'ye', 'is', 'isko', 'usko', 'update', 'spelling'].map(skel));
function newNameAfter(raw, sk, start, text) {
  const name = [];
  for (let i = start + 1; i < raw.length && name.length < 3; i++) {
    const w = sk[i];
    if (RENAME_SKIP.has(w) || STOP_FOR_NAME.has(w) || NEW_NAME_SKIP.has(w)) { if (name.length) break; continue; }
    if (numAt(sk, i) !== null || NEW_NAME_STOP.has(w) || has([w], P.change)) break;
    name.push(raw[i][0].toUpperCase() + raw[i].slice(1));
  }
  if (!name.length) return null;
  const out = name.join(' ');
  return /[\u0900-\u097F]/.test(text) ? out.replace(/aa/g, 'a').replace(/ee/g, 'i').replace(/oo/g, 'u') : out;
}

// Every amount of money in the sentence, in order: "300 nahi 350" gives both.
function allAmounts(sk, exclude) {
  const used = [...exclude];
  const out = [];
  for (let k = 0; k < 3; k++) {
    const a = findAmount(sk, { exclude: used });
    if (!a) break;
    out.push(a);
    for (let j = a.index; j < a.index + a.len; j++) used.push(j);
  }
  return out.sort((a, b) => a.index - b.index);
}
const NOT_WORD = /^(nahi|nahin|nhi|not)$/;
const WALA = /^(vala|vali|vale)$/;
// Words that say a saved value was wrong ("galat", "badal do"); "karo" alone is not one, "500 jama karo" is a new payment.
const ACTUALLY = phrases(['asal mein', 'asal me', 'asli mein', 'darasal', 'actually', 'sach mein', 'sahi mein', 'sahi amount']);
const FIX_STRONG = phrases(['badal', 'badlo', 'badle', 'badal do', 'badalke', 'badalkar', 'badal ke', 'badal kar', 'change', 'galat', 'sahi', 'theek', 'thik', 'update', 'correct']);

// "Ramesh ka skip hata do", "kal se phir se shuru karo": stops already recorded are taken back.
function resumeCommand(cmd, sk, today, q) {
  cmd.intent = 'resume';
  const d = findDates(sk, today, 'future');
  if (d.start) cmd.from = d.start;
  else if (d.dates.length) cmd.dates = d.dates;
  else cmd.from = today;
  if (q) cmd.qty = q.qty; // used if the customer had stopped altogether: "phir se 2 litre shuru karo"
  return cmd;
}

// Records already saved, changed or taken back by voice: "Ramesh ka 500 wala payment cancel karo",
// "kal wala extra hata do", "abhi wala wapas lo", "Ramesh ka number 98... kar do", "Ramesh ne doodh lena
// band kar diya". Nothing is erased: the old record stays, marked cancelled. Returns null if not an edit.
function editCommand(text, raw, sk, { cmd, customers, today, q, slot, needCustomer }) {
  if (isAddCustomer(sk)) return null;
  const qIdx = q ? Array.from({ length: q.len }, (_, k) => q.index + k) : [];
  const phone = raw.join('').match(/\d{10}/)?.[0] ?? null;
  const ni = sk.findIndex((w) => w === 'nam' || w === 'name');

  // Customer details. "Ramesh ka number kya hai?" is a question; with a number it is a change.
  // "Ramesh ka rate kitna hai?" too: a question with no number in it, answered from the customer's details.
  if ((has(sk, P.phoneWord) || (has(sk, P.rate) && !findAmount(sk) && !has(sk, P.change))) && !phone && (has(sk, P.ask) || sk.includes('kya'))) {
    cmd.intent = 'query_customer';
    needCustomer();
    return cmd;
  }
  if (has(sk, P.details) && !phone && !has(sk, P.change)) {
    cmd.intent = 'query_customer';
    needCustomer();
    return cmd;
  }
  if (has(sk, P.phoneWord) && (phone || has(sk, P.change))) {
    cmd.intent = 'update_customer';
    cmd.field = 'phone';
    cmd.phone = phone;
    needCustomer();
    if (!phone) cmd.missing.push('phone');
    return cmd;
  }
  if (ni >= 0 && has(sk, P.change)) {
    // The customer is the name said before "naam"; the words after it are the new name.
    const before = matchCustomer(sk.slice(0, ni), customers);
    if (before.customer) { cmd.customer = before.customer; cmd.candidates = []; }
    cmd.intent = 'update_customer';
    cmd.field = 'name';
    cmd.name = newNameAfter(raw, sk, ni, text);
    needCustomer();
    if (!cmd.name) cmd.missing.push('name');
    return cmd;
  }

  // A customer who stops taking milk, or comes back.
  if (has(sk, P.stop)) {
    const d = findDates(sk, today, 'future');
    cmd.intent = 'stop';
    cmd.from = d.start || d.dates[0] || today;
    cmd.leaving = !has(sk, phrases(['jab tak na bolein', 'jab tak na bole', 'jab tak na kahein', 'agle order tak', 'agla order tak']));
    needCustomer();
    return cmd;
  }
  if (has(sk, P.restart)) {
    resumeCommand(cmd, sk, today, q);
    cmd.intent = 'restart';
    needCustomer();
    return cmd;
  }

  const dateIdx = explicitDates(sk, today, 'past').map((e) => e.index);
  const amounts = allAmounts(sk, [...qIdx, ...dateIdx]);
  const pay = has(sk, PAY_TARGET);
  // "Ramesh ne 300 nahi 350 diye": two amounts, the first said wrong, with a verb of paying.
  const notThis = amounts.length >= 2 && NOT_WORD.test(sk[amounts[0].index + amounts[0].len] || '')
    && (has(sk, phrases(['diye', 'diya', 'de diye', 'de diya', 'mile', 'mila', 'jama', 'bheje', 'bheja'])) || (has(sk, phrases(['tha', 'the', 'thi'])) && !q && !has(sk, P.rate)));
  const modeSaid = (m) => has(sk, m === 'upi' ? P.upi : P.cash);
  // The mode named first with "nahi" / "se" / "ki jagah" after it is the old one: "cash nahi, UPI tha".
  const oldMode = ['cash', 'upi'].find((m) => {
    const i = sk.findIndex((w) => has([w], m === 'upi' ? P.upi : P.cash));
    return i >= 0 && (NOT_WORD.test(sk[i + 1] || '') || sk[i + 1] === 'se' || /^(ki|ke)$/.test(sk[i + 1] || ''));
  });

  // "Kavita ka 450 galat likha gaya, asal mein 500 the": a wrong amount, then the right one.
  const wrongThenRight = amounts.length >= 2 && has(sk, ACTUALLY) && has(sk, phrases(['galat', 'galti'])) && !has(sk, P.rate) && !has(sk, MILK_TALK);

  // Correcting a payment: "Ramesh ka 300 wala payment 350 tha", "Ramesh ne 300 nahi 350 diye", "payment cash nahi UPI tha".
  const fixWords = has(sk, FIX_STRONG) || sk.some((w) => NOT_WORD.test(w)) || sk.some((w) => WALA.test(w));
  const modeFix = modeSaid('cash') && modeSaid('upi') && oldMode && (fixWords || has(sk, P.change));
  if (notThis || wrongThenRight || (pay && ((fixWords && amounts.length >= 2) || modeFix))) {
    cmd.intent = 'fix_payment';
    if (amounts.length >= 2) {
      const old = amounts.find((a) => NOT_WORD.test(sk[a.index + a.len] || '')) || amounts.find((a) => WALA.test(sk[a.index + a.len] || '')) || amounts[0];
      cmd.fromAmount = old.amount;
      cmd.amount = amounts.find((a) => a !== old).amount;
    } else cmd.amount = null;
    cmd.mode = modeSaid('cash') && modeSaid('upi') ? (oldMode ? (oldMode === 'cash' ? 'upi' : 'cash') : null) : null;
    cmd.fromMode = cmd.mode ? oldMode : null;
    cmd.pastDates = findDates(sk, today, 'past').dates;
    needCustomer();
    return cmd;
  }
  // "Ramesh ka payment galat hai, 350 tha": one amount, said as the right one.
  const cancelWords = P.undo.filter((w) => w !== skel('galat') && w !== skel('galti'));
  if (pay && has(sk, FIX_STRONG) && amounts.length === 1 && !WALA.test(sk[amounts[0].index + amounts[0].len] || '') && !has(sk, cancelWords)) {
    cmd.intent = 'fix_payment';
    cmd.amount = amounts[0].amount;
    cmd.mode = null;
    cmd.pastDates = findDates(sk, today, 'past').dates;
    needCustomer();
    return cmd;
  }

  // Taking back a saved record.
  const undoSaid = has(sk, P.undo) || (has(sk, EXTRA_TARGET) && has(sk, SKIP_NEG));
  if (!undoSaid) return null;
  if (has(sk, SKIP_TARGET) && !pay && !has(sk, EXTRA_TARGET) && !has(sk, P.rate)) {
    resumeCommand(cmd, sk, today, null);
    needCustomer();
    return cmd;
  }
  let target = null;
  if (has(sk, EXTRA_TARGET)) target = 'extra';
  else if (has(sk, P.notReceived)) target = 'not_received';
  else if (has(sk, P.rate)) target = 'rate';
  else if (pay || (amounts.length && !q)) target = 'payment';
  else if (q) target = 'qty';
  else if (slot) target = 'slot';
  else if (has(sk, QTY_TARGET)) target = 'qty';
  const fut = findDates(sk, today, 'future');
  const past = findDates(sk, today, 'past');
  const saidDate = fut.dates.length > 0 || Boolean(fut.start);
  if (!target) {
    // "Kal ka doodh cancel karo", "Ramesh ka kal cancel": a stop for that day, not an edit.
    if (has(sk, MILK_TALK) || (saidDate && !has(sk, P.entry) && !sk.some((w) => WALA.test(w)))) return null;
    if (saidDate) target = 'any';
    else {
      cmd.intent = 'undo_last';
      return cmd; // the customer, if one was named, narrows it to their last entry
    }
  }
  cmd.intent = 'cancel';
  cmd.target = target;
  cmd.dates = fut.start && !fut.dates.length ? [fut.start] : fut.dates;
  cmd.pastDates = past.start && !past.dates.length ? [past.start] : past.dates;
  if (target === 'payment' || target === 'rate') cmd.amount = amounts[0]?.amount ?? null;
  if (target === 'payment') cmd.mode = modeSaid('upi') && !modeSaid('cash') ? 'upi' : modeSaid('cash') && !modeSaid('upi') ? 'cash' : null;
  if (target === 'extra' || target === 'qty' || target === 'not_received') cmd.qty = q?.qty ?? null;
  if (target === 'slot') cmd.slot = slot;
  needCustomer();
  return cmd;
}

/* ---------------- Main entry ---------------- */

// "Kal aur parso", "somvar aur mangal": "aur" joins two days there. Elsewhere ("aadha litre aur dena") it means more.
const DAY_WORD = new Set(['aaj', 'kal', 'parso', 'parson', 'today', 'tomorrow', 'tareekh', 'tarikh', 'date'].map(skel));
function extraWords(sk) {
  const dayish = (w) => w !== undefined && (DAY_WORD.has(w) || WEEKDAY_SKEL.has(w) || WEEKDAY_SHORT_SKEL.has(w) || MONTH_SKEL.has(w));
  const and = new Set(['aur', 'or', 'and'].map(skel));
  return has(sk.filter((w, i) => !(and.has(w) && (dayish(sk[i - 1]) || dayish(sk[i + 1]) || (numAt(sk, i - 1) !== null && numAt(sk, i + 1) !== null && !UNIT_L.has(sk[i + 2] || ''))))), P.extra);
}

// The name said just before "naye aaye hain": "Sharma ji ke padosi Mohan naye aaye hain" adds Mohan, not Sharma.
const ARRIVED = phrases(['naye aaye', 'naya aaya', 'nayi aayi', 'abhi aaye hain', 'shift hue hain', 'naye shift']);
function arrivedName(raw, sk, customers) {
  let i = findPhrase(sk, ARRIVED) - 1;
  while (i >= 0 && skipWord(sk[i])) i--;
  if (i < 0 || !/^[a-z]{3,}$/.test(sk[i]) || NOT_A_NAME.has(sk[i]) || !nameWord(sk, i)) return null;
  if (matchCustomer([sk[i]], customers).customer) return null;
  return cap(raw[i]);
}

export function parseCommand(text, { customers = [], today }) {
  const { raw, sk } = applyCorrection(...Object.values(normalise(text)), customers, today);
  const cmd = { text, intent: 'unknown', missing: [], customer: null, candidates: [] };
  if (!sk.length) return cmd;

  const pastTense = has(sk.filter((w, i) => !(/^(lie|liya|lia)$/.test(w) && /^(ke|ki)$/.test(sk[i - 1] || ''))), P.pastVerb);
  const m = matchCustomer(sk, customers);
  cmd.customer = m.customer;
  cmd.candidates = m.candidates;
  if (m.several) cmd.several = true;
  if (!m.customer && !m.candidates.length) {
    const stranger = strangerName(raw, sk);
    if (stranger) cmd.heardName = stranger;
  }
  const needCustomer = () => { if (!cmd.customer) cmd.missing.push('customer'); };
  // Early in the month the bill people ask about is last month's.
  const billMonth = (finalizing = false) => {
    const t = parseISO(today);
    const mi = sk.findIndex((w) => MONTH_SKEL.has(w) && w.length >= 3);
    if (mi >= 0) {
      const mm = MONTH_SKEL.get(sk[mi]);
      const year = sk.find((w) => /^\d{4}$/.test(w)) ?? (t.getUTCFullYear() - (mm > t.getUTCMonth() + 1 ? 1 : 0));
      return `${year}-${String(mm).padStart(2, '0')}`;
    }
    if (finalizing && sk.some((w) => /^\d{4}$/.test(w))) return null;
    if (has(sk, phrases(['agle mahine', 'agale mahine', 'agla mahina', 'next month']))) return monthOf(addDays(monthEnd(monthOf(today)), 1));
    if (has(sk, CURRENT_MONTH)) return monthOf(today);
    if (finalizing || t.getUTCDate() <= 10 || has(sk, PREVIOUS_MONTH) || has(sk, phrases(['pichle', 'pichhle', 'last', 'previous']))) return prevMonth(monthOf(today));
    return monthOf(today);
  };
  // "shaam ki jagah subah" / "subah ke badle shaam": the slot named before "ki jagah" is the old one.
  const INSTEAD = /^(jagah|jaga|badle|bajay|bajaye|instead)$/;
  const slotWords = sk.map((w, i) => ({ i, s: has([w], P.evening) ? 'evening' : has([w], P.morning) ? 'morning' : null })).filter((x) => x.s);
  const newSlot = slotWords.filter(({ i }) => !(/^(ki|ke|of)$/.test(sk[i + 1] || '') && INSTEAD.test(sk[i + 2] || '')));
  const slot = (newSlot[0] || slotWords[0])?.s ?? null;
  const q = findQuantity(sk);
  const anyAmt = findAmount(sk);
  const named = Boolean(cmd.customer || cmd.candidates.length || cmd.heardName);
  // "Amit subah leta hai ya shaam?": both times with "ya" is a question too.
  const slotChoice = slotWords.some((x) => x.s === 'morning') && slotWords.some((x) => x.s === 'evening') && sk.includes('ya');
  const asking = (has(sk, QWORD) || slotChoice) && !has(sk, IMPERATIVE);
  const extraSaid = extraWords(sk);

  // 00. "Kis kis ka rate 60 se zyada hai", "sabse purana grahak kaun hai": some customers picked out of the list.
  if (!named && asking) {
    const lq = listQuestion(sk, { today, q, pastTense, slot, addSaid: isAddCustomer(sk) });
    if (lq) return { ...cmd, ...lq };
  }

  // 0. "Total kitne log hain", "subah wale kaun hain", "grahakon ke naam batao": the customer list itself.
  const daySaid = findDates(sk, today, 'future');
  const slotPeople = slot && has(sk, phrases(['kaun', 'kon', 'kis kis', 'kisko', 'kise', 'kinko', 'who'])) && has(sk, HABIT);
  if (!named && (has(sk, P.people) || slotPeople) && (asking || has(sk, phrases(['list', 'dikhao', 'batao'])) || has(sk, P.details))
    && !anyAmt && !q && !isAddCustomer(sk) && ![P.payment, P.pending, P.bill, P.rate, LIST_QUALIFIER].some((l) => has(sk, l))
    && !(has(sk, MILK_TALK) && (daySaid.dates.length || daySaid.start) && !has(sk, OFF_WORDS))) {
    cmd.intent = 'query_customers';
    cmd.slot = slot;
    cmd.filter = has(sk, OFF_WORDS) ? 'stopped' : null;
    cmd.names = has(sk, phrases(['naam', 'names', 'list', 'kaun', 'kon', 'who'])) || has(sk, P.details);
    return cmd;
  }

  // 0a. "Kal kitna doodh jaana hai?" — a question about the delivery list, answered aloud.
  if (has(sk, P.ask) && has(sk, P.milkWord) && !q && !isAddCustomer(sk) && ![P.payment, P.pending, P.bill, P.rate, P.stop].some((l) => has(sk, l))) {
    cmd.intent = 'query_delivery';
    const when = findDates(sk, today, pastTense ? 'past' : 'future');
    // A stretch of days ("is mahine", "agle 3 din") is added up; a single day is listed house by house.
    // "Kitna doodh becha?" with no day named means this month so far.
    const span = findPeriod(sk, today)
      || (when.dates.length > 1 ? { from: when.dates[0], to: when.dates.at(-1), label: null } : null)
      || ((pastTense || has(sk, P.sales) || has(sk, SABSE)) && !when.dates.length && !when.start ? { from: `${monthOf(today)}-01`, to: today, label: 'Is mahine' } : null);
    if (span) { cmd.from = span.from; cmd.to = span.to; cmd.period = span.label; }
    else cmd.date = when.dates[0] || when.start || today;
    cmd.slot = span ? null : slot;
    if (!m.customer) cmd.candidates = [];
    if (cmd.heardName) cmd.missing.push('customer');
    return cmd;
  }

  // 0b. "Is mahine kitna paisa aaya?" — money received over a stretch of days.
  const whoPaid = has(sk, phrases(['kisne', 'kisane', 'kis kis ne', 'kin logon ne', 'who'])) && pastTense;
  if (has(sk, P.ask) && has(sk, P.payment) && (has(sk, P.collected) || whoPaid) && !has(sk, P.pending) && !has(sk, P.notGiven) && !findAmount(sk)) {
    cmd.intent = 'query_delivery';
    cmd.measure = 'collected';
    const when = findDates(sk, today, 'past');
    const one = when.dates.length === 1 ? when.dates[0] : null;
    const span = findPeriod(sk, today)
      || (one ? { from: one, to: one, label: one === today ? 'Aaj' : one === addDays(today, -1) ? 'Kal' : null } : null)
      || (when.dates.length > 1 ? { from: when.dates[0], to: when.dates.at(-1), label: null } : null)
      || { from: `${monthOf(today)}-01`, to: today, label: 'Is mahine' };
    cmd.from = span.from; cmd.to = span.to; cmd.period = span.label;
    if (!m.customer) cmd.candidates = [];
    if (cmd.heardName) cmd.missing.push('customer');
    return cmd;
  }

  // 0c. "Ramesh ne 500 nahi diye", "Kisne paise nahi diye": nothing was paid, so nothing is recorded.
  // Answer with what is due instead: that customer's bill, or everyone who owes.
  const milkOnly = has(sk, phrases(['doodh', 'dudh', 'milk'])) && !has(sk, P.payment);
  const notPaid = !milkOnly && ((has(sk, P.notGiven) && (has(sk, P.payment) || sk.includes('ne') || findAmount(sk)))
    || (has(sk, P.notReceived) && has(sk, P.payment)));
  if (notPaid) {
    if (!cmd.customer && !cmd.candidates.length && !cmd.heardName) { cmd.intent = 'query_pending'; return cmd; }
    cmd.intent = 'bill';
    cmd.month = billMonth();
    needCustomer();
    return cmd;
  }

  // Changing or taking back what was already saved.
  const edit = editCommand(text, raw, sk, { cmd, customers, today, q, slot, needCustomer });
  if (edit) return edit;

  // "Amit Sharma ka clear kar do", "Amit ne poora payment kar diya": everything due was paid. The amount
  // is the customer's balance, filled in from the records before the read-back. "Clear hai kya?" is a question.
  const settleSaid = has(sk, P.settle) || (has(sk, FULL) && [P.payment, P.bill, P.pending].some((l) => has(sk, l)) && (pastTense || has(sk, MONEY_CAME) || has(sk, SETTLE_DONE)));
  if (settleSaid && named && !anyAmt && !q && !has(sk, P.rate) && !has(sk, P.allCustomers) && !has(sk, QWORD) && !sk.includes('kya')) {
    cmd.intent = 'payment';
    cmd.full = true;
    cmd.amount = null;
    cmd.mode = has(sk, P.upi) && has(sk, P.cash) ? null : has(sk, P.upi) ? 'upi' : has(sk, P.cash) ? 'cash' : null;
    cmd.date = findDates(sk, today, 'past').dates[0] || today;
    needCustomer();
    if (!cmd.mode) cmd.missing.push('mode');
    return cmd;
  }

  // 1. Who still owes money?
  if (has(sk, P.pending) && !findQuantity(sk)) {
    // "Ramesh ka kitna baaki hai": one customer named, so their own bill is the answer.
    if (cmd.customer && !has(sk, P.allCustomers)) { cmd.intent = 'bill'; cmd.month = billMonth(); cmd.send = false; return cmd; }
    cmd.intent = 'query_pending';
    return cmd;
  }

  // 2. Bill / parchi / receipt. "Sabka hisaab kar do", "sabko receipt bhej do": every customer at once.
  // ("Ramesh ne bill ka 500 diya" is a payment, read further down.)
  if (has(sk, P.bill) && !has(sk, P.rate) && !(q && (extraSaid || has(sk, P.comp))) && !(findAmount(sk) && (sk.includes('ne') || pastTense || has(sk, P.payment) || has(sk, MONEY_CAME)))) {
    cmd.month = billMonth();
    cmd.send = has(sk, P.send);
    if (has(sk, phrases(['final karo', 'final kar do', 'final kardo', 'final kariye', 'final kijiye', 'finalize', 'finalise', 'final karna', 'fainal karo', 'fainal kar do', 'fainal kariye'])) &&
        !has(sk, phrases(['mat', 'nahi', 'nahin', 'kya', 'did', 'do not', 'dont'])) && !has(sk, P.ask)) {
      cmd.intent = 'finalize_bill';
      cmd.month = billMonth(true);
      needCustomer();
      return cmd;
    }
    // No one named ("hisaab kar do", "sabko receipt bhej do"): every customer. A name that is not
    // on the list ("Mohit ko receipt bhejo") is asked about instead.
    if (!cmd.customer && !cmd.candidates.length && !cmd.heardName) {
      cmd.intent = has(sk, REMIND) ? 'query_pending' : 'bill_all';
      return cmd;
    }
    cmd.intent = 'bill';
    needCustomer();
    return cmd;
  }

  // 2b. A question is answered from the records, never saved: "Amit ne last payment kab kiya",
  // "Amit subah leta hai ya shaam", "kaun kaun band hai", "kal kiski chhutti hai".
  if (asking && !anyAmt && !q && !isAddCustomer(sk)) {
    const when = findDates(sk, today, pastTense ? 'past' : 'future');
    const day = when.dates[0] || when.start;
    if (named) {
      // "Ramesh ka kal skip hai kya": that customer's milk on that day.
      if (day && (has(sk, OFF_WORDS) || has(sk, MILK_TALK) || slot)) { cmd.intent = 'query_delivery'; cmd.date = day; cmd.slot = null; needCustomer(); return cmd; }
      // "Amit se kitna lena hai", "Amit ka kitna hua": what they owe.
      if (has(sk, OWE_Q) && !has(sk, MILK_TALK)) { cmd.intent = 'bill'; cmd.month = billMonth(); cmd.send = false; needCustomer(); return cmd; }
      cmd.intent = 'query_customer';
      needCustomer();
      return cmd;
    }
    if (has(sk, OFF_WORDS)) {
      if (day) { cmd.intent = 'query_delivery'; cmd.date = day; cmd.slot = slot; return cmd; }
      cmd.intent = 'query_customers';
      cmd.filter = 'stopped';
      cmd.slot = null;
      cmd.names = true;
      return cmd;
    }
  }

  // 3. New customer. Also a name not on the list, said with milk, a time and a rate, and words like
  // "naye aaye hain" or "doodh dena shuru karo": "Gopal bhaiya naye aaye hain, 2 litre subah, 60 wala".
  const leadName = !NOT_A_NAME.has(sk[0]) && /^[a-z]{3,}$/.test(sk[0]) ? nameAt(raw, sk, 0, 1) : null;
  const rateSaid = has(sk, P.rate) || [findAmount(sk, { exclude: q ? Array.from({ length: q.len }, (_, k) => q.index + k) : [] })].some((a) => a && a.amount >= 20 && a.amount <= 200);
  const arrived = q && (slot || rateSaid) ? arrivedName(raw, sk, customers) : null;
  const newHere = q && (slot || rateSaid) && (arrived || (!cmd.customer && !cmd.candidates.length && has(sk, NEW_HERE) && (cmd.heardName || leadName)));
  if (isAddCustomer(sk) || newHere) {
    cmd.intent = 'add_customer';
    cmd.customer = null;
    cmd.candidates = [];
    cmd.name = guessNewName(raw, sk) || arrived || cmd.heardName || leadName;
    delete cmd.heardName;
    // Devanagari comes back as "Gopaal Sharmaa"; write it the way people spell it.
    if (cmd.name && /[\u0900-\u097F]/.test(text)) cmd.name = cmd.name.replace(/aa/g, 'a').replace(/ee/g, 'i').replace(/oo/g, 'u');
    cmd.qty = q?.qty ?? null;
    cmd.slot = slot;
    const ri = sk.findIndex((w) => has([w], P.rate));
    // "25 November se ... 60 rupaye": 25 is the first day, never the rate.
    const exclude = sk.flatMap((w, i) => {
      const dayOrOffset = MONTH_SKEL.has(sk[i + 1]) || (MONTH_SKEL.has(sk[i - 1]) && numAt(sk, i) <= 31)
        || /^(tari|din$|days?$|haft|weeks?$)/.test(sk[i + 1] || '');
      return dayOrOffset || /^\d{4}$/.test(w) ? [i] : [];
    });
    if (q) exclude.push(...Array.from({ length: q.len }, (_, k) => q.index + k));
    const amt = (ri >= 0 && numAt(sk, ri + 1) !== null ? { amount: numAt(sk, ri + 1) } : null)
      || findAmount(sk, { exclude });
    cmd.rate = amt && amt.amount >= 20 && amt.amount <= 200 ? amt.amount : null;
    const phone = raw.join('').match(/\d{10}/);
    cmd.phone = phone ? phone[0] : null;
    cmd.start_date = firstDeliveryDate(sk, today, today);
    if (!cmd.name) cmd.missing.push('name');
    if (cmd.qty == null) cmd.missing.push('qty');
    if (!cmd.slot) cmd.missing.push('slot');
    if (cmd.rate == null) cmd.missing.push('rate');
    if (!cmd.start_date) cmd.missing.push('start_date');
    return cmd;
  }

  // 4. Rate change. "Kis kis ka rate 60 se zyada hai?" asks, it does not change anything.
  if (has(sk, P.rate) && !(asking && !has(sk, P.change))) {
    cmd.intent = 'rate';
    const d = findDates(sk, today, 'future');
    const dateIdx = explicitDates(sk, today, 'future').map((e) => e.index);
    let amt = findAmount(sk, { exclude: dateIdx });
    if (amt && sk[amt.index + amt.len] === 'se') {
      const after = findAmount(sk, { exclude: [...dateIdx, ...Array.from({ length: amt.index + amt.len + 1 }, (_, k) => k)] });
      if (after) amt = after;
    }
    cmd.rate = amt ? amt.amount : null;
    // "agle mahine se" / "next month": the 1st of next month.
    const nextMonth = has(sk, phrases(['agle mahine', 'agale mahine', 'next month', 'naye mahine'])) ? `${monthOf(addDays(`${monthOf(today)}-28`, 5))}-01` : null;
    cmd.effective_from = d.start || d.dates[0] || nextMonth;
    cmd.all = has(sk, P.allCustomers);
    if (cmd.all) { cmd.customer = null; cmd.candidates = []; } else needCustomer();
    if (cmd.rate == null) cmd.missing.push('rate');
    if (!cmd.effective_from) cmd.missing.push('effective_from');
    return cmd;
  }

  // 5. Payment
  const amt = findAmount(sk, { exclude: [...(q ? Array.from({ length: q.len }, (_, k) => q.index + k) : []), ...explicitDates(sk, today, 'past').map((e) => e.index)] });
  const paidForMilk = q && has(sk, P.payment) && pastTense && !extraSaid && !has(sk, P.comp);
  // "Ramesh ke 500 aaye": money came in. (Not in pastVerb: "mehmaan aaye hain" is about today.)
  const moneyCame = has(sk, MONEY_CAME);
  if (amt && ((!q && (has(sk, P.payment) || ((pastTense || moneyCame) && amt.amount >= 50))) || paidForMilk)) {
    cmd.intent = 'payment';
    cmd.amount = amt.amount;
    cmd.mode = has(sk, P.upi) && has(sk, P.cash) ? null : has(sk, P.upi) ? 'upi' : has(sk, P.cash) ? 'cash' : null; // both said: ask
    const d = findDates(sk, today, 'past');
    cmd.date = d.dates[0] || today;
    needCustomer();
    if (!cmd.mode) cmd.missing.push('mode');
    return cmd;
  }

  // 5a. "Amit ne UPI se paise bheje": a payment without the amount. Ask for it.
  if (!amt && !q && pastTense && has(sk, P.payment) && !has(sk, P.bill) && (cmd.customer || cmd.candidates.length || cmd.heardName || sk.includes('ne'))) {
    cmd.intent = 'payment';
    cmd.amount = null;
    cmd.mode = has(sk, P.upi) && has(sk, P.cash) ? null : has(sk, P.upi) ? 'upi' : has(sk, P.cash) ? 'cash' : null;
    const d = findDates(sk, today, 'past');
    cmd.date = d.dates[0] || today;
    needCustomer();
    cmd.missing.push('amount');
    if (!cmd.mode) cmd.missing.push('mode');
    return cmd;
  }

  // 5b. "Ramesh ka skip hata do", "kal se phir se shuru karo": take back stops already recorded.
  if (has(sk, P.resume)) {
    resumeCommand(cmd, sk, today, q);
    needCustomer();
    return cmd;
  }

  // 6. Milk not received
  if (has(sk, P.notReceived)) {
    cmd.intent = 'not_received';
    const d = findDates(sk, today, 'past');
    cmd.dates = d.dates.length ? d.dates : [today];
    cmd.qty = q?.qty ?? null; // null = the scheduled quantity for that day
    needCustomer();
    return cmd;
  }

  // 7. Skip
  const milkNotGiven = has(sk, P.notGiven) && has(sk, phrases(['doodh', 'dudh', 'milk'])) && !has(sk, P.payment) && !sk.includes('ne');
  const awaySaid = has(sk, P.away) && !(slotWords.some((x) => x.s === 'morning') && slotWords.some((x) => x.s === 'evening'));
  if ((has(sk, P.skip) || milkNotGiven || awaySaid) && !(q && extraSaid)) {
    cmd.intent = 'skip';
    const d = findDates(sk, today, pastTense ? 'past' : 'future');
    cmd.dates = d.dates;
    needCustomer();
    // "Hamesha ke liye doodh mat dena", "ab se band": no milk until the family says so.
    if (has(sk, STOP_ONGOING) && !d.days && !d.end) {
      cmd.intent = 'stop';
      cmd.from = d.start || d.dates[0] || today;
      cmd.leaving = false;
      delete cmd.dates;
      return cmd;
    }
    if (d.needsStart) { cmd.days = d.days; cmd.missing.push('start_date'); }
    // "Kal se doodh mat dena": from a day, for how long is not said. Ask.
    else if (!cmd.dates.length && d.start) { cmd.effective_from = d.start; cmd.missing.push('duration'); }
    else if (!cmd.dates.length) cmd.missing.push('dates');
    return cmd;
  }

  // 8. Extra milk (paid vs compensation)
  if (q && extraSaid) {
    cmd.intent = 'extra';
    cmd.qty = q.qty;
    const d = findDates(sk, today, pastTense ? 'past' : 'future');
    cmd.dates = d.dates.length ? d.dates : [today];
    cmd.delivered = pastTense;
    cmd.purpose = has(sk, P.comp) ? 'compensation' : has(sk, P.paid) ? 'paid' : null;
    needCustomer();
    if (!cmd.purpose) cmd.missing.push('purpose');
    if (q.fractionWord === skel('paav') && !has(sk, phrases(['litre', 'liter', 'ltr']))) cmd.confirmPaav = true;
    return cmd;
  }

  // 9. Compensation given without the word "extra": "Ramesh ko aadha litre compensation diya"
  if (q && has(sk, P.comp)) {
    cmd.intent = 'extra';
    cmd.qty = q.qty;
    cmd.purpose = 'compensation';
    const d = findDates(sk, today, pastTense ? 'past' : 'future');
    cmd.dates = d.dates.length ? d.dates : [today];
    cmd.delivered = pastTense;
    needCustomer();
    return cmd;
  }

  // 10. Quantity change (temporary or ongoing)
  if (q) {
    const d = findDates(sk, today, 'future');
    cmd.qty = q.qty;
    cmd.slot = slot;
    needCustomer();
    if (has(sk, P.ongoing) && !d.days) {
      cmd.intent = 'ongoing_qty';
      cmd.effective_from = d.start || d.dates[0] || today;
    } else if (d.dates.length > 0 && (d.days || d.end || (d.dates.length >= 1 && !d.start))) {
      cmd.intent = 'temp_qty';
      cmd.dates = d.dates;
    } else if (d.start) {
      // "Aaj se 1 litre kar do" – duration not said. Ask (PRD §7, §20).
      cmd.intent = 'qty_change';
      cmd.effective_from = d.start;
      cmd.missing.push('duration');
    } else if (d.needsStart) {
      cmd.intent = 'temp_qty';
      cmd.days = d.days;
      cmd.dates = [];
      cmd.missing.push('start_date');
    } else {
      cmd.intent = 'qty_change';
      cmd.effective_from = today;
      cmd.missing.push('duration');
    }
    if (q.fractionWord === skel('paav')) cmd.confirmPaav = true;
    if (has(sk, P.less)) { cmd.qtyDelta = -q.qty; cmd.qty = null; cmd.confirmPaav = false; cmd.missing.push('qty'); }
    return cmd;
  }

  // 11. Timing change (morning ↔ evening)
  if (slot) {
    const d = findDates(sk, today, 'future');
    cmd.slot = slot;
    needCustomer();
    if (has(sk, P.ongoing) && !d.days) {
      cmd.intent = 'ongoing_slot';
      cmd.effective_from = d.start || d.dates[0] || today;
    } else {
      cmd.intent = 'slot_change';
      cmd.dates = d.dates;
      // "Kal se shaam ko dena": from a day, for how long is not said. Ask.
      if (!cmd.dates.length && d.start) { cmd.effective_from = d.start; cmd.missing.push('duration'); }
      else if (!cmd.dates.length) cmd.missing.push(d.needsStart ? 'start_date' : 'dates');
      if (d.needsStart) cmd.days = d.days;
    }
    return cmd;
  }

  return cmd;
}

/* ---------------- Spoken answers to a clarifying question ---------------- */

// Resolve a short spoken reply ("compensation", "cash", "kal se", "Ramesh") to a value
// for the field being asked about. Returns null when unsure so the UI asks again.
export function resolveSpoken(field, text, { customers = [], today, options = [] } = {}) {
  const { sk } = normalise(text);
  if (!sk.length) return null;
  const j = (list) => has(sk, phrases(list));
  switch (field) {
    case 'customer': return matchCustomer(sk, customers).customer?.id ?? null;
    case 'purpose':
      if (has(sk, P.comp)) return 'compensation';
      if (has(sk, P.paid) || j(['paise', 'paisa', 'paid extra', 'pedh', 'ped'])) return 'paid';
      return null;
    case 'mode':
      if (has(sk, P.upi)) return 'upi';
      if (has(sk, P.cash)) return 'cash';
      return null;
    case 'slot':
      if (has(sk, P.evening)) return 'evening';
      if (has(sk, P.morning)) return 'morning';
      return null;
    case 'duration': {
      if (has(sk, P.ongoing) || j(['hamesha', 'humesha', 'ongoing', 'always', 'jab tak', 'pata nahi', 'bata denge', 'bolenge', 'batayenge', 'aage ke liye'])) return 'ongoing';
      const d = findDates(sk, today, 'future');
      if (d.days) return String(d.days);
      const n = numAt(sk, 0);
      return n ? String(n) : null;
    }
    case 'start_date': return firstDeliveryDate(sk, today);
    case 'dates': case 'effective_from': {
      const d = findDates(sk, today, 'future');
      if (j(['agle mahine', 'next month'])) return `${monthOf(addDays(`${monthOf(today)}-28`, 5))}-01`;
      return d.start || d.dates[0] || null;
    }
    case 'qty': {
      const q = findQuantity(sk);
      if (q) return q.qty;
      if (j(['haan', 'han', 'ha', 'yes', 'sahi', 'thik', 'ok'])) return options[0]?.value ?? null;
      const n = numAt(sk, 0);
      return n ?? null;
    }
    case 'amount': case 'rate': {
      const a = findAmount(sk);
      return a ? a.amount : (numAt(sk, 0) ?? null);
    }
    case 'name': return text.trim().replace(/^\p{L}/u, (c) => c.toUpperCase());
    case 'phone': {
      const digits = normalise(text).raw.map((w, i) => (/^\d+$/.test(w) ? w : NUM_SKEL.has(sk[i]) && NUM_SKEL.get(sk[i]) < 10 ? String(NUM_SKEL.get(sk[i])) : '')).join('');
      return /^\d{10}$/.test(digits.replace(/^(91|0)(?=\d{10}$)/, '')) ? digits.slice(-10) : null;
    }
    default: return null;
  }
}
