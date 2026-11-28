// One call to Sarvam's chat API, to check the key in .env works.
// Run: npm run sarvam:check   (reads SARVAM_API_KEY from .env; the key is never printed)
import { SarvamAIClient } from 'sarvamai';

const apiSubscriptionKey = process.env.SARVAM_API_KEY;
if (!apiSubscriptionKey) {
  console.error('SARVAM_API_KEY is not set. Add it to .env (see .env.example).');
  process.exit(1);
}

const client = new SarvamAIClient({ apiSubscriptionKey });
const started = Date.now();
const res = await client.chat.completions({
  model: 'sarvam-105b-conversations',
  messages: [{ role: 'user', content: 'Ek line mein jawab dijiye: doodh wale ke liye "skip" ka matlab kya hota hai?' }],
  max_tokens: 120,
});
console.log(`Model: ${res.model}  (${Date.now() - started} ms)`);
console.log(`Reply: ${res.choices[0].message.content?.trim()}`);
console.log(`Tokens: ${res.usage?.prompt_tokens} in, ${res.usage?.completion_tokens} out`);
