// Runs the same unusual sentences through each AI whose key is set, and counts right, asked again and wrong.
// Run: npm run ai:compare   (reads GEMINI_API_KEY and SARVAM_API_KEY from .env; keys are never printed)
// The customers are invented. Put no real customer's name in ai-sentences.json.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { askAi } from '../server/ai-help.js';
import { createRephraser } from '../server/ai.js';

const SENTENCES = JSON.parse(readFileSync(new URL('./ai-sentences.json', import.meta.url), 'utf8'));
const customers = ['Ramesh Gupta', 'Amit Sharma', 'Pooja Verma', 'Suresh Negi', 'Kavita Rawat', 'Ramu'].map((name, i) => ({ id: i + 1, name }));

// 'right', 'asked' (not understood: the person says it again) or 'wrong' (a read-back they must catch).
export function mark(want, out) {
  if (out.status === 'unavailable') return 'failed';
  if (!out.command) return want ? 'asked' : 'right';
  if (!want) return 'wrong';
  const cmd = out.command.intent === 'bazaar_which' ? out.command.then : out.command;
  const got = { ...cmd, customer: cmd.customer?.name };
  if (got.intent === want.intent && Object.entries(want).every(([k, v]) => JSON.stringify(got[k]) === JSON.stringify(v))) return 'right';
  return got.intent === want.intent && !got.customer && want.customer ? 'asked' : 'wrong';
}

export async function compare(rephrase, { say = console.log, sentences = SENTENCES, wait = (ms) => new Promise((done) => setTimeout(done, ms)) } = {}) {
  const count = { right: 0, asked: 0, wrong: 0, failed: 0 };
  const times = [];
  for (const { say: text, want } of sentences) {
    let out;
    // A free key allows only a few requests a minute: wait and ask again.
    for (let tries = 0; tries < 5; tries++) {
      const started = Date.now();
      out = await askAi(text, { rephrase, customers, today: '2026-12-14', now: Date.parse('2026-12-14T04:30:00Z') });
      if (out.status !== 'unavailable') { times.push(Date.now() - started); break; }
      say('  (waiting 20 seconds for the limit)');
      await wait(20_000);
    }
    const result = mark(want, out);
    count[result]++;
    if (result !== 'right') say(`  ${result.padEnd(6)} "${text}" → ${out.command?.aiText ?? [out.status, out.refused].filter(Boolean).join(': ')}`);
  }
  times.sort((a, b) => a - b);
  say(`${rephrase.provider} (${rephrase.model}): ${count.right} right, ${count.asked} asked again, ${count.wrong} WRONG, ${count.failed} failed, of ${sentences.length}. `
    + `Middle time ${times[times.length >> 1]} ms. ${rephrase.usage.input} tokens in, ${rephrase.usage.output} out.`);
  return count;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const ready = [['gemini', process.env.GEMINI_API_KEY], ['sarvam', process.env.SARVAM_API_KEY]].filter(([, key]) => key);
  if (!ready.length) {
    console.error('Set GEMINI_API_KEY or SARVAM_API_KEY in .env (see .env.example).');
    process.exit(1);
  }
  for (const [provider] of ready) await compare(createRephraser({ provider, dailyLimit: 1000 }));
}
