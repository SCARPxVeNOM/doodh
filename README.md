# BolKar DairySathi

**Bolkar delivery badlo, hisaab automatic rakho.** *Say the change; the accounts keep themselves.*

A voice-first delivery, billing and trading assistant for small family dairies in India.
Built for **Build for Bharat, Round 2**, theme *Livelihoods and small business*.

![Node 24](https://img.shields.io/badge/node-24.x-339933?logo=node.js&logoColor=white)
![React 19](https://img.shields.io/badge/react-19-61DAFB?logo=react&logoColor=black)
![SQLite](https://img.shields.io/badge/storage-SQLite-003B57?logo=sqlite&logoColor=white)
![Tests](https://img.shields.io/badge/tests-263%20passing-2ea44f)
![Languages](https://img.shields.io/badge/languages-12-orange)

**Live demo:** https://dairysathi.vercel.app (Chrome or Edge, phone or desktop)

---

## Contents

- [The problem](#the-problem)
- [What DairySathi does](#what-dairysathi-does)
- [How a spoken sentence is handled](#how-a-spoken-sentence-is-handled)
- [Quick start](#quick-start)
- [Running the agents on Hermes](#running-the-agents-on-hermes)
- [Demo script for judges](#demo-script-for-judges)
- [Safety model](#safety-model)
- [Configuration](#configuration)
- [Project layout](#project-layout)
- [Testing and checks](#testing-and-checks)
- [Production](#production)
- [Known limits](#known-limits)
- [Further reading](#further-reading)

---

## The problem

A family dairy with 30–50 regular customers runs on a notebook and memory. One customer calls to skip three days,
another wants 2 litres extra for a function, someone says the milk left outside went missing. At month end, one
person rebuilds every customer's account from scraps and types each bill into WhatsApp.

The people doing this work are often not comfortable typing. They are comfortable **speaking**.

## What DairySathi does

The family **says** the change in Hindi, Hinglish or any of 10 other Indian languages. The app reads it back, asks only
what is unclear, and saves it once they say **"haan"**. Every family phone sees it, the delivery list reflects it, and
the month's bill remembers it.

| Area | What you can do by voice |
|---|---|
| **Khata (customer book)** | Skips, extra milk, quantity and timing changes, payments (cash or UPI), rate changes, missing milk, compensation, new customers, corrections and cancellations of anything saved |
| **Questions** | "Kal kitna doodh jaana hai?", "Kiska payment pending hai?", "Ramesh ka bill dikhao", "Sabse purana grahak kaun hai?", "Aaj ka haal batao" |
| **Bills and receipts** | Month-end bills for everyone, receipt PDFs, one-tap WhatsApp messages and reminders, closing the month |
| **Business book** | Bulk milk bought from and sold to other dairies, vendor payments and balances |
| **Doodh Bazaar** | Post surplus milk or a need, find nearby sellers or buyers by distance and price, get alerts, and let **Sathi bargain** a deal that both owners confirm |
| **The whole app** | Open any page, switch language or theme, print, sign out, all by voice |
| **Customers' own app** | Households sign in, see their khata and milk calendar, and ask by voice ("kal doodh mat dena"); the doodhwala approves each request |

Every rupee is worked out by a deterministic ledger (`server/ledger.js`): effective-dated rates, no deletions (only
cancellations kept in the log), and an audit trail of who said what.

## How a spoken sentence is handled

With `AGENT_PIPELINE=agents`, every sentence is understood by an LLM agent before anything touches the database:

```mermaid
flowchart LR
    A["🎙️ Phone mic<br/>noise-aware recording"] --> B["Saaras v4<br/>speech-to-text"]
    B --> C["Sathi agent<br/>(Hermes / Sarvam)<br/>works out what was meant"]
    C --> D["Rules + SQLite<br/>check names and numbers,<br/>read or prepare the change"]
    D -->|question| E["Narrator agent<br/>answers from the rows found"]
    D -->|change| F["Read-back,<br/>waits for 'haan'"]
    E --> G["Speaker agent<br/>family's language"]
    F --> G
    G --> H["Bulbul v3<br/>text-to-speech 🔊"]
```

1. **Listen.** The phone records with echo cancellation and noise suppression. It ends the turn when the speaker stops,
   even in a noisy hall, where it measures the speaker's own voice against the crowd. **Hold the mic** to talk for as
   long as the button is held. The audio goes to Sarvam **Saaras v4**, with this dairy's customer names as hints.
2. **Understand.** **Sathi**, the lead agent, reads the sentence with the last four turns. It resolves "usko",
   "aur Suresh ka?" and corrections like "nahi, 600 the", and rewrites the sentence as one of the commands the app can
   carry out. Sathi's reading is used even when simple keyword matching would have read the sentence differently.
3. **Act.** The rules read Sathi's line and look it up in the dairy's own SQLite book. A change is prepared and read back
   word for word; nothing is saved until the family says "haan".
4. **Answer.** For a question, the **Narrator** agent says the answer in natural words, using only the rows the
   database returned.
5. **Speak.** The **Speaker** agent puts the reply in the family's language, and Sarvam **Bulbul v3** speaks it.

Whenever an agent is slow, silent, or fails a check, the app uses its own rule-based words instead. Without any
AI key, the whole app still works on the rules alone (`AGENT_PIPELINE=rules`, the default).

### The agent team

Each agent is a folder under [`server/agents/`](server/agents/) holding its role, prompts, worked examples and the checks
its output must pass.

| Agent | Job |
|---|---|
| **Sathi** | Lead. Understands every sentence, carries the conversation, chats back or asks one question |
| **Khata / Business / App specialists** | Rewrite a line into the exact form their book reads |
| **Records** | Answers an unusual question from a summary of the dairy's records |
| **Answer helper** | Turns a loose reply ("arre woh Sharma ji wale") into a plain value |
| **Narrator** | Says the answer to a question from the database rows |
| **Negotiator** | Tells each shop owner about a Bazaar deal Sathi worked out |
| **Speaker** | Every reply and screen word in the family's language |

Agents run on **Hermes** (a local agent gateway, signed in with a ChatGPT plan) when it is set up. Sarvam
`sarvam-105b-conversations` is the fallback.

## Quick start

### With Docker (no keys needed)

```bash
docker compose up --build
```

Open **http://localhost:3000**. Demo customers load on first start. Use Chrome or Edge for the mic.

### With Node 24

```bash
npm install
npm run build        # builds the React UI into dist/
npm start            # API and UI on :3000
```

For UI work, run `npm run dev` and `npm run dev:web` together (Vite on :5173 proxies `/api`).

### On a Mac

| Script | What it starts |
|---|---|
| `start-local.command` | The open demo with demo customers |
| `start-private.command` | Sign-in, family members, customers' app and the Doodh Bazaar, with pretend SMS codes shown in the app and the terminal. Data in `data/mock-private` |
| `scripts/hermes-dairysathi.command` | Sets up Hermes for the agents (below) |

### Turning on Sarvam voice and agents

Copy `.env.example` to `.env` and set `SARVAM_API_KEY`. Speech in and out then goes through Sarvam
(Saaras v4 and Bulbul v3), and the agents run the conversation. Check both with:

```bash
npm run voice:check     # one speech-to-text and one text-to-speech call
npm run agents:check    # sample conversations, translations and the full pipeline
```

Keys are never printed.

## Running the agents on Hermes

DairySathi can run every agent on [Hermes Agent](https://hermes-agent.nousresearch.com) on the same computer.
Double-click **`scripts/hermes-dairysathi.command`** once. It:

- creates a separate Hermes profile, `dairysathi`, so the app never shares your own Hermes's memory or tools;
- signs it in with your ChatGPT / Codex plan;
- switches on the gateway's local API (127.0.0.1:8642) with profile multiplexing, so the profile answers at
  `/p/dairysathi/v1` with its own key;
- switches off every toolset for the profile's API, including plugin toolsets such as `mobile_device`;
- writes `AGENT_PROVIDER=hermes`, `AGENT_PIPELINE=agents` and the key into `.env`.

It finishes by checking that the API answers and that no tool is switched on:

```
API on 8642: HTTP 200
Profile reachable: 200
Tools switched on for its API (must be none): none (good)
Test reply: ready
```

Restart DairySathi and look for `Hermes in use for the agents (…)` in its terminal. **The app checks Hermes's tool
list itself** every ten minutes, and sends nothing to Hermes while any tool is switched on. Customers' and other shops'
words reach the agents, and they must never reach a terminal, files, contacts or location.

> Expect a few seconds per reply on Hermes (about 1.5–4 s per agent call, two calls for a question). For the fastest
> replies, keep `AGENT_PIPELINE=rules`: only sentences the rules cannot read then go to the agents.

## Demo script for judges

Start the private app (`start-private.command`), sign in with the pretend SMS code, then add sample Bazaar shops:

```bash
npm run bazaar:demo            # five sample dairies 1–3 km away, with milk to sell and to buy
npm run bazaar:demo -- new     # one more posts milk right now (shows a live alert)
npm run bazaar:demo -- remove  # take every sample shop out again
```

The sample shops are fictional. Their phone numbers are not mobile numbers, so a call reaches nobody. Posts last 20–40
hours, so run it again on the day you present.

**A suggested walk-through, all by voice:**

| Say | What it shows |
|---|---|
| "Ramesh ko agle teen din doodh mat dena" → "haan" | A change read back, confirmed and saved; the delivery list and bill follow |
| "Amit ne 500 rupaye diye" → "cash" | The app asks only what is missing |
| "Ramesh ka bill dikhao" → "aur Suresh ka?" | Sathi carries the conversation |
| "Kal kitna doodh jaana hai?" | The Narrator answers from the database |
| "রমেশকে কাল দুধ দিও না" | Bengali in, the same command out |
| "Doodh kaun bech raha hai?" | Nearby sellers, nearest first, with rate, fat and meeting place |
| "Sabse sasta doodh kaun de raha hai?" | Offers compared by price |
| "20 litre gaay ka doodh bechna hai 60 rupaye litre" → "kal subah aath baje tak" → "kam se kam 56" → "haan" | Sathi bargains with a nearby buyer and proposes a deal (20 L at ₹58.50) that both owners must confirm |
| "Paas mein doodh aaye to batana", then `npm run bazaar:demo -- new` | A live alert within a minute |
| "Aaj ka haal batao" | The day's summary, spoken |
| "Tamil mein bolo" | Screens and speech switch language |

In a noisy hall, **hold the mic button** while speaking and let go to send.

## Safety model

**Agents talk, rules decide.**

- **No invented names or numbers.** Every line an agent writes may use only the names and numbers the family said in this
  conversation. An answer from the records may use only figures and names that are in those records. Anything else is
  refused, and the app falls back to its own words.
- **Nothing is saved without "haan".** Every change is read back by the rules, word for word, before it is saved.
- **Money is never guessed.** Totals, dues and bills come from the deterministic ledger, never from an LLM.
- **No deletions.** A correction cancels a record; the original stays in the family log with who changed it.
- **Least data out.** Phone numbers, record ids, links and tokens are stripped before records reach an agent.
- **No tools for the agent gateway.** Hermes is used only while its API reports no switched-on tool.
- **The Bazaar only connects.** Milk, money and delivery are settled between the two vendors; both owners confirm a deal
  before numbers are shared.

## Configuration

All variables are optional; see [`.env.example`](.env.example).

| Variable | Purpose |
|---|---|
| `SARVAM_API_KEY` | Sarvam speech in and out, and the agents |
| `AGENT_PROVIDER` | `hermes` to run agents on Hermes first, Sarvam behind it (default `sarvam`) |
| `AGENT_PIPELINE` | `agents`: every sentence through Sathi and the Narrator. `rules` (default): agents only for what the rules cannot read |
| `HERMES_API_URL`, `HERMES_API_KEY`, `HERMES_MODEL`, `HERMES_TIMEOUT_MS` | Hermes connection (written by the setup script) |
| `SARVAM_TTS_SPEAKER`, `SARVAM_TTS_PACE`, `SARVAM_STT_MODE` | Voice, speed, and how Hindi is written in transcripts |
| `GEMINI_API_KEY` | Gemini as the rewrite backup instead of Sarvam |
| `AGENT_DAILY_LIMIT`, `AI_DAILY_LIMIT`, `VOICE_DAILY_LIMIT` | Daily caps on agent, AI and speech calls |
| `BUSINESS_NAME`, `UPI_ID`, `PUBLIC_URL` | Shown on bills, receipts and WhatsApp messages |
| `SEED_DEMO`, `DEMO_TOOLS`, `DEMO_TODAY` | Demo data, reset controls, a pinned "today" |
| `PRIVATE_MODE`, `PRIVATE_DATA_DIR`, `TWILIO_*` | Sign-in with SMS codes, and where each dairy's data lives |
| `TEST_SMS_CODE`, `MOCK_SMS` | Try private mode on one computer without Twilio |

## Project layout

```
server/
  index.js          HTTP API: voice commands, answers, saves, bills, delivery, Bazaar, sign-in
  conductor.js      the agent pipeline in front of the voice routes (Sathi, Narrator)
  agents/           one folder per agent (agent.json, system.md, user.md, examples.json),
                    checks.js (what agent output must pass), llm.js (Hermes and Sarvam), memory.js
  parser.js         Hindi / Hinglish / Devanagari → structured command, no network
  actions.js        read-backs, clarifying questions, conflict checks, saves, cancel and undo
  ledger.js         deterministic billing engine
  voice.js          Sarvam speech-to-text and text-to-speech
  i18n.js           the family's language for screens and replies
  bazaar*.js        Doodh Bazaar: posts, matching, alerts, Sathi's deals
  vendors.js, trade.js   the business book
  identity.js, customer-*.js   sign-in, family members, the customers' app
web/src/
  screens/          Bolo (the mic), Grahak, Delivery, Hisaab, Family log, customers' app
  lib/recorder.ts   noise-aware recording, end-of-speech detection, hold-to-talk
  lib/speech.ts     listening and speaking, with fallbacks
scripts/            Hermes setup, Bazaar demo, voice / agent / AI checks, admin tools
test/               263 tests, run with a stand-in model (no key, no network)
docs/               the full feature guide, Wave 3 specs and plans
```

## Testing and checks

```bash
npm test               # 263 tests: ledger rules, 211 everyday sentences, API flows, agents, Bazaar, customers
npm run typecheck      # the React UI
npm run voice:check    # real Sarvam speech in and out
npm run agents:check   # real agents: conversations, translations, the full pipeline, which provider answered
npm run ai:compare     # 50 unusual sentences through each configured AI backup
```

The tests use a stand-in model, so they need no key and no network. They check that the rules still decide, and that
an agent line with a name or number nobody said is refused.

## Production

Run one long-lived Node 24 process behind an HTTPS reverse proxy, with `PRIVATE_MODE=true`, a persistent
`PRIVATE_DATA_DIR` outside the release folder, and Twilio Verify for SMS sign-in:

```bash
npm ci --include=dev
npm run build
node --env-file=/etc/doodh/production.env server/index.js
```

Use `/api/health` for health checks, keep the app port private, and back up every SQLite database in the data
directory. The phone mic and location need HTTPS. See the [full guide](docs/guide.md#production-with-node-24) for the
complete checklist.

## Known limits

- **One instruction at a time.** "Ramesh aur Suresh dono ko…" asks which one first.
- **WhatsApp needs a human tap.** Bills and reminders open each chat with the message written; the family taps Send.
- **Hermes on a ChatGPT plan is for one person's own use.** Its limits are shared with your other ChatGPT and Codex use;
  for many dairies, use an API key provider.
- **Bazaar sample shops are for demos only.** Remove them with `npm run bazaar:demo -- remove`.
- **Receipt PDFs use built-in fonts.** ₹ prints as "Rs", and a name written only in Devanagari is left off the PDF.
- **Sync is by polling** every 3 seconds, which is fine for a family of 2–3 phones.

## Further reading

- [Full feature guide](docs/guide.md): every spoken command, the ledger rules, the AI backup and test results
- [The agents](server/agents/README.md): how each agent is defined, checked and changed
- [Wave 3 blueprint](docs/wave-3-blueprint.md) and [implementation plan](docs/wave-3-implementation.md)
- [Doodh Bazaar spec](docs/wave-3-bazaar-spec.md)
