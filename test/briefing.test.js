import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseDairyWide } from '../server/briefing.js';
import { parseCommand } from '../server/parser.js';
import { useTestDairy } from './helpers/test-dairy.js';

const today = '2026-12-03';

test('the whole-dairy sentences are heard, in Hinglish and Hindi script', () => {
  for (const [text, intent] of [
    ['Aaj ka haal batao', 'query_briefing'], ['aaj ki report sunao', 'query_briefing'], ['आज का हाल बताओ', 'query_briefing'], ['subah ki jaankari do', 'query_briefing'],
    ['Kya bol sakte hain?', 'query_help'], ['main kya kya bol sakta hoon', 'query_help'], ['madad', 'query_help'], ['क्या बोल सकते हैं', 'query_help'],
    ['Mahina band karo', 'close_month'], ['महीना बंद करो', 'close_month'], ['sabke bill final karo', 'close_month'], ['month close karo', 'close_month'],
  ]) assert.equal(parseDairyWide(text, { today })?.intent, intent, text);
  assert.equal(parseDairyWide('Mahina band karo', { today }).month, '2026-11');
  assert.equal(parseDairyWide('October ka mahina band karo', { today }).month, '2026-10');
  // Everyday khata sentences are left alone.
  for (const text of ['Ramesh ka bill final karo', 'Ramesh ko kal doodh mat dena', 'Kal kitna doodh jaana hai?', 'Sabka hisaab kar do', 'Amit ne 500 cash diye', 'aaj kitna paisa aaya'])
    assert.equal(parseDairyWide(text, { today }), null, text);
  assert.equal(parseCommand('Ramesh ka bill final karo', { customers: [{ id: 1, name: 'Ramesh Kumar' }], today }).intent, 'finalize_bill');
});

const dairy = useTestDairy({ rephrase: null, voice: null });
async function post(path, body, status = 200) {
  const response = await fetch(dairy.base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = await response.json();
  assert.equal(response.status, status, JSON.stringify(data));
  return data;
}

test('the morning summary says today\'s rounds, money and dues, from the same numbers as the delivery list', async () => {
  const p = await post('/api/parse', { text: 'aaj ka haal batao' });
  assert.equal(p.command.intent, 'query_briefing');
  assert.equal(p.readOnly, true);
  const round = await (await fetch(`${dairy.base}/api/delivery?date=2026-11-28`)).json();
  assert.match(p.readback, new RegExp(`subah ${round.totals.morning} litre, ${round.morning.length} ghar`));
  assert.ok(p.found.some((r) => r.name === 'Subah'));
  const help = await post('/api/parse', { text: 'kya bol sakte hain' });
  assert.match(help.readback, /Ramesh ko kal doodh mat dena/);
  assert.ok(help.found.length >= 10);
});

test('"mahina band karo" reads the month\'s totals, finalizes every bill after "haan", then offers the receipts', async () => {
  const p = await post('/api/parse', { text: 'mahina band karo' });
  assert.equal(p.command.intent, 'close_month');
  assert.equal(p.command.month, '2026-10');
  assert.equal(p.ready, true);
  assert.match(p.readback, /^October 2026 ke \d+ grahakon ke bill final honge/);
  const ids = Object.keys(p.command.tokens);
  assert.ok(ids.length > 0);

  // A payment recorded for October between the read-back and "haan": nothing is saved, the new figures are read.
  const id = Number(ids[0]);
  dairy.db.prepare("INSERT INTO payments (customer_id, date, amount, mode) VALUES (?, '2026-10-20', 1, 'cash')").run(id);
  const stale = await post('/api/commit', { command: p.command }, 409);
  assert.match(stale.preview.readback, /^Hisaab badal gaya/);
  assert.equal(dairy.db.prepare("SELECT COUNT(*) n FROM bills WHERE month='2026-10'").get().n, 0);

  const done = await post('/api/commit', { command: stale.preview.command });
  assert.equal(done.ok, true);
  assert.equal(dairy.db.prepare("SELECT COUNT(DISTINCT customer_id) n FROM bills WHERE month='2026-10'").get().n, ids.length);
  assert.equal(done.next.command.intent, 'bill_all');
  assert.equal(done.next.command.month, '2026-10');
  assert.match(done.next.readback, /October 2026 ka hisaab taiyaar/);
  // Said again: every bill is already final, nothing new is made.
  const again = await post('/api/parse', { text: 'mahina band karo' });
  assert.match(again.readback, /pehle se final hain/);
  const second = await post('/api/commit', { command: again.command });
  assert.match(second.message, /sab bill pehle se final the/);
  // The current month cannot be closed.
  assert.match((await post('/api/parse', { text: 'November ka mahina band karo' })).readback, /abhi poora nahi hua|koi bill nahi/);
});
