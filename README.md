# BolKar DairySathi

**Bolkar delivery badlo, hisaab automatic rakho.**
A voice-first delivery and billing assistant for small family dairies in India.
Built for *Build for Bharat*, Round 2, theme **Livelihoods and small business**.

A family dairy with 30–50 regular customers runs on a notebook and memory.
A customer calls to skip three days. Another wants 2 L extra for a function.
Someone says the milk left outside went missing. At month end, one person rebuilds
every customer's account from scraps and sends the bill on WhatsApp.

DairySathi lets Maa or Bhai **say** the change in Hindi or Hinglish. The app reads it
back, asks only what is unclear, and saves it once they confirm. Both phones see it,
the delivery list reflects it, and the monthly bill remembers it.

![DairySathi on a phone: voice screen, delivery list, and a customer's month calendar](docs/phone.jpg)

## Run it

```bash
docker compose up --build
```

Open **http://localhost:3000**. No API keys and no `.env` file needed. Demo customers load on the first start.

For voice, use **Chrome or Edge** (they include the browser's speech recognition). In
other browsers, type in the box instead, or dictate into it with Wispr Flow.

Without Docker (Node 22.13+):

```bash
npm install
npm run build      # builds the React UI into dist/
npm start          # serves API + UI on :3000
```

For UI work, run `npm run dev` and `npm run dev:web` together (Vite on :5173 proxies `/api`). Tests: `npm test`.

## The core flow (all by voice)

1. Tap the mic and say: **"Ramesh ko agle teen din doodh mat dena"**, or **"रमेश को अगले तीन दिन दूध मत देना"**.
2. The app speaks back: *"Ramesh Kumar: 29 Nov – 1 Dec ko doodh band (3 din)… Sahi hai?"*
3. Say **"haan"**. It is saved, recorded under your name, and shows on the other family member's phone within seconds. Misheard? Tap **Wapas lo** on the confirmation to undo it.
4. The **Delivery** tab shows the morning and evening lists with skips, extra milk and timing changes.
5. **Hisaab** builds each customer's bill from dated records and opens it in WhatsApp. A person always taps Send.

If anything is unclear, it asks instead of guessing. The reply can be spoken too:

| You say | App does |
|---|---|
| "Suresh ko 13 tareekh ko do litre extra diya" | Asks: *paid extra or compensation?* |
| "Amit ne 500 rupaye diye" | Asks: *cash or UPI?* |
| "Sunita ko aaj se 1 litre kar do" | Asks: *always, or only for some days?* |
| "1 December se Ramesh ka rate 60 karna" | Schedules ₹60/L from 1 Dec; earlier days keep the old rate |
| "Pooja ke yahan kal doodh nahi mila" | Records the missing milk (yesterday) and removes that day's charge |
| "Ramesh ko aadha litre compensation diya" | Checks that skipped milk exists, then reverses only 0.5 L of the skip credit |
| "Kiska payment pending hai?" | Answers with the total and the biggest due, lists everyone, with a WhatsApp reminder button each |
| "Ramesh ki parchi bhejo" | Says what is due, shows the bill and a WhatsApp button |
| "Naya customer naam Gopal, 1 litre subah, rate 58" | Adds the customer after confirmation |

## Beyond voice

- **Delivery list** for any day, morning and evening, with every change spelled out. One tap sends it on WhatsApp to whoever does the round, or prints it.
- **Milk calendar** on each customer's page: every day of the month with what actually went to the door (regular, changed, stopped, compensation, missing). Tap a day for the details. It answers "did milk go on the 13th?" without opening the bill, and it uses the same day rules the bill is built from.
- **Khata-page bill** per month, with WhatsApp send, copy, print, and versioned "final" bills.
- **Family log** grouped by day: who said what, when, including every cancel and undo.
- **Installable** on the home screen (web app manifest), and it shows plainly when the server can't be reached instead of failing silently.

## How it works

```
 mic (Web Speech API, hi-IN / en-IN)   or   typed / Wispr Flow text
                    │
                    ▼
   Rule parser: Devanagari → Latin, Hinglish numbers, paav/aadha/dedh,
   aaj/kal/parson, "agle N din", "13 se 15 tak", fuzzy customer names
                    ▼
   Preview + spoken read-back → questions for missing fields → conflict checks
                    │   confirm ("haan")
                    ▼
   SQLite: effective-dated schedules and rates, dated exceptions, payments, audit log
                    │
                    ▼
   Deterministic ledger → delivery lists, monthly bills, carry-forward, WhatsApp text
```

**Money is never guessed.** Every rupee comes from `server/ledger.js`, which is
covered by tests (`test/ledger.test.js`) that encode the PRD rules:

`Closing = Opening + Regular + Paid extra − Skip credits + Compensation reversals − Not-received credits − Payments`

- **Effective dates:** a new rate or quantity never rewrites past history.
- **Compensation:** matched first-in, first-out against skipped litres, at the rate those litres were credited. It never exceeds what was skipped, so there is no double benefit.
- **No deletions:** a correction cancels the record (marked void). The original stays in the log with who cancelled it. A finalized bill gets a new version, not an overwrite.
- **Undo:** every save returns the records it created, so a misheard command can be taken back in one tap. A three-day skip is cancelled as one instruction, not day by day.
- **Safety checks:** a duplicate payment, a skip that clashes with an extra, or compensation with nothing skipped are all flagged. The family decides.
- **Shared view:** each phone polls a version number, and an entry by Maa appears for Bhai with a "Maa: …" notice.

## Interface

The UI is a React + TypeScript app built with Vite. It is designed around the family's
own notebook: indigo ink for actions, turmeric for anything that differs from the daily
routine, green for paid, red for dues. The monthly bill is drawn as a ruled khata page
with handwritten figures, so it reads like the page the family already keeps. Text is set
in Anek Devanagari, which handles Hindi and Latin script in one family. It works on a phone
(bottom navigation) and on a desktop (side rail), in light and dark mode, and the phone's
Back button moves between tabs.

![Voice read-back asking whether extra milk was paid or compensation](docs/voice.jpg)

![Monthly bill drawn as a khata page](docs/khata-bill.jpg)

## Configuration (all optional)

See `.env.example`.

| Variable | Purpose |
|---|---|
| `BUSINESS_NAME`, `UPI_ID` | Shown on bills and WhatsApp messages |
| `SEED_DEMO` | Load demo customers on first start (default `true`) |
| `DEMO_TODAY` | Pin "today" (YYYY-MM-DD) for a repeatable demo |

## Project layout

```
server/
  parser.js    Hindi/Hinglish/Devanagari → structured command (no network)
  actions.js   read-backs, clarifying questions, conflict checks, commits
  ledger.js    deterministic billing engine
  bill.js      parchi lines and WhatsApp text
  db.js        SQLite schema (Node built-in driver) and audit log
  seed.js      demo data relative to today
  index.js     HTTP API (commands, undo, calendar, bills, delivery, log)
web/           React + TypeScript UI (Vite)
  src/screens  Bolo (voice), Delivery, Grahak, Hisaab, Family log
  src/components  read-back sheet, khata-page bill, milk calendar, operator picker, toast
  src/lib      API client, speech (recognition + read-back), formatting
test/          32 tests: billing rules, PRD voice examples, and API flows (undo, calendar)
```

## Known limits (prototype)

- Speech recognition quality depends on the browser (Chrome/Edge). Firefox falls back to typing.
- The phones stay in sync by polling every 3 seconds, which is fine for a family of 2–3. There is no login yet; the operator name is chosen on each phone.
- Saving needs a connection to the server. Entries are not queued offline yet; the app says so when the connection drops.
- WhatsApp sharing uses `wa.me` links and needs a human tap. Reading WhatsApp messages automatically is out of scope.
- Open business rules (PRD §20) use stated defaults: compensation is valued at the skip-day rate, and skipped litres stay eligible across months.
