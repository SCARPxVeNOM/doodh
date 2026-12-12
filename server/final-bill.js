import { createHash } from 'node:crypto';
import { audit, tx } from './db.js';
import { fmtMonth, monthEnd, monthOf } from './dates.js';
import { loadCustomerContext, statementFor } from './ledger.js';

export function finalBillDraft(db, id, month, today) {
  if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return { error: 'Mahina sahi nahi hai.' };
  if (month >= monthOf(today)) return { error: `${fmtMonth(month)} abhi poora nahi hua. Pichhle poore mahine ka bill final kariye.` };
  const ctx = Number.isSafeInteger(id) ? loadCustomerContext(db, id) : null;
  if (!ctx?.customer.active) return { error: 'Grahak nahi mila. Naam dobara boliye.' };
  const statement = statementFor(ctx, month, monthEnd(month));
  if (!statement) return { error: 'Is mahine ka koi hisaab nahi hai.' };
  const snapshot = JSON.stringify(statement);
  const token = createHash('sha256').update(JSON.stringify([id, ctx.customer.name, snapshot])).digest('hex');
  return { name: ctx.customer.name, statement, snapshot, token };
}

// Re-read the bill within the same transaction that appends the version and audit row.
export function finalizeBill(db, { id, month, today, actor, expectedToken }) {
  return tx(db, () => {
    const draft = finalBillDraft(db, id, month, today);
    if (draft.error) return { ok: false, invalid: true, error: draft.error };
    if (expectedToken !== undefined && draft.token !== expectedToken) {
      return { ok: false, stale: true, error: 'Hisaab badal gaya. Naya hisaab sunkar confirm kariye.' };
    }
    const latest = db.prepare('SELECT version, snapshot FROM bills WHERE customer_id=? AND month=? ORDER BY version DESC LIMIT 1').get(id, month);
    const unchanged = latest?.snapshot === draft.snapshot;
    const version = unchanged ? latest.version : (latest?.version || 0) + 1;
    const message = `${draft.name} ka ${fmtMonth(month)} ka bill ${unchanged ? 'pehle se final hai' : 'final ho gaya'}, version ${version}.`;
    if (!unchanged) {
      db.prepare('INSERT INTO bills (customer_id, month, version, closing, snapshot, finalized_by) VALUES (?,?,?,?,?,?)')
        .run(id, month, version, draft.statement.closing, draft.snapshot, actor);
      audit(db, actor, 'bill_final', id, { text: message, month, version, closing: draft.statement.closing });
    }
    return { ok: true, version, message };
  });
}
