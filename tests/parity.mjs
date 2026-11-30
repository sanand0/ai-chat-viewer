// Parity check: app/parse.js and acv.py must count the same messages for every real file.
// Usage: node tests/parity.mjs <index.json from `acv.py index`> <docs dir>
import { readFileSync } from 'node:fs';
import { roleLines, parseConversation } from '../app/parse.js';

const [indexPath, docs] = process.argv.slice(2);
const { entries } = JSON.parse(readFileSync(indexPath, 'utf8'));
let bad = 0, parsed = 0, t0 = performance.now(), slowest = [0, ''];
for (const e of entries) {
  const text = readFileSync(`${docs}/${e.source}/${e.file}`, 'utf8').replace(/\r\n/g, '\n').replace(/^﻿/, '');
  const n = Math.max(1, roleLines(text).length);
  if (n !== e.n) { bad++; if (bad < 10) console.log('MISMATCH', e.source, e.file, 'py', e.n, 'js', n); }
  if (process.env.FULL) {
    const t = performance.now();
    const model = parseConversation(text, e.source);
    const ms = performance.now() - t;
    if (ms > slowest[0]) slowest = [ms, `${e.file} (${e.size} bytes)`];
    if (model.msgs.length !== e.n) { bad++; console.log('MSGCOUNT', e.file, model.msgs.length, e.n); }
    parsed++;
  }
}
console.log({ files: entries.length, mismatches: bad, parsed, ms: Math.round(performance.now() - t0), slowest });
process.exit(bad ? 1 : 0);
