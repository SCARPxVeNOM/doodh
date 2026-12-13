import { createHash, randomBytes, randomUUID } from 'node:crypto';

const DAY = 86400_000;
const TICKET_MS = 10 * 60_000;
const INVITE_MS = 7 * DAY;
const CODES_PER_DAY = 5;

const schema = `
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS accounts (
    id TEXT PRIMARY KEY, verified_phone TEXT NOT NULL UNIQUE, name TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS businesses (
    id TEXT PRIMARY KEY, locality TEXT NOT NULL, shop_name TEXT
  ) STRICT;
  CREATE TABLE IF NOT EXISTS memberships (
    account_id TEXT PRIMARY KEY REFERENCES accounts(id),
    business_id TEXT NOT NULL REFERENCES businesses(id),
    role TEXT NOT NULL CHECK (role IN ('owner','operator'))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES memberships(account_id) ON DELETE CASCADE,
    business_id TEXT NOT NULL REFERENCES businesses(id), expires_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);
  CREATE TABLE IF NOT EXISTS tickets (
    token_hash TEXT PRIMARY KEY, verified_phone TEXT NOT NULL, expires_at INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS sms_codes (
    phone TEXT NOT NULL, requested_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS sms_codes_phone ON sms_codes(phone, requested_at);
  CREATE TABLE IF NOT EXISTS invites (
    phone TEXT NOT NULL, business_id TEXT NOT NULL REFERENCES businesses(id),
    name TEXT NOT NULL, expires_at INTEGER NOT NULL,
    PRIMARY KEY (phone, business_id)
  ) STRICT;
`;

const memberQuery = `SELECT a.id AS accountId, b.id AS businessId, a.name,
  b.locality, b.shop_name AS shopName, m.role
  FROM accounts a JOIN memberships m ON m.account_id = a.id
  JOIN businesses b ON b.id = m.business_id`;

// One name for the business on every screen and receipt, whoever in the family is signed in.
export const dairyName = ({ shopName, locality }) => shopName || `${locality} Dairy`;

function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}
const invalid = (message) => fail('INVALID_INPUT', message);

function profileText(value, field) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 200) {
    invalid('Expected ' + field + ' to contain 1 to 200 characters.');
  }
  return value.trim();
}

function checkPhone(phone) {
  if (typeof phone !== 'string' || !/^\+[1-9]\d{7,14}$/.test(phone)) {
    invalid('Expected a verified phone number in international format.');
  }
}

const newToken = () => randomBytes(32).toString('base64url');
function tokenHash(token) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  return createHash('sha256').update(token).digest('hex');
}

// Use a separate central database. verifiedPhone must be supplied by the server's
// trusted phone verifier after checking proof, never taken from a submitted profile.
export function createIdentityStore(db, { now = Date.now, sessionTtlMs = 7 * DAY } = {}) {
  if (!Number.isSafeInteger(sessionTtlMs) || sessionTtlMs <= 0) invalid('Invalid session lifetime.');
  db.exec(schema);
  const byPhone = db.prepare(memberQuery + ' WHERE a.verified_phone = ?');
  const bySession = db.prepare(memberQuery + ` JOIN sessions s
    ON s.account_id = m.account_id AND s.business_id = m.business_id
    WHERE s.token_hash = ? AND s.expires_at > ?`);
  const inviteFor = db.prepare(`SELECT i.business_id AS businessId, i.name, b.locality, b.shop_name AS shopName
    FROM invites i JOIN businesses b ON b.id = i.business_id
    WHERE i.phone = ? AND i.expires_at > ? ORDER BY i.expires_at DESC LIMIT 1`);

  function write(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function openSession(member) {
    const issuedAt = now();
    const expiresAt = issuedAt + sessionTtlMs;
    const token = newToken();
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(issuedAt);
    db.prepare('INSERT INTO sessions(token_hash,account_id,business_id,expires_at) VALUES (?,?,?,?)')
      .run(tokenHash(token), member.accountId, member.businessId, expiresAt);
    return { token, expiresAt, member: { ...member } };
  }

  // Someone removed from a dairy keeps their account row, so their number can be used again.
  function addMember(phone, name, businessId, role) {
    const { id } = db.prepare(`INSERT INTO accounts(id,verified_phone,name) VALUES (?,?,?)
      ON CONFLICT(verified_phone) DO UPDATE SET name = excluded.name RETURNING id`).get(randomUUID(), phone, name);
    db.prepare('INSERT INTO memberships(account_id,business_id,role) VALUES (?,?,?)').run(id, businessId, role);
    db.prepare('DELETE FROM invites WHERE phone = ?').run(phone);
    return byPhone.get(phone);
  }

  function addOwner(phone, profile) {
    const name = profileText(profile?.name, 'name');
    const locality = profileText(profile?.locality, 'locality');
    const shopName = profile.shopName == null || profile.shopName === ''
      ? null : profileText(profile.shopName, 'shop name');
    const businessId = randomUUID();
    db.prepare('INSERT INTO businesses(id,locality,shop_name) VALUES (?,?,?)').run(businessId, locality, shopName);
    return addMember(phone, name, businessId, 'owner');
  }

  // A ticket proves its holder verified a phone in the last ten minutes. It works once.
  function useTicket(ticket) {
    const row = db.prepare('DELETE FROM tickets WHERE token_hash = ? AND expires_at > ? RETURNING verified_phone AS phone')
      .get(tokenHash(ticket), now());
    return row?.phone ?? fail('TICKET_EXPIRED', 'Samay khatam ho gaya. Naya SMS code mangaiye.');
  }

  function ownerOnly(member) {
    const role = db.prepare('SELECT role FROM memberships WHERE account_id = ? AND business_id = ?')
      .get(member.accountId, member.businessId)?.role;
    if (role !== 'owner') fail('OWNER_ONLY', 'Yeh sirf dairy ke maalik kar sakte hain.');
  }

  return {
    db, // customer-accounts.js keeps its own tables beside these
    signInVerifiedOwner(phone, profile) {
      checkPhone(phone);
      return write(() => openSession(byPhone.get(phone) || addOwner(phone, profile)));
    },
    signInVerifiedPhone(phone) {
      checkPhone(phone);
      return write(() => {
        const member = byPhone.get(phone);
        if (member) return { status: 'signed_in', ...openSession(member) };
        const at = now();
        const ticket = newToken();
        db.prepare('DELETE FROM tickets WHERE expires_at <= ? OR verified_phone = ?').run(at, phone);
        db.prepare('INSERT INTO tickets(token_hash,verified_phone,expires_at) VALUES (?,?,?)').run(tokenHash(ticket), phone, at + TICKET_MS);
        const invite = inviteFor.get(phone, at);
        return invite ? { status: 'invited', ticket, dairy: dairyName(invite), name: invite.name } : { status: 'new', ticket };
      });
    },
    register(ticket, profile) {
      return write(() => {
        const phone = useTicket(ticket);
        return openSession(byPhone.get(phone) || addOwner(phone, profile));
      });
    },
    joinInvitedDairy(ticket) {
      return write(() => {
        const phone = useTicket(ticket);
        const invite = inviteFor.get(phone, now());
        if (!invite) fail('INVITE_EXPIRED', 'Yeh nyota ab nahi chalega. Dairy ke maalik se dobara jodne ko kahiye.');
        return openSession(addMember(phone, invite.name, invite.businessId, 'operator'));
      });
    },
    reserveCode(phone) {
      return write(() => {
        const at = now();
        db.prepare('DELETE FROM sms_codes WHERE requested_at <= ?').run(at - DAY);
        if (db.prepare('SELECT count(*) AS n FROM sms_codes WHERE phone = ?').get(phone).n >= CODES_PER_DAY) return false;
        db.prepare('INSERT INTO sms_codes(phone,requested_at) VALUES (?,?)').run(phone, at);
        return true;
      });
    },
    // What other Bazaar members may see of a business.
    business(id) {
      const row = db.prepare('SELECT locality, shop_name AS shopName FROM businesses WHERE id = ?').get(id);
      return row ? { name: dairyName(row), locality: row.locality } : null;
    },
    // The number of the person who posted, while they are still in that business.
    phoneOf: (accountId, businessId) => db.prepare(`SELECT a.verified_phone AS phone FROM accounts a
      JOIN memberships m ON m.account_id = a.id WHERE a.id = ? AND m.business_id = ?`).get(accountId, businessId)?.phone ?? null,
    // The SMS service said it did not send this one.
    releaseCode(phone) {
      db.prepare('DELETE FROM sms_codes WHERE rowid = (SELECT max(rowid) FROM sms_codes WHERE phone = ?)').run(phone);
    },
    // People and pending invitations in the caller's own dairy. `key` names one of them for removal.
    family(member) {
      return db.prepare(`SELECT a.id AS key, a.name, a.verified_phone AS phone, m.role, 0 AS pending
          FROM memberships m JOIN accounts a ON a.id = m.account_id WHERE m.business_id = ?
        UNION ALL SELECT phone, name, phone, 'operator', 1 FROM invites WHERE business_id = ? AND expires_at > ?
        ORDER BY 2`).all(member.businessId, member.businessId, now()).map((row) => ({ ...row }));
    },
    invite(member, { phone, name }) {
      checkPhone(phone);
      const called = profileText(name, 'name');
      write(() => {
        ownerOnly(member);
        const existing = byPhone.get(phone);
        if (existing) {
          fail('PHONE_TAKEN', existing.businessId === member.businessId
            ? 'Yeh number pehle se aapki dairy mein hai.' : 'Yeh number kisi aur khate mein hai, isliye nahi jud sakta.');
        }
        db.prepare(`INSERT INTO invites(phone,business_id,name,expires_at) VALUES (?,?,?,?)
          ON CONFLICT(phone,business_id) DO UPDATE SET name = excluded.name, expires_at = excluded.expires_at`)
          .run(phone, member.businessId, called, now() + INVITE_MS);
      });
    },
    // Deleting the membership also deletes that person's sessions.
    removePerson(member, key) {
      write(() => {
        ownerOnly(member);
        const person = db.prepare(`SELECT m.account_id AS id, m.role FROM memberships m JOIN accounts a ON a.id = m.account_id
          WHERE m.business_id = ? AND ? IN (a.id, a.verified_phone)`).get(member.businessId, key);
        if (person?.role === 'owner') fail('OWNER_STAYS', 'Dairy ke maalik ko nahi hata sakte.');
        // An invited person may have joined after the owner was shown their name, so check both.
        const removed = db.prepare('DELETE FROM invites WHERE phone = ? AND business_id = ?').run(key, member.businessId).changes
          + (person ? db.prepare('DELETE FROM memberships WHERE account_id = ?').run(person.id).changes : 0);
        if (!removed) fail('NOT_FAMILY', 'Yeh vyakti is app mein nahi hain.');
      });
    },
    signOutEverywhere(member) {
      db.prepare('DELETE FROM sessions WHERE account_id = ?').run(member.accountId);
    },
    resolveSession(token) {
      const member = bySession.get(tokenHash(token), now());
      return member ? { ...member } : null;
    },
    revokeSession(token) {
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash(token));
    },
  };
}
