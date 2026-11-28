// Optional Sarvam AI backup for sentences the rules do not understand.
//
// Sarvam does not decide anything. It only restates what the person said in the plain Hinglish
// the rules already understand ("Ramesh ji ke ghar kal koi nahi hoga" → "Ramesh ko kal doodh mat
// dena"). The rules then read the name, dates and amounts as usual, the family hears the
// read-back, and nothing is saved without their "haan". A restatement that adds a number the
// person never said is refused.
//
// Without SARVAM_API_KEY this module is off and the app works exactly as before.
import { SarvamAIClient } from 'sarvamai';
import { spokenNumbers } from './parser.js';

// Letters from Indian scripts (Devanagari to Malayalam, U+0900–U+0D7F) in a reply mean it is not Roman Hinglish.
const NOT_ROMAN = /[\u0900-\u0D7F]/;
const MODEL = 'sarvam-105b-conversations'; // the dialogue model: no reasoning step, answers in well under a second

// Every form the rules read, one per database action. Each example must parse to its intent with
// <Naam> filled in (test/ai-forms.test.js checks this), so whatever Sarvam picks, the rules can read it.
export const FORMS = [
  // Delivery: add, change and take back
  ['Stop milk', 'skip', ['<Naam> ko kal doodh mat dena', '<Naam> ko 13 se 15 tak doodh mat dena', '<Naam> ko agle 3 din doodh mat dena']],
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
  ['Rate change', 'rate', ['<Naam> ka rate 60 karna 1 December se']],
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
  ['Customer details', 'query_customer', ['<Naam> ka number kya hai?', '<Naam> ka rate kitna hai?']],
  // Reading: bills, receipts, questions
  ['Bill / dues', 'bill', ['<Naam> ka bill dikhao', '<Naam> ko receipt bhej do']],
  ['Everyone\'s bills', 'bill_all', ['Sabka hisaab kar do', 'Sabko receipt bhej do']],
  ['Who owes', 'query_pending', ['Kiska payment pending hai?']],
  ['Milk and money', 'query_delivery', ['Kal kitna doodh jaana hai?', 'Is mahine <Naam> ko kitna doodh gaya?', 'Is mahine kitna paisa aaya?']],
];

const PATTERNS = `Rewrite into ONE of these forms (Roman Hinglish). <Naam> is the customer's name.
${FORMS.map(([label, , ex]) => `- ${`${label}:`.padEnd(27)}${ex.map((e) => `"${e}"`).join(' | ')}`).join('\n')}`;

const RULES = `You turn what a dairy family member said into one short instruction for their milk-delivery app.
They may speak any Indian language (Hindi, English, Marathi, Gujarati, Punjabi, Bengali, Odia, Tamil, Telugu, Kannada, Malayalam...) in any script. Always answer in Roman Hinglish (English letters only), never in the script they used.
${PATTERNS}

Rules:
- Copy every number exactly as it was said: keep digits as digits and Hindi/English number words (aadha, dedh, do, teen, paanch sau, hazaar) as words. A number word in another language becomes digits. Never add, change, double or calculate a number.
- Keep time words, written in Hindi: aaj, kal, parso, somvar, "agle 3 din", "13 tareekh", "1 December se", "agle mahine se" (day after tomorrow in any language is "parso").
- If something (name, date, amount) was not said, leave it out. The app will ask.
- "chhod do / chhodna / roko / band / cancel / mat bhejna / zarurat nahi" about milk for some days means STOP milk, never "skip hata do".
- A customer who no longer wants milk at all (moved away, stopped for good, "ab nahi lenge") is "<Naam> ne doodh lena band kar diya". One who was removed and wants milk again is "<Naam> ko wapas jodo".
- Taking back or deleting an entry already made (galti, galat, hata do, mita do, cancel) uses the Cancel forms, with the amount or date they said; their own last entry is "abhi wala wapas lo".
- A wrong amount or cash/UPI on a payment already made is "Correct a payment".
- Someone new who wants milk (naye aaye hain, naya ghar, doodh shuru karna hai) is a New customer, even when the name is not in the known list.
- Use the customer's name as said, without ji, bhaiya, didi, aunty, sahab; if it clearly means one of the known customers, use that name.
- Only the first instruction if there are several.
- If it is not about milk delivery, customers, payments, bills or fixing an entry, or you are unsure, reply exactly: UNKNOWN
Reply with the single rewritten line only. No quotes, no explanation.`;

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
  ['Suresh ji ko kal se double doodh chahiye', 'UNKNOWN'],
  ['आज मौसम अच्छा है', 'UNKNOWN'],
  ['রমেশকে কাল দুধ দিও না', 'Ramesh ko kal doodh mat dena'],
];

/** Returns null when no key is set, so callers can say "key not set". */
export function createRephraser({
  apiKey = process.env.SARVAM_API_KEY,
  dailyLimit = Number(process.env.AI_DAILY_LIMIT) || 200,
  timeoutInSeconds = 6,
  model = MODEL,
  client,
} = {}) {
  if (!apiKey && !client) return null;
  const sarvam = client || new SarvamAIClient({ apiSubscriptionKey: apiKey });
  const cache = new Map();
  const usage = { calls: 0, input: 0, output: 0 }; // tokens since start, for the cost estimate
  let day = '';
  let used = 0;

  async function rephrase(text, { customers = [], today }) {
    const key = text.toLowerCase();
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
      const res = await sarvam.chat.completions({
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
      console.warn(`Sarvam AI unavailable: ${e?.statusCode || ''} ${e?.message || e}`.trim());
      return { status: 'unavailable' }; // not cached: the next try may work
    }

    let out;
    if (!line || /^unknown\b/i.test(line) || NOT_ROMAN.test(line)) out = { status: 'not-understood' };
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

  rephrase.model = model;
  rephrase.usage = usage;
  rephrase.today = () => ({ used, dailyLimit });
  return rephrase;
}
