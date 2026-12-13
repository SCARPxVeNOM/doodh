// The customer's side of the app, under /api/customer: sign in with an SMS code, join a doodhwala,
// see their own khata, and ask the doodhwala for changes by voice ("kal doodh mat dena").
//
// A customer never writes into the dairy's book. What they ask becomes a request; the doodhwala hears
// it as an alert and says "haan" before anything is saved (index.js, /api/portal/* and the commit).
import express from 'express';
import { last10 } from './customer-accounts.js';

const COOKIE = 'doodh_customer';
const validPhone = (v) => typeof v === 'string' && /^\+[1-9]\d{7,14}$/.test(v);
const asPhone = (v) => { const d = String(v || '').replace(/\D/g, ''); return d.length === 10 ? `+91${d}` : d.length === 12 && d.startsWith('91') ? `+${d}` : validPhone(v) ? v : null; };
const tokenOf = (req) => req.get('cookie')?.split(/;\s*/).find((s) => s.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);

/**
 * accounts: createCustomerAccounts(). dairyApp(businessId): that dairy's createApp (its /api/portal routes
 * serve the khata). voice: createVoice() for the customer's own speech-to-text.
 */
export function createCustomerPortal({ accounts, identityStore, phoneVerifier, dairyApp, secureCookies = true, publicUrl = null }) {
  const router = express.Router();
  const cookie = { httpOnly: true, secure: secureCookies, sameSite: 'strict', path: '/' };
  const recent = new Map(); // phone → last code request, to bound SMS spend

  router.use('/api/customer', (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    if (req.method !== 'GET' && (req.get('sec-fetch-site') === 'cross-site' || (req.get('origin') && req.get('origin') !== `${req.protocol}://${req.get('host')}`))) {
      return res.status(403).json({ error: 'Use this app to continue.' });
    }
    req.customerToken = tokenOf(req);
    req.customer = accounts.resolve(req.customerToken);
    next();
  });

  router.post('/api/customer/auth/code', async (req, res) => {
    const phone = asPhone(req.body?.phone);
    if (!phone) return res.status(400).json({ error: 'Mobile number sahi nahi hai.' });
    const at = Date.now();
    for (const [k, v] of recent) if (v < at - 60_000) recent.delete(k);
    if (recent.has(phone)) return res.status(429).json({ error: 'Ek minute baad phir code mangaiye.' });
    if (!identityStore.reserveCode(phone)) return res.status(429).json({ error: 'Is number ke aaj ke SMS code poore ho gaye. Kal phir koshish kariye.' });
    recent.set(phone, at);
    try {
      const sent = await phoneVerifier.start(phone);
      res.json({ ok: true, phone, ...(phoneVerifier.mock && sent?.mockCode && { mockCode: sent.mockCode }) });
    } catch (e) {
      if (e.status) identityStore.releaseCode(phone);
      res.status(503).json({ error: 'SMS code nahi bhej paaye. Thodi der baad koshish kariye.' });
    }
  });
  const start = (res, account) => {
    const s = accounts.openSession(account);
    res.cookie(COOKIE, s.token, { ...cookie, expires: new Date(s.expiresAt) });
    res.json({ status: 'signed_in', customer: { name: account.name, phone: account.verified_phone } });
  };
  router.post('/api/customer/auth/login', async (req, res) => {
    const phone = asPhone(req.body?.phone);
    const code = String(req.body?.code || '');
    if (!phone || !/^\d{4,10}$/.test(code)) return res.status(400).json({ error: 'Number aur SMS code dono chahiye.' });
    try {
      if (!(await phoneVerifier.verify(phone, code))) return res.status(401).json({ error: 'Code galat hai ya purana ho gaya.' });
    } catch { return res.status(503).json({ error: 'Abhi login nahi ho pa raha. Thodi der baad koshish kariye.' }); }
    const account = accounts.accountByPhone(phone);
    if (account) return start(res, account);
    res.json({ status: 'new', ticket: accounts.ticketFor(phone) });
  });
  router.post('/api/customer/auth/register', (req, res) => {
    try { start(res, accounts.register(req.body?.ticket, req.body?.name)); }
    catch (e) { res.status(e.code === 'TICKET_EXPIRED' ? 401 : 400).json({ error: e.message }); }
  });
  router.post('/api/customer/auth/logout', (req, res) => {
    accounts.revoke(req.customerToken);
    res.clearCookie(COOKIE, cookie).json({ ok: true });
  });

  router.use('/api/customer', (req, res, next) => (req.customer ? next() : res.status(401).json({ error: 'Pehle login kariye.', signedOut: true })));

  const inviteText = (me, link, origin) => `Namaste${link.doodhwalaName ? ` ${link.doodhwalaName} ji` : ''}, main ${me.name} aapse doodh leta hoon. DairySathi app par aaiye: aap bolkar khata rakhiye, main apna hisaab dekh lunga. ${origin}`;
  const withInvite = (req, l) => {
    if (l.status !== 'invited') return l;
    const origin = (publicUrl || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
    return { ...l, inviteLink: `https://wa.me/${last10(l.doodhwalaPhone).length === 10 ? `91${last10(l.doodhwalaPhone)}` : ''}?text=${encodeURIComponent(inviteText(req.customer, l, origin))}` };
  };
  router.get('/api/customer/me', (req, res) => {
    res.json({ customer: { name: req.customer.name, phone: req.customer.verified_phone }, links: accounts.links(req.customer).map((l) => withInvite(req, l)) });
  });
  router.post('/api/customer/link', (req, res) => {
    const phone = asPhone(req.body?.phone);
    if (!phone) return res.status(400).json({ error: 'Doodhwale ka mobile number boliye ya likhiye.' });
    if (last10(phone) === last10(req.customer.verified_phone)) return res.status(400).json({ error: 'Yeh aapka apna number hai. Doodhwale ka number boliye.' });
    const link = withInvite(req, accounts.link(req.customer, { phone, name: req.body?.name }));
    const say = link.status === 'joined' ? `Jud gaye. ${link.dairy} mein aapka khata ${link.customerName} ke naam se hai.`
      : link.status === 'waiting' ? `${link.dairy} DairySathi par hain, par unke khate mein aapka yeh number nahi hai. Unhe bata diya hai. Woh bolenge: "${req.customer.name} ka phone number ${last10(req.customer.verified_phone)} hai", phir aap jud jayenge.`
        : 'Aapke doodhwale abhi DairySathi par nahi hain. Unhe WhatsApp par bulaiye. Jaise hi woh judenge, aapka khata yahan dikhega.';
    res.json({ link, message: say });
  });
  router.post('/api/customer/unlink', (req, res) => res.json({ ok: accounts.unlink(req.customer, String(req.body?.id || '')) }));

  // Everything about one dairy goes through that dairy's own app, but only to its /api/portal routes,
  // and only for the one customer this person has joined as.
  router.all('/api/customer/dairy/:businessId/:what', (req, res, next) => {
    const scope = accounts.joined(req.customer, req.params.businessId);
    if (!scope) return res.status(403).json({ error: 'Is doodhwale se aap abhi jude nahi hain.' });
    if (!['khata', 'calendar', 'say', 'answer', 'send'].includes(req.params.what)) return res.status(404).json({ error: 'Nahi mila.' });
    req.customerScope = { ...scope, name: req.customer.name, accountId: req.customer.id, session: `customer:${req.customerToken}` };
    req.url = `/api/portal/${req.params.what}${req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : ''}`;
    dairyApp(scope.businessId)(req, res, next);
  });
  return router;
}
