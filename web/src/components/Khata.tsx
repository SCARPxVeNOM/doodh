import { fmtDate, fmtMonth, rs } from '../lib/format';
import type { Bill } from '../lib/types';
import { t } from '../lib/i18n';

// The bill drawn as a page from the family's own khata: ruled lines, red margin,
// handwritten figures. Every number comes from the server's deterministic ledger.
export function Khata({ bill }: { bill: Bill }) {
  if (bill.empty) return <p className="empty-state">{t('No account for this month.')}</p>;
  const st = bill.statement;
  const last = bill.lines.length - 1;
  return (
    <article className="khata" aria-label={t('{name}\'s bill', { name: bill.customer.name })}>
      <h3>{bill.customer.name}</h3>
      <div className="k-sub">
        {fmtMonth(st.month)}, {fmtDate(st.from)} se {fmtDate(st.to)} tak{bill.partial ? ' (aaj tak ka)' : ''}
      </div>
      {bill.lines.map((l, i) => (
        <div key={i} className={`k-line${l.strong ? ' total' : ''}${i === last ? ' due' : ''}`}>
          <span>{l.label}</span>
          <span className={`amt${l.amount < 0 ? ' minus' : ''}`}>{l.amount < 0 ? '− ' : ''}{rs(Math.abs(l.amount))}</span>
        </div>
      ))}
      {(st.warnings.length > 0 || bill.changedSinceFinal || bill.versions.length > 0) && (
        <div className="k-foot">
          {st.warnings.map((w) => <div key={w}>{w}</div>)}
          {bill.changedSinceFinal && <div>{t('Entries changed after the final bill. Make a new version.')}</div>}
          {bill.versions.length > 0 && <div>{t('Finalised versions:')} {bill.versions.map((v) => `v${v.version} ${rs(v.closing)} (${v.finalized_by})`).join(', ')}</div>}
        </div>
      )}
    </article>
  );
}
