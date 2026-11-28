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

const MODEL = 'sarvam-105b-conversations'; // the dialogue model: no reasoning step, answers in well under a second

const PATTERNS = `Rewrite into ONE of these forms (Roman Hinglish). <Naam> is the customer's name.
- Stop milk:        "<Naam> ko kal doodh mat dena" | "<Naam> ko 13 se 15 tak doodh mat dena" | "<Naam> ko agle 3 din doodh mat dena"
- Take a stop back: "<Naam> ka kal wala skip hata do"   (ONLY when they say to restart milk that was stopped)
- Extra milk:       "<Naam> ko kal 1 litre extra dena"
- Only that day:    "<Naam> ko kal 3 litre dena"
- New daily amount: "<Naam> ko 1 December se roz 2 litre dena"
- Less than usual:  "<Naam> ko kal aadha litre kam dena"
- Morning/evening:  "<Naam> ko kal subah dena" | "<Naam> ko ab se shaam ko dena"
- Rate change:      "<Naam> ka rate 60 karna 1 December se"
- Milk not reached: "<Naam> ko aaj doodh nahi mila"
- Payment received: "<Naam> ne 500 cash diye" | "<Naam> ne 500 UPI kiye" | "<Naam> ne 500 diye 3 tareekh ko"
- New customer:     "Naya grahak <Naam>, 1 litre subah, rate 60"
- Bill / dues:      "<Naam> ka bill dikhao" | "Kiska payment pending hai?"
- Questions:        "Kal kitna doodh jaana hai?" | "Is mahine <Naam> ko kitna doodh gaya?" | "Is mahine kitna paisa aaya?"`;

const RULES = `You turn what a dairy family member said into one short instruction for their milk-delivery app.
They may speak any Indian language (Hindi, English, Marathi, Gujarati, Punjabi, Bengali, Odia, Tamil, Telugu, Kannada, Malayalam...) in any script. Always answer in Roman Hinglish.
${PATTERNS}

Rules:
- Copy every number exactly as it was said: keep digits as digits and Hindi/English number words (aadha, dedh, do, teen, paanch sau, hazaar) as words. A number word in another language becomes digits. Never add, change, double or calculate a number.
- Keep time words as said: aaj, kal, parso, somvar, "agle 3 din", "13 tareekh", "1 December se", "agle mahine se".
- If something (name, date, amount) was not said, leave it out. The app will ask.
- "chhod do / chhodna / roko / band / cancel / mat bhejna / zarurat nahi" about milk means STOP milk, never "skip hata do".
- Use the customer's name as said; if it clearly means one of the known customers, use that name.
- Only the first instruction if there are several.
- If it is not about milk delivery, customers, payments or bills, or you are unsure, reply exactly: UNKNOWN
Reply with the single rewritten line only. No quotes, no explanation.`;

const EXAMPLES = [
  ['Ramesh ji ke ghar kal koi nahi hoga', 'Ramesh ko kal doodh mat dena'],
  ['Sharma ji ne GPay kar diya aath sau', 'Sharma ne aath sau UPI kiye'],
  ['Pooja didi ka kitna bana hai abhi tak', 'Pooja ka bill dikhao'],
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

    let line;
    try {
      const res = await sarvam.chat.completions({
        model,
        temperature: 0.2,
        max_tokens: 80,
        messages: [
          { role: 'system', content: `${RULES}\n\nKnown customers: ${customers.map((c) => c.name).join(', ') || 'none yet'}.` },
          ...EXAMPLES.flatMap(([q, a]) => [{ role: 'user', content: q }, { role: 'assistant', content: a }]),
          { role: 'user', content: text },
        ],
      }, { timeoutInSeconds, maxRetries: 0 });
      usage.calls++;
      usage.input += res.usage?.prompt_tokens || 0;
      usage.output += res.usage?.completion_tokens || 0;
      line = String(res.choices?.[0]?.message?.content || '').split('\n')[0].replace(/^["“'\s]+|["”'\s]+$/g, '').slice(0, 200);
    } catch (e) {
      console.warn(`Sarvam AI unavailable: ${e?.statusCode || ''} ${e?.message || e}`.trim());
      return { status: 'unavailable' }; // not cached: the next try may work
    }

    let out;
    if (!line || /^unknown\b/i.test(line)) out = { status: 'not-understood' };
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
