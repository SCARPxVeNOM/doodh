import { createHash, randomBytes, randomUUID } from 'node:crypto';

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
`;

const memberQuery = `SELECT a.id AS accountId, b.id AS businessId, a.name,
  b.locality, b.shop_name AS shopName, m.role
  FROM accounts a JOIN memberships m ON m.account_id = a.id
  JOIN businesses b ON b.id = m.business_id`;

function invalid(message) {
  throw Object.assign(new Error(message), { code: 'INVALID_INPUT' });
}

function profileText(value, field) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 200) {
    invalid('Expected ' + field + ' to contain 1 to 200 characters.');
  }
  return value.trim();
}

function tokenHash(token) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  return createHash('sha256').update(token).digest('hex');
}

// Use a separate central database. verifiedPhone must be supplied by the server's
// trusted phone verifier after checking proof, never taken from a submitted profile.
export function createIdentityStore(db, { now = Date.now, sessionTtlMs = 7 * 86400_000 } = {}) {
  if (!Number.isSafeInteger(sessionTtlMs) || sessionTtlMs <= 0) invalid('Invalid session lifetime.');
  db.exec(schema);
  const byPhone = db.prepare(memberQuery + ' WHERE a.verified_phone = ?');
  const bySession = db.prepare(memberQuery + ` JOIN sessions s
    ON s.account_id = m.account_id AND s.business_id = m.business_id
    WHERE s.token_hash = ? AND s.expires_at > ?`);

  return {
    signInVerifiedOwner(verifiedPhone, profile) {
      if (typeof verifiedPhone !== 'string' || !/^\+[1-9]\d{7,14}$/.test(verifiedPhone)) {
        invalid('Expected a verified phone number in international format.');
      }
      db.exec('BEGIN IMMEDIATE');
      try {
        let member = byPhone.get(verifiedPhone);
        if (!member) {
          const name = profileText(profile?.name, 'name');
          const locality = profileText(profile?.locality, 'locality');
          const shopName = profile.shopName == null || profile.shopName === ''
            ? null : profileText(profile.shopName, 'shop name');
          const accountId = randomUUID();
          const businessId = randomUUID();
          db.prepare('INSERT INTO accounts(id,verified_phone,name) VALUES (?,?,?)').run(accountId, verifiedPhone, name);
          db.prepare('INSERT INTO businesses(id,locality,shop_name) VALUES (?,?,?)').run(businessId, locality, shopName);
          db.prepare("INSERT INTO memberships(account_id,business_id,role) VALUES (?,?,'owner')").run(accountId, businessId);
          member = byPhone.get(verifiedPhone);
        }
        const issuedAt = now();
        const expiresAt = issuedAt + sessionTtlMs;
        const token = randomBytes(32).toString('base64url');
        db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(issuedAt);
        db.prepare('INSERT INTO sessions(token_hash,account_id,business_id,expires_at) VALUES (?,?,?,?)')
          .run(tokenHash(token), member.accountId, member.businessId, expiresAt);
        db.exec('COMMIT');
        return { token, expiresAt, member: { ...member } };
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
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
