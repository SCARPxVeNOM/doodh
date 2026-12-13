# BolKar DairySathi: full feature guide

> The complete reference for every spoken command, the ledger rules, the Bazaar and the AI backup. For an overview, setup and the agent pipeline, start with the [README](../README.md).

**Bolkar delivery badlo, hisaab automatic rakho.**
A voice-first delivery and billing assistant for small family dairies in India.
Built for *Build for Bharat*, Round 2, theme **Livelihoods and small business**.

Wave 3 extends the private voice khata with Doodh Bazaar for nearby business buyers and sellers. The [Wave 3 blueprint and implementation plan](wave-3-blueprint.md) tracks the working features and pilot milestones.

A family dairy with 30–50 regular customers runs on a notebook and memory.
A customer calls to skip three days. Another wants 2 L extra for a function.
Someone says the milk left outside went missing. At month end, one person rebuilds
every customer's account from scraps and sends the bill on WhatsApp.

DairySathi lets Maa or Bhai **say** the change in Hindi or Hinglish. The app reads it
back, asks only what is unclear, and saves it once they confirm. Both phones see it,
the delivery list reflects it, and the monthly bill remembers it.


**Live demo: https://dairysathi.vercel.app** (works on phones too; the mic needs Chrome or Edge).

## What the Round 2 brief asks, and where it is

| The brief | In DairySathi |
|---|---|
| **Voice-first:** end users give it input by voice | Every job starts at the mic: changes, payments, new customers and questions. The app speaks its answer back, and the reply ("haan", "cash", "compensation", a name) is spoken too. Typing is the fallback, not the path. |
| **One core flow that works end to end** | Say a change → hear the read-back → answer only what is missing → say "haan" → saved under your name, on both phones, in the delivery list and in the month's bill. |
| **Something people do today by typing, tapping or filling forms** | The dairy notebook: delivery changes noted by hand, and every customer's bill rebuilt at month end and typed into WhatsApp. |
| **Test it: a few real users finish the task unaided** | Family log → *Bolkar kitna kaam hua* counts every task on the voice screen: finished or cancelled, how many were done by voice alone, median time from first word to save, and how many were undone. |
| **Starts with `docker compose up`, no secret keys** | No API keys, no `.env`, no paid services. Parsing and billing run inside the container. |

## Run it

```bash
docker compose up --build
```

Open **http://localhost:3000**. No API keys and no `.env` file needed. Demo customers load on the first start.

For voice, use **Chrome or Edge** (they include the browser's speech recognition). In
other browsers, type in the box instead, or dictate into it with Wispr Flow.

Run locally with Node 24:

```bash
npm install
npm run build      # builds the React UI into dist/
npm start          # serves API + UI on :3000
```

For UI work, run `npm run dev` and `npm run dev:web` together (Vite on :5173 proxies `/api`). Tests: `npm test`.

### Production with Node 24

Run one long-lived Node process behind an HTTPS reverse proxy. Give it a persistent directory outside the release checkout for the identity database and each dairy's SQLite khata. Use the same directory across app restarts and releases. Route the frontend, API and receipt links through the same public domain.

```sh
npm ci --include=dev
npm run build
node --env-file=/etc/doodh/production.env server/index.js
```

Have the host's service manager run the last command with the release directory as its working directory. Keep the env file readable only by the service account and administrators. The proxy should preserve the public host, set the forwarded protocol to HTTPS, and be the only public entry point. Keep the app port private and use `/api/health` for the service health check.

```dotenv
NODE_ENV=production
PORT=3000
PRIVATE_MODE=true
PRIVATE_DATA_DIR=/var/lib/doodh
PUBLIC_URL=https://doodh.example.com
SEED_DEMO=false
DEMO_TOOLS=false
TWILIO_ACCOUNT_SID=
TWILIO_AUTH_TOKEN=
TWILIO_VERIFY_SERVICE_SID=
```

Replace the sample domain and fill in the Twilio Verify credentials in the host's environment file. The service account needs write access to `PRIVATE_DATA_DIR`. Before onboarding real customers, use two test phones to check SMS sign-in, isolated khatas, and receipt sharing and revocation. Set up SQLite-consistent backups of all databases in the private data directory and rehearse a restore. If an existing dairy needs to bring its data, rehearse the offline adoption described in [the Wave 3 implementation plan](wave-3-implementation.md) using a copy first.

To try private mode on one computer without Twilio, set `TEST_SMS_CODE` to any six digits, or `MOCK_SMS=true` for a pretend SMS: each request makes a new random code that appears in the app (as if it had arrived) and in the server's terminal, good for 10 minutes and one use. Either way the server listens only on localhost and refuses to start with `NODE_ENV=production` or `PUBLIC_URL`. On a Mac, double-click `start-private.command` (mock SMS, data in `data/mock-private`) or `start-local.command` (the open demo with demo customers).

Family members share one khata. The owner says "Parivaar mein Suresh ko jodo" and gives the phone number; Suresh signs in with that number within 7 days. "Suresh ko app se hatao" ends that access at once, and "sab phone se logout karo" signs a person out everywhere.

### Doodh Bazaar

**Sathi bargains for you.** When a shop posts milk with a rate ("10 litre bechna hai kal tak, 60 rupaye"), Sathi asks whether it may bargain and how far ("kam se kam 55"; a buyer gives "zyada se zyada 58"). For two nearby posts that both allow it, the rules work out the deal in `server/bazaar-deals.js`: each side starts at its own rate and gives a third of what is left to its limit each round, never past it, and the price is where the offers meet. The negotiator agent tells each owner in plain words (with how the bargaining went), the owner says "haan", and only when both have said it is the milk counted off both posts and each gets the other's number. A post that did not allow bargaining is never bargained for; it can still be called. Up to three talks run per post.


Signed-in businesses buy and sell milk from the same mic: "20 litre doodh bechna hai, kal subah aath baje tak", "kaun doodh bech raha hai", "aath litre bik gaya", "meri post rok do". Posts live in `bazaar.sqlite` beside `identity.sqlite`, never in a dairy's khata. Back up both. The phone's location works only over HTTPS or on localhost. Without it the owner picks from `server/localities.json`; check those places on a map before launch.

**Alerts.** "Paas mein doodh aaye to batana" or "koi kharidar aaye to batana" turns them on and "alert band karo" turns them off; they are off until asked for. While the Bolo screen is open, a new matching post within 5 km is shown and spoken, once per shop. An owner is also told once when a post runs out of time. Between 9 pm and 5 am alerts are shown but not spoken. After "alert chalu", the app offers *Band app mein bhi batayein*: with the phone's permission, the same alerts arrive as notifications when the app is closed (checked once a minute, each told once, silent at night). This needs HTTPS. The server makes its own push key on first start and keeps it in `bazaar.sqlite`; signing out stops notifications on that phone.

**Vendor book.** The businesses a dairy buys from or sells to are kept as vendors, apart from households: "Naya vendor Gupta Dairy, number 98765 43210". A purchase or sale names its vendor (a new name becomes a new vendor), money either way is recorded ("Gupta Dairy ko 5000 diye", "Sharma Tea Stall se 3000 aaye"), and "Gupta Dairy ka kitna dena hai" or "vendors ka hisaab batao" reads out who owes whom. The Hisaab page lists every vendor's balance.

**Comparing and meeting in the Bazaar.** "Sabse sasta doodh kaun de raha hai" reads the nearby offers cheapest first, rate first ("Sabse sasta: ₹52 litre, Chetan Dairy, lagbhag 1 km…"), and "sabse zyada rate kaun dega" does the same for a seller. A post can say where to meet ("…Mandi chowk par milenge"), shown and read with every match; "milne ki jagah badlo, ab Ganesh mandir par milenge" moves it. On first use the app says plainly that the Bazaar only connects vendors: milk, money and delivery are settled between them.

**Business entries.** Month-end purchases and sales with other businesses are kept apart from the households: "Gupta Dairy se 200 litre kharida, 48 rupaye", "Sharma Tea Stall ko 120 litre becha 55 rupaye litre", "vyapar mein likho …". The app reads back the business, litres, rate, the total it worked out and the date, and saves after "haan". "Is mahine vyapar ka hisaab" reads out what was sold and bought. A grahak's bill never changes, and the Bazaar is not touched. This works in the open demo too.

Complaints ("iski report karo") are reviewed by hand:

```bash
node scripts/bazaar-admin.js reports
node scripts/bazaar-admin.js suspend <business id>
node scripts/bazaar-admin.js restore <business id>
```

### The live link (Vercel)

https://dairysathi.vercel.app runs this same code: the built UI from Vercel's CDN and the Express
app as one serverless function (`api/index.js`, `vercel.json`). Because it is served over https, the
mic also works on phones. Two differences from Docker:
- **Demo data:** Vercel functions keep their data in temporary storage. Use the production Node setup above for a dairy's persistent khata.
- **Sarvam AI is on** at the live link: the key is stored as a hidden secret in the Vercel project's environment variables, never in the code. At most 200 Sarvam calls a day per running copy (`AI_DAILY_LIMIT`). A copy run without the key, like a fresh `docker compose up`, falls back to the rules and shows the "key not set" notice.

Deploy your own copy: `npx vercel deploy --prod` from this folder. `.vercelignore` keeps `.env` and `keys.txt` out of the upload.

## Voice in and out

With `SARVAM_API_KEY` set, the app listens and speaks through Sarvam AI; without it, the browser's own speech is used as before.

- **Listening.** The phone records the instruction itself and prepares it for the recogniser: echo cancellation, noise suppression and automatic gain from the microphone; a 90 Hz high-pass filter for fan and generator hum; voice activity detection against the room's measured noise floor (the take starts with the first syllable, 400 ms of lead-in kept, and ends after about a second's pause, so "paanch sau… pachaas" stays one number); silence trimmed; loudness of the voiced part brought to about -20 dBFS without clipping; resampled to 16 kHz mono WAV. The server sends it to Saaras v4 (code-mixed Hindi, so "UPI" and "cash" come back in Latin letters) with the dairy's customer names as hints, so "Pooja" is not heard as "puja". The transcript goes through the same rules and read-back as typed text.
- **Speaking.** Every read-out on every screen goes through Sarvam, the sign-in screens and the customer's app included (before sign-in it is limited to 40 short lines an hour per address); the phone's own voice is used only if Sarvam does not answer. Bulbul v3 speaks in a woman's voice (`SARVAM_TTS_SPEAKER`, default `ishita`), cached by text: Hinglish is transliterated to Devanagari and spoken as Hindi, English as Indian English, and the other languages in their own voice.
- **Answering over the read-back.** The mic opens while the app is still talking. When the person speaks, the read-back gets quiet; it stops once the words are known to be theirs. A take that is only the app's own words heard back through the speaker is dropped.
- **Cues.** A rising tone when the mic opens, a falling one when it heard you, a chime when saved, a low tone on errors, with a short vibration on phones.
- **Second chances.** Without the key, the browser's recogniser sends its other guesses too, and the first one the rules understand is used. After a recording that was too faint or so loud it distorted, the app says to move the phone closer or further.
- **Checked in Chrome** with a fake microphone: a soft speaker, a loud one, a noisy room, a click before speaking and silence. `npm run voice:check` makes one real call each way with your key and writes `voice-check.mp3`.

**The whole app by voice.** Every page has a mic: Bolo is the big one, and every other page keeps a small one at the bottom that carries on listening when a spoken command changes the page. "Grahak page kholo", "Ramesh ka page kholo", "kal ki delivery list dikhao", "Hisaab kholo", "Log kholo", "Bolo par chalo", "wapas jao", "dark mode karo" / "light mode", "English mein sunna hai", "print karo", "likhna hai", "chup", "logout karo", "main Bhai hoon" (open demo), "notification chalu karo", "ginti saaf karo" and "demo data reset karo" (both after "haan"). Every record in the khata, the business book, the Bazaar and the family list already had a spoken form. What still needs a finger: the WhatsApp Send button and the phone's dialler (other apps), the browser's own permission prompts, and the card's Save button when a person would rather tap.

New spoken jobs: **"Aaj ka haal batao"** (today's rounds, money in, dues, and a reminder to close last month early in the month; also a button), **"Kya bol sakte hain?"** (examples, said aloud), and **"Mahina band karo"** (last month's totals read out, every bill finalized after "haan", then straight on to "Sabko receipt bhej dein?"). Sign-up fields have a mic each.

## Two logins: the doodhwala and the customer

The first screen asks "Aap kaun hain?": **I sell milk** (the doodhwala or dairy family, who keep the book, as before) or **I buy milk** (a household).

- **Customer sign-in** is by mobile number and SMS code (mock code on localhost), then just a name. It is a separate session (`doodh_customer` cookie) that can never reach a dairy's own pages.
- **Joining a doodhwala.** The customer says or types the doodhwala's number. If that doodhwala is on DairySathi and has the customer's number in the khata, they are joined at once to that khata. If the doodhwala is on the app but the number isn't in the khata, the doodhwala hears it once ("Pooja Singh app par aapke grahak ke roop mein judna chahte hain… boliye 'Pooja ka phone number 98… hai'") and they are joined as soon as the number is saved. If the doodhwala isn't on the app, the customer gets a WhatsApp invite, and is moved on by themselves when the doodhwala signs up with that number. One customer can join several doodhwalas.
- **What the customer sees:** this month's khata page, the milk calendar, payments, and their requests with status.
- **Asking by voice:** "kal doodh mat dena", "aaj 1 litre extra", "doodh nahi aaya", "shaam ko de dena", "kitna baaki hai?". The same rules read it back; on the customer's "haan" it goes to the doodhwala as a request. Nothing is written in the khata until the doodhwala hears it ("Ramesh ne app se kaha: …") and says haan. Rates, payments received and other customers are the doodhwala's alone.
- Code: `server/customer-accounts.js` (accounts, sessions, links), `server/customer-portal.js` (sign-in and the one-customer window into a dairy), `/api/portal/*` in `server/index.js`, `web/src/screens/CustomerApp.tsx`; tests in `test/customer-portal.test.js`.

## Sathi and the agents

With `SARVAM_API_KEY` set, a small team of Sarvam agents (`sarvam-105b-conversations`) runs the conversation. **Agents talk, rules decide.**

- **Sathi**, the lead, hears every sentence the rules cannot read alone, or one that leans on what came before. It carries the conversation: "Ramesh ka bill dikhao" then "aur Suresh ka?"; "Pooja ki details batao" then "usko kal doodh mat dena"; while a payment waits for "haan", "nahi, 600 the, cash mein" rewrites it. It chats back to small talk, and asks one short question when it cannot tell what is wanted ("woh kar do na").
- **Specialists**, one per book: the khata, the business book (vendors, bulk buying and selling), the Bazaar and the app itself. Each rewrites a line into one of its own sentences.
- **The answer helper** reads a loose reply to a question ("సురేష్ గారు" to "Kis grahak ka?").
- **The Speaker** says every reply in the family's language (below).

Every line an agent writes is read again by the same rules as a typed sentence, and may use only the names and numbers the family said in this conversation; anything else is refused and the app carries on as it would without the agents. The read-back and "haan" still come before every save. A sentence the rules read on their own goes straight through with no AI call.

Each agent is a folder under `server/agents/` with its role and settings (`agent.json`), instructions (`system.md`), request prompt (`user.md`) and worked examples (`examples.json`); the checks its output must pass are named in `agent.json` and live in `checks.js`. **Memory**: the phone sends the last four turns with every sentence, and each dairy's book remembers nicknames ("సురేష్ గారు" = Suresh Yadav) once a save that used one was confirmed with "haan"; the Family log's Agents panel shows them and can forget one. See `server/agents/README.md`. `npm run agents:check` runs a few conversations and translations with the real key (never printing it).

**Running the agents on Hermes (ChatGPT / Codex plan).** Double-click `scripts/hermes-dairysathi.command` once on the Mac that runs DairySathi. It makes a separate Hermes profile, `dairysathi`, on your ChatGPT sign-in (`gpt-5.6-luna`), with no tools for its API and Hermes's own memory off (DairySathi keeps memory per dairy), switches on the gateway's local API, and writes `AGENT_PROVIDER=hermes` and the profile's key into `.env` (never printed). Every agent then goes to Hermes first and to Sarvam when Hermes is slow or down. The app also checks Hermes's tool list itself: if any tool is on, it sends nothing there and says why in the log, because customers' and other shops' words reach the agents and must never reach a terminal. A ChatGPT plan is meant for one person's own use, and its limits are shared with your Codex and ChatGPT use; for many dairies, an API key is the right kind of account. `tools/hermes/skills/dairysathi-agents/SKILL.md` is a Hermes skill for improving the agents' prompts on your computer.

**Every sentence through the agents (`AGENT_PIPELINE=agents`).** The setup script also switches this on. Then nothing you say is answered from a fixed script: Sathi preprocesses every sentence on Hermes (follow-ups, corrections, any language), the rules read the database for what it means, the Narrator says the answer in natural words from exactly those rows, the Speaker puts it in your language, and Sarvam's Bulbul speaks it. The checks stay: an answer may only use figures and names in the rows, a save is still read back word for word and waits for "haan", and whenever an agent is slow or fails a check the rules' own words go instead. Each sentence then costs two agent calls (Sathi, then the Narrator for a question), so expect a second or two more per reply. `npm run agents:check` runs the whole pipeline on a demo book and prints which provider answered. Leave it at `rules` to keep the older, faster behaviour.

## Languages

The app starts in **English**. One switch (sidebar, phone header, sign-in screen, or by voice: "Hinglish mein bolo") changes the screens, the spoken replies and the language the mic listens for: English, Hinglish, Hindi, Marathi, Bengali, Gujarati, Punjabi, Tamil, Telugu, Kannada, Malayalam and Odia.

- The code writes every word on screen in English, wrapped in `t('...')` (`web/src/lib/i18n.ts`). Hinglish is a dictionary (`server/i18n-hinglish.json`); `test/i18n.test.js` fails if a word has no Hinglish.
- Any other language is translated once by the Speaker agent, kept on disk on the server (`I18N_CACHE_DIR`, default `data/i18n`) and on the phone. Only the app's own words are translated, so the endpoint cannot be used to spend the key.
- The rules still write their read-backs and questions in Hinglish; the Speaker says them in the chosen language. A translation that changes or loses a number is not used, and the Hinglish line goes instead.
- Without the key, English and Hinglish work fully; the other languages need it.

## The core flow (all by voice)

1. The **Bolo** screen is one big mic. Tap it and say: **"Ramesh ko agle teen din doodh mat dena"**, or **"रमेश को अगले तीन दिन दूध मत देना"**.
2. The app speaks back: *"Ramesh Kumar: 29 Nov – 1 Dec ko doodh band (3 din)… Sahi hai?"*
3. Say **"haan"**. It is saved, recorded under your name, and shows on the other family member's phone within seconds. Misheard? Tap **Wapas lo** on the confirmation to undo it.
4. **Grahak** lists the customers and, in its **Delivery** part, the morning and evening rounds with skips, extra milk and timing changes. Each customer's page shows their milk day by day and their hisaab for the month, with the receipt to send.
5. Say **"Sabka hisaab kar do"**, then **"haan"** to *"Sabko receipt bhej dein?"*. Every customer's receipt PDF is ready; one tap each opens WhatsApp on that customer's chat with the bill and the PDF link written. A person always taps Send.

If anything is unclear, it asks instead of guessing. The reply can be spoken too:

| You say | App does |
|---|---|
| "Suresh ko 13 tareekh ko do litre extra diya" | Asks: *paid extra or compensation?* |
| "Amit ne 500 rupaye diye" | Asks: *cash or UPI?* |
| "Sunita ko aaj se 1 litre kar do" | Asks: *always, or only for some days?* |
| "1 December se Ramesh ka rate 60 karna" | Schedules ₹60/L from 1 Dec; earlier days keep the old rate |
| "Pooja ke yahan kal doodh nahi mila" | Records the missing milk (yesterday) and removes that day's charge |
| "Ramesh ko aadha litre compensation diya" | Checks that skipped milk exists, then reverses only 0.5 L of the skip credit |
| "Kal kitna doodh jaana hai?" | Answers aloud: litres and houses for each round, who is stopped, what changed. Works for one customer too ("Ramesh ko kal kitna jayega?") and opens the full list in one tap |
| "Ramesh ko is mahine kitna doodh gaya?" | Adds up the litres and the rupees for that stretch: "is mahine", "pichhle mahine", "October mein", "is hafte", "pichhle 7 din". A whole month comes to the same money as that month's bill. Without a name it answers for everyone, with a per-customer list |
| "Is mahine kitna paisa aaya?" | Adds up the payments received, with who paid most |
| "Ramesh ka kal wala skip hata do" / "kal se phir se shuru karo" | Takes back stops already recorded, so the milk goes again |
| "Suresh ko kal aadha litre kam dena" | Works it out from Suresh's usual 2 L: 1.5 L tomorrow |
| "Mohit ko kitna doodh becha?" (not a customer) | Says "Mohit naam ka koi grahak nahi mila" and asks which customer was meant, instead of answering for everyone |
| "Kiska payment pending hai?" | Answers with the total and the biggest due, lists everyone, with a WhatsApp reminder button each |
| "Ramesh ki parchi bhejo" | Says what is due, shows the bill and a WhatsApp button |
| "Grahak add karo naam Ramu, 2 litre subah, 60 rupaye litre" | Adds the customer from one sentence after "haan". Also "naya grahak Ramu…", "Ramu naam ka naya grahak jodo…", "subh/shyam", Devanagari, a phone number. If a Ramu is already on the list it says so first |
| "Sabka hisaab kar do" / "pichhle mahine ka sabka hisaab" | Every customer's bill for the month: the milk, the payments, what is left, then asks *"Sabko receipt bhej dein?"* |
| "Sabko receipt bhej do" / "Ramesh ko receipt bhej do" | The receipt PDF for everyone (one tap each, in order) or for one customer, with WhatsApp, the PDF, and the phone's share sheet |
| "Ramesh ke 500 aaye" / "Ramesh ka rate kitna hai?" | A payment (asks cash or UPI); a question answered from Ramesh's details |
| "Ramesh ko 1 December se 2 litre kar do" / "3 December se shaam ko dena" | Asks: *always, or only for some days?* Then saves from that date |
| "Ramesh ko kal se doodh mat dena" | Asks: *how many days, or until told otherwise?* |
| "Amit Sharma ka clear kar do" / "Amit ne poora payment kar diya" / "sab baaki chuka diya" | A payment of everything Amit owes today, worked out from the records: *"Amit Sharma se ₹4,040 mila… Poora baaki chuk gaya, hisaab clear."* Asks cash or UPI, then "haan". If nothing is owed it says so and saves nothing |
| "Total kitne log hain?" / "Subah wale kaun hain?" / "Kaun kaun band hai?" | Answers from the customer list: *"Kul 10 grahak hain: 6 subah, 4 shaam. Roz 10.75 litre."*, with the names and a list on screen |
| "Amit ne last payment kab kiya?" / "Amit ki details" / "Amit subah leta hai ya shaam?" | Answers: daily milk, rate, what is due, this month's payments and the last one. A question is answered, never saved |
| "Kis kis ka rate 60 se zyada hai?" / "Sabse purana grahak kaun hai?" / "Kaun UPI se deta hai?" / "Kisne advance diya hai?" / "Sabse kam doodh kisko jaata hai?" / "Kiska number nahi hai?" / "Kis kis ka 1000 se zyada baaki hai?" | Picks those customers out of the records and says them: *"₹58 se kam rate wale 2 grahak: Harish Patel aur Ramesh Kumar."*, with the list and each one's figure on screen. A tie names everyone in it. With a day or a month ("aaj kisne UPI se diya", "is mahine sabse kam doodh kisko gaya") it looks only at that stretch. Worked out by the app itself, with no AI and no key |
| "Rakesh ji ke ghar parso koi nahi rahega" / "Kavita mayke ja rahi hai, 2 din, kal se" / "Amit kal ghar pe nahi hai" / "Meena ka doodh kal rok dena" | Days off said the everyday way, without "mat dena": the same as a skip, with the dates worked out |
| "Gopal bhaiya naye aaye hain gali mein, unko 2 litre subah ka chahiye, 60 wala" | A new customer said in passing: a name not on the list, with milk, a time and a rate. Saved after "haan" |
| "Kavita ko reminder bhejo" / "Sabko yaad dilao" | Kavita's bill with the WhatsApp button; or everyone who owes, with a reminder button each |

### Change or take back anything by voice

Every saved record can be corrected or cancelled by speaking. The app finds the record, reads it back (*"yeh cancel hoga: 28 Nov ka ₹500 cash payment"*) and waits for "haan". Nothing is deleted: the old record stays in the log, marked cancelled, and the bill and delivery list follow at once.

| You say | App does |
|---|---|
| "Ramesh ka 500 wala payment cancel karo" | Cancels that payment; the amount shows as due again |
| "Galti ho gayi, abhi wala wapas lo" | Takes back your own last save, whatever it was (a cancel too). With a name, "Ramesh ki aakhri entry hata do", it is that customer's last entry |
| "Ramesh ka 500 wala payment 550 tha" / "Ramesh ne 500 nahi 550 diye" / "payment cash nahi UPI tha" | Corrects the payment: the old one is marked cancelled, the right one saved on the same date |
| "Suresh ka kal wala extra hata do" / "Suresh ko kal extra mat dena" | Cancels only the extra milk, not the day's regular milk |
| "Pooja ka kal ka nahi mila wala hata do" | Cancels the missing-milk entry; that day is charged again |
| "Ramesh ka 2 litre wala badlav hata do" / "Ramesh ka shaam wala change hata do" | Cancels a quantity or timing change, for some days or for good |
| "Ramesh ka naya rate cancel karo" | Cancels the latest rate change (the first rate always stays) |
| "Ramesh ki kal ki entry cancel karo" | Cancels everything recorded for Ramesh on that day |
| "Ramesh ne doodh lena band kar diya" / "Ramesh ko list se hata do" | Stops his milk from today until told otherwise. He stays on the list marked *band*, his dues and history stay, payments can still be recorded, and changes for later days are cancelled |
| "Ramesh ko wapas jodo" / "Ramesh ka doodh phir se shuru karo" | Restarts his milk at the quantity and time he had before; the stopped days are not charged |
| "Ramesh ka phone number 98765 01234 hai" / "Ramesh ka naam badal ke Ramesh Gupta kar do" | Changes the customer's details (and "abhi wala wapas lo" sets them back) |
| "Ramesh ka number kya hai?" | Answers: phone, daily milk, rate and what is due |

If there is nothing matching ("Ramesh ka 999 wala payment cancel karo"), it says so and saves nothing. A sentence that sounds like a cancel never creates a new payment or rate.

## Beyond voice

- **Delivery list** (Grahak → Delivery) for any day, morning and evening, with every change spelled out. Tap a name for that customer's page. One tap sends the list on WhatsApp to whoever does the round, or prints it.
- **Milk calendar** on each customer's page: every day of the month with what actually went to the door (regular, changed, stopped, compensation, missing). Tap a day for the details. It answers "did milk go on the 13th?" without opening the bill, and it uses the same day rules the bill is built from.
- **Khata-page bill** per month on each customer's page, with versioned "final" bills and print.
- **Receipt PDFs.** Every bill has a receipt: a one-page PDF with the month's lines and what is due, plus the UPI ID if one is set. The WhatsApp message carries the bill text and a link to the PDF; on phones that allow it, *PDF share* hands the file itself to WhatsApp. The link holds the receipt's content, so it opens later exactly as it was sent (and from any copy of the server). Each receipt sent is noted in the Family log, and the Hisaab list marks who has theirs.
- **Hisaab** for the whole dairy: every customer's month in one list (milk, payments, what is left), *Sabko receipt bhejiye*, and today's milk, money and the 7/30-day chart.
- **Family log** grouped by day: who said what, when, including every cancel and undo.
- **User-testing counts** on the Family log: each task on the voice screen is recorded with how it was done (spoken, typed or tapped inputs, questions asked, seconds taken) and whether it was saved, answered, cancelled or undone. The counts survive a demo-data reset, so a session with several testers adds up; *Ginti saaf kariye* clears them.
- **Installable** on the home screen (web app manifest), and it shows plainly when the server can't be reached instead of failing silently.

## How it works

```
 mic (Web Speech API: hi-IN, en-IN, and 8 more Indian languages)   or   typed / Wispr Flow text
                    │
                    ▼
   Rule parser: Devanagari → Latin, Hinglish numbers, paav/aadha/dedh,
   aaj/kal/parson, "agle N din", "13 se 15 tak", fuzzy customer names
                    │  not understood? (optional) Sarvam AI restates it in plain
                    │  Hinglish → the same rule parser reads it again
                    │  (a question no form covers: Sarvam answers it from a summary
                    │   of the records; any number not in the records is refused)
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

The UI is a React + TypeScript app built with Vite. Controls are [shadcn/ui](https://ui.shadcn.com)
components (Button, ToggleGroup) on Tailwind CSS v4, themed with the app's own palette and
sized for thumbs: 44 px buttons, large answer choices. It is designed around the family's
own notebook: indigo ink for actions, turmeric for anything that differs from the daily
routine, green for paid, red for dues. The monthly bill is drawn as a ruled khata page
with handwritten figures, so it reads like the page the family already keeps. Text is set
in Anek Devanagari, which handles Hindi and Latin script in one family. It works on a phone
(bottom navigation) and on a desktop (side rail), in light and dark mode, and the phone's
Back button moves between tabs.


## Configuration (all optional)

See `.env.example`.

| Variable | Purpose |
|---|---|
| `BUSINESS_NAME`, `UPI_ID` | Shown on bills, receipts and WhatsApp messages |
| `PUBLIC_URL` | The address customers' phones can open, used in receipt links (e.g. `https://dairy.example.in`). Empty: the address the app was opened on |
| `SEED_DEMO` | Load demo customers on first start (default `false`) |
| `DEMO_TOOLS` | Expose demo-data and user-testing reset controls. Off by default on persistent installs. The disposable Vercel demo enables these by default. |
| `DEMO_TODAY` | Pin "today" (YYYY-MM-DD) for a repeatable demo |
| `GEMINI_API_KEY` | Turns on the AI backup (below) with Google Gemini. Use a paid key for real customers |
| `SARVAM_API_KEY` | The same backup with Sarvam AI, used only when no Gemini key is set. Both empty: rules only |
| `AI_DAILY_LIMIT` | Most AI calls per day for one dairy (default 200) |
| `AGENT_DAILY_LIMIT` | Most Sarvam agent calls per day (conversation, answers, translation; default 600) |
| `I18N_CACHE_DIR` | Where translated screens are kept (default `data/i18n`) |

`npm run sarvam:check` makes one test call with the key in `.env` (the key is never printed).

### AI backup (optional)

The rules read every sentence first. The AI is asked only when they do not understand it, cannot tell whose it
is, or meet a word they would skip ("agar", "lekin", "shayad"). It restates the sentence, for the khata or the
Bazaar, and the rules read that line. It never saves or calculates anything:
- A number the person did not say is refused. If it is not clear which grahak was named, the app asks, offering the AI's guess.
- A named grahak is never sent to the Bazaar, and a Bazaar post the AI suggests always asks "khata ya Bazaar?" first.
- "Everyone except Ramesh" cannot be written yet: the app says it did not understand, without asking the AI.
- A sentence only partly understood says so aloud: "Dhyan dijiye, poori baat samajh nahi aayi. Sirf itna likha jayega: …"
- The AI is sent the sentence (with any phone number in it) and the dairy's customer names. An open question also sends
  the short summary of records described below. Gemini is told not to store requests (`store: false`). On a free
  Gemini key Google may still use the text to improve its products, so use a paid key for real customers.

`npm run ai:compare` runs the 50 unusual sentences in `scripts/ai-sentences.json` through each AI whose key is set
and counts right, asked again and wrong. Invented customers only: never add real names there.

The notes below are from testing with Sarvam AI, before Gemini was added.


The rules come first and handle most sentences on their own, for free. Only a sentence they do
not understand, or one where they cannot tell which customer it is about, goes to Sarvam AI
(`sarvam-105b-conversations`), which restates it in the plain Hinglish the rules understand. It accepts
other Indian languages: "ഹരീഷിന് നാളെ പാൽ വേണ്ട" (Malayalam) → "Harish ko kal doodh mat dena". (An early
example, "Rakesh ji ke ghar parso koi nahi rahega" → "Rakesh ko parso doodh mat dena", is now read by the
rules themselves, with no call to Sarvam.)

Sarvam knows a plain form for every database action (`FORMS` in `server/ai.js`), and a test checks that each
form is read as the right action:

| Action | What was said | Sarvam's line |
|---|---|---|
| Add a customer | "Gopal bhaiya naye aaye hain gali mein, unko 2 litre subah ka chahiye, 60 wala" | Gopal naam ka grahak add karo, 2 litre subah, 60 rupaye litre |
| Add a payment, extra milk, a stop | "কবিতা আজ 450 টাকা নগদ দিয়েছে" (Bengali) | Kavita ne 450 cash diye |
| Read a bill, a phone, everyone's hisaab | "రమేష్ ఖాతా చూపించు" (Telugu) | Ramesh ka bill dikhao |
| Change a payment, phone or name | "সুনীতার নতুন মোবাইল নম্বর 9876501234" (Bengali) | Sunita ka phone number 9876501234 hai |
| Cancel an entry, take back the last save | "நான் இப்போது சொன்னது தவறு, அதை நீக்குங்கள்" (Tamil) | abhi wala wapas lo |
| A customer leaves or comes back | "હરીશભાઈ શહેર છોડી ગયા, હવે દૂધ નહીં લે" (Gujarati) | Harish ne doodh lena band kar diya |
| Everything due was paid | "অমিত সব টাকা মিটিয়ে দিয়েছে" (Bengali) | Amit ka poora hisaab clear ho gaya |
| The customer list | "மாலையில் யார் யாருக்கு பால் போகிறது?" (Tamil) | Shaam wale grahak kaun hain? |

With the real key, 16 such sentences (one or more per action, in Hinglish, Bengali, Gujarati, Tamil, Telugu and
Punjabi) all came back as the right action, about 0.2 s each. If Sarvam answers in the person's own script
instead of Roman letters, the app asks it once more; a reply that is still not Roman is not used.

**Any other question about the dairy.** Questions that pick customers out of the list ("Sabse purana
grahak kaun hai?", "Kitne grahak UPI se dete hain?", "Kis kis ka rate 60 se zyada hai?") are now answered by
the app itself from the records, with no call. Said in another language, Sarvam only restates them into
that Hinglish form. When a question fits none of the forms ("Is mahine pichhle mahine se zyada paisa aaya
kya?"), Sarvam says so, and the app makes a second call with a short summary of the records: each
customer's milk, rate, what is due, this month's milk and payments, the last payment, and the day's
delivery. Sarvam answers from that summary in one or two sentences. In testing, before the rules took it
over, it answered "Kis kis ka rate 60 se zyada hai?" with *"Kisi ka nahi, sabka rate 60 ya usse kam hai."*
It is told to answer only what was asked, without reasons, because a made-up reason is where it went wrong in testing. The card
says the answer came from Sarvam and can be wrong. Phone numbers are not sent.
These answers are only shown and spoken: an answer cannot be saved, and every number in it must be one
that is in the records or the question. Sarvam may look a figure up but not work one out, so an answer
with a total it calculated itself is refused.

Sarvam never decides anything itself:
- The rules still read the name, dates and amounts from the restated sentence, and the ledger does all the money.
- If the restatement contains a number the person never said ("dugna doodh" → "3 litre"), it is refused.
- The card shows "Sarvam AI ne aise samjha: …". Nothing saves without the family's "haan", and the family log keeps both the original words and the restatement.
- If Sarvam is slow (more than 6 s), down, or out of credit, the app falls back to "samajh nahi aaya". Nothing breaks.
- The Bolo screen says under the mic whether Sarvam AI is on. Without the key it asks for one: "Behtar nateejon ke liye Sarvam AI API key chahiye".

With the real key, 13 more sentences about settling up, the customer list and open questions, in Bengali,
Tamil, Telugu, Punjabi, Odia and Hinglish, all came back right. A cricket question was turned away as not
about the dairy.

On 21 hard sentences the rules alone could not read (casual phrasing, English, Marathi, Bengali, Tamil, Telugu,
Gujarati, Punjabi, Kannada, Malayalam, off-topic talk), it got 16 right. It sent the other 5 back as "not understood"
or asked a question. It saved nothing wrong. Each call took about 0.2 s and cost about ₹0.02.
Results can vary a little from run to run.

## Project layout

```
server/
  parser.js    Hindi/Hinglish/Devanagari → structured command (no network)
  ai.js        optional Sarvam AI backup: restates sentences the rules don't understand,
               and answers other questions from a summary of the records
  actions.js   read-backs, clarifying questions, conflict checks, commits, voice cancel and undo
  ledger.js    deterministic billing engine
  bill.js      parchi lines and WhatsApp text
  receipt.js   receipt PDFs (drawn directly, no PDF library) and their self-contained links
  db.js        SQLite schema (Node built-in driver) and audit log
  seed.js      demo data relative to today
  index.js     HTTP API (commands, undo, calendar, bills, delivery, log, dashboard summary)
api/index.js   Vercel entry: the same app as a serverless function (demo link only)
web/           React + TypeScript UI (Vite)
  src/screens  Bolo (one mic), Grahak (with Delivery), Hisaab, Family log
  src/components  read-back sheet, khata-page bill, milk calendar, operator picker, toast
  src/lib      API client, speech (recognition + read-back), formatting
test/          85 tests: billing rules, PRD voice examples, API flows (undo, calendar,
               delivery questions, user-testing counts), voice edits (cancel, undo,
               corrections, stop and restart, customer details), one-sentence new
               customers, everyone's hisaab and receipt PDFs, everyday phrasing
               ("clear kar do", "kitne log hain", questions never saved), and every
               database action and open question through the Sarvam backup (with a
               stand-in, no key needed). plain-speech.test.js: 211 everyday
               sentences read with no key, and the list questions' answers
```

## What it depends on

| Dependency | Used for | Cost | Risk and fallback |
|---|---|---|---|
| Browser speech recognition (Web Speech API, `hi-IN` / `en-IN`) | Turning speech into text | Free, built into Chrome, Edge and Safari | Chrome sends audio to Google's speech service, so it needs a connection, and the browser vendor controls quality and availability. Fallback: type, or dictate into the text box with any keyboard or Wispr Flow. The parser only needs text, so the speech engine can be swapped without touching billing. |
| Browser speech synthesis | Speaking the read-back | Free, on the device | Voice quality varies by phone. The read-back is always shown on screen too. |
| WhatsApp `wa.me` links | Sending bills, reminders and the delivery list | Free | Needs a human tap; no WhatsApp Business API, so nothing is sent automatically. |
| Sarvam AI chat API (`sarvam-105b-conversations`), optional | Restating sentences the rules don't understand, including other Indian languages, and answering other questions about the dairy from the records | About ₹0.02 per call (₹10 per 1M input tokens and ₹25 per 1M output tokens, introductory pricing); an open question takes two calls. New accounts get ₹100 of free credit, about 5,000 calls. Only sentences the rules miss are sent. | Paid, outside service. The sentence and customer names go to Sarvam; for an open question, also a summary of the records (milk, rates, dues, payments, not phone numbers), up to 200 customers. If the key is missing, the service is down, credits run out (402) or rate limits hit (60 requests a minute on pay-as-you-go), the app falls back to the rules alone. `AI_DAILY_LIMIT` caps the spend. |
| Node.js 24, SQLite (built into Node), Express | Server, storage | Free, open source | One container, one data file. |
| Vercel (Hobby plan), only for the public demo link | Hosting https://dairysathi.vercel.app | Free tier | Function instances keep their own temporary data, which resets. The free tier has usage limits (each phone checks for updates every 3 s). The product itself does not depend on Vercel: `docker compose up` runs anywhere. |

The parser and the ledger are deterministic code, so money is never guessed. The only paid call is
the optional Sarvam backup. It can only restate a sentence, or answer a question with figures already in
the records; the rules and the family's "haan" decide what is saved.

## Known limits (prototype)

- Without the Sarvam key, the voice parser is rules only, so a phrasing nobody planned for gets "Samajh nahi aaya" and a request to say it again. Other Indian languages need the key. The read-back is always in Hinglish. It never guesses money: when a name, date or amount is unclear, it asks. It was checked against 190+ unscripted sentences (Hinglish, Devanagari, English, number words, weekdays, "2 din pehle", self-corrections like "kal, nahi nahi, parso") and the edge cases are in `test/edge.test.js`.
- The rules now do most of the work without the key. We wrote 113 everyday sentences (casual days off, payments, extras, new customers, list questions) and fixed what they missed, then wrote 98 more: the rules read 91 of those 98 right before any fix for them. All 211 are in `test/plain-speech.test.js` and pass. These sentences are our own, not real users': the field test will show how real families say things.
- One instruction at a time: "Ramesh aur Suresh dono ko…" asks which one to save first. A routine like "har somvar" is asked about, not saved.
- The server re-checks every command before saving it (real customer, real dates, amounts and quantities in range), whatever the browser sends.

- Speech recognition quality depends on the browser (Chrome/Edge). Firefox falls back to typing.
- Browsers only allow the mic on a secure page: `http://localhost` on the same computer, or `https`. Opening `http://<computer-ip>:3000` on a phone shows the app but the mic is blocked (the app says so). To try voice on a phone, open the live link (https://dairysathi.vercel.app) or put your own copy behind https.
- The phones stay in sync by polling every 3 seconds, which is fine for a family of 2–3. In private mode each person signs in with an SMS code; the open demo picks an operator name on each phone instead.
- Understanding a sentence needs the server. If the network drops after the read-back, the confirmed save waits on the phone and is sent by itself when the network is back (counted once). A whole sentence cannot be understood offline.
- WhatsApp sharing uses `wa.me` links and needs a human tap. WhatsApp lets no app send messages by itself except through the paid WhatsApp Business API (a Meta business account, approved message templates, per-message fees), which would break the "no keys, no paid services" rule. So *Sabko receipt bhejiye* prepares every receipt and opens each customer's chat in turn with the message written; the family taps Send. Reading WhatsApp messages automatically is out of scope.
- Receipt PDFs use the PDF's built-in fonts, so ₹ is printed as "Rs" and a name written only in Devanagari is left off the PDF (the WhatsApp text keeps it). A receipt link is not signed: it shows what its link says, so treat it like the WhatsApp text, not like a stamped document.
- Open business rules (PRD §20) use stated defaults: compensation is valued at the skip-day rate, and skipped litres stay eligible across months.
