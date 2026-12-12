# DOODH Wave 3 implementation plan

Working plan for the Scaler × Wispr Wave 3 build, 9 December 2026. The [product blueprint](wave-3-blueprint.md) defines the people, prices, voice journeys and field measures. This plan gives the order in which the team can ship and verify them.

## Current working tree

### Private khata verification

Node 24 passed all 110 tests, the frontend typecheck and the production build. The HTTP tests cover two dairies with the same customer ID, session expiry and sign-out, rejection of a draft from another session, and sharing and revoking a finalized receipt. Legacy adoption was rehearsed with synthetic records and compared at two month ends.

The pilot gate is a two-phone rehearsal with live Twilio Verify SMS over HTTPS and an offline adoption rehearsal using a copy of the founding dairy's data. Keep demo seeding off for these checks.

### First implementation increment

| Workstream | Deliverable | Acceptance check |
| --- | --- | --- |
| Household billing | Resolve the same spoken billing period consistently during statement review and finalization. | Exercise an explicit year and a current-month request early in the month. |
| Month-close rehearsal | Run a household example through the HTTP voice and billing routes. | Reconcile the final snapshot with independently calculated litres, charges, payments and balance. |
| Business identity | Store accounts, businesses, memberships and expiring sessions in a central SQLite database. Accept a verified phone identity at the service boundary. | Exercise registration, repeat sign-in, session expiry and revocation against the store. |

Integrate these changes against the existing working tree and run the full tests, typecheck and production build. The following increment connects a phone verification provider and resolves private requests to the signed-in business. Before enabling a second dairy, rehearse legacy data adoption and verify isolation across two phones.

| Area | Implemented in this checkout | Remaining release check |
| --- | --- | --- |
| Household khata | The ledger derives regular deliveries from the effective schedule. The statement, calendar and spoken historical totals share a delivered-litre calculation. | Compare a month of actual household records with the owner's paper khata. |
| Dairy storage | The polling revision belongs to the dairy database, persists across restarts, and rolls back with the audit write. The normal persistent service omits both HTTP reset routes. The UI reads the same demo setting as the server. | Put the request behind an authenticated membership and prove isolation with two operators from different businesses. |
| Bazaar quantities | The internal SQLite store creates a milk request or offer, records confirmed pickups, and derives the remaining quantity and status. Each operation has a retry key. Each pickup checks the version the owner reviewed. | Expose it through the authenticated API and the spoken posting and pickup flows in milestone 3. |

## Build sequence

| Milestone | Implementation tickets in dependency order | Gate to move on |
| --- | --- | --- |
| **1 · Trust the khata** | Honor the spoken start date when creating a grahak. Show that skipped and missing milk, paid extras, compensation at the credited rate and payments produce consistent statements. Add a spoken confirmation to finalize a named household’s closed month. Keep batch bill review available. | With 1 L/day at ₹60, the first nine days before a tenth-of-month start contribute 0 L and ₹0. An approved half-litre miss deducts 0.5 L and ₹30. Demonstrate an individual bill from the owner's first instruction through confirmation, then inspect the saved snapshot. |
| **2 · Give each dairy a private khata** | Register a phone-verified owner with name and locality. Create a business and membership. Issue a server session. Introduce the database resolver ahead of private routes. Adopt the founding dairy’s old data. Give each business its own receipt settings and AI context. | Two businesses each have a Ramu with the same numeric customer ID. Their cards, voice answers, bills, audit, undo, task counts and polling stay isolated. Sign out on a shared phone, switch businesses and retry an old draft. Rehearse restore and re-adoption using a copy. |
| **3 · Find milk, call and record pickup** | Attach a Bazaar handler to the voice dispatcher. Collect direction, milk type, quantity, location, optional quote and deadline. Add nearby discovery, winner-independent partial matching, contact reveal, exact-pin consent, blocking, and owner edit/pause/resume/delete. Connect physical pickup confirmation. Use test entitlements for the two-phone rehearsal. | A chai shop can find a nearby 20 L offer for its 15 L request. The owner chooses whom to call. After 8 L is collected, the buyer’s own post reads 7 L outstanding and the seller’s reads 12 L available once each confirms. A retried confirmation deducts once. Outside-radius, blocked and expired offers stay out of results and contact lookup. |
| **4 · Operate a paid community** | Verify subscription events and paid-through dates on the server. Add the free demand summary, expiry notices and opt-in nearby alerts. Resolve retry and delayed delivery. Introduce curd and paneer with explicit units. Add separately dictated business purchases/sales at month end. | Verify initial payment, duplicate event, lapse and renewal. An expired post disappears immediately and its author gets one expiry notification when delivery is available. Household balances stay identical before and after a Bazaar pickup or a private business purchase. |
| **5 · Run one locality** | Enrol the founding dairy, a second supplier and willing business buyers. Observe one morning round, a real month close and actual trades. Collect the measures in the blueprint. | Report denominators, missing reports, seller-confirmed litres, self-reported avoided trips, estimated net fuel change and paid renewals. Decide price and radius with participating businesses. |

Work that can overlap: a second developer can build the Bazaar quantity store and its tests during milestone 1. Sign-in and private database selection gate the first shared phone demo. A real subscription provider gates accepting money. A physical-phone session gates any claim of end-to-end voice usability.

## Next engineering handoff

1. **Identity and private routing.** Add account, business, membership and expiring session records in a central SQLite database. Resolve the active membership on every private API request. Use a server-owned business-to-file mapping. The current operator picker is a family display name. Start with one business per new registration and allow multiple family operators through memberships.
2. **Legacy adoption.** Take a SQLite-consistent backup, restore to a new location, and explicitly map it to the founding dairy. Compare customer IDs, record counts, payments, final snapshots and balances at two month ends. Make registration of the same backup repeatable. Revert the deployment to the old data path if reconciliation fails. Disable demo seeds and tools for the pilot.
3. **Route and session acceptance.** Keep health public. Gate parse, answer, commit, direct customer writes, calendars, delivery, bill preparation/finalization, receipt creation, void/undo, pending, activity, summary, tasks, meta and version. Clear drafts and cached customer results on sign-out. Add a recipient-only opaque link for a single final receipt. Test an expired session, two simultaneous operators and an account switch between preview and confirmation.
4. **Bazaar integration contract.** The server supplies the authenticated business ID. A milk listing supplies direction, locality, integer mL, optional paise/L, an absolute deadline and an operation ID. An owner confirms collection with a listing ID, mL, reviewed version and operation ID. A stale version requires a fresh spoken readback. Add origin coordinates and visibility rules before providing cross-business discovery. Agree on radius and time in Asia/Kolkata at the UI boundary.

## Phone rehearsal

| Speaker and instruction | What to observe |
| --- | --- |
| Owner: “Naya grahak Ramu, das tareekh se ek litre subah, saath rupaye litre.” | Name, date, slot, quantity and rate are audible before save. Try a second household with a similar name. Check the first billed day. |
| Owner: “Ramu ka pichhle mahine ka bill final karo.” | Hear the household, month and balance, decline once, then confirm. Confirming a retry should return the same bill version. Change an underlying record on the second phone and verify what happens to the old preview. |
| Chai seller: “Kal subah aath baje tak pandrah litre doodh chahiye.” | Hear the date and local deadline, find a smaller nearby offer and request its phone number. Record whether mic permission or the dialler requires a tap. |
| Dairy owner after collection: “Aath litre bik gaya.” | If several offers are open, the app asks which one. Hear the new balance before saving. Repeat after losing the connection. Reopen Ramu’s household bill and compare its balance. |

Use Node 24 with the checked-in lockfile. Run `npm test`, `npm run typecheck`, and `npm run build` at each milestone. The server tests exercise transcripts, SQLite and HTTP. The phone rehearsal additionally exercises microphone recognition, spoken prompts, permissions, delivery under a poor connection and external handoffs.
