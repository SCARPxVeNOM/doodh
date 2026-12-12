import { createHash } from 'node:crypto';
import { tx } from './db.js';

const refused = (error) => ({ ok: false, invalid: true, error });

// A reply can be lost after the khata has saved. The same spoken draft sent again returns
// the first result. The result row and the save land in one transaction.
export function saveOnce(db, command, run) {
  const id = command?.operationId;
  if (id === undefined) return run();
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)) return refused('Pehle instruction boliye.');
  // Digest first: run() may tidy the command it is given.
  const digest = createHash('sha256').update(JSON.stringify(command)).digest('hex');
  return tx(db, () => {
    const earlier = db.prepare('SELECT digest, result FROM saves WHERE operation_id=?').get(id);
    if (earlier) {
      return earlier.digest === digest ? JSON.parse(earlier.result)
        : refused('Yeh instruction pehle hi save ho chuki hai. Naya kaam dobara boliye.');
    }
    const result = run();
    if (result.ok) db.prepare('INSERT INTO saves (operation_id, digest, result) VALUES (?,?,?)').run(id, digest, JSON.stringify(result));
    return result;
  });
}
