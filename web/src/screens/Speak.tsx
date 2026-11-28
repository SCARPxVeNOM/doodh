import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { MicOff, Mic, Square, SendHorizontal } from 'lucide-react';
import type { Shared } from '../App';
import { api } from '../lib/api';
import { fmtDate, storage, weekday } from '../lib/format';
import { canListen, speak, stopSpeaking, useVoice, yesNo } from '../lib/speech';
import type { CommitResult, DeliveryDay, Preview } from '../lib/types';
import { Understood } from '../components/Understood';
import { DayGlance } from '../components/DayGlance';
import { useTaskLog } from '../lib/tasks';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';

const SAY_LIKE = [
  'Ramesh ko agle 3 din doodh mat dena',
  'Suresh ko 13 tareekh ko do litre extra diya',
  'Amit ne 1000 cash diye',
  'Kal kitna doodh jaana hai?',
  'Kiska payment pending hai?',
  '1 December se Ramesh ka rate 60 karna',
  'रमेश को आधा लीटर कंपनसेशन दिया',
];

export default function Speak({ meta, tick, notify, refresh, go }: Shared) {
  const [lang, setLang] = useState(storage.get('lang') || 'hi-IN');
  const voice = useVoice(lang);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [typed, setTyped] = useState('');
  const [saving, setSaving] = useState(false);
  const [day, setDay] = useState<DeliveryDay | null>(null);
  const handsFree = useRef(false);
  const task = useTaskLog();
  // Anything the mic heard counts as a spoken input before it is acted on.
  const heard = (fn: (t: string) => void) => (t: string) => { task.input('spoken'); fn(t); };
  const [slowStart, setSlowStart] = useState(false);
  const typeBox = useRef<HTMLInputElement>(null);

  // If the mic takes a moment to open, Chrome is usually waiting on its permission prompt.
  useEffect(() => {
    if (voice.state !== 'starting') { setSlowStart(false); return; }
    const t = setTimeout(() => setSlowStart(true), 1200);
    return () => clearTimeout(t);
  }, [voice.state]);
  const previewRef = useRef<Preview | null>(null);
  previewRef.current = preview;

  useEffect(() => { api<DeliveryDay>(`/api/delivery?date=${meta.today}`).then(setDay).catch(() => {}); }, [meta.today, tick]);

  // After every update: read back what was understood, ask what is missing, then listen for the reply.
  // Plain functions on purpose: they must see the current language, not the one from the first render.
  function show(p: Preview, { talk = true } = {}) {
    setPreview(p);
    voice.setState('idle');
    if (!talk) return;
    const c = p.command;
    const q = p.questions.find((x) => !x.soft) || p.questions[0];
    const canSave = p.ready && !p.readOnly && p.conflicts.length === 0;
    task.seen(c.intent, { asked: Boolean(q), understood: c.intent !== 'unknown' });
    if (p.readOnly && !p.questions.length && c.intent !== 'unknown') task.end('answered');
    let say = p.readback;
    if (c.intent === 'bill' && p.bill?.customer.phone && !p.bill.empty) say += ' WhatsApp ka button dabakar bhejiye.';
    if (q) say += ` ${q.question}`;
    else if (p.conflicts.length) say += ` Dhyan dijiye. ${p.conflicts[0].message}`;
    else if (canSave) say += ' Sahi hai?';
    speak(say, () => {
      if (!handsFree.current || !canListen) return;
      if (q) voice.listen(heard((t) => answerSpoken(q.field, t)));
      else if (canSave) voice.listen(heard(confirmSpoken));
    });
  }

  async function send(text: string) {
    voice.setInterim(text);
    voice.setState('thinking');
    try { show(await api<Preview>('/api/parse', { method: 'POST', body: { text } })); }
    catch (e) { voice.setState('idle'); notify((e as Error).message, 'error'); }
  }

  async function answer(field: string, value: string | number) {
    if (!previewRef.current) return;
    try { show(await api<Preview>('/api/answer', { method: 'POST', body: { command: previewRef.current.command, field, value } })); }
    catch (e) { notify((e as Error).message, 'error'); }
  }
  async function answerSpoken(field: string, spoken: string) {
    if (!previewRef.current) return;
    try { show(await api<Preview>('/api/answer', { method: 'POST', body: { command: previewRef.current.command, field, spoken } })); }
    catch (e) { voice.setState('idle'); notify((e as Error).message, 'error'); }
  }
  function confirmSpoken(text: string) {
    const v = yesNo(text);
    if (v === 'yes') save(false);
    else if (v === 'no') { task.end('cancelled'); clear(); speak('Theek hai, cancel kar diya.'); }
    else send(text); // something new entirely: treat it as a fresh instruction
  }

  async function save(force: boolean) {
    const p = previewRef.current;
    if (!p) return;
    setSaving(true);
    try {
      const out = await api<CommitResult>('/api/commit', { method: 'POST', body: { command: p.command, force } });
      if (out.ok) {
        const taskId = task.end('saved');
        const msg = out.message || 'Save ho gaya';
        const undo = out.undo && (out.undo.events.length || out.undo.payments.length) ? out.undo : null;
        // A misheard name or date can be taken back in one tap. The record is voided, never erased.
        notify(msg, 'ok', undo ? { label: 'Wapas lo', run: () => takeBack(undo, taskId) } : undefined);
        speak(msg);
        clear();
        refresh();
      } else if (out.conflicts) show({ ...p, conflicts: out.conflicts }, { talk: false });
      else notify(out.error || 'Save nahi hua', 'error');
    } catch (e) {
      notify((e as Error).message, 'error');
    } finally { setSaving(false); }
  }

  async function takeBack(undo: NonNullable<CommitResult['undo']>, taskId: Promise<number | null>) {
    try {
      await api('/api/void', { method: 'POST', body: { ...undo, undo: true } });
      const id = await taskId;
      if (id) api(`/api/tasks/${id}/undo`, { method: 'POST' }).catch(() => {});
      notify('Wapas le liya. Log mein dono entries dikhengi.');
      refresh();
    } catch (e) { notify((e as Error).message, 'error'); }
  }

  function clear() {
    setPreview(null);
    voice.setInterim('');
    voice.setState('idle');
    stopSpeaking();
  }

  function onMic() {
    if (voice.state === 'listening' || voice.state === 'starting') { voice.stop(); return; }
    handsFree.current = true;
    task.begin();
    const p = previewRef.current;
    const q = p?.questions.find((x) => !x.soft) || p?.questions[0];
    if (q) voice.listen(heard((t) => answerSpoken(q.field, t)));
    else if (p?.ready && !p.readOnly && !p.conflicts.length) voice.listen(heard(confirmSpoken));
    else voice.listen(heard(send));
  }

  function onType(e: React.FormEvent) {
    e.preventDefault();
    const v = typed.trim();
    if (!v) return;
    handsFree.current = false;
    setTyped('');
    task.input('typed');
    const q = preview?.questions.find((x) => !x.soft);
    // A short reply while a question is open answers it; anything longer is a new instruction.
    if (q && v.split(/\s+/).length <= 3) answerSpoken(q.field, v); else send(v);
  }

  const setLanguage = (l: string) => { setLang(l); storage.set('lang', l); };

  return (
    <>
      <div className="speak-top">
        <div>
          <div className="dateline">{weekday(meta.today)}, {fmtDate(meta.today)}</div>
          <h1 className="ask">Boliye, kya badalna hai?</h1>
        </div>

        <div className="voice-row">
          <button
            className="mic"
            data-state={voice.error && voice.state === 'idle' ? 'problem' : voice.state}
            onClick={onMic}
            aria-label={voice.state === 'listening' || voice.state === 'starting' ? 'Sunna band kariye' : 'Mic dabakar boliye'}
          >
            {voice.state === 'listening' ? <Square fill="currentColor" /> : voice.error && voice.state === 'idle' ? <MicOff /> : <Mic />}
          </button>
          <div className="voice-copy">
            {voice.state === 'listening' && <div className="bars" aria-hidden="true"><i /><i /><i /><i /><i /></div>}
            <div className={`live${voice.interim ? '' : ' placeholder'}`} aria-live="polite">
              {voice.interim
                || (voice.state === 'listening' ? 'Sun raha hoon… boliye'
                  : voice.state === 'starting' ? (slowStart ? 'Chrome mic ki permission maang raha hai. Upar “Allow” dabaiye.' : 'Mic khul raha hai…')
                    : voice.error ? '' : 'Mic dabaiye aur waise hi boliye jaise ghar mein bolte hain.')}
            </div>
            <ToggleGroup type="single" variant="outline" size="sm" className="mt-3" value={lang} onValueChange={(v) => v && setLanguage(v)} aria-label="Bolne ki bhasha">
              <ToggleGroupItem value="hi-IN" className="px-3.5">हिंदी</ToggleGroupItem>
              <ToggleGroupItem value="en-IN" className="px-3.5">Hinglish</ToggleGroupItem>
            </ToggleGroup>
          </div>
        </div>

        {voice.error && voice.state === 'idle' && (
          <div className="mic-problem" role="alert">
            <MicOff />
            <div>
              <p>{voice.error}</p>
              <Button variant="outline" size="sm" onClick={() => { voice.setError(null); typeBox.current?.focus(); }}>Likhkar bhejiye</Button>
            </div>
          </div>
        )}

        <form className="type-row" onSubmit={onType}>
          <input ref={typeBox} className="field" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Likhiye, ya Wispr Flow se boliye" aria-label="Instruction likhiye" />
          <Button size="icon-lg" aria-label="Bhejiye"><SendHorizontal /></Button>
        </form>
      </div>

      {preview && <Understood
          preview={preview}
          onAnswer={(f, v) => { task.input('tapped'); answer(f, v); }}
          onSave={(force) => { task.input('tapped'); save(force); }}
          onCancel={() => { task.end('cancelled'); clear(); }}
          onOpenDelivery={(d) => { clear(); go('delivery', { date: d }); }} today={meta.today} saving={saving} />}

      {!preview && (
        <section style={{ marginBottom: 32 }}>
          <h2 className="h2">Aise bol sakte hain</h2>
          <ul className="say-like">
            {SAY_LIKE.map((s) => (
              <li key={s}>
                <Button variant="ghost" className="h-auto w-full justify-start gap-2.5 px-2 py-2 text-left text-base font-normal whitespace-normal hover:bg-transparent hover:text-primary" onClick={() => { handsFree.current = false; task.input('tapped'); send(s); }}>
                  <span aria-hidden="true" className="-mb-2 text-[1.4rem] leading-none font-bold text-primary">“</span>{s}
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {day && (
        <section aria-label="Aaj ki delivery">
          <h2 className="h2" style={{ marginBottom: 10 }}>Aaj ki delivery</h2>
          <DayGlance day={day} when="aaj" />
        </section>
      )}
    </>
  );
}
