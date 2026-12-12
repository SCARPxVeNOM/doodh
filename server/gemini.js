// Google's Gemini, behind the same small surface ai.js already uses for Sarvam AI.
// Plain fetch to the Interactions API: one request and one line of text back need no extra package.
const URL = 'https://generativelanguage.googleapis.com/v1beta/interactions';

export function createGemini({ apiKey, fetch: send = fetch }) {
  async function completions({ model, messages, max_tokens }, { timeoutInSeconds }) {
    const [system, ...turns] = messages;
    const last = turns.pop();
    // The worked examples travel as text: Gemini wants its own signed records for real earlier turns.
    const examples = turns.map((m) => `${m.role === 'user' ? 'Said' : 'Reply'}: ${m.content}`).join('\n');
    const res = await send(URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey }, // never in the address, which gets logged
      signal: AbortSignal.timeout(timeoutInSeconds * 1000),
      body: JSON.stringify({
        model,
        store: false, // Google keeps every request for up to 55 days unless told not to
        system_instruction: examples ? `${system.content}\n\nSo far:\n${examples}` : system.content,
        input: last.content,
        generation_config: { thinking_level: 'minimal', max_output_tokens: max_tokens + 200 }, // thinking counts towards the limit
      }),
    });
    if (!res.ok) throw Object.assign(new Error('Gemini refused the request'), { statusCode: res.status });
    const out = await res.json();
    // A line cut short could lose the end of an amount or a date.
    if (out.status !== 'completed') throw new Error(`Gemini stopped early: ${out.status}`);
    const content = (out.steps || []).filter((s) => s.type === 'model_output').flatMap((s) => s.content || []).map((c) => c.text || '').join('');
    return { choices: [{ message: { content } }], usage: { prompt_tokens: out.usage?.total_input_tokens, completion_tokens: out.usage?.total_output_tokens } };
  }
  return { chat: { completions } };
}
