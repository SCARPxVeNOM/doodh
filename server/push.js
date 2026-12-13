// Bazaar alerts for a phone whose app is closed: the Web Push standard (RFC 8291 encryption, RFC 8292 VAPID),
// written with node:crypto so there is no extra package. A push only says what an open app would have said:
// a matching post nearby, or one's own post running out of time. Nothing private from the khata is sent.

import { createCipheriv, createECDH, createHash, createPrivateKey, generateKeyPairSync, hkdfSync, randomBytes, sign } from 'node:crypto';

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const unb64u = (s) => Buffer.from(String(s), 'base64url');

const schema = `
  CREATE TABLE IF NOT EXISTS push_keys (id INTEGER PRIMARY KEY CHECK (id = 1), jwk TEXT NOT NULL) STRICT;
  -- One row per phone that said "yes" to notifications. account_id: removed from the business, no more pushes.
  CREATE TABLE IF NOT EXISTS push_subs (
    endpoint TEXT PRIMARY KEY, business_id TEXT NOT NULL, account_id TEXT NOT NULL,
    p256dh TEXT NOT NULL, auth TEXT NOT NULL, at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS push_subs_business ON push_subs(business_id);
`;

// The application server's own P-256 key, made once and kept with the Bazaar (back it up with bazaar.sqlite).
function vapidKey(db) {
  let row = db.prepare('SELECT jwk FROM push_keys WHERE id = 1').get();
  if (!row) {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    db.prepare('INSERT OR IGNORE INTO push_keys(id, jwk) VALUES (1, ?)').run(JSON.stringify(privateKey.export({ format: 'jwk' })));
    row = db.prepare('SELECT jwk FROM push_keys WHERE id = 1').get();
  }
  const jwk = JSON.parse(row.jwk);
  const publicKey = Buffer.concat([Buffer.from([4]), unb64u(jwk.x), unb64u(jwk.y)]); // uncompressed point, 65 bytes
  return { privateKey: createPrivateKey({ key: jwk, format: 'jwk' }), publicKey };
}

// RFC 8292: a signed token that says which server is sending, for the push service at that endpoint.
export function vapidHeader(endpoint, { privateKey, publicKey }, { subject = 'mailto:support@dairysathi.app', now = Date.now() } = {}) {
  const head = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const body = b64u(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject }));
  const signature = sign('sha256', Buffer.from(`${head}.${body}`), { key: privateKey, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${head}.${body}.${b64u(signature)}, k=${b64u(publicKey)}`;
}

// RFC 8291 (aes128gcm): only the phone that subscribed can read the message.
export function encrypt(payload, { p256dh, auth }, { salt = randomBytes(16), serverKeys = null } = {}) {
  const uaPublic = unb64u(p256dh);
  const authSecret = unb64u(auth);
  if (uaPublic.length !== 65 || authSecret.length !== 16) throw new Error('Bad push subscription keys.');
  const ecdh = serverKeys || createECDH('prime256v1');
  if (!serverKeys) ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPublic);
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync('sha256', shared, authSecret, info, 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const sealed = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, sealed]);
}

// A push service is https and well known; anything else is refused, so a subscription cannot point the server at the LAN.
const allowedEndpoint = (url) => {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && !/^(?:localhost|127\.|10\.|192\.168\.|169\.254\.|\[)/.test(u.hostname) && url.length <= 1000;
  } catch { return false; }
};

export function createPush(db, { fetch = globalThis.fetch, now = Date.now } = {}) {
  db.exec(schema);
  const keys = vapidKey(db);
  const q = (sql) => db.prepare(sql);
  return {
    publicKey: b64u(keys.publicKey),
    subscribe(member, sub) {
      const p256dh = sub?.keys?.p256dh;
      const auth = sub?.keys?.auth;
      if (!allowedEndpoint(sub?.endpoint) || typeof p256dh !== 'string' || typeof auth !== 'string') return false;
      if (unb64u(p256dh).length !== 65 || unb64u(auth).length !== 16) return false;
      q(`INSERT INTO push_subs(endpoint,business_id,account_id,p256dh,auth,at) VALUES (?,?,?,?,?,?)
        ON CONFLICT(endpoint) DO UPDATE SET business_id=excluded.business_id, account_id=excluded.account_id, p256dh=excluded.p256dh, auth=excluded.auth, at=excluded.at`)
        .run(sub.endpoint, member.businessId, member.accountId, p256dh, auth, now());
      return true;
    },
    unsubscribe(member, endpoint) {
      return q('DELETE FROM push_subs WHERE endpoint = ? AND account_id = ?').run(String(endpoint ?? ''), member.accountId).changes > 0;
    },
    forget: (businessId) => q('DELETE FROM push_subs WHERE business_id = ?').run(businessId),
    has: (member) => Boolean(q('SELECT 1 FROM push_subs WHERE business_id = ? AND account_id = ?').get(member.businessId, member.accountId)),
    businesses: () => q('SELECT DISTINCT business_id AS id FROM push_subs').all().map((r) => r.id),
    phones: (businessId) => q('SELECT * FROM push_subs WHERE business_id = ?').all(businessId).map((r) => ({ ...r })),
    // Sends one message. A subscription the push service says is gone (404, 410) is removed.
    async send(sub, message, { ttl = 6 * 3600, urgency = 'normal' } = {}) {
      const body = encrypt(JSON.stringify(message), sub);
      let res;
      try {
        res = await fetch(sub.endpoint, {
          method: 'POST', body,
          headers: { Authorization: vapidHeader(sub.endpoint, keys, { now: now() }), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: String(ttl), Urgency: urgency },
        });
      } catch { return { ok: false, status: 0 }; }
      if (res.status === 404 || res.status === 410) q('DELETE FROM push_subs WHERE endpoint = ?').run(sub.endpoint);
      return { ok: res.status >= 200 && res.status < 300, status: res.status };
    },
  };
}

// One sweep: for every business with a phone signed up, take what an open app would have heard next,
// and push it. Only called for businesses with a phone, so nothing is used up for nobody.
// `still(accountId, businessId)`: the person is still in that business.
export async function sweep({ push, nextAlert, still, now = Date.now, perBusiness = 3 }) {
  let sent = 0;
  const hour = new Date(now() + 5.5 * 3600_000).getUTCHours();
  const quiet = hour >= 21 || hour < 5;
  for (const businessId of push.businesses()) {
    const phones = push.phones(businessId).filter((p) => still(p.account_id, businessId));
    if (!phones.length) continue;
    for (let i = 0; i < perBusiness; i++) {
      const alert = nextAlert({ businessId });
      if (!alert) break;
      const tag = createHash('sha256').update(`${businessId}|${alert.readback}`).digest('hex').slice(0, 16);
      const message = { title: 'Doodh Bazaar', body: alert.readback, tag, silent: quiet, url: '/' };
      const results = await Promise.all(phones.map((p) => push.send(p, message)));
      sent += results.filter((r) => r.ok).length;
    }
  }
  return sent;
}
