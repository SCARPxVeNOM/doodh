import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';

export function Avatar({ name }: { name?: string }) {
  const n = name || '?';
  const cls = /^maa$/i.test(n) ? '' : /^bhai$/i.test(n) ? 'bhai' : 'other';
  return <span className={`avatar ${cls}`} aria-hidden="true">{n.charAt(0).toUpperCase()}</span>;
}

export function OperatorBadge({ name, onClick }: { name: string; onClick: () => void }) {
  return (
    <Button variant="outline" className="h-9 w-fit gap-2 rounded-full pr-3.5 pl-1" onClick={onClick} aria-label={`Aap ${name || 'kaun'} ke naam se likh rahe hain. Badalne ke liye dabaiye`}>
      <Avatar name={name} />{name || 'Kaun?'}
    </Button>
  );
}

// The sidebar's version: who is using this phone, with a hint that it can be changed.
export function OperatorCard({ name, onClick }: { name: string; onClick: () => void }) {
  return (
    <Button variant="outline" className="h-auto w-full min-w-0 justify-start gap-3 rounded-2xl px-3 py-2.5 text-left whitespace-normal" onClick={onClick} aria-label={`Aap ${name || 'kaun'} ke naam se likh rahe hain. Badalne ke liye dabaiye`}>
      <Avatar name={name} />
      <span className="grid flex-1 leading-tight">
        <strong className="text-base">{name || 'Kaun?'}</strong>
        <small className="text-[0.8rem] font-normal text-muted-foreground">Is phone par likh rahe hain</small>
      </span>
    </Button>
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
            <Button key={n} variant="outline" onClick={() => onPick(n)} aria-pressed={current === n} className="h-auto flex-col gap-2.5 rounded-2xl bg-muted py-5 text-lg hover:border-primary aria-pressed:border-primary aria-pressed:bg-secondary"><Avatar name={n} />{n}</Button>
          ))}
        </div>
        <form className="type-row" onSubmit={(e) => { e.preventDefault(); if (other.trim()) onPick(other.trim()); }}>
          <input className="field" placeholder="Ya apna naam likhiye" value={other} onChange={(e) => setOther(e.target.value)} />
          <Button variant="outline" size="lg" disabled={!other.trim()}>Save</Button>
        </form>
      </div>
    </dialog>
  );
}
