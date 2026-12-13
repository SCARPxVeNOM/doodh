import { api, NoAnswer } from './api';
import { storage } from './format';
import type { CommitResult, Command } from './types';
import { t } from './i18n';

// Saves the family confirmed while the phone had no network. Each keeps the ID it was given when first
// heard, so sending it again (even if an earlier try did arrive) is counted once by the server.
// Kept on this phone only, per signed-in dairy, until the server answers.
export interface Waiting { command: Command; said: string; at: number }

const key = () => `outbox.${storage.get('business') || 'open'}`;
const read = (): Waiting[] => { try { return JSON.parse(storage.get(key()) || '[]'); } catch { return []; } };
const write = (list: Waiting[]) => { storage.set(key(), JSON.stringify(list)); window.dispatchEvent(new Event('outbox-change')); };

export const waiting = () => read();
export function keep(command: Command, said: string) {
  write([...read(), { command, said, at: Date.now() }].slice(-50));
}

let flushing = false;
// Sends what is waiting, oldest first. Stops at the first one that still gets no answer.
export async function flush(report: (text: string, ok: boolean) => void): Promise<number> {
  if (flushing || !read().length) return 0;
  flushing = true;
  let sent = 0;
  try {
    while (read().length) {
      const [first] = read();
      let out: CommitResult;
      try { out = await api<CommitResult>('/api/commit', { method: 'POST', body: { command: first.command } }); }
      catch (e) {
        if (e instanceof NoAnswer) break;
        out = { ok: false, error: (e as Error).message };
      }
      write(read().slice(1));
      if (out.ok) { sent++; report(t('Waiting entry saved: {what}', { what: first.said }), true); }
      else report(`${t('This entry was not saved, please say it again: {what}.', { what: first.said })} ${out.error || t('The accounts had changed.')}`, false);
    }
  } finally { flushing = false; }
  return sent;
}
