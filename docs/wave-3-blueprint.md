# DOODH Wave 3 | The Dairy Khata and Doodh Bazaar

Product and engineering blueprint · 9 December 2026

Starting revision `c5244ed` on `main`. The working tree carries the subsequent khata and repo cleanup. The [implementation plan](wave-3-implementation.md) names the code changes, dependencies and release checks.

## What we are building

One dairy owner can do two jobs by speaking Hindi or Hinglish. **The Dairy Khata** is the free private record of household deliveries and money owed. **Doodh Bazaar** is the ₹49/month local business community for finding milk, curd or paneer to buy or sell. A member can use Bazaar without adding household customers.

For the khata, the owner enters a grahak’s name, quantity, slot, effective start date and rate once. Each regular day counts automatically. The owner speaks exceptions, payments and corrections. A household can keep its own notes and receive a receipt without an account. For Bazaar, the member chooses what to advertise. A call establishes the deal, and a physical pickup changes the posted balance. The owner may separately dictate business purchases or sales at month end. A Bazaar pickup must never become a household charge.

## What the current repo gives us

| Area | Evidence and implication |
| --- | --- |
| Daily ledger | [ledger.js](../server/ledger.js) derives each date from the applicable schedule, rate and exceptions. Keep this calculation. A nightly job inserting a delivery per household would introduce a second source of truth. |
| Voice | [Speak.tsx](../web/src/screens/Speak.tsx), [parser.js](../server/parser.js), [actions.js](../server/actions.js) and [speech.ts](../web/src/lib/speech.ts) implement listening, clarification, read-back and confirmation. [ai.js](../server/ai.js) provides an optional language fallback. Extend the interaction pattern while keeping quantities, money and permissions deterministic. |
| Month end | [index.js](../server/index.js), [bill.js](../server/bill.js) and [Receipts.tsx](../web/src/components/Receipts.tsx) build individual and batch statements, version final bills and prepare receipts. The current WhatsApp flow requires a person to send the prepared message. Count external handoffs separately when measuring voice completion. |
| Identity | [api.ts](../web/src/lib/api.ts) sends a locally stored operator label. [db.js](../server/db.js) holds one shared set of customers and audit records. Before admitting independent businesses, every private operation needs an authenticated business context. |
| Storage | The [Docker deployment](../docker-compose.yml) has a persistent volume. The [Vercel entry point](../api/index.js) seeds instance-local temporary SQLite. Use durable storage for the pilot. Reserve demo seeding and reset routes for a separate demo dataset. |
| Verification baseline | All 85 Wave 2 tests, TypeScript and the production build passed on Node 24 at the hygiene checkpoint. The implementation plan records the checks for the new work. |
| Bazaar implementation | The [SQLite store](../server/bazaar.js) supports milk buy/sell listings and independent, versioned pickup confirmations. Its [tests](../test/bazaar.test.js) cover expiry, retries, ownership and household bill isolation. An authenticated service and a voice screen are still required to use it from a phone. |

### The first morning and the first month end

Ramu starts at 1 L each morning on his agreed date. If he joins on the tenth, the first nine days accrue zero. A payment changes his balance. An approved missed delivery changes the delivered litres and its charge. Milk supplied later as compensation restores the value of its original credit. The delivery round answers what to carry, while a closed-month bill answers what happened. An owner should be able to hear which day, household and amount changed.

After the household round, the same dairy might have 20 L left. The owner can find a chai shop seeking 15 L and call it. When 8 L changes hands, the seller can record 8 L sold. The chai shop can separately record 8 L received. Neither action belongs on Ramu’s bill. A private month-end business entry is a further, explicit instruction.

## The voice journeys

| Spoken job | Expected behaviour |
| --- | --- |
| “Naya grahak Ramu, ek litre subah, saath rupaye litre.” | Read back name, start date, 1 L, morning and ₹60/L. On confirmation, create the schedule and rate together. If names are ambiguous, ask which grahak. |
| “Ramu ko aaj aadha litre extra diya.” Then “Kal doodh mat dena.” | Clarify paid extra versus compensation when needed. For a paid extra the sequence is 1.5 L today, 0 L tomorrow, 1 L the day after. No daily delivery confirmation is needed. |
| “Ramu ke paanch sau aaye.” / “Sabka hisaab kar do.” | Clarify cash or UPI. Confirm the payment, read bills aloud, accept corrections, prepare final receipts and identify each recipient. A 30-day month at 1 L/day, two skips and one paid extra litre gives 29 L. At ₹60/L, opening ₹120 and paid ₹500, closing due is ₹1,360. |
| “Kal subah aath baje tak pandrah litre gaay ka doodh chahiye.” | Draft a Bazaar buy post for 15 L until 8 a.m. local time. Read the date and time aloud. Ask for a deadline if missing. Publish only on confirmation. |
| “Paas mein kaun bech raha hai?” / “Pehle wale ko phone lagao.” | Read product, remaining quantity, optional rate, distance and deadline for a short list. Keep the spoken selection tied to that result. Recheck visibility and subscription before offering the call. |
| “Aath litre mil gaya.” / “Chhe litre bik gaya.” | Identify the owner's active buy or sell post. Read back the pickup and resulting balance. If multiple posts fit, ask. A second identical network request must leave the balance unchanged. |
| “Meri post rok do.” / “Meri post phir dikhao.” | Pause or resume by voice. Also support edit, delete, partial fulfilment, notification preferences, exact-pin consent and blocking. A paused post retains its original deadline. |

After the user enables the microphone, every in-app job should have a spoken path through its last in-app action. First-run permission, payment-provider authorisation, phone calls and WhatsApp handoff are explicit transitions. Test what the person actually has to do on their phone. A failed mic or network request should preserve the draft and announce whether a save occurred.

## Membership and listing rules

- Registration collects name, phone and location; shop name is optional. Home-run dairies, dairy shops and business buyers such as chai sellers may join. A registered free member can hear nearby aggregate demand. Posting and accessing contact numbers require an active subscription.
- One listing has a buy/sell direction, product, quantity and unit, locality, deadline and author. Milk type, offer/asking price and exact pickup pin are optional. Show approximate distance by default. A seller may provide measured fat content as a seller-reported detail. Price and quality acceptance are agreed directly.
- Start discovery within a few kilometres. Tune the default radius against actual pickup travel during the pilot. Match opposite directions, compatible product, milk type where specified, units, locality and open time window. Smaller quantities qualify. An opted-in buyer seeking 7 L may receive a nearby 5 L match.
- Derive remaining quantity from confirmed physical pickups. At zero, close the post. Hide paused, deleted, completed or expired listings from discovery. Check the deadline when serving the feed and before accepting a change. Notify the author once on expiry, even if a worker retries. Blocks apply to discovery, details, alerts and contact access.
- A buyer and seller each control their own listing. **Example:** a 15 L request and a 20 L offer connect by phone. After 8 L is collected, the buyer has 7 L outstanding and the seller has 12 L available. Either owner can update independently. A later 7 L pickup closes the buyer's request. Avoid inferring that both sides have confirmed from one person's update.

## Proposed engineering design

| Boundary | Implementation direction |
| --- | --- |
| Business identity and private data | Proposed pilot layout: a central store maps authenticated accounts to businesses, each dairy has a server-selected SQLite khata, and a separate store holds Bazaar listings. An authenticated session chooses the database for the entire request. This lets the existing ledger retain its customer IDs and calculations. Keep the AI cache, receipt identity, activity and task telemetry within the same boundary. |
| Existing records | Rehearse a WAL-consistent backup of the legacy database, register the restored copy to the designated founding dairy, then compare customer IDs, opening balances, final bill versions and audit counts. Repeat the adoption and restart the service to check that records stay in place. A second business starts with an empty khata. |
| Voice dispatch | Keep the existing khata parser for household intents. Route Bazaar intents to a separate handler using the same preview → clarify → confirm rhythm. Disambiguate “10 litre diya” between a household entry and a Bazaar pickup. Read back the destination before writing. |
| Bazaar data | Store listings, pickup adjustments, blocks, preferences and notification events. Use an explicit unit and fixed precision per quantity. Store an absolute expiry instant and render it in local time. On concurrent writes, validate remaining quantity and version in one transaction. Record a unique operation ID and return the prior result on retry. |
| Paid access | Store subscription status and paid-through time separately from khata access. A verified provider event grants entitlement once. Check it on the server for each protected operation. Proposed lapse behaviour: private khata and aggregate preview remain accessible; suppress expired members’ active offers and allow their owners to close them. Validate lapse policy in the pilot. |
| Receipts and handoffs | Today the share link embeds a receipt snapshot. For the pilot, propose an opaque share reference restricted to one final snapshot, accessible to its intended recipient without signup. Mark opening a share sheet as a handoff; reserve “sent” or “delivered” for evidence that supports it. |
| Storage and notifications | Suggested first pilot: one Express service with persistent SQLite, backups and a tested restore. Use a durable notification queue with unique event keys. Recheck matching, blocks, preferences and deadline at send time. Test foreground alerts and opt-in background delivery separately. |
| Monthly business records | Add an owner-confirmed, dated business sale/purchase entry with counterparty, quantity, rate and amount. Report it separately from household receivables. A listing update neither creates nor settles this entry. |

## What the pilot must demonstrate

1. **At the dairy.** An owner adds a grahak by voice, speaks an exception and a payment, reviews one named closed-month bill, and hears confirmation of the action. The other family operator sees the same balance. A household receives its receipt without creating an account.
2. **Across two businesses.** Registered owners on separate phones discover compatible milk posts within the pilot radius. They negotiate on a direct call and independently confirm two pickups. The feed reflects the remaining milk, and an expired post disappears even if notification delivery is delayed.
3. **At renewal.** A member can report whether the community helped sell surplus or avoid a trip. Record paid renewals and the number of eligible expiring memberships before drawing a pricing conclusion.

₹49/month is the working Bazaar price. The opening radius, trial or ₹30 offer, and preferred alert channel are pilot decisions. Capture actual travel distances, quiet hours, opt-ins, eligible renewals and reasons for declining during the survey. Keep the private khata free.

## Pilot scorecard

| Measure | Counting rule |
| --- | --- |
| Surplus litres sold | Count seller-confirmed milk collected through a Bazaar introduction. Count each pickup once. Keep buyer fulfilment and other product units separate. |
| Trips avoided | Ask how many search trips the owner avoided, including zero. Label the count as self-reported. |
| Estimated fuel | Compare usual travel with actual travel, including extra buyer pickup distance. Estimate each vehicle’s fuel separately using its mileage. At 40 km/L, a reduction from 10 km to 4 km saves an estimated 0.15 L. Retain negative results and report coverage. |
| Voice usability | Extend existing task counts to the complete job: spoken-only completion, retries, clarification turns, time, corrections and external handoffs. Sample khata and Bazaar jobs separately. |
| Community usefulness | Track posts with a confirmed pickup before deadline, time to first pickup, paid members who return and renewals. Treat counts with missing owner updates as incomplete evidence. |

**First working demo:** use one household account record and two business logins. Show Ramu’s correct private bill, then a 15 L chai-shop request filled in two collections. Reopen Ramu’s bill to demonstrate that neither pickup changed his balance.
