import { randomUUID } from 'node:crypto';

const schema = `
  CREATE TABLE IF NOT EXISTS bazaar_listings (
    id TEXT PRIMARY KEY,
    business_id TEXT NOT NULL,
    create_key TEXT NOT NULL,
    direction TEXT NOT NULL CHECK (direction IN ('buy', 'sell')),
    locality TEXT NOT NULL,
    quantity_ml INTEGER NOT NULL CHECK (quantity_ml > 0),
    price_paise_per_litre INTEGER CHECK (price_paise_per_litre >= 0),
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL CHECK (expires_at > created_at),
    UNIQUE (business_id, create_key)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS bazaar_owner_expiry ON bazaar_listings (business_id, expires_at);
  CREATE TABLE IF NOT EXISTS bazaar_pickups (
    listing_id TEXT NOT NULL REFERENCES bazaar_listings(id),
    version INTEGER NOT NULL CHECK (version >= 2),
    operation_key TEXT NOT NULL,
    quantity_ml INTEGER NOT NULL CHECK (quantity_ml > 0),
    collected_at INTEGER NOT NULL,
    PRIMARY KEY (listing_id, version),
    UNIQUE (listing_id, operation_key)
  ) STRICT;
`;

// Use a version cutoff to reproduce the original result when a caller retries.
const stateAtVersion = `
  SELECT l.*, l.quantity_ml - COALESCE(SUM(p.quantity_ml), 0) AS remaining_ml,
         1 + COUNT(p.version) AS current_version
  FROM bazaar_listings l
  LEFT JOIN bazaar_pickups p ON p.listing_id = l.id AND p.version <= ?`;
const latest = Number.MAX_SAFE_INTEGER;

function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}

function requiredText(value, label) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 200) {
    fail('INVALID_INPUT', 'Expected ' + label + ' to contain 1 to 200 characters.');
  }
  return value.trim();
}

function integer(value, label, minimum = 1) {
  if (!Number.isSafeInteger(value) || value < minimum) {
    fail('INVALID_INPUT', 'Expected an integer ' + label + ' of at least ' + minimum + '.');
  }
  return value;
}

function listing(row, at) {
  let status = 'open';
  if (row.remaining_ml === 0) status = 'fulfilled';
  else if (row.expires_at <= at) status = 'expired';
  return {
    id: row.id, direction: row.direction, locality: row.locality, quantityMl: row.quantity_ml,
    remainingMl: row.remaining_ml, pricePaisePerLitre: row.price_paise_per_litre,
    createdAt: row.created_at, expiresAt: row.expires_at, version: row.current_version, status,
  };
}

// member.businessId must come from the authenticated service, never from a listing payload.
// A database may be shared with the khata. This store touches only its own tables.
export function createBazaarStore(db, { now = Date.now } = {}) {
  db.exec(schema);
  const byId = db.prepare(stateAtVersion + ' WHERE l.business_id = ? AND l.id = ? GROUP BY l.id');
  const byCreateKey = db.prepare(stateAtVersion + ' WHERE l.business_id = ? AND l.create_key = ? GROUP BY l.id');
  const active = db.prepare(stateAtVersion + `
    WHERE l.business_id = ? AND l.expires_at > ? GROUP BY l.id HAVING remaining_ml > 0
    ORDER BY l.expires_at, l.id`);
  const insertListing = db.prepare(`INSERT INTO bazaar_listings
    (id, business_id, create_key, direction, locality, quantity_ml, price_paise_per_litre, created_at, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const findPickup = db.prepare('SELECT * FROM bazaar_pickups WHERE listing_id = ? AND operation_key = ?');
  const insertPickup = db.prepare(`INSERT INTO bazaar_pickups
    (listing_id, version, operation_key, quantity_ml, collected_at) VALUES (?, ?, ?, ?, ?)`);

  // Acquire the writer lock before inspecting the balance. A competing writer
  // must see the updated version or retry its operation if the database is busy.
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

  return {
    createListing(member, draft) {
      const owner = requiredText(member?.businessId, 'business ID');
      const key = requiredText(draft.operationId, 'operation ID');
      const locality = requiredText(draft.locality, 'locality');
      const quantity = integer(draft.quantityMl, 'milk quantity in mL');
      const price = draft.pricePaisePerLitre == null ? null : integer(draft.pricePaisePerLitre, 'price in paise', 0);
      const expiry = integer(draft.expiresAt, 'expiry in epoch milliseconds');
      const direction = draft.direction;
      if (direction !== 'buy' && direction !== 'sell') fail('INVALID_INPUT', 'Choose buy or sell.');
      return write(() => {
        const original = byCreateKey.get(1, owner, key);
        if (original) {
          if (original.direction !== direction || original.locality !== locality || original.quantity_ml !== quantity ||
              original.price_paise_per_litre !== price || original.expires_at !== expiry) {
            fail('OPERATION_CONFLICT', 'This operation ID was already used for a different listing.');
          }
          return listing(original, original.created_at);
        }
        const at = now();
        if (expiry <= at) fail('INVALID_INPUT', 'Choose a future deadline.');
        const id = randomUUID();
        insertListing.run(id, owner, key, direction, locality, quantity, price, at, expiry);
        return listing(byId.get(1, owner, id), at);
      });
    },

    confirmPickup(member, command) {
      const owner = requiredText(member?.businessId, 'business ID');
      const id = requiredText(command.listingId, 'listing ID');
      const key = requiredText(command.operationId, 'operation ID');
      const version = integer(command.expectedVersion, 'listing version');
      const quantity = integer(command.quantityMl, 'collected milk in mL');
      return write(() => {
        const row = byId.get(latest, owner, id);
        if (!row) fail('LISTING_NOT_FOUND', 'Could not find this listing for this business.');
        const previous = findPickup.get(id, key);
        if (previous) {
          if (previous.quantity_ml !== quantity || previous.version !== version + 1) {
            fail('OPERATION_CONFLICT', 'This operation ID was already used for a different pickup.');
          }
          return listing(byId.get(previous.version, owner, id), previous.collected_at);
        }
        const at = now();
        if (row.expires_at <= at || row.remaining_ml === 0) fail('LISTING_CLOSED', 'This listing has closed.');
        if (row.current_version !== version) fail('STALE_VERSION', 'Review the current balance before confirming.');
        if (quantity > row.remaining_ml) fail('EXCEEDS_REMAINING', 'The pickup exceeds the remaining milk.');
        insertPickup.run(id, version + 1, key, quantity, at);
        return listing(byId.get(latest, owner, id), at);
      });
    },

    getOwnListing(member, listingId) {
      const row = byId.get(latest, requiredText(member?.businessId, 'business ID'), requiredText(listingId, 'listing ID'));
      return row ? listing(row, now()) : null;
    },

    listOwnActive(member) {
      const at = now();
      return active.all(latest, requiredText(member?.businessId, 'business ID'), at).map((row) => listing(row, at));
    },
  };
}
