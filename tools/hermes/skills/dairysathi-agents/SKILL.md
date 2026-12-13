---
name: dairysathi-agents
description: Work on DairySathi's Sarvam agents (Sathi, the specialists, the answer helper, the Speaker) - improve their prompts and examples, test them, and report what changed. Use in the dairysathi repo.
---

# DairySathi agents

You are improving the prompts of DairySathi's conversation agents. The app itself calls Sarvam at run
time; you are a developer's assistant working on the files, not part of the app.

## Where things are

- `server/agents/<name>/agent.json`, `system.md`, `user.md`, `examples.json`: one folder per agent.
  Read `server/agents/README.md` first.
- `server/agents/checks.js`: what every agent output must pass. Do not weaken a check.
- `server/ai.js` (FORMS, BAZAAR_FORMS) and `server/agents/team.js` (BUSINESS_FORMS, APP_FORMS): the
  sentences the rules read. An example you add must be one of these forms with the details filled in.

## Rules

- Agents talk, rules decide. Never add an instruction that lets an agent invent, change or calculate a
  number or a name, or save anything without the family's "haan".
- Never print, copy or commit `.env`, `keys.txt` or anything under `data/`.
- Keep prompts short: every token is sent on every call.

## Loop

1. Read the failing or weak case the developer gives you (what was said, what came back).
2. Change the smallest thing: usually one example in `examples.json`, sometimes one rule in `system.md`.
3. Run `npm test`. All tests must pass.
4. Run `npm run agents:check` (uses the developer's Sarvam key from `.env`; it never prints the key).
5. Report: what you changed, the before and after for the case, and the test result. Do not commit
   unless asked.
