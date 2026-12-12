import { createHash, randomBytes } from 'node:crypto';
import express from 'express';
import { waLink, whatsappText } from './bill.js';
import { todayIST } from './dates.js';
import { dairyName } from './identity.js';
import { receiptData, receiptFileName, receiptPdf } from './receipt.js';

const hash = (token) => createHash('sha256').update(token).digest('hex');

// The public reader needs only the selected receipt, never a connection to the dairy ledger.
export function createReceiptShares(identityDb) {
  identityDb.exec(`
    CREATE TABLE IF NOT EXISTS receipt_shares (
      token_hash TEXT PRIMARY KEY,
      business_id TEXT NOT NULL,
      customer_id INTEGER NOT NULL,
      month TEXT NOT NULL,
      version INTEGER NOT NULL,
      receipt TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS receipt_shares_bill ON receipt_shares(business_id, customer_id, month, version);
  `);
  return {
    serve(req, res) {
      res.set({ 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' });
      const token = req.params.token;
      const row = /^[A-Za-z0-9_-]{43}$/.test(token) &&
        identityDb.prepare('SELECT receipt FROM receipt_shares WHERE token_hash=?').get(hash(token));
      if (!row) return res.sendStatus(404);
      const receipt = JSON.parse(row.receipt);
      res.set('Content-Disposition', `${req.query.download ? 'attachment' : 'inline'}; filename="${receiptFileName(receipt)}"`);
      res.type('application/pdf').send(receiptPdf(receipt));
    },
    router({ db, member }) {
      const router = express.Router();
      const route = router.route('/api/bill/:id/share');
      route.all((req, res, next) => {
        const id = Number(req.params.id);
        const { month, version } = req.body || {};
        if (!Number.isSafeInteger(id) || id < 1 || typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month) ||
          !Number.isSafeInteger(version) || version < 1) return res.status(400).json({ error: 'Grahak, mahina aur final version chuniye.' });
        res.set('Cache-Control', 'no-store');
        next();
      });
      route.post((req, res) => {
        const id = Number(req.params.id);
        const { month, version } = req.body;
        const row = db.prepare(`SELECT c.name, c.phone, b.snapshot FROM bills b JOIN customers c ON c.id=b.customer_id
          WHERE b.customer_id=? AND b.month=? AND b.version=?`).get(id, month, version);
        if (!row) return res.status(404).json({ error: 'Final bill nahi mila.' });
        const statement = JSON.parse(row.snapshot);
        const customer = { id, name: row.name, phone: row.phone };
        const settings = { business: dairyName(member), upiId: member.upiId || '', today: todayIST() };
        const receipt = receiptData(customer, statement, settings);
        const token = randomBytes(32).toString('base64url');
        const origin = process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`;
        const receiptUrl = new URL('/api/r/' + token, origin).href;
        const message = whatsappText(customer, statement, settings) + '\n\nReceipt (PDF): ' + receiptUrl;
        identityDb.prepare('INSERT INTO receipt_shares(token_hash,business_id,customer_id,month,version,receipt) VALUES (?,?,?,?,?,?)')
          .run(hash(token), member.businessId, id, month, version, JSON.stringify(receipt));
        res.json({ receiptUrl, waLink: customer.phone ? waLink(customer.phone, message) : null });
      });
      route.delete((req, res) => {
        identityDb.prepare('DELETE FROM receipt_shares WHERE business_id=? AND customer_id=? AND month=? AND version=?')
          .run(member.businessId, Number(req.params.id), req.body.month, req.body.version);
        res.json({ ok: true });
      });
      return router;
    },
  };
}
