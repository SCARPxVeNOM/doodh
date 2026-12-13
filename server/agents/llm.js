// Where the agents' words come from. One `chat(messages, { maxTokens })` for every agent, with two
// providers tried in order:
//
//   hermes   Hermes Agent's OpenAI-compatible API (a dedicated "dairysathi" profile on this computer),
//            signed in with the ChatGPT / Codex plan. Used only when AGENT_PROVIDER=hermes.
//   sarvam   Sarvam AI (sarvam-105b-conversations) with SARVAM_API_KEY. The fallback, and the only
//            provider on a server without Hermes.
//
// Safety: Hermes is an agent with tools (terminal, files, web). The words sent to it include what
// customers and other shops said, so a sentence could try to make it run something. The app uses
// Hermes only after its API reports that no tool is switched on for it (GET /v1/toolsets), checked
// on first use and every ten minutes; otherwise every call goes to Sarvam and the reason is logged.
// The profile is set up that way by scripts/hermes-dairysathi.command.
import { SarvamAIClient } from 'sarvamai';

const SARVAM_MODEL = 'sarvam-105b-conversations';
const RECHECK_MS = 10 * 60_000;
const RETRY_UNREACHABLE_MS = 60_000; // Hermes not answering at all: try again soon, it may just be starting

/**
 * Every tool name in a /v1/toolsets answer that is switched on. Hermes lists every toolset it knows, each
 * with "enabled": true or false; one marked false is off. A toolset that does not say is counted as on.
 */
export function toolsIn(body) {
  const names = [];
  const walk = (o) => {
    if (Array.isArray(o)) o.forEach(walk);
    else if (o && typeof o === 'object') {
      if (o.enabled === false || o.enabled === 'false') return;
      for (const [k, v] of Object.entries(o)) {
        if (k === 'tools' && Array.isArray(v)) v.forEach((t) => names.push(typeof t === 'string' ? t : t?.name || JSON.stringify(t)));
        else walk(v);
      }
    }
  };
  walk(body);
  return names;
}

export function createHermes({
  url = process.env.HERMES_API_URL || 'http://127.0.0.1:8642/p/dairysathi/v1', key = process.env.HERMES_API_KEY, model = process.env.HERMES_MODEL || 'dairysathi',
  timeoutMs = Number(process.env.HERMES_TIMEOUT_MS) || 15_000, fetch: send = fetch, now = Date.now,
} = {}) {
  if (!key) return null;
  const base = url.replace(/\/$/, '');
  let safe = null; let checkedAt = 0; let reason = 'not checked yet'; let unreachable = false;
  const headers = { authorization: `Bearer ${key}`, 'content-type': 'application/json' };
  async function call(path, init = {}, ms = timeoutMs) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), ms);
    try {
      const res = await send(`${base}${path}`, { ...init, headers, signal: ctl.signal });
      if (!res.ok) throw new Error(`Hermes ${res.status}`);
      return await res.json();
    } finally { clearTimeout(t); }
  }
  async function check() {
    if (safe !== null && now() - checkedAt < (unreachable ? RETRY_UNREACHABLE_MS : RECHECK_MS)) return safe;
    checkedAt = now();
    const was = safe;
    unreachable = false;
    try {
      const tools = toolsIn(await call('/toolsets', {}, 5000));
      safe = tools.length === 0;
      reason = safe ? 'no tools' : `tools switched on: ${[...new Set(tools)].slice(0, 8).join(', ')}`;
    } catch (e) {
      safe = false;
      // "fetch failed": nothing listens at that address. A 404 or 401: something does, but not this profile.
      unreachable = e.name === 'AbortError' || /fetch failed|ECONNREFUSED/i.test(String(e.message) + String(e.cause?.code || ''));
      reason = unreachable ? `nothing answers at ${base} (Hermes's API server is not running; retrying every minute)`
        : /404/.test(e.message) ? `no profile at ${base} (Hermes 404: turn on gateway.multiplex_profiles)`
          : /401|403/.test(e.message) ? `Hermes refused the key for ${base}`
            : `could not check its tools (${e.message})`;
    }
    if (!safe) console.warn(`Hermes not used: ${reason}. Run scripts/hermes-dairysathi.command. Using Sarvam.`);
    else if (was !== true) console.log(`Hermes in use for the agents (${base}).`);
    return safe;
  }
  return {
    name: 'Hermes',
    model,
    status: () => ({ safe, reason }),
    check,
    async chat(messages, { maxTokens = 160, temperature = 0 } = {}) {
      if (!(await check())) return null;
      const started = now();
      const out = await call('/chat/completions', { method: 'POST', body: JSON.stringify({ model, messages, max_tokens: maxTokens, temperature, stream: false }) });
      return { text: String(out.choices?.[0]?.message?.content || '').trim(), usage: out.usage, ms: now() - started };
    },
  };
}

export function createSarvam({ apiKey = process.env.SARVAM_API_KEY, client, model = SARVAM_MODEL, timeoutInSeconds = 6 } = {}) {
  if (!apiKey && !client) return null;
  const ai = client || new SarvamAIClient({ apiSubscriptionKey: apiKey });
  return {
    name: 'Sarvam AI',
    model,
    status: () => ({ safe: true, reason: 'model only, no tools' }),
    async chat(messages, { maxTokens = 160, temperature = 0 } = {}) {
      const res = await ai.chat.completions({ model, temperature, max_tokens: maxTokens, messages }, { timeoutInSeconds, maxRetries: 0 });
      return { text: String(res.choices?.[0]?.message?.content || '').trim(), usage: res.usage };
    },
  };
}

/**
 * The providers in the order to try them. AGENT_PROVIDER=hermes puts Hermes first, with Sarvam behind
 * it when its key is set; otherwise Sarvam alone.
 */
export function createProviders({ provider = process.env.AGENT_PROVIDER || 'sarvam', sarvam, hermes } = {}) {
  const s = sarvam === undefined ? createSarvam() : sarvam;
  const h = hermes === undefined ? (provider === 'hermes' ? createHermes() : null) : hermes;
  return [h, s].filter(Boolean);
}
