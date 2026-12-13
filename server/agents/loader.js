// Reads one agent's definition from its folder:
//
//   server/agents/<name>/agent.json    who it is: role, model, temperature, token limit, the checks its
//                                      output must pass, what it may remember, whom it hands work to
//   server/agents/<name>/system.md     its instructions (the system prompt), with {{slots}}
//   server/agents/<name>/user.md       how each request is put to it (the user prompt), with {{slots}}
//   server/agents/<name>/examples.json worked examples, sent as earlier turns (few-shot)
//
// {{slot}} is filled from the values given. A line that is only a slot left empty is dropped, so
// optional parts of a prompt ("Waiting for haan: …") simply disappear.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const cache = new Map();

export function render(template, values = {}) {
  return template
    .split('\n')
    .filter((line) => { const m = /^\s*\{\{(\w+)\}\}\s*$/.exec(line); return !m || String(values[m[1]] ?? '').trim(); })
    .join('\n')
    .replace(/\{\{(\w+)\}\}/g, (_m, k) => String(values[k] ?? ''))
    .trim();
}

export function loadAgent(name) {
  if (cache.has(name)) return cache.get(name);
  const dir = path.join(HERE, name);
  const read = (f) => (existsSync(path.join(dir, f)) ? readFileSync(path.join(dir, f), 'utf8') : null);
  const config = JSON.parse(read('agent.json'));
  const agent = {
    ...config,
    name,
    systemTemplate: read('system.md') || '',
    userTemplate: read('user.md') || '{{said}}',
    examples: JSON.parse(read('examples.json') || '[]'),
    system: (values) => render(agent.systemTemplate, values),
    user: (values) => render(agent.userTemplate, values),
  };
  cache.set(name, agent);
  return agent;
}

// The order the Agents panel shows them in: the lead first, then the order work is handed on.
const ORDER = ['sathi', 'khata', 'records', 'business', 'app', 'answer', 'narrator', 'negotiator', 'speaker'];
/** Every agent in the team, for the Agents panel and the docs. */
export const listAgents = () => readdirSync(HERE, { withFileTypes: true })
  .filter((d) => d.isDirectory() && existsSync(path.join(HERE, d.name, 'agent.json')))
  .map((d) => loadAgent(d.name))
  .sort((a, b) => (ORDER.indexOf(a.name) + 1 || 99) - (ORDER.indexOf(b.name) + 1 || 99));
