# The agents

DairySathi's conversation is run by a small team of Sarvam AI agents. **Agents talk, rules decide:**
every line an agent writes is read again by the same rules as a typed sentence, may only use names and
numbers the family said, and nothing is saved without the read-back and "haan". Without
`SARVAM_API_KEY` none of them runs and the app works on its rules alone.

| Agent | Folder | Job |
|---|---|---|
| Sathi | `sathi/` | Lead. Runs the conversation: follow-ups, pronouns, corrections, small talk, one question back |
| Khata specialist | `khata/` | Rewrites a sentence about customers or the Bazaar into one the rules read |
| Records | `records/` | Answers a question no sentence covers, from this dairy's records only |
| Business specialist | `business/` | Vendors and bulk milk |
| App specialist | `app/` | Pages, settings, summary, help, closing the month |
| Answer helper | `answer/` | A loose reply to one of the app's questions, as a plain value |
| Narrator | `narrator/` | Says the answer to a question in natural words, from the rows the rules read out of the database |
| Negotiator | `negotiator/` | Tells each shop owner about a Doodh Bazaar deal Sathi bargained for them; the rates come from `bazaar-deals.js` |
| Speaker | `speaker/` | Every reply and screen word in the family's language |

## The agent pipeline (`AGENT_PIPELINE=agents`)

```
speech ─▶ Saaras STT ─▶ Sathi (preprocess, on Hermes) ─▶ rules read the database ─▶ Narrator (answer from those rows)
       ─▶ Speaker (family's language) ─▶ Bulbul TTS
```

With the default `rules`, a sentence the rules read alone skips the agents and is answered with the rules' own
words. With `agents`, every sentence is heard by Sathi first, and every read-only answer (bill, dues,
deliveries, customers, vendors, business totals, the day's summary) is said by the Narrator. A save is still
read back by the rules, word for word, and waits for "haan". The Narrator gets the rules' own answer and the
rows behind it, without phones, ids, links or tokens (`factsOf` in `../conductor.js`); a line with a figure or
a name that is not in those rows is not said. Sathi may not chat back to a sentence the rules can read, or
chat a figure nobody said. Any agent that is slow, silent or fails a check: the rules' own words go instead.

## One agent, one folder

```
sathi/
  agent.json      who it is: title, role, when it is called, model, temperature, token limit,
                  output (json or line), the checks its output must pass, what it may remember,
                  and which agents it hands work to
  system.md       its instructions (the system prompt). {{slots}} are filled by the code
  user.md         how each request is put to it (the user prompt)
  examples.json   worked examples, sent as earlier turns (few-shot)
```

A line of `system.md` or `user.md` that is only a slot left empty is dropped, so optional parts
("Waiting for haan: …") disappear when there is nothing to say. `loader.js` reads the folders.

## Checks (scripts)

`checks.js` holds the checks an agent's output must pass before anything uses it. `agent.json` names them:

- `roman-only`: a line for the rules is in Roman letters
- `numbers-said`: every number was said by the family in this conversation (digits, Hindi or English words)
- `names-said`: every customer or vendor named was named by the family, in any script or by a remembered nickname
- `rules-read`: the rules can read the line
- `keeps-numbers`, `keeps-slots`: a translation keeps every figure and {slot}
- `in-language`: a translation into a language with its own script is written in it, not left in Hinglish
- `numbers-in-records`: an answer from the records uses only figures in the records or the question
- `names-in-records`: an answer from the records names only customers and vendors in the records or the question

## Memory

`memory.js`, in each dairy's own book:

- **Conversation**: the last four turns, sent by the phone with every sentence; not stored.
- **Nicknames**: what this family calls someone ("సురేష్ గారు" = Suresh Yadav). Learned only when a save the
  family confirmed with "haan" used it. Sathi and the answer helper are told them, the speech recogniser
  gets them as hints, and a remembered nickname settles a reply with no AI call. Shown, and forgettable,
  in the Family log's Agents panel (`GET /api/agents`, `POST /api/agents/forget`).
- **Translations**: the Speaker's, on disk per language (`../i18n.js`).

## Changing an agent

1. Edit its `system.md`, `user.md` or `examples.json`. Keep every rule about numbers and names.
2. `npm test`: the forms, checks and agent folders are tested with a stand-in Sarvam.
3. `npm run agents:check`: a few real conversations and translations with your key (never printed).
