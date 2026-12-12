// Optional AI backup for sentences the rules do not understand: Gemini if GEMINI_API_KEY is set,
// else Sarvam AI if SARVAM_API_KEY is. One of them, never both.
//
// The AI does not decide anything. It only restates what the person said in the plain Hinglish
// the rules already understand ("Ramesh ji ke ghar kal koi nahi hoga" → "Ramesh ko kal doodh mat
// dena"). The rules then read the name, dates and amounts as usual, the family hears the
// read-back, and nothing is saved without their "haan". A restatement that adds a number the
// person never said is refused.
//
// A question that none of the forms covers ("sabse purana grahak kaun hai?") gets a second call:
// the AI answers it from a short summary of the records. Questions only, never a save, and an
// answer with a number that is not in the records or the question is refused.
//
// Without a key this module is off and the app works on its rules.
import { SarvamAIClient } from 'sarvamai';
import { createGemini } from './gemini.js';
import { spokenNumbers } from './parser.js';

// Letters from Indian scripts (Devanagari to Malayalam, U+0900–U+0D7F) in a reply mean it is not Roman Hinglish.
const NOT_ROMAN = /[\u0900-\u0D7F]/;
const PROVIDERS = {
  gemini: { name: 'Gemini', key: 'GEMINI_API_KEY', model: 'gemini-3.5-flash-lite', connect: (apiKey) => createGemini({ apiKey }) },
  // The dialogue model: no reasoning step, answers in well under a second.
  sarvam: { name: 'Sarvam AI', key: 'SARVAM_API_KEY', model: 'sarvam-105b-conversations', connect: (apiKey) => new SarvamAIClient({ apiSubscriptionKey: apiKey }) },
};

// Every form the rules read, one per database action. Each example must parse to its intent with
// <Naam> filled in (test/ai-forms.test.js checks this), so whatever the AI picks, the rules can read it.
export const FORMS = [
  // Delivery: add, change and take back
  ['Stop milk', 'skip', ['<Naam> ko kal doodh mat dena', '<Naam> ko 13 se 15 tak doodh mat dena', '<Naam> ko agle 3 din doodh mat dena', '<Naam> ko kal se hafte bhar doodh mat dena']],
  ['Take a stop back', 'resume', ['<Naam> ka kal wala skip hata do']],
  ['Extra milk', 'extra', ['<Naam> ko kal 1 litre extra dena']],
  ['Only that day', 'temp_qty', ['<Naam> ko kal 3 litre dena']],
  ['New daily amount', 'ongoing_qty', ['<Naam> ko 1 December se roz 2 litre dena']],
  ['Less than usual', 'temp_qty', ['<Naam> ko kal aadha litre kam dena']],
  ['Morning/evening', 'slot_change', ['<Naam> ko kal subah dena']],
  ['Morning/evening from now', 'ongoing_slot', ['<Naam> ko ab se shaam ko dena']],
  ['Milk not reached', 'not_received', ['<Naam> ko aaj doodh nahi mila']],
  // Money
  ['Payment received', 'payment', ['<Naam> ne 500 cash diye', '<Naam> ne 500 UPI kiye', '<Naam> ne 500 diye 3 tareekh ko']],
  ['Paid everything due', 'payment', ['<Naam> ka poora hisaab clear ho gaya']],
  ['Rate change', 'rate', ['<Naam> ka rate 60 karna 1 December se', '<Naam> ka rate 60 karna agle mahine se']],
  ['Correct a payment', 'fix_payment', ['<Naam> ka 400 wala payment 450 tha', '<Naam> ka payment UPI nahi cash tha']],
  // Cancel or take back something already saved
  ['Cancel a payment', 'cancel', ['<Naam> ka 700 wala payment cancel karo']],
  ['Cancel an extra', 'cancel', ['<Naam> ko 14 December ko extra mat dena']],
  ['Cancel a change', 'cancel', ['<Naam> ka 15 December wala badlav hata do']],
  ['Cancel a rate', 'cancel', ['<Naam> ka 64 wala rate hata do']],
  ['Cancel "not reached"', 'cancel', ['<Naam> ka kal ka nahi mila wala hata do']],
  ['Take back the last save', 'undo_last', ['abhi wala wapas lo']],
  // Customers
  ['New customer', 'add_customer', ['Grahak add karo naam <Naam>, 1 litre subah, 60 rupaye litre']],
  ['Customer leaves for good', 'stop', ['<Naam> ne doodh lena band kar diya']],
  ['Customer comes back', 'restart', ['<Naam> ko wapas jodo']],
  ['Phone change', 'update_customer', ['<Naam> ka phone number 9876501234 hai']],
  ['Name change', 'update_customer', ['<Naam> ka naam badal ke <Naya naam> kar do']],
  ['Customer details', 'query_customer', ['<Naam> ka number kya hai?', '<Naam> ka rate kitna hai?', '<Naam> ki details batao']],
  ['Customer list', 'query_customers', ['Kitne grahak hain?', 'Subah wale grahak kaun hain?', 'Shaam wale grahak kaun hain?', 'Kaun kaun band hai?']],
  ['Some customers picked out', 'query_list', ['Kis kis ka rate 60 se zyada hai?', 'Sabse purana grahak kaun hai?', 'Kaun UPI se deta hai?', 'Kisne advance diya hai?',
    'Sabse zyada doodh kaun leta hai?', 'Kiska phone number nahi hai?']],
  // Reading: bills, receipts, questions
  ['Bill / dues', 'bill', ['<Naam> ka bill dikhao', '<Naam> ko receipt bhej do']],
  ['Everyone\'s bills', 'bill_all', ['Sabka hisaab kar do', 'Sabko receipt bhej do']],
  ['Who owes', 'query_pending', ['Kiska payment pending hai?']],
  ['Milk and money', 'query_delivery', ['Kal kitna doodh jaana hai?', 'Is mahine <Naam> ko kitna doodh gaya?', 'Is mahine kitna paisa aaya?']],
];

// The Bazaar: this dairy or shop trading milk with other shops. Each example must be read by parseBazaar.
export const BAZAAR_FORMS = [
  ['Shop has milk to sell', 'bazaar_post', ['20 litre doodh bechna hai', '20 litre doodh bechna hai kal subah 8 baje tak', '10 litre gaay ka doodh bechna hai 60 rupaye litre']],
  ['Shop wants to buy milk', 'bazaar_post', ['10 litre doodh kharidna hai', '10 litre doodh kharidna hai aaj shaam tak']],
  ['I need milk: who has it', 'bazaar_find', ['Doodh kaun bech raha hai?']],
  ['I have milk: who takes it', 'bazaar_find', ['Doodh kaun kharidega?']],
  ['Shop sold / bought some', 'bazaar_pickup', ['Bazaar mein 10 litre doodh bik gaya', 'Bazaar se 10 litre doodh kharid liya']],
  ['Left in the post', 'bazaar_balance', ['Bazaar mein kitna doodh bacha hai?']],
  ['Hide, show, close a post', 'bazaar_hold', ['Post rok do', 'Post phir se chalu karo', 'Post band kar do']],
  ['Change a post', 'bazaar_edit', ['Post 30 litre kar do', 'Post ka rate 62 kar do']],
  ['Take back a Bazaar entry', 'bazaar_undo', ['Bazaar wali entry wapas lo']],
];

const listed = (forms) => forms.map(([label, , ex]) => `- ${`${label}:`.padEnd(27)}${ex.map((e) => `"${e}"`).join(' | ')}`).join('\n');
const PATTERNS = `Rewrite into ONE of these forms (Roman Hinglish). <Naam> is the customer's name.
${listed(FORMS)}
Forms for this shop trading milk with OTHER SHOPS. Never use one when a customer's name was said:
${listed(BAZAAR_FORMS)}`;

const RULES = `You turn what a dairy family member said into one short instruction for their milk-delivery app.
They may speak any Indian language (Hindi, English, Marathi, Gujarati, Punjabi, Bengali, Odia, Tamil, Telugu, Kannada, Malayalam...) in any script. Always answer in Roman Hinglish (English letters only), never in the script they used.
${PATTERNS}

Rules:
- Copy every number exactly as it was said: keep digits as digits and Hindi/English number words (aadha, dedh, do, teen, paanch sau, hazaar) as words. A number word in another language becomes digits. Never add, change, double or calculate a number.
- Keep time words, written in Hindi: aaj, kal, parso, somvar, "agle 3 din", "13 tareekh", "1 December se", "agle mahine se" (day after tomorrow in any language is "parso").
- "hafta / hafte bhar" (a week) stays in words, never 7. "agle mahine se" stays as it is, never a date.
- If something (name, date, time, amount) was not said, leave it out. The app will ask. Take only the wording from the examples, never their dates, times or numbers.
- What one customer owes or has run up, in any words, is "<Naam> ka bill dikhao".
- "chhod do / chhodna / roko / band / cancel / mat bhejna / zarurat nahi" about milk for some days means STOP milk, never "skip hata do".
- A customer who no longer wants milk at all (moved away, stopped for good, "ab nahi lenge") is "<Naam> ne doodh lena band kar diya". One who was removed and wants milk again is "<Naam> ko wapas jodo".
- Taking back or deleting an entry already made (galti, galat, hata do, mita do, cancel) uses the Cancel forms, with the amount or date they said; their own last entry is "abhi wala wapas lo".
- A wrong amount or cash/UPI on a payment already made is "Correct a payment".
- A customer who paid everything they owed (clear, settle, poora/saara baaki, chukta) is "Paid everything due", with no amount.
- How many customers, who takes milk morning or evening, whose milk is stopped: "Customer list". Morning is subah; evening or night is shaam.
- Someone new who wants milk (naye aaye hain, naya ghar, doodh shuru karna hai) is a New customer, even when the name is not in the known list.
- Use the customer's name as said, without ji, bhaiya, didi, aunty, sahab; if it clearly means one of the known customers, use that name.
- Only the first instruction if there are several.
- Milk this shop has left over, must get rid of, or is short of, with no customer named, is for the Bazaar forms.
- A condition (agar, jab tak), a maybe (shayad), a choice between two things, every other day, or "everyone except" fits none of the forms: reply exactly: UNKNOWN
- Never pick a customer for "usko", "unko" or "woh": leave the name out.
- Some other question about this dairy's own customers, milk or money that none of the forms fits (oldest customer, who has the highest rate, who paid by UPI...): reply exactly: QUESTION
- If it is not about milk delivery, customers, payments, bills or fixing an entry, or you are unsure, reply exactly: UNKNOWN
Reply with the single rewritten line only: one of the example sentences with the name, date and amount filled in, never a form's label. No quotes, no explanation.`;

const EXAMPLES = [
  ['Ramesh ji ke ghar kal koi nahi hoga', 'Ramesh ko kal doodh mat dena'],
  ['Sharma ji ne GPay kar diya aath sau', 'Sharma ne aath sau UPI kiye'],
  ['Pooja didi ka kitna bana hai abhi tak', 'Pooja ka bill dikhao'],
  ['Amit ke 700 galti se chadh gaye, wo hata do', 'Amit ka 700 wala payment cancel karo'],
  ['Verma ji ka mobile badal gaya, naya 9812345678 hai', 'Verma ka phone number 9812345678 hai'],
  ['Gupta ji shahar chhod ke chale gaye, ab doodh nahi lenge', 'Gupta ne doodh lena band kar diya'],
  ['Jo maine abhi bola wo galat tha, mita do', 'abhi wala wapas lo'],
  ['Sharma ji naye aaye hain, roz aadha litre shaam ko chahiye, 58 wala', 'Grahak add karo naam Sharma, aadha litre shaam, 58 rupaye litre'],
  ['சுரேஷ் கணக்கு எவ்வளவு ஆச்சு?', 'Suresh ka bill dikhao'],
  ['సురేష్ కి రేపు పాలు వద్దు', 'Suresh ko kal doodh mat dena'],
  ['ਅਮਿਤ ਨੇ 300 ਨਹੀਂ, 400 ਦਿੱਤੇ ਸੀ', 'Amit ka 300 wala payment 400 tha'],
  ['সুরেশ সব টাকা মিটিয়ে দিয়েছে', 'Suresh ka poora hisaab clear ho gaya'],
  ['ਕੁੱਲ ਕਿੰਨੇ ਗਾਹਕ ਹਨ?', 'Kitne grahak hain?'],
  ['कोणाकोणाचे दूध बंद आहे?', 'Kaun kaun band hai?'],
  ['ಸಂಜೆ ಯಾರಿಗೆ ಹಾಲು ಹೋಗುತ್ತದೆ?', 'Shaam wale grahak kaun hain?'],
  ['Sabse purana grahak kaun hai?', 'QUESTION'],
  ['Kis kis ka rate 60 se zyada hai?', 'QUESTION'],
  ['20 litre ka maal shaam tak nikalna hai', '20 litre doodh bechna hai shaam tak'],
  ['Halwai ka order aaya hai, 30 litre doodh kam pad raha hai', '30 litre doodh kharidna hai'],
  ['Ramesh ko tabhi dena agar woh phone kare', 'UNKNOWN'],
  ['Suresh ji ko kal se double doodh chahiye', 'UNKNOWN'],
  ['आज मौसम अच्छा है', 'UNKNOWN'],
  ['রমেশকে কাল দুধ দিও না', 'Ramesh ko kal doodh mat dena'],
];

const ANSWER_RULES = `You answer a question from a family that runs a home milk-delivery business, using ONLY the facts below (their own records).
Reply in Roman Hinglish (English letters only), in one or two short sentences, the way they talk. Name the customers you mean.
- Write every number exactly as it appears in the facts, in digits. Never add up, subtract, average or estimate. If the answer needs a figure that is not in the facts, give the names or the figures that are there instead.
- Use only what the facts say. If they do not answer the question, reply exactly: UNKNOWN
- Answer only what was asked, in as few words as it needs. Do not explain why, do not compare, do not add other figures.
- Do not offer to change anything.`;

// Numbers written in digits: "₹1,540", "6.75 litre", "12 Nov".
const digits = (s) => [...String(s).replace(/(\d),(?=\d)/g, '$1').matchAll(/\d+(?:\.\d+)?/g)].map((m) => Number(m[0]));

/** Returns null when no key is set, so callers can say "key not set". */
export function createRephraser({
  provider = process.env.GEMINI_API_KEY ? 'gemini' : 'sarvam',
  apiKey = process.env[PROVIDERS[provider].key],
  dailyLimit = Number(process.env.AI_DAILY_LIMIT) || 200,
  timeoutInSeconds = 6,
  model = PROVIDERS[provider].model,
  client,
} = {}) {
  if (!apiKey && !client) return null;
  const { name, connect } = PROVIDERS[provider];
  const ai = client || connect(apiKey);
  // A badly pasted key can be quoted back in an error: never log it.
  const failed = (e) => console.warn(`${name} unavailable: ${e?.statusCode || ''} ${apiKey && String(e?.message).includes(apiKey.trim()) ? 'the key in .env is not valid' : e?.message || e}`.trim());
  const cache = new Map();
  const usage = { calls: 0, input: 0, output: 0 }; // tokens since start, for the cost estimate
  let day = '';
  let used = 0;

  async function rephrase(text, { customers = [], today }) {
    const key = `${text.toLowerCase()}\n${customers.map((c) => c.name).join()}`; // the names shape the reply
    if (cache.has(key)) return cache.get(key);
    if (day !== today) { day = today; used = 0; }
    if (used >= dailyLimit) return { status: 'unavailable', reason: 'daily limit' };
    used++;

    const messages = [
      { role: 'system', content: `${RULES}\n\nKnown customers: ${customers.map((c) => c.name).join(', ') || 'none yet'}.` },
      ...EXAMPLES.flatMap(([q, a]) => [{ role: 'user', content: q }, { role: 'assistant', content: a }]),
      { role: 'user', content: text },
    ];
    const ask = async () => {
      const res = await ai.chat.completions({
        model,
        temperature: 0, // the same sentence gets the same restatement
        max_tokens: 80,
        messages,
      }, { timeoutInSeconds, maxRetries: 0 });
      usage.calls++;
      usage.input += res.usage?.prompt_tokens || 0;
      usage.output += res.usage?.completion_tokens || 0;
      return String(res.choices?.[0]?.message?.content || '').split('\n')[0].replace(/^["“'\s]+|["”'\s]+$/g, '').slice(0, 200);
    };
    let line;
    try {
      line = await ask();
      // Answered in the person's own script (Gujarati, Telugu...): the rules cannot read that. Ask once more.
      if (NOT_ROMAN.test(line) && used < dailyLimit) {
        used++;
        messages.push({ role: 'assistant', content: line }, { role: 'user', content: 'Same line in Roman Hinglish, English letters only, using one of the forms.' });
        line = await ask();
      }
    } catch (e) {
      failed(e);
      return { status: 'unavailable' }; // not cached: the next try may work
    }

    let out;
    if (/^question\b/i.test(line)) out = { status: 'question' };
    else if (!line || /^unknown\b/i.test(line) || NOT_ROMAN.test(line)) out = { status: 'not-understood' };
    else {
      // Every number in the restatement must be one the person said.
      const said = spokenNumbers(text);
      const added = [...spokenNumbers(line)].filter((n) => !said.has(n));
      out = added.length ? { status: 'not-understood', reason: `added ${added.join(', ')}`, refused: line } : { text: line };
    }
    if (cache.size > 300) cache.delete(cache.keys().next().value);
    cache.set(key, out);
    return out;
  }

  // A question no form covers, answered from the records. Every number in the answer must be in
  // the facts or in the question: the AI looks things up, it never works out a new figure.
  const answers = new Map();
  rephrase.answer = async (text, { facts, today }) => {
    const key = `${text.toLowerCase()}\n${facts}`;
    if (answers.has(key)) return answers.get(key);
    if (day !== today) { day = today; used = 0; }
    if (used >= dailyLimit) return { status: 'unavailable', reason: 'daily limit' };
    used++;
    let line;
    try {
      const res = await ai.chat.completions({
        model,
        temperature: 0,
        max_tokens: 160,
        messages: [
          { role: 'system', content: `${ANSWER_RULES}\n\nFacts:\n${facts}` },
          { role: 'user', content: text },
        ],
      }, { timeoutInSeconds, maxRetries: 0 });
      usage.calls++;
      usage.input += res.usage?.prompt_tokens || 0;
      usage.output += res.usage?.completion_tokens || 0;
      line = String(res.choices?.[0]?.message?.content || '').replace(/\s+/g, ' ').trim().replace(/^["“']+|["”']+$/g, '').slice(0, 400);
    } catch (e) {
      failed(e);
      return { status: 'unavailable' };
    }
    let out;
    if (!line || /^unknown\b/i.test(line) || NOT_ROMAN.test(line)) out = { status: 'not-understood' };
    else {
      const allowed = new Set([...digits(facts), ...digits(text), ...spokenNumbers(text)]);
      const added = [...new Set([...digits(line), ...spokenNumbers(line)])].filter((n) => !allowed.has(n));
      out = added.length ? { status: 'not-understood', reason: `added ${added.join(', ')}`, refused: line } : { text: line };
    }
    if (answers.size > 100) answers.delete(answers.keys().next().value);
    answers.set(key, out);
    return out;
  };

  rephrase.provider = name;
  rephrase.model = model;
  rephrase.usage = usage;
  rephrase.today = () => ({ used, dailyLimit });
  return rephrase;
}
