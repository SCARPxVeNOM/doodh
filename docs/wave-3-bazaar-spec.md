# DOODH Wave 3 | Bazaar and family access spec

12 December 2026 · Draft for approval

This spec settles the rules for the next build. It follows the [blueprint](wave-3-blueprint.md) and [implementation plan](wave-3-implementation.md). Where they differ, this spec wins.

**Target:** a two-phone demo, built to pilot quality. Subscription payments and alerts come later.

## 1. Who uses what

| Person | Access |
| --- | --- |
| Household (grahak) | Receives a receipt link. No login. Never sees or hears about the Bazaar. |
| Any milk business: dairy, small dairy, chai shop, sweet shop | One login with **both** the khata and the Bazaar. Neither must be set up to use the other. |
| Family member of a business | Same khata and same Bazaar posts as the owner, under their own name. |

The Bazaar is business to business. A Bazaar action never creates, changes or settles a khata entry.

## 2. One mic

There is no Bazaar page, tab or menu. Everything starts from the mic on the existing Bolo screen. Three things can appear there:

1. **Understood card** (exists today): what was heard, before saving.
2. **Match card:** up to three matches, gone when the next instruction starts.
3. **Call button:** the phone needs a tap to place a call.

Typing stays available as it is today.

**Answers and saves**
- Questions are answered at once.
- Anything that changes milk, money or a post is read back, then saved only after "haan".
- Our code calculates every litre and rupee. AI may only restate an unusual sentence, which then goes through the same rules and the same read-back.

## 3. Khata or Bazaar

Checked in this order:

1. **A known grahak is named → khata.** "Ramu ko 20 litre diya". This holds even if that grahak is also a business.
2. **Bazaar words and no grahak → Bazaar.** Buying, selling, looking for milk, "bik gaya", "meri post". "20 litre doodh bechna hai"
3. **Milk given or received, no name** ("das litre diya"):
   - With a matching open post, ask: "Grahak ko diya ya Bazaar mein?"
   - Without one, it goes to the khata, which asks which grahak, as today.
4. **An unknown name with Bazaar words** ("Ramesh ko 8 litre bik gaya"): ask the same question.

Quantity never decides. Money with no milk ("paanch sau mil gaye") is always a khata payment. Every read-back says "khata mein" or "Bazaar mein".

## 4. Bazaar behaviour

### Unit
The Bazaar deals in **litres**, the same as the khata. Posts, matches, balances and prices are shown and spoken in litres ("5 litre", "₹60 litre"), with "aadha litre" and "paav" for smaller amounts. The app never shows or says ml in the Bazaar. If someone says "kilo" or "kg", it counts as the same number of litres, as the khata already does, and the read-back says litres.

### Joining
On the first Bazaar instruction, the app asks once for:
- **Location:** phone GPS with permission. If denied, or less accurate than 1 km, the owner picks from a locality list kept in a config file.
- **Consent:** "Aapka number Bazaar ke members ko call ke liye milega. Theek hai?" Without a yes, they can search but cannot post.

The original instruction continues afterwards. "Meri jagah badlo" updates the location.

### Posting
"Kal subah aath baje tak 15 litre gaay ka doodh chahiye."

| Detail | Rule |
| --- | --- |
| Buy or sell, quantity, deadline | Required. Ask for whichever is missing. |
| Cow or buffalo, morning or evening milk, price per litre, fat | Optional. Never asked. Fat is spoken as "seller ne bataya". |
| Quantity | 0.5 to 2,000 L. |
| Deadline | Within 48 hours, because milk spoils. Read back as a full date and time, India time. |
| Similar post already open | Same direction and milk type: warn before saving. |

Milk only. Asking for curd or paneer gets "Abhi sirf doodh".

### Finding and calling
- Show the opposite direction, within 5 km, with a compatible milk type. An unstated type matches any. Smaller quantities count.
- Read the nearest three. "Aur batao" gives the next three.
- With no match, offer to look up to 10 km, then offer to post a request.
- Never show: own, paused, closed, expired, blocked or suspended posts.
- Others see shop name, locality and rounded distance ("lagbhag 2 km"). The server never sends coordinates.
- "Pehle wale ko phone lagao" rechecks the post, then shows the number and call button.
- "Nahi bani", "busy hai", "doodh khatam" or "agla batao" moves to the next match.
- A call reserves nothing. The post stays open until its owner reports the pickup or says "meri post rok do".
- A business can reveal the numbers of at most 20 different businesses a day.

### After pickup
"Aath litre bik gaya" or "aath litre mil gaya".

| Situation | Rule |
| --- | --- |
| Several open posts fit | Ask which one. |
| More than the remaining milk | Read back that only the remaining amount is recorded and the post closes. |
| Wrong amount saved | "Wapas lo" restores it. The history keeps both entries. |
| Reported late | Allowed for 24 hours after the deadline. The post stays hidden. |
| Someone else in the family updated first | Read out the new balance and ask again. |
| Same save sent twice | Counts once. |

Each side updates only its own post. One person's word never changes the other's.

### Managing posts
All by voice: ask the balance, pause, resume, change quantity, price or deadline, and close. Resuming keeps the original deadline. Quantity cannot go below what has been collected.

### Safety
- **Block:** works both ways, on results and calls. "Block hatao" reverses it.
- **Report:** saved for us to review. A command-line script lists reports and suspends a business.
- **Leave:** "Bazaar chhodo" closes posts and deletes the saved location and consent. The khata stays.

## 5. Sign-in and family

1. **No wasted SMS code.** The code is verified first. A new number then gets ten minutes to give name and locality, without a second code.
2. **Adding family.** The owner says "Parivaar mein Suresh ko jodo, number 98…". Digits are read back. Suresh joins when signing in with that number within 7 days, after confirming the dairy's name.
3. **Removing family.** "Suresh ko app se hatao" ends their access on every phone at once. Past entries keep their name. Only an owner can add or remove, and an owner cannot be removed.
4. **One number, one business.** A number that already has its own khata cannot be added to another.
5. **Lost phone.** Signing in elsewhere and saying "sab phone se logout karo" ends all of that person's sessions.
6. **SMS limit.** Five codes per number per day, on top of today's limits. The count survives a restart.

## 6. Khata saves count once

Each understood instruction gets an ID when first heard, kept through any follow-up questions. The save and its ID are written together. Repeating a save returns the first result and changes nothing.

If the network drops, the card stays and the app offers "Dobara bhejein?", which reuses that ID.

## 7. Engineering shape

| Part | Job |
| --- | --- |
| `server/bazaar.js` (extend) | Posts, matching, blocks, contact limits. Own file, `bazaar.sqlite`. Business ID always comes from the session. |
| `server/bazaar-voice.js` (new) | Understands Bazaar sentences and runs the same steps as the khata: preview, ask, confirm, save. |
| `server/voice-router.js` (new) | Applies section 3 and picks a handler. `parser.js` stays khata only. |
| `server/identity.js` (extend) | Invitations, removal, pending registration, SMS count. |
| `Speak.tsx` (extend) | Match card, call button, location permission, retry. |

- **Post history:** pickups, undo, edits, pause and close become one list of numbered events per post. This replaces the pickup table, which has never been deployed. Remaining milk is always calculated from that list.
- **Paid access:** one server check guards posting and number reveal. Every member passes it for the demo.
- **Spoken choices:** the app sends back the IDs of the matches it just read. The server rechecks each before using it.
- **Sign-in required:** the Bazaar runs only in private mode. The open demo mode answers "Bazaar ke liye login kijiye".
- **Local testing:** a fake SMS code works only when the server listens on localhost. The server refuses to start with it otherwise. Two real phones need Twilio and HTTPS.

## 8. Build order and checks

| Step | Done when |
| --- | --- |
| 1. Safe saves, sign-in, family | A save sent twice adds one entry. A new user needs one code. Two family members see the same balance. A removed member is refused on their next request. |
| 2. Post, find, call | A chai shop needing 15 L finds a 20 L offer nearby and gets the number. Distant, blocked, paused and expired posts never appear. |
| 3. Pickup and managing posts | After 8 L, the buyer's post says 7 L left and the seller's says 12 L. Undo restores 8 L. Ramu's bill is the same before and after. |
| 4. Phone rehearsal | Steps 1 to 3 done by voice on two phones, recording every tap that was needed. |

Each step starts with failing tests and ends with the full tests, typecheck and production build passing. Routing gets a table of real sentences, including every existing khata sentence, which must still go to the khata.

## 9. Not in this build

Payments, curd and paneer, ratings, chat, delivery tracking, price suggestions and full offline use. Added afterwards (see the README): alerts in the open app, notifications for a closed app, and dictated business purchases and sales. A sale naming a business the khata does not know now asks "Grahak ko diya, Bazaar mein, ya vyapar ki entry?".
