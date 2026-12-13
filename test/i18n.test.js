// Every word on screen is English in the code, wrapped in t('...'), with its Hinglish in server/i18n-hinglish.json.
// A t('...') without a Hinglish line would show English to a Hinglish family: this finds it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const root = path.join(import.meta.dirname, '..', 'web', 'src');
const files = (dir) => readdirSync(dir).flatMap((f) => {
  const p = path.join(dir, f);
  return statSync(p).isDirectory() ? files(p) : /\.(tsx?|ts)$/.test(f) ? [p] : [];
});
const unquote = (q, body) => (q === "'" ? body.replace(/\\'/g, "'") : body.replace(/\\"/g, '"'));

test('every t() string has its Hinglish', () => {
  const keys = new Set(Object.keys(JSON.parse(readFileSync(path.join(root, '..', '..', 'server', 'i18n-hinglish.json'), 'utf8'))));
  const missing = [];
  for (const f of files(root).filter((p) => !/i18n\.ts$/.test(p))) {
    const src = readFileSync(f, 'utf8');
    for (const m of src.matchAll(/\bt\((['"])((?:\\.|(?!\1).)*)\1[,)]/g)) {
      const s = unquote(m[1], m[2]);
      if (!keys.has(s)) missing.push(`${path.basename(f)}: ${s}`);
    }
  }
  assert.deepEqual(missing, []);
});

test('the language list on the phone matches the server', async () => {
  const { LANGUAGES } = await import('../server/i18n.js');
  const phone = readFileSync(path.join(root, 'lib', 'i18n.ts'), 'utf8');
  const codes = [...phone.matchAll(/\{ code: '(\w+)'/g)].map((m) => m[1]);
  assert.deepEqual(codes, Object.keys(LANGUAGES));
});
