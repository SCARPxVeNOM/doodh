import { randomUUID } from 'node:crypto';

const DAY = 24 * 3600_000;
const LATE_MS = DAY; // a pickup may be reported this long after the deadline
const MAX_WINDOW_MS = 2 * DAY; // milk spoils
const CALLS_PER_DAY = 20;

const schema = `
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 2000;
  CREATE TABLE IF NOT EXISTS places (
    business_id TEXT PRIMARY KEY, lat REAL NOT NULL, lng REAL NOT NULL, locality TEXT
  ) STRICT;
  CREATE TABLE IF NOT EXISTS consents (account_id TEXT PRIMARY KEY, business_id TEXT NOT NULL, at INTEGER NOT NULL) STRICT;
  CREATE TABLE IF NOT EXISTS suspensions (business_id TEXT PRIMARY KEY, at INTEGER NOT NULL) STRICT;
  CREATE TABLE IF NOT EXISTS posts (
    id TEXT PRIMARY KEY, business_id TEXT NOT NULL, account_id TEXT NOT NULL,
    direction TEXT NOT NULL CHECK (direction IN ('buy','sell')),
    milk TEXT CHECK (milk IN ('cow','buffalo')), slot TEXT CHECK (slot IN ('morning','evening')),
    fat REAL CHECK (fat > 0 AND fat < 20),
    quantity_ml INTEGER NOT NULL CHECK (quantity_ml > 0),
    price_paise INTEGER CHECK (price_paise > 0),
    expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS posts_expiry ON posts(expires_at);
  CREATE INDEX IF NOT EXISTS posts_owner ON posts(business_id, expires_at);
  -- Everything that happened to a post, in order. Milk left is always worked out from this list.
  CREATE TABLE IF NOT EXISTS post_events (
    post_id TEXT NOT NULL REFERENCES posts(id), version INTEGER NOT NULL CHECK (version >= 2),
    kind TEXT NOT NULL CHECK (kind IN ('pickup','undo','edit','pause','resume','close')),
    ml INTEGER, undoes INTEGER, detail TEXT,
    account_id TEXT NOT NULL, at INTEGER NOT NULL,
    PRIMARY KEY (post_id, version)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS post_events_account ON post_events(account_id, at);
  CREATE TABLE IF NOT EXISTS blocks (
    business_id TEXT NOT NULL, blocked_id TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (business_id, blocked_id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS calls (
    business_id TEXT NOT NULL, called_id TEXT NOT NULL, post_id TEXT NOT NULL, at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS calls_day ON calls(business_id, at);
  CREATE TABLE IF NOT EXISTS reports (
    id INTEGER PRIMARY KEY, business_id TEXT NOT NULL, reported_id TEXT NOT NULL, post_id TEXT NOT NULL, text TEXT, at INTEGER NOT NULL
  ) STRICT;
  -- Alerts a shop asked for. wants: the kind of post it wants to hear about.
  CREATE TABLE IF NOT EXISTS alerts (
    business_id TEXT NOT NULL, wants TEXT NOT NULL CHECK (wants IN ('buy','sell')), milk TEXT CHECK (milk IN ('cow','buffalo')), at INTEGER NOT NULL,
    PRIMARY KEY (business_id, wants)
  ) STRICT;
  -- Posts a shop has already been told about, so none is an alert twice. Its own post here means "time is up" was said.
  CREATE TABLE IF NOT EXISTS told (
    business_id TEXT NOT NULL, post_id TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (business_id, post_id)
  ) STRICT;
  -- Deals Sathi worked out between a selling and a buying post (bazaar-deals.js). Both owners say haan.
  CREATE TABLE IF NOT EXISTS deals (
    id TEXT PRIMARY KEY, sell_post TEXT NOT NULL REFERENCES posts(id), buy_post TEXT NOT NULL REFERENCES posts(id),
    seller_id TEXT NOT NULL, buyer_id TEXT NOT NULL, ml INTEGER NOT NULL CHECK (ml > 0), price_paise INTEGER NOT NULL CHECK (price_paise > 0),
    rounds TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('proposed','agreed','declined','gone')),
    seller_ok INTEGER NOT NULL DEFAULT 0, buyer_ok INTEGER NOT NULL DEFAULT 0,
    told_seller INTEGER NOT NULL DEFAULT 0, told_buyer INTEGER NOT NULL DEFAULT 0,
    say_seller TEXT, say_buyer TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    UNIQUE (sell_post, buy_post)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS deals_seller ON deals(seller_id, status);
  CREATE INDEX IF NOT EXISTS deals_buyer ON deals(buyer_id, status);
  -- Same table as the khata's, so saveOnce() works here too.
  CREATE TABLE IF NOT EXISTS saves (
    operation_id TEXT PRIMARY KEY, digest TEXT NOT NULL, result TEXT NOT NULL, at TEXT NOT NULL DEFAULT (datetime('now'))
  ) STRICT;
`;

const cleanMeet = (s) => String(s).replace(/\s+/g, ' ').trim().slice(0, 60) || null;

export class BazaarError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
const fail = (code, message) => { throw new BazaarError(code, message); };

export function kmBetween(a, b) {
  const rad = Math.PI / 180;
  const h = Math.sin((b.lat - a.lat) * rad / 2) ** 2
    + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin((b.lng - a.lng) * rad / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

// member ({ businessId, accountId }) must come from the session, never from a request body.
export function createBazaarStore(db, { now = Date.now } = {}) {
  db.exec(schema);
  // Where the two vendors meet to hand over the milk ("Mandi chowk"), said by the poster. Added after the first release.
  if (!db.prepare('PRAGMA table_info(posts)').all().some((c) => c.name === 'meet')) db.exec('ALTER TABLE posts ADD COLUMN meet TEXT');
  // Sathi may bargain for this post (agent = 1), down to (selling) or up to (buying) limit_paise a litre.
  if (!db.prepare('PRAGMA table_info(posts)').all().some((c) => c.name === 'agent')) {
    db.exec('ALTER TABLE posts ADD COLUMN agent INTEGER NOT NULL DEFAULT 0');
    db.exec('ALTER TABLE posts ADD COLUMN limit_paise INTEGER');
  }
  const q = (sql) => db.prepare(sql);
  const eventsOf = q('SELECT * FROM post_events WHERE post_id = ? ORDER BY version');
  const suspended = (id) => Boolean(q('SELECT 1 FROM suspensions WHERE business_id = ?').get(id));

  function view(row) {
    let left = row.quantity_ml;
    let version = 1;
    let held = 'open';
    const pickups = new Map();
    for (const e of eventsOf.all(row.id)) {
      version = e.version;
      if (e.kind === 'pickup') { pickups.set(e.version, e.ml); left -= e.ml; }
      if (e.kind === 'undo') left += pickups.get(e.undoes);
      if (e.kind === 'pause') held = 'paused';
      if (e.kind === 'resume') held = 'open';
      if (e.kind === 'close') held = 'closed';
    }
    const status = held === 'closed' ? 'closed' : left <= 0 ? 'done' : row.expires_at <= now() ? 'expired' : held;
    return {
      id: row.id, businessId: row.business_id, accountId: row.account_id, direction: row.direction, milk: row.milk, slot: row.slot,
      fat: row.fat, quantityMl: row.quantity_ml, leftMl: left, pricePaise: row.price_paise, expiresAt: row.expires_at, version, status, meet: row.meet ?? null,
      agent: Boolean(row.agent), limitPaise: row.limit_paise ?? null,
    };
  }
  function own(member, postId) {
    const row = q('SELECT * FROM posts WHERE id = ? AND business_id = ?').get(postId, member.businessId);
    return row ? view(row) : fail('NO_POST', 'Yeh post nahi mili.');
  }
  function record(member, post, kind, { ml = null, undoes = null, detail = null } = {}) {
    q('INSERT INTO post_events(post_id,version,kind,ml,undoes,detail,account_id,at) VALUES (?,?,?,?,?,?,?,?)')
      .run(post.id, post.version + 1, kind, ml, undoes, detail && JSON.stringify(detail), member.accountId, now());
    return own(member, post.id);
  }
  // The owner must have heard the latest balance: someone else in the family may have changed it.
  function current(member, postId, version) {
    const post = own(member, postId);
    if (post.version !== version) fail('STALE', 'Is post mein abhi badlav hua hai.');
    return post;
  }
  const checkWindow = (expiresAt) => {
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= now() || expiresAt > now() + MAX_WINDOW_MS) fail('BAD_TIME', 'Samay agle 48 ghante ke andar ka hona chahiye.');
  };
  const checkQuantity = (ml) => {
    if (!Number.isSafeInteger(ml) || ml < 500 || ml > 2_000_000) fail('BAD_QUANTITY', 'Doodh aadha litre se 2,000 litre tak ho sakta hai.');
  };
  const checkPrice = (paise) => {
    if (paise !== null && (!Number.isSafeInteger(paise) || paise < 100 || paise > 100_000)) fail('BAD_PRICE', 'Rate ₹1 se ₹1,000 litre tak ho sakta hai.');
  };

  return {
    db,
    place: (member) => q('SELECT lat, lng, locality FROM places WHERE business_id = ?').get(member.businessId) || null,
    // About 100 metres is enough to say "2 km door", so nothing finer is kept.
    setPlace(member, { lat, lng, locality = null }) {
      if (!(Math.abs(lat) <= 90 && Math.abs(lng) <= 180)) fail('BAD_PLACE', 'Yeh jagah nahi mili.');
      const r = (n) => Math.round(n * 1000) / 1000;
      q(`INSERT INTO places(business_id,lat,lng,locality) VALUES (?,?,?,?)
        ON CONFLICT DO UPDATE SET lat = excluded.lat, lng = excluded.lng, locality = excluded.locality`)
        .run(member.businessId, r(lat), r(lng), locality);
    },
    consented: (member) => Boolean(q('SELECT 1 FROM consents WHERE account_id = ? AND business_id = ?').get(member.accountId, member.businessId)),
    consent(member) {
      q(`INSERT INTO consents(account_id,business_id,at) VALUES (?,?,?)
        ON CONFLICT DO UPDATE SET business_id = excluded.business_id, at = excluded.at`).run(member.accountId, member.businessId, now());
    },
    suspended: (member) => suspended(member.businessId),

    create(member, { direction, milk = null, slot = null, fat = null, quantityMl, pricePaise = null, expiresAt, meet = null, agent = false, limitPaise = null }) {
      if (!this.place(member) || !this.consented(member)) fail('NOT_JOINED', 'Pehle jagah aur number ki ijazat dijiye.');
      if (suspended(member.businessId)) fail('SUSPENDED', 'Aapka Bazaar abhi band hai.');
      checkQuantity(quantityMl);
      checkPrice(pricePaise);
      checkWindow(expiresAt);
      const id = randomUUID();
      q(`INSERT INTO posts(id,business_id,account_id,direction,milk,slot,fat,quantity_ml,price_paise,expires_at,created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(id, member.businessId, member.accountId, direction, milk, slot, fat, quantityMl, pricePaise, expiresAt, now());
      if (meet) q('UPDATE posts SET meet = ? WHERE id = ?').run(cleanMeet(meet), id);
      if (agent && pricePaise) {
        checkPrice(limitPaise ?? pricePaise);
        const limit = limitPaise ?? pricePaise;
        if (direction === 'sell' ? limit > pricePaise : limit < pricePaise) fail('BAD_LIMIT', direction === 'sell' ? 'Kam se kam rate, maange hue rate se zyada nahi ho sakta.' : 'Zyada se zyada rate, bataye hue rate se kam nahi ho sakta.');
        q('UPDATE posts SET agent = 1, limit_paise = ? WHERE id = ?').run(limit, id);
      }
      return own(member, id);
    },
    own,
    // Posts the owner can still speak about: open, paused, or past the deadline by less than a day.
    ownPosts(member) {
      return q('SELECT * FROM posts WHERE business_id = ? AND expires_at > ? ORDER BY expires_at, created_at, id')
        .all(member.businessId, now() - LATE_MS).map(view).filter((p) => ['open', 'paused', 'expired'].includes(p.status));
    },
    // Records at most the milk that is left, which then closes the post.
    pickup(member, { postId, version, ml }) {
      const post = current(member, postId, version);
      if (!['open', 'paused', 'expired'].includes(post.status) || post.expiresAt + LATE_MS <= now()) fail('CLOSED', 'Yeh post band ho chuki hai.');
      if (!Number.isSafeInteger(ml) || ml <= 0) fail('BAD_QUANTITY', 'Kitne litre, yeh dobara boliye.');
      return record(member, post, 'pickup', { ml: Math.min(ml, post.leftMl) });
    },
    // The newest pickup this person saved that still counts.
    lastPickup(member) {
      const e = q(`SELECT e.* FROM post_events e JOIN posts p ON p.id = e.post_id
        WHERE e.account_id = ? AND p.business_id = ? AND e.kind = 'pickup'
          AND NOT EXISTS (SELECT 1 FROM post_events u WHERE u.post_id = e.post_id AND u.kind = 'undo' AND u.undoes = e.version)
        ORDER BY e.at DESC, e.version DESC LIMIT 1`).get(member.accountId, member.businessId);
      return e ? { postId: e.post_id, version: e.version, ml: e.ml, at: e.at } : null;
    },
    undoPickup(member, { postId, version }) {
      const post = own(member, postId);
      const events = eventsOf.all(postId);
      if (!events.some((e) => e.version === version && e.kind === 'pickup') || events.some((e) => e.kind === 'undo' && e.undoes === version)) {
        fail('NO_PICKUP', 'Yeh entry pehle hi wapas li ja chuki hai.');
      }
      return record(member, post, 'undo', { undoes: version });
    },
    // kind: pause, resume or close
    hold(member, { postId, version, kind }) {
      const post = current(member, postId, version);
      const from = { pause: ['open'], resume: ['paused'], close: ['open', 'paused'] }[kind];
      if (!from.includes(post.status)) fail('CLOSED', post.status === 'expired' ? 'Is post ka samay nikal gaya. Nayi post daaliye.' : 'Yeh post pehle hi badal chuki hai.');
      return record(member, post, kind);
    },
    edit(member, { postId, version, quantityMl, pricePaise, expiresAt, meet }) {
      const post = current(member, postId, version);
      if (!['open', 'paused'].includes(post.status)) fail('CLOSED', 'Is post ka samay nikal gaya. Nayi post daaliye.');
      const was = { quantityMl: post.quantityMl, pricePaise: post.pricePaise, expiresAt: post.expiresAt };
      const to = { quantityMl: quantityMl ?? was.quantityMl, pricePaise: pricePaise ?? was.pricePaise, expiresAt: expiresAt ?? was.expiresAt };
      checkQuantity(to.quantityMl);
      checkPrice(to.pricePaise);
      checkWindow(to.expiresAt);
      if (to.quantityMl < post.quantityMl - post.leftMl) fail('BELOW_COLLECTED', 'Itna doodh to pehle hi ja chuka hai.');
      q('UPDATE posts SET quantity_ml = ?, price_paise = ?, expires_at = ? WHERE id = ?').run(to.quantityMl, to.pricePaise, to.expiresAt, postId);
      if (meet) { was.meet = post.meet; to.meet = cleanMeet(meet); q('UPDATE posts SET meet = ? WHERE id = ?').run(to.meet, postId); }
      return record(member, post, 'edit', { detail: { was, to } });
    },

    // Nearest first. The server keeps coordinates to itself; callers round km before showing it.
    // sort: 'price' cheapest first (for buyers comparing sellers), 'price_high' highest first (sellers comparing buyers).
    find(member, { direction, milk = null, km = 5, sort = null }) {
      const here = this.place(member);
      if (!here || suspended(member.businessId)) return [];
      return q(`SELECT p.*, l.lat, l.lng FROM posts p JOIN places l ON l.business_id = p.business_id
          WHERE p.expires_at > ? AND p.direction = ? AND p.business_id <> ?
            AND (? IS NULL OR p.milk IS NULL OR p.milk = ?)
            AND EXISTS (SELECT 1 FROM consents c WHERE c.account_id = p.account_id AND c.business_id = p.business_id)
            AND NOT EXISTS (SELECT 1 FROM suspensions s WHERE s.business_id = p.business_id)
            AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.business_id = ? AND b.blocked_id = p.business_id) OR (b.business_id = p.business_id AND b.blocked_id = ?))`)
        .all(now(), direction, member.businessId, milk, milk, member.businessId, member.businessId)
        .map((row) => ({ ...view(row), km: kmBetween(here, row) }))
        .filter((p) => p.status === 'open' && p.km <= km)
        .sort((a, b) => {
          if (sort === 'price' || sort === 'price_high') {
            // A post with no rate goes after those that said one.
            const pa = a.pricePaise ?? (sort === 'price' ? Infinity : -Infinity);
            const pb = b.pricePaise ?? (sort === 'price' ? Infinity : -Infinity);
            if (pa !== pb) return sort === 'price' ? pa - pb : pb - pa;
          }
          return a.km - b.km || a.expiresAt - b.expiresAt;
        });
    },
    alerts: (member) => q('SELECT wants, milk FROM alerts WHERE business_id = ? ORDER BY at').all(member.businessId).map((r) => ({ ...r })),
    setAlert(member, { wants, milk = null }) {
      q(`INSERT INTO alerts(business_id,wants,milk,at) VALUES (?,?,?,?)
        ON CONFLICT DO UPDATE SET milk = excluded.milk, at = excluded.at`).run(member.businessId, wants, milk, now());
    },
    clearAlerts(member) { q('DELETE FROM alerts WHERE business_id = ?').run(member.businessId); },
    tell(member, postIds) {
      for (const id of postIds) q('INSERT INTO told(business_id,post_id,at) VALUES (?,?,?) ON CONFLICT DO NOTHING').run(member.businessId, id, now());
    },
    untold: (member, posts) => posts.filter((p) => !q('SELECT 1 FROM told WHERE business_id = ? AND post_id = ?').get(member.businessId, p.id)),
    // Checks everything again at the moment of the call: the post may have closed since it was read out.
    call(member, postId) {
      const row = q('SELECT direction FROM posts WHERE id = ?').get(postId);
      const post = row && this.find(member, { direction: row.direction, km: 10 }).find((p) => p.id === postId);
      if (!post) fail('GONE', 'Yeh post ab nahi hai.');
      const since = now() - DAY;
      const known = q('SELECT 1 FROM calls WHERE business_id = ? AND called_id = ? AND at > ?').get(member.businessId, post.businessId, since);
      const { n } = q('SELECT count(DISTINCT called_id) AS n FROM calls WHERE business_id = ? AND at > ?').get(member.businessId, since);
      if (!known && n >= CALLS_PER_DAY) fail('CALL_LIMIT', 'Aaj ke 20 number poore ho gaye. Kal phir koshish kariye.');
      q('INSERT INTO calls(business_id,called_id,post_id,at) VALUES (?,?,?,?)').run(member.businessId, post.businessId, postId, now());
      return post;
    },
    // Whose post was read out, even if it has closed since.
    posterOf: (postId) => q('SELECT business_id AS businessId FROM posts WHERE id = ?').get(postId)?.businessId ?? null,
    block(member, businessId) {
      if (businessId === member.businessId) fail('SELF', 'Apne aap ko block nahi kar sakte.');
      q('INSERT INTO blocks(business_id,blocked_id,at) VALUES (?,?,?) ON CONFLICT DO NOTHING').run(member.businessId, businessId, now());
    },
    blocked: (member) => q('SELECT blocked_id AS id FROM blocks WHERE business_id = ? ORDER BY at DESC, rowid DESC').all(member.businessId).map((r) => r.id),
    unblock(member, businessId) {
      q('DELETE FROM blocks WHERE business_id = ? AND blocked_id = ?').run(member.businessId, businessId);
    },
    report(member, { postId, text }) {
      const reported = this.posterOf(postId) || fail('GONE', 'Yeh post nahi mili.');
      q('INSERT INTO reports(business_id,reported_id,post_id,text,at) VALUES (?,?,?,?,?)').run(member.businessId, reported, postId, text, now());
    },
    leave(member) {
      for (const post of this.ownPosts(member)) record(member, post, 'close');
      this.clearAlerts(member);
      q('DELETE FROM places WHERE business_id = ?').run(member.businessId);
      q('DELETE FROM consents WHERE business_id = ?').run(member.businessId);
    },

    /* ---- Deals Sathi worked out (bazaar-deals.js). The arithmetic is done there; this keeps them. ---- */
    postById(id) { const row = q('SELECT * FROM posts WHERE id = ?').get(id); return row ? view(row) : null; },
    dealBetween: (sellId, buyId) => q('SELECT id FROM deals WHERE sell_post = ? AND buy_post = ?').get(sellId, buyId)?.id ?? null,
    dealsOfPost: (postId) => q("SELECT COUNT(*) AS n FROM deals WHERE (sell_post = ? OR buy_post = ?) AND status IN ('proposed','agreed')").get(postId, postId).n,
    openDeal({ sell, buy, ml, pricePaise, rounds }) {
      const id = randomUUID();
      const done = q(`INSERT INTO deals(id,sell_post,buy_post,seller_id,buyer_id,ml,price_paise,rounds,status,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?, 'proposed', ?, ?) ON CONFLICT DO NOTHING`).run(id, sell.id, buy.id, sell.businessId, buy.businessId, ml, pricePaise, JSON.stringify(rounds), now(), now());
      return done.changes ? id : null;
    },
    deal(id) {
      const r = q('SELECT * FROM deals WHERE id = ?').get(id);
      return r && { id: r.id, sellPost: r.sell_post, buyPost: r.buy_post, sellerId: r.seller_id, buyerId: r.buyer_id, ml: r.ml, pricePaise: r.price_paise,
        rounds: JSON.parse(r.rounds), status: r.status, sellerOk: Boolean(r.seller_ok), buyerOk: Boolean(r.buyer_ok), saySeller: r.say_seller, sayBuyer: r.say_buyer, at: r.updated_at };
    },
    setDealWords(id, side, words) { q(`UPDATE deals SET ${side === 'seller' ? 'say_seller' : 'say_buyer'} = ? WHERE id = ?`).run(String(words).slice(0, 600), id); },
    // A deal this shop has not been told about yet: proposals, then ones that became agreed or fell through.
    untoldDeal(member) {
      const r = q(`SELECT id, CASE WHEN seller_id = ? THEN 'seller' ELSE 'buyer' END AS side FROM deals
        WHERE (seller_id = ? AND told_seller < (CASE status WHEN 'proposed' THEN 1 ELSE 2 END))
           OR (buyer_id = ? AND told_buyer < (CASE status WHEN 'proposed' THEN 1 ELSE 2 END))
        ORDER BY updated_at LIMIT 1`).get(member.businessId, member.businessId, member.businessId);
      return r ? { id: r.id, side: r.side } : null;
    },
    toldDeal(member, id) {
      const d = this.deal(id);
      if (!d) return;
      const level = d.status === 'proposed' ? 1 : 2;
      if (d.sellerId === member.businessId) q('UPDATE deals SET told_seller = ? WHERE id = ?').run(level, id);
      if (d.buyerId === member.businessId) q('UPDATE deals SET told_buyer = ? WHERE id = ?').run(level, id);
    },
    // Haan or nahi from one side. Both haan: the deal is agreed, and the milk is counted off both posts.
    answerDeal(member, id, yes) {
      const d = this.deal(id) || fail('GONE', 'Yeh deal ab nahi hai.');
      const side = d.sellerId === member.businessId ? 'seller' : d.buyerId === member.businessId ? 'buyer' : fail('GONE', 'Yeh deal ab nahi hai.');
      if (d.status !== 'proposed') fail('DONE', d.status === 'agreed' ? 'Yeh deal pehle hi pakki hai.' : 'Yeh deal ab nahi hai.');
      if (!yes) {
        q("UPDATE deals SET status = 'declined', updated_at = ?, told_seller = CASE WHEN seller_id = ? THEN 2 ELSE told_seller END, told_buyer = CASE WHEN buyer_id = ? THEN 2 ELSE told_buyer END WHERE id = ?")
          .run(now(), member.businessId, member.businessId, id);
        return this.deal(id);
      }
      q(`UPDATE deals SET ${side}_ok = 1, updated_at = ? WHERE id = ?`).run(now(), id);
      const after = this.deal(id);
      if (!(after.sellerOk && after.buyerOk)) return after;
      const sell = this.postById(d.sellPost);
      const buy = this.postById(d.buyPost);
      const ml = Math.min(d.ml, sell?.leftMl ?? 0, buy?.leftMl ?? 0);
      if (!(ml > 0) || !['open', 'paused'].includes(sell.status) || !['open', 'paused'].includes(buy.status)) {
        q("UPDATE deals SET status = 'gone', updated_at = ?, told_seller = CASE WHEN seller_id = ? THEN 2 ELSE 0 END, told_buyer = CASE WHEN buyer_id = ? THEN 2 ELSE 0 END WHERE id = ?")
          .run(now(), member.businessId, member.businessId, id);
        fail('GONE', 'Is beech doodh kahin aur chala gaya, deal nahi ho payi.');
      }
      for (const post of [sell, buy]) {
        q('INSERT INTO post_events(post_id,version,kind,ml,undoes,detail,account_id,at) VALUES (?,?,?,?,?,?,?,?)')
          .run(post.id, post.version + 1, 'pickup', ml, null, JSON.stringify({ deal: id }), post.accountId, now());
      }
      // The one who said haan first hears it from an alert; this one hears it now.
      q(`UPDATE deals SET status = 'agreed', ml = ?, updated_at = ?, told_seller = CASE WHEN seller_id = ? THEN 2 ELSE 0 END,
        told_buyer = CASE WHEN buyer_id = ? THEN 2 ELSE 0 END WHERE id = ?`).run(ml, now(), member.businessId, member.businessId, id);
      return this.deal(id);
    },

    // For scripts/bazaar-admin.js only.
    reports: () => q('SELECT * FROM reports ORDER BY id DESC LIMIT 200').all().map((r) => ({ ...r })),
    suspend(businessId, on) {
      if (on) q('INSERT INTO suspensions(business_id,at) VALUES (?,?) ON CONFLICT DO NOTHING').run(businessId, now());
      else q('DELETE FROM suspensions WHERE business_id = ?').run(businessId);
    },
  };
}
