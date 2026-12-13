// Customers' own login: a household that buys milk signs in with its phone (SMS code), joins its
// doodhwala, and sees its own khata. Kept apart from the dairies' logins (identity.js): its own
// accounts, its own sessions and cookie, so a customer can never reach a dairy's book.
//
// Joining a doodhwala, by the doodhwala's phone number:
//  - the doodhwala is on DairySathi and has this customer's number in the khata: joined at once (the
//    SMS code proved the customer has that number, and the doodhwala wrote it down);
//  - on DairySathi, but the number is not in the khata (or is on two customers): waiting. The
//    doodhwala hears it once and adds the number by voice ("Ramesh ka phone number 98… hai");
//  - not on DairySathi: invited. The customer gets a WhatsApp message to send; when the doodhwala
//    signs up with that number, the link moves on by itself.
import { createHash, randomBytes, randomUUID } from 'node:crypto';

const DAY = 86400_000;
const schema = `
  CREATE TABLE IF NOT EXISTS customer_accounts (
    id TEXT PRIMARY KEY, verified_phone TEXT NOT NULL UNIQUE, name TEXT NOT NULL, created_at INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS customer_sessions (
    token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES customer_accounts(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS customer_links (
    id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES customer_accounts(id) ON DELETE CASCADE,
    doodhwala_phone TEXT NOT NULL, doodhwala_name TEXT, business_id TEXT, customer_id INTEGER,
    status TEXT NOT NULL CHECK (status IN ('joined','waiting','invited')), told INTEGER NOT NULL DEFAULT 0,
    at INTEGER NOT NULL, UNIQUE (account_id, doodhwala_phone)
  ) STRICT;
`;
const hash = (t) => (typeof t === 'string' && /^[A-Za-z0-9_-]{43}$/.test(t) ? createHash('sha256').update(t).digest('hex') : null);
export const last10 = (p) => String(p || '').replace(/\D/g, '').slice(-10);

/** central: the identity database. resolveDairy(businessId): that dairy's own book. */
export function createCustomerAccounts(central, { resolveDairy, now = Date.now, ttlMs = 30 * DAY } = {}) {
  central.exec(schema);
  const q = (sql) => central.prepare(sql);
  const tickets = new Map(); // a verified phone waiting for its name: ticket → { phone, until }

  // The dairy that a phone belongs to (its owner or a family member), if it is on DairySathi.
  const dairyOfPhone = (phone) => q(`SELECT m.business_id AS id FROM accounts a JOIN memberships m ON m.account_id = a.id
    WHERE a.verified_phone = ?`).get(phone)?.id ?? null;
  const businessName = (id) => {
    const b = q('SELECT locality, shop_name AS shopName FROM businesses WHERE id = ?').get(id);
    return b ? b.shopName || `${b.locality} Dairy` : null;
  };
  // This customer in that dairy's khata, by the number the dairy wrote down. Exactly one, or none.
  function inKhata(businessId, phone) {
    const rows = resolveDairy(businessId).prepare('SELECT id, name, phone FROM customers WHERE active = 1 AND phone IS NOT NULL').all()
      .filter((c) => last10(c.phone) === last10(phone));
    return rows.length === 1 ? rows[0] : null;
  }
  // Moves a link on as far as it can go now: invited → waiting → joined.
  function settle(link, account) {
    let { status, business_id: businessId, customer_id: customerId } = link;
    if (status === 'invited') { businessId = dairyOfPhone(link.doodhwala_phone); if (businessId) status = 'waiting'; }
    if (status === 'waiting' && businessId) { const c = inKhata(businessId, account.verified_phone); if (c) { status = 'joined'; customerId = c.id; } }
    if (status === 'joined' && businessId) {
      const still = resolveDairy(businessId).prepare('SELECT phone FROM customers WHERE id = ? AND active = 1').get(customerId);
      if (!still || last10(still.phone) !== last10(account.verified_phone)) { status = 'waiting'; customerId = null; } // the dairy changed the number
    }
    if (status !== link.status || businessId !== link.business_id || customerId !== link.customer_id) {
      q('UPDATE customer_links SET status = ?, business_id = ?, customer_id = ?, told = CASE WHEN ? = status THEN told ELSE 0 END WHERE id = ?')
        .run(status, businessId, customerId, status, link.id);
    }
    return { ...link, status, business_id: businessId, customer_id: customerId };
  }
  const view = (l) => ({
    id: l.id, status: l.status, doodhwalaPhone: l.doodhwala_phone, doodhwalaName: l.doodhwala_name,
    businessId: l.status === 'invited' ? null : l.business_id, dairy: l.business_id ? businessName(l.business_id) : null,
    customerId: l.status === 'joined' ? l.customer_id : null,
    customerName: l.status === 'joined' ? resolveDairy(l.business_id).prepare('SELECT name FROM customers WHERE id = ?').get(l.customer_id)?.name : null,
  });

  return {
    ticketFor(phone) { const t = randomBytes(24).toString('base64url'); tickets.set(t, { phone, until: now() + 10 * 60_000 }); return t; },
    accountByPhone: (phone) => q('SELECT * FROM customer_accounts WHERE verified_phone = ?').get(phone) ?? null,
    register(ticket, name) {
      const t = tickets.get(ticket);
      tickets.delete(ticket);
      if (!t || t.until < now()) throw Object.assign(new Error('Samay khatam ho gaya. Naya SMS code mangaiye.'), { code: 'TICKET_EXPIRED' });
      const clean = String(name || '').trim().slice(0, 80);
      if (!clean) throw Object.assign(new Error('Naam boliye ya likhiye.'), { code: 'INVALID_INPUT' });
      q('INSERT INTO customer_accounts(id, verified_phone, name, created_at) VALUES (?,?,?,?) ON CONFLICT(verified_phone) DO UPDATE SET name = excluded.name')
        .run(randomUUID(), t.phone, clean, now());
      return this.accountByPhone(t.phone);
    },
    openSession(account) {
      const token = randomBytes(32).toString('base64url');
      q('DELETE FROM customer_sessions WHERE expires_at <= ?').run(now());
      q('INSERT INTO customer_sessions(token_hash, account_id, expires_at) VALUES (?,?,?)').run(hash(token), account.id, now() + ttlMs);
      return { token, expiresAt: now() + ttlMs };
    },
    resolve(token) {
      const h = hash(token);
      return h ? q(`SELECT a.* FROM customer_sessions s JOIN customer_accounts a ON a.id = s.account_id
        WHERE s.token_hash = ? AND s.expires_at > ?`).get(h, now()) ?? null : null;
    },
    revoke(token) { const h = hash(token); if (h) q('DELETE FROM customer_sessions WHERE token_hash = ?').run(h); },

    links(account) {
      return q('SELECT * FROM customer_links WHERE account_id = ? ORDER BY at').all(account.id).map((l) => view(settle(l, account)));
    },
    link(account, { phone, name = null }) {
      const existing = q('SELECT id FROM customer_links WHERE account_id = ? AND doodhwala_phone = ?').get(account.id, phone);
      if (!existing) {
        q("INSERT INTO customer_links(id, account_id, doodhwala_phone, doodhwala_name, status, at) VALUES (?,?,?,?, 'invited', ?)")
          .run(randomUUID(), account.id, phone, name ? String(name).trim().slice(0, 80) : null, now());
      }
      const row = q('SELECT * FROM customer_links WHERE account_id = ? AND doodhwala_phone = ?').get(account.id, phone);
      return view(settle(row, account));
    },
    unlink: (account, id) => q('DELETE FROM customer_links WHERE id = ? AND account_id = ?').run(id, account.id).changes > 0,
    /** The joined link for one dairy, or null: the only way a customer reaches a dairy's data. */
    joined(account, businessId) {
      const row = q("SELECT * FROM customer_links WHERE account_id = ? AND business_id = ?").get(account.id, businessId);
      const l = row && settle(row, account);
      return l?.status === 'joined' ? { businessId, customerId: l.customer_id } : null;
    },
    // For the dairy: a customer waiting to join who has not been mentioned yet (told once).
    waitingFor(businessId) {
      // Customers who invited this doodhwala before he joined: settled now that he has.
      for (const l of q("SELECT l.*, a.verified_phone FROM customer_links l JOIN customer_accounts a ON a.id = l.account_id WHERE l.status = 'invited'").all()) {
        if (dairyOfPhone(l.doodhwala_phone) === businessId) settle(l, { verified_phone: l.verified_phone });
      }
      const r = q(`SELECT l.id, a.name, a.verified_phone AS phone FROM customer_links l JOIN customer_accounts a ON a.id = l.account_id
        WHERE l.business_id = ? AND l.status = 'waiting' AND l.told = 0 ORDER BY l.at LIMIT 1`).get(businessId);
      if (r) q('UPDATE customer_links SET told = 1 WHERE id = ?').run(r.id);
      return r ?? null;
    },
    // Links still waiting for a dairy to sign up with this phone are settled when it does.
    dairyOfPhone,
  };
}
