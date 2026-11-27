import { useEffect } from 'react';
import { CircleCheck, CircleAlert, RefreshCw } from 'lucide-react';

export interface ToastMsg { text: string; tone: 'ok' | 'error' | 'sync'; id: number }

export function Toast({ msg, onDone }: { msg: ToastMsg | null; onDone: () => void }) {
  useEffect(() => {
    if (!msg) return;
    const t = setTimeout(onDone, msg.tone === 'sync' ? 4500 : 2800);
    return () => clearTimeout(t);
  }, [msg, onDone]);
  if (!msg) return null;
  const Icon = msg.tone === 'error' ? CircleAlert : msg.tone === 'sync' ? RefreshCw : CircleCheck;
  return <div className="toast" role="status" key={msg.id}><Icon />{msg.text}</div>;
}
