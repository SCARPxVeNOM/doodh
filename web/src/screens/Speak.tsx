import { useEffect, useRef, useState } from 'react';
import { Mic, Moon, Square, Sun, SendHorizontal } from 'lucide-react';
import type { Shared } from '../App';
import { api } from '../lib/api';
import { fmtDate, qtyLabel, storage, weekday } from '../lib/format';
import { canListen, speak, stopSpeaking, useVoice, yesNo } from '../lib/speech';
import type { CommitResult, DeliveryDay, Preview } from '../lib/types';
import { Understood } from '../components/Understood';

const SAY_LIKE = [
  'Ramesh ko agle 3 din doodh mat dena',
  'Suresh ko 13 tareekh ko do litre extra diya',
  'Amit ne 1000 cash diye',
  'Kiska payment pending hai?',
  '1 December se Ramesh ka rate 60 karna',
  'रमेश को आधा लीटर कंपनसेशन दिया',
];

export default function Speak({ meta, tick, notify, refresh }: Shared) {
  const [lang, setLang] = useState(storage.get('lang') || 'hi-IN');
  const voice = useVoice(lang);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [typed, setTyped] = useState('');
  const [saving, setSaving] = useState(false);
  const [day, setDay] = useState<DeliveryDay | null>(null);
  const handsFree = useRef(false);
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
    let say = p.readback;
    if (c.intent === 'bill' && p.bill?.customer.phone && !p.bill.empty) say += ' WhatsApp ka button dabakar bhejiye.';
    if (q) say += ` ${q.question}`;
    else if (p.conflicts.length) say += ` Dhyan dijiye. ${p.conflicts[0].message}`;
    else if (canSave) say += ' Sahi hai?';
    speak(say, () => {
      if (!handsFree.current || !canListen) return;
      if (q) voice.listen((t) => answerSpoken(q.field, t));
      else if (canSave) voice.listen(confirmSpoken);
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
    else if (v === 'no') { clear(); speak('Theek hai, cancel kar diya.'); }
    else send(text); // something new entirely: treat it as a fresh instruction
  }

  async function save(force: boolean) {
    const p = previewRef.current;
    if (!p) return;
    setSaving(true);
    try {
      const out = await api<CommitResult>('/api/commit', { method: 'POST', body: { command: p.command, force } });
      if (out.ok) {
        const msg = out.message || 'Save ho gaya';
        const undo = out.undo && (out.undo.events.length || out.undo.payments.length) ? out.undo : null;
        // A misheard name or date can be taken back in one tap. The record is voided, never erased.
        notify(msg, 'ok', undo ? { label: 'Wapas lo', run: () => takeBack(undo) } : undefined);
        speak(msg);
        clear();
        refresh();
      } else if (out.conflicts) show({ ...p, conflicts: out.conflicts }, { talk: false });
      else notify(out.error || 'Save nahi hua', 'error');
    } catch (e) {
      notify((e as Error).message, 'error');
    } finally { setSaving(false); }
  }

  async function takeBack(undo: NonNullable<CommitResult['undo']>) {
    try {
      await api('/api/void', { method: 'POST', body: { ...undo, undo: true } });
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
    if (voice.state === 'listening') { voice.stop(); return; }
    handsFree.current = true;
    const p = previewRef.current;
    const q = p?.questions.find((x) => !x.soft) || p?.questions[0];
    if (q) voice.listen((t) => answerSpoken(q.field, t));
    else if (p?.ready && !p.readOnly && !p.conflicts.length) voice.listen(confirmSpoken);
    else voice.listen(send);
  }

  function onType(e: React.FormEvent) {
    e.preventDefault();
    const v = typed.trim();
    if (!v) return;
    handsFree.current = false;
    setTyped('');
    const q = preview?.questions.find((x) => !x.soft);
    // A short reply while a question is open answers it; anything longer is a new instruction.
    if (q && v.split(/\s+/).length <= 3) answerSpoken(q.field, v); else send(v);
  }

  const setLanguage = (l: string) => { setLang(l); storage.set('lang', l); };
  const changes = day ? [...day.morning, ...day.evening].filter((i) => i.tags.length) : [];

  return (
    <>
      <div className="speak-top">
        <div>
          <div className="dateline">{weekday(meta.today)}, {fmtDate(meta.today)}</div>
          <h1 className="ask">Boliye, kya badalna hai?</h1>
        </div>

        <div className="voice-row">
          <button className="mic" data-state={voice.state} onClick={onMic} aria-label={voice.state === 'listening' ? 'Sunna band kariye' : 'Mic dabakar boliye'}>
            {voice.state === 'listening' ? <Square fill="currentColor" /> : <Mic />}
          </button>
          <div className="voice-copy">
            {voice.state === 'listening' && <div className="bars" aria-hidden="true"><i /><i /><i /><i /><i /></div>}
            <div className={`live${voice.interim ? '' : ' placeholder'}`}>
              {voice.interim || (voice.state === 'listening' ? 'Sun raha hoon…' : voice.error || 'Mic dabaiye aur waise hi boliye jaise ghar mein bolte hain.')}
            </div>
            <div className="lang-switch" role="group" aria-label="Bolne ki bhasha" style={{ marginTop: 12 }}>
              <button aria-pressed={lang === 'hi-IN'} onClick={() => setLanguage('hi-IN')}>हिंदी</button>
              <button aria-pressed={lang === 'en-IN'} onClick={() => setLanguage('en-IN')}>Hinglish</button>
            </div>
          </div>
        </div>

        <form className="type-row" onSubmit={onType}>
          <input className="field" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Likhiye, ya Wispr Flow se boliye" aria-label="Instruction likhiye" />
          <button className="btn" aria-label="Bhejiye"><SendHorizontal /></button>
        </form>
      </div>

      {preview && <Understood preview={preview} onAnswer={answer} onSave={save} onCancel={clear} saving={saving} />}

      {!preview && (
        <section style={{ marginBottom: 32 }}>
          <h2 className="h2">Aise bol sakte hain</h2>
          <ul className="say-like">
            {SAY_LIKE.map((s) => <li key={s}><button onClick={() => { handsFree.current = false; send(s); }}>{s}</button></li>)}
          </ul>
        </section>
      )}

      {day && (
        <section aria-label="Aaj ki delivery">
          <h2 className="h2" style={{ marginBottom: 10 }}>Aaj ki delivery</h2>
          <div className="glance">
            <div>
              <div className="label"><Sun />Subah</div>
              <div className="big num">{day.totals.morning}<small>litre, {day.morning.length} ghar</small></div>
            </div>
            <div>
              <div className="label"><Moon />Shaam</div>
              <div className="big num">{day.totals.evening}<small>litre, {day.evening.length} ghar</small></div>
            </div>
          </div>
          {day.skipped.length + changes.length > 0 ? (
            <ul className="changes">
              {day.skipped.map((s) => <li key={`s${s.id}`}><span className="mark off" />{s.name} ko aaj doodh nahi jayega{s.skipBy ? `, ${s.skipBy} ne bataya` : ''}</li>)}
              {changes.map((c) => <li key={`c${c.id}`}><span className={`mark${c.tags.some((t) => /compensation/.test(t)) ? ' comp' : ''}`} />{c.name}: {c.tags.join(', ')} ({qtyLabel(c.total)} kul)</li>)}
            </ul>
          ) : <p className="muted" style={{ marginTop: 14 }}>Aaj sab regular hai. Koi badlaav nahi.</p>}
        </section>
      )}
    </>
  );
}
