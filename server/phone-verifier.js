import { randomInt } from 'node:crypto';
/** Twilio Verify owns OTP generation, delivery, expiration, and validation. */
export function createPhoneVerifier({
  TWILIO_ACCOUNT_SID: account, TWILIO_AUTH_TOKEN: secret, TWILIO_VERIFY_SERVICE_SID: service,
} = process.env, request = fetch) {
  if (!/^AC[a-f0-9]{32}$/i.test(account || '') || !secret || !/^VA[a-f0-9]{32}$/i.test(service || '')) {
    throw new Error('Private mode requires Twilio Verify credentials.');
  }
  async function post(resource, fields) {
    return request(`https://verify.twilio.com/v2/Services/${service}/${resource}`, {
      method: 'POST',
      headers: { Authorization: 'Basic ' + Buffer.from(account + ':' + secret).toString('base64') },
      body: new URLSearchParams(fields),
      signal: AbortSignal.timeout(10_000),
    });
  }
  function unavailable(status) {
    throw Object.assign(new Error('Phone verification service unavailable.'), { status: status === 429 ? 429 : 503 });
  }
  return {
    async start(phone) {
      const res = await post('Verifications', { To: phone, Channel: 'sms' });
      if (!res.ok) unavailable(res.status);
    },
    async verify(phone, code) {
      const res = await post('VerificationCheck', { To: phone, Code: code });
      if (res.status === 404 || res.status === 400) return false;
      if (!res.ok) unavailable(res.status);
      const result = await res.json();
      return result.status === 'approved' && result.to === phone && result.service_sid === service;
    },
  };
}

/** A fixed code for trying the app on one computer. The caller must listen on 127.0.0.1 only. */
export function createTestVerifier({ TEST_SMS_CODE: code, NODE_ENV, PUBLIC_URL }) {
  if (!/^\d{6}$/.test(code || '')) throw new Error('TEST_SMS_CODE must be 6 digits.');
  if (NODE_ENV === 'production' || PUBLIC_URL) throw new Error('TEST_SMS_CODE cannot be used on a public server.');
  return {
    async start() {},
    async verify(_phone, entered) { return entered === code; },
  };
}

/**
 * A pretend SMS for trying sign-in on one computer: each request makes a new random 6-digit code,
 * good for 10 minutes and 5 tries, and hands it back to the app, which shows it as if it had arrived
 * by SMS. It is also printed in the server's terminal. The caller must listen on 127.0.0.1 only.
 */
export function createMockVerifier({ NODE_ENV, PUBLIC_URL } = process.env, { now = Date.now, log = console.log } = {}) {
  if (NODE_ENV === 'production' || PUBLIC_URL) throw new Error('MOCK_SMS cannot be used on a public server.');
  const codes = new Map();
  return {
    mock: true,
    async start(phone) {
      const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
      codes.set(phone, { code, until: now() + 10 * 60_000, tries: 0 });
      log(`[mock SMS] ${phone}: ${code}`);
      return { mockCode: code };
    },
    async verify(phone, entered) {
      const c = codes.get(phone);
      if (!c || c.until < now() || ++c.tries > 5) { codes.delete(phone); return false; }
      if (entered !== c.code) return false;
      codes.delete(phone); // one use
      return true;
    },
  };
}
