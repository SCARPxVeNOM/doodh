import { useEffect } from 'react';
import { CircleAlert, CircleCheck, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';

export interface ToastMsg {
  text: string;
  tone: 'ok' | 'error' | 'sync';
  id: number;
  action?: { label: string; run: () => void };
}

export function Toast({ msg, onDone }: { msg: ToastMsg | null; onDone: () => void }) {
  useEffect(() => {
    if (!msg) return;
    // An offered undo stays long enough to reach for; plain notices clear quickly.
    const t = setTimeout(onDone, msg.action ? 7000 : msg.tone === 'sync' ? 4500 : 2800);
    return () => clearTimeout(t);
  }, [msg, onDone]);
  if (!msg) return null;
  const Icon = msg.tone === 'error' ? CircleAlert : msg.tone === 'sync' ? RefreshCw : CircleCheck;
  return (
    <div className={`toast ${msg.tone}`} role="status" key={msg.id}>
      <Icon />
      <span>{msg.text}</span>
      {msg.action && (
        <Button size="sm" variant="ghost" className="ml-1.5 bg-background/20 font-bold text-current hover:bg-background/30 hover:text-current" onClick={() => { msg.action!.run(); onDone(); }}>{msg.action.label}</Button>
      )}
    </div>
  );
}
