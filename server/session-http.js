import express from 'express';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const cookieName = 'doodh_session';
const ticketErrors = new Set(['TICKET_EXPIRED', 'INVITE_EXPIRED']);
const validPhone = (value) => typeof value === 'string' && /^\+[1-9]\d{7,14}$/.test(value);
const cookieToken = (req) => req.get('cookie')?.split(/;\s*/).find(s => s.startsWith(cookieName + '='))?.slice(cookieName.length + 1);

export function createSessionRouter({identityStore, phoneVerifier, secureCookies, now = Date.now}) {
  const router = express.Router();
  const cookies = { httpOnly: true, secure: secureCookies, sameSite: 'strict', path: '/' };
  // Bound outbound SMS spend on a single persistent server, including behind a proxy.
  const issued = new Map();
  router.use((req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      if (req.get('sec-fetch-site') === 'cross-site' || (req.get('origin') && req.get('origin') !== `${req.protocol}://${req.get('host')}`)) {
        return res.status(403).json({error: 'Use this dairy app to continue.'});
      }
    }
    req.sessionToken = cookieToken(req);
    req.member = identityStore.resolveSession(req.sessionToken);
    next();
  });
  router.get('/session', (req, res) => res.json({privateMode:true, member:req.member}));
  router.post('/auth/code', async (req, res) => {
    const {phone} = req.body || {};
    if (!validPhone(phone)) return res.status(400).json({error:'Enter a phone number with its country code.'});
    const requestedAt = now();
    for (const [key, at] of issued) if (at <= requestedAt - 60_000) issued.delete(key);
    if (issued.has(phone) || issued.size >= 30) return res.status(429).json({error:'Please wait before requesting another code.'});
    if (!identityStore.reserveCode(phone)) return res.status(429).json({error:'Is number ke aaj ke SMS code poore ho gaye. Kal phir koshish kariye.'});
    issued.set(phone, requestedAt);
    try {
      const sent = await phoneVerifier.start(phone);
      // Mock SMS (this computer only): the app shows the code as if it had arrived.
      res.json({ok:true, ...(phoneVerifier.mock && sent?.mockCode && {mockCode: sent.mockCode})});
    } catch (error) {
      if (error.status) identityStore.releaseCode(phone); // a timeout has no status: that SMS may still arrive
      res.status(error.status === 429 ? 429 : 503).json({error:'Could not send the verification code. Try again later.'});
    }
  });
  function startSession(req, res, session) {
    identityStore.revokeSession(req.sessionToken);
    res.cookie(cookieName, session.token, {...cookies, expires:new Date(session.expiresAt)});
    res.json({status:'signed_in', privateMode:true, member:session.member});
  }
  // The second half of a first sign-in: the phone is already verified, so no second SMS code.
  const withTicket = (finish) => (req, res) => {
    try {
      startSession(req, res, finish(req.body || {}));
    } catch (error) {
      if (ticketErrors.has(error.code)) return res.status(401).json({error:error.message});
      if (error.code === 'INVALID_INPUT') return res.status(400).json({error:error.message});
      throw error;
    }
  };
  router.post('/auth/register', withTicket(({ticket, name, locality, shopName}) => identityStore.register(ticket, {name, locality, shopName})));
  router.post('/auth/join', withTicket(({ticket}) => identityStore.joinInvitedDairy(ticket)));
  router.post('/auth/login', async (req, res) => {
    const {phone, code} = req.body || {};
    if (!validPhone(phone) || typeof code !== 'string' || !/^\d{4,10}$/.test(code)) {
      return res.status(400).json({error:'Enter your phone number and verification code.'});
    }
    try {
      if (!(await phoneVerifier.verify(phone, code))) return res.status(401).json({error:'Invalid or expired verification code.'});
      const result = identityStore.signInVerifiedPhone(phone);
      if (result.status === 'signed_in') return startSession(req, res, result);
      res.json(result);
    } catch (error) {
      res.status(error.status === 429 ? 429 : 503).json({error:'Sign-in is temporarily unavailable.'});
    }
  });
  router.post('/auth/logout', (req, res) => {
    identityStore.revokeSession(req.sessionToken);
    res.clearCookie(cookieName, cookies).json({ok:true});
  });
  router.use((req,res,next) => {
    if (!req.member || (req.get('x-dairy-business') && req.get('x-dairy-business') !== req.member.businessId)) {
      return res.status(401).json({error:'Please sign in to this dairy again.'});
    }
    next();
  });
  return router;
}

// Bind each readback to its exact command and the session that requested it.
export function createDraftProofs() {
  const key = randomBytes(32);
  function digest(command, session) {
    return createHmac('sha256', key).update(session).update('\0').update(JSON.stringify(command)).digest('hex');
  }
  return {
    sign(command, session) {
      return {...command, draftProof:digest(command, session)};
    },
    open(signed, session) {
      if (!signed || typeof signed !== 'object') return null;
      const {draftProof, ...command} = signed;
      if (typeof draftProof !== 'string' || !/^[a-f0-9]{64}$/.test(draftProof)) return null;
      return timingSafeEqual(Buffer.from(draftProof), Buffer.from(digest(command,session))) ? command : null;
    },
  };
}
