import { useEffect, useRef, useState } from 'react';

export function Avatar({ name }: { name?: string }) {
  const n = name || '?';
  const cls = /^maa$/i.test(n) ? '' : /^bhai$/i.test(n) ? 'bhai' : 'other';
  return <span className={`avatar ${cls}`} aria-hidden="true">{n.charAt(0).toUpperCase()}</span>;
}

export function OperatorBadge({ name, onClick }: { name: string; onClick: () => void }) {
  return (
    <button className="who" onClick={onClick} aria-label={`Aap ${name || 'kaun'} ke naam se likh rahe hain. Badalne ke liye dabaiye`}>
      <Avatar name={name} />{name || 'Kaun?'}
    </button>
  );
}

// Every saved change carries the name of who said it, so the family can see who changed what.
export function OperatorDialog({ open, current, onPick, onClose }: { open: boolean; current: string; onPick: (n: string) => void; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [other, setOther] = useState('');
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  return (
    <dialog ref={ref} onClose={onClose} aria-labelledby="who-title">
      <div className="dialog-body">
        <div>
          <h2 id="who-title">Is phone par kaun hai?</h2>
          <p className="muted" style={{ margin: '6px 0 0' }}>Har entry par aapka naam judega, taaki doosre ko pata rahe kisne badla.</p>
        </div>
        <div className="pick-two">
          {['Maa', 'Bhai'].map((n) => (
            <button key={n} onClick={() => onPick(n)} aria-pressed={current === n}><Avatar name={n} />{n}</button>
          ))}
        </div>
        <form className="type-row" onSubmit={(e) => { e.preventDefault(); if (other.trim()) onPick(other.trim()); }}>
          <input className="field" placeholder="Ya apna naam likhiye" value={other} onChange={(e) => setOther(e.target.value)} />
          <button className="btn quiet" disabled={!other.trim()}>Save</button>
        </form>
      </div>
    </dialog>
  );
}
