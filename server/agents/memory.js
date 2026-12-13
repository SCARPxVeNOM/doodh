// What the agents remember, kept in each dairy's own book (so one dairy never sees another's).
//
//  - Conversation: the last few turns. The phone sends them with every sentence (Speak.tsx), so a
//    conversation carries on across pages; nothing about it is stored.
//  - Nicknames: what this family calls a customer or vendor ("సురేష్ గారు", "doodh wali aunty") and who
//    that is. Learned only when a save the family confirmed with "haan" used it, never from a guess.
//    Sathi and the answer helper are told them, the speech recogniser gets them as hints, and the
//    names check accepts them as the person having said that name. Each can be forgotten from the
//    Agents panel.
//  - Translations: the Speaker's, on disk per language (i18n.js).
const TABLE = `CREATE TABLE IF NOT EXISTS agent_memory (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,            -- 'nickname'
  phrase TEXT NOT NULL,          -- as the family said it, lower-cased
  target_kind TEXT NOT NULL,     -- 'customer' | 'vendor'
  target_id INTEGER NOT NULL,
  uses INTEGER NOT NULL DEFAULT 1,
  learned_by TEXT,
  learned_at TEXT NOT NULL DEFAULT (datetime('now')),
  used_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (kind, phrase)
)`;

const clean = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);

const kept = new WeakMap();
/** This dairy's memory (one per open book). */
export const memoryFor = (db) => { if (!kept.has(db)) kept.set(db, createMemory(db)); return kept.get(db); };

export function createMemory(db) {
  db.exec(TABLE);
  const who = (r) => (r.target_kind === 'vendor'
    ? db.prepare('SELECT name, active FROM vendors WHERE id=?').get(r.target_id)
    : db.prepare('SELECT name, active FROM customers WHERE id=?').get(r.target_id));
  const live = () => db.prepare("SELECT * FROM agent_memory WHERE kind='nickname' ORDER BY uses DESC, used_at DESC LIMIT 60").all()
    .map((r) => ({ ...r, name: who(r)?.name, active: who(r)?.active })).filter((r) => r.name && r.active);

  return {
    /** The nicknames in use, most used first. */
    nicknames: (limit = 30) => live().slice(0, limit).map(({ id, phrase, target_kind, target_id, name, uses }) => ({ id, phrase, kind: target_kind, targetId: target_id, name, uses })),
    /** For prompts: one line, or '' when there are none. */
    promptLine(limit = 20) {
      const list = live().slice(0, limit);
      return list.length ? `Nicknames this family uses: ${list.map((r) => `"${r.phrase}" = ${r.name}`).join('; ')}.` : '';
    },
    /** The words heard, with the name added after each nickname in them, for the names check. */
    expand(text) {
      const said = ` ${clean(text)} `;
      const names = live().filter((r) => said.includes(` ${r.phrase} `)).map((r) => r.name);
      return names.length ? `${text} \n ${names.join(' \n ')}` : text;
    },
    /** A nickname that exactly matches a reply: the person it means, or null. */
    lookup(text) {
      const phrase = clean(text);
      const hit = live().find((r) => r.phrase === phrase);
      if (!hit) return null;
      db.prepare("UPDATE agent_memory SET uses = uses + 1, used_at = datetime('now') WHERE id=?").run(hit.id);
      return { kind: hit.target_kind, id: hit.target_id, name: hit.name };
    },
    /** After a confirmed save: this phrase means this person. */
    remember(phrase, { kind = 'customer', id }, by = null) {
      const p = clean(phrase);
      if (!p || p.length < 2 || !id) return false;
      db.prepare(`INSERT INTO agent_memory (kind, phrase, target_kind, target_id, learned_by) VALUES ('nickname', ?, ?, ?, ?)
        ON CONFLICT (kind, phrase) DO UPDATE SET target_kind=excluded.target_kind, target_id=excluded.target_id, uses = uses + 1, used_at = datetime('now')`).run(p, kind, id, by);
      return true;
    },
    forget: (id) => db.prepare('DELETE FROM agent_memory WHERE id=?').run(Number(id)).changes > 0,
  };
}
