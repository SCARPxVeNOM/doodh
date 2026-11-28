import { useRef } from 'react';
import { api } from './api';

// Follows one job on the voice screen, from the first input to saved / answered / cancelled,
// and records how it was done. This is the evidence for "real users finish the task unaided
// by voice": the Family log adds these up.
export type InputKind = 'spoken' | 'typed' | 'tapped';

interface Task {
  start: number;
  spoken: number;
  typed: number;
  tapped: number;
  questions: number;
  retries: number;
  intent: string;
}

const fresh = (): Task => ({ start: Date.now(), spoken: 0, typed: 0, tapped: 0, questions: 0, retries: 0, intent: 'unknown' });
const inputs = (t: Task) => t.spoken + t.typed + t.tapped;

export function useTaskLog() {
  const task = useRef<Task | null>(null);

  return {
    // The clock starts at the mic tap, so speaking time counts too. A tap that heard
    // nothing restarts the clock instead of inflating the next task.
    begin() {
      if (!task.current || inputs(task.current) === 0) task.current = fresh();
    },
    input(kind: InputKind) {
      if (!task.current) task.current = fresh();
      task.current[kind] += 1;
    },
    seen(intent: string, { asked, understood }: { asked: boolean; understood: boolean }) {
      const t = task.current;
      if (!t) return;
      if (understood) t.intent = intent;
      else t.retries += 1;
      if (asked) t.questions += 1;
    },
    async end(outcome: 'saved' | 'answered' | 'cancelled'): Promise<number | null> {
      const t = task.current;
      task.current = null;
      if (!t || inputs(t) === 0) return null;
      try {
        const { id } = await api<{ id: number }>('/api/tasks', {
          method: 'POST',
          body: { ...t, outcome, ms: Date.now() - t.start },
        });
        return id;
      } catch {
        return null; // counting must never get in the way of the family's work
      }
    },
  };
}
