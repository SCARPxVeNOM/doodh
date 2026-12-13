import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { t } from '../lib/i18n';

export function Avatar({ name }: { name?: string }) {
  const n = name || '?';
  const cls = /^maa$/i.test(n) ? '' : /^bhai$/i.test(n) ? 'bhai' : 'other';
  return <span className={`avatar ${cls}`} aria-hidden="true">{n.charAt(0).toUpperCase()}</span>;
}

export function OperatorBadge({ name, onClick }: { name: string; onClick: () => void }) {
  return (
    <Button variant="outline" className="h-9 w-fit gap-2 rounded-full pr-3.5 pl-1" onClick={onClick} aria-label={t('You are writing as {name}. Tap to change', { name: name || t('Who?') })}>
      <Avatar name={name} />{name || t('Who?')}
    </Button>
  );
}

// The sidebar's version: who is using this phone, with a hint that it can be changed.
export function OperatorCard({ name, onClick }: { name: string; onClick: () => void }) {
  return (
    <Button variant="outline" className="h-auto w-full min-w-0 justify-start gap-3 rounded-2xl px-3 py-2.5 text-left whitespace-normal" onClick={onClick} aria-label={t('You are writing as {name}. Tap to change', { name: name || t('Who?') })}>
      <Avatar name={name} />
      <span className="grid flex-1 leading-tight">
        <strong className="text-base">{name || t('Who?')}</strong>
        <small className="text-[0.8rem] font-normal text-muted-foreground">{t('Writing on this phone')}</small>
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
          <h2 id="who-title">{t('Who is using this phone?')}</h2>
          <p className="muted" style={{ margin: '6px 0 0' }}>{t('Your name goes on every entry, so the others know who changed what.')}</p>
        </div>
        <div className="pick-two">
          {['Maa', 'Bhai'].map((n) => (
            <Button key={n} variant="outline" onClick={() => onPick(n)} aria-pressed={current === n} className="h-auto flex-col gap-2.5 rounded-2xl bg-muted py-5 text-lg hover:border-primary aria-pressed:border-primary aria-pressed:bg-secondary"><Avatar name={n} />{n}</Button>
          ))}
        </div>
        <form className="type-row" onSubmit={(e) => { e.preventDefault(); if (other.trim()) onPick(other.trim()); }}>
          <input className="field" placeholder={t('Or type your name')} value={other} onChange={(e) => setOther(e.target.value)} />
          <Button variant="outline" size="lg" disabled={!other.trim()}>{t('Save')}</Button>
        </form>
      </div>
    </dialog>
  );
}
