// Demo data so the app is useful the moment `docker compose up` finishes.
// All dates are relative to "today" so the demo always has a last month to bill.
import { openDb, resetDb, tx, audit } from './db.js';
import { addDays, monthOf, prevMonth, todayIST } from './dates.js';
import { fileURLToPath } from 'node:url';

const CUSTOMERS = [
  // name, phone, qty, slot, rate
  ['Ramesh Kumar', '9876500001', 1, 'morning', 55],
  ['Suresh Yadav', '9876500002', 2, 'evening', 60],
  ['Amit Sharma', '9876500003', 1.5, 'morning', 60],
  ['Sunita Devi', '9876500004', 0.5, 'evening', 60],
  ['Rakesh Gupta', '9876500005', 1, 'morning', 58],
  ['Meena Verma', '9876500006', 0.25, 'morning', 60],
  ['Pooja Singh', '9876500007', 1, 'evening', 60],
  ['Deepak Joshi', '9876500008', 2, 'morning', 60],
  ['Kavita Mishra', '9876500009', 1, 'evening', 60],
  ['Harish Patel', '9876500010', 0.5, 'morning', 55],
];

export function seedDemo(db, today = todayIST(), { reset = false, actor } = {}) {
  const cur = monthOf(today);
  const last = prevMonth(cur);
  const start = `${last}-01`;
  const d = (month, day) => `${month}-${String(day).padStart(2, '0')}`;
  const day = Number(today.slice(8, 10));
  const curDay = (n) => d(cur, Math.min(n, Math.max(1, day - 1)));

  tx(db, () => {
    if (reset) resetDb(db);
    const ids = {};
    for (const [name, phone, qty, slot, rate] of CUSTOMERS) {
      const r = db.prepare('INSERT INTO customers (name, phone, start_date, created_by) VALUES (?,?,?,?)').run(name, phone, start, 'Seed');
      const id = Number(r.lastInsertRowid);
      ids[name.split(' ')[0]] = id;
      db.prepare('INSERT INTO schedules (customer_id, qty, slot, effective_from, created_by) VALUES (?,?,?,?,?)').run(id, qty, slot, start, 'Seed');
      db.prepare('INSERT INTO rates (customer_id, rate, effective_from, created_by) VALUES (?,?,?,?)').run(id, rate, start, 'Seed');
    }
    const ev = db.prepare('INSERT INTO events (customer_id, type, date, qty, slot, purpose, note, source_text, recorded_by) VALUES (?,?,?,?,?,?,?,?,?)');
    const pay = db.prepare('INSERT INTO payments (customer_id, date, amount, mode, source_text, recorded_by) VALUES (?,?,?,?,?,?)');

    // Last month: Ramesh skipped 13–15, accepted 0.5 L compensation on the 20th (PRD §8 example).
    for (const n of [13, 14, 15]) ev.run(ids.Ramesh, 'skip', d(last, n), null, null, null, 'Ramesh bahar gaye the', 'Ramesh ko 13 se 15 tak doodh mat dena', 'Maa');
    ev.run(ids.Ramesh, 'extra', d(last, 20), 0.5, null, 'compensation', 'Compensation accepted', 'Ramesh ko aadha litre compensation diya', 'Maa');
    // Suresh ordered 1 L paid extra for a function.
    ev.run(ids.Suresh, 'extra', d(last, 22), 1, null, 'paid', 'Ghar mein function', 'Suresh ko 22 tareekh ko 1 litre extra dena', 'Bhai');
    // Pooja reported missing milk; family approved.
    ev.run(ids.Pooja, 'not_received', d(last, 18), null, null, null, 'Bahar rakha doodh gayab', 'Pooja ke yahan 18 ko doodh nahi mila', 'Bhai');
    // Deepak: guests for 3 days, 3 L instead of 2 L.
    for (const n of [5, 6, 7]) ev.run(ids.Deepak, 'temp_qty', d(last, n), 3, null, null, 'Mehmaan aaye', 'Deepak ko 5 se 7 tak 3 litre dena', 'Maa');

    // This month: Amit skipped three days, Kavita wanted evening→morning once.
    for (const n of [10, 11, 12]) if (n < day) ev.run(ids.Amit, 'skip', curDay(n), null, null, null, 'Gaon gaye', 'Amit ko 10 se 12 tak doodh mat dena', 'Bhai');
    ev.run(ids.Kavita, 'slot_change', curDay(16), null, 'morning', null, 'Shaam ko ghar par nahi', 'Kavita ko 16 ko subah dena', 'Maa');

    // Coming up, so today's list and "kal kitna doodh jaana hai?" have something to say.
    const tomorrow = addDays(today, 1);
    ev.run(ids.Meena, 'extra', today, 0.5, null, 'paid', 'Rishtedaar aaye', 'Meena ko aaj aadha litre extra dena', 'Bhai');
    ev.run(ids.Sunita, 'skip', tomorrow, null, null, null, 'Mayke ja rahi hain', 'Sunita ko kal doodh mat dena', 'Maa');
    ev.run(ids.Deepak, 'extra', tomorrow, 1, null, 'paid', 'Ghar mein pooja', 'Deepak ko kal 1 litre extra dena', 'Bhai');

    // Payments for last month's bills: some full, some partial, some pending.
    pay.run(ids.Ramesh, curDay(3), 1567.5, 'upi', 'Ramesh ne 1567.50 UPI kiye', 'Bhai');
    // PRD §11 example: ₹1,800 bill − ₹1,000 received = ₹800 carried forward.
    pay.run(ids.Pooja, curDay(8), 1000, 'cash', 'Pooja ne 1000 cash diye', 'Maa');
    pay.run(ids.Suresh, curDay(4), 3000, 'cash', 'Suresh ne 3000 cash diye', 'Maa');
    pay.run(ids.Amit, curDay(5), 1000, 'cash', 'Amit ne 1000 cash diye', 'Bhai');
    pay.run(ids.Rakesh, curDay(2), 1798, 'upi', 'Rakesh ne 1798 UPI kiye', 'Bhai');
    pay.run(ids.Meena, curDay(6), 465, 'cash', 'Meena ne 465 cash diye', 'Maa');
    pay.run(ids.Kavita, curDay(7), 1000, 'upi', 'Kavita ne 1000 UPI kiye', 'Bhai');

    db.prepare("INSERT INTO audit (actor, action, detail) VALUES ('Seed', 'seed', ?)").run(JSON.stringify({ text: `Demo data loaded for ${last} and ${cur}` }));
    if (reset && actor) audit(db, actor, 'demo_reset', null, { text: 'Demo data reset' });
  });
}

// `npm run seed` → wipe and reload demo data.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const db = openDb();
  seedDemo(db, todayIST(), { reset: process.argv.includes('--reset') });
  console.log('Demo data loaded.');
}
