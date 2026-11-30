import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { prepare, search, highlights, parseQuery, exact, exactHighlights } from '../app/fuzzy.js';

const titles = ['Write Codex Prompt.md', 'Codex review of my writing', 'Monthly tax receipts', 'Code Writer tools',
  'Prompt Engineering Workshop', 'Coding Interview Mistakes', 'Wrist pain diagnosis'];
const top = (q, list = titles) => search(q, prepare(list)).map(({ i }) => list[i]);

test('terms in any order, mixed case', () => {
  assert.equal(top('coD WRi mt')[0], 'Write Codex Prompt.md');
  assert.equal(top('prompt write')[0], 'Write Codex Prompt.md');
});
test('word starts and contiguity beat scattered matches', () => {
  assert.equal(top('cw')[0], 'Code Writer tools');
  assert.equal(top('tax')[0], 'Monthly tax receipts');
});
test('earlier matches preferred', () => assert.deepEqual(top('prompt').slice(0, 2), ['Prompt Engineering Workshop', 'Write Codex Prompt.md']));
test('tolerates a typo in longer terms', () => {
  assert.ok(top('promtp').includes('Write Codex Prompt.md'));
  assert.ok(top('workshpo').includes('Prompt Engineering Workshop'));
  assert.deepEqual(top('zzz'), []);
});
test('highlights matched positions', () => assert.deepEqual(highlights('wri', prepare(['Write'])[0]), [0, 1, 2]));

test('10,000 real-ish titles in < 50 ms per query', () => {
  let names = [];
  for (const d of ['chatgpt', 'claude']) try { names.push(...readdirSync(`${homedir()}/Documents/${d}`)); } catch {}
  if (names.length < 100) names = titles;
  const list = Array.from({ length: 10000 }, (_, i) => names[i % names.length] + (i >= names.length ? ` ${i}` : ''));
  const items = prepare(list);
  const times = [];
  for (const q of ['coD WRi mt', 'meeting prep', 'tds ga', 'a', 'transcript 2026 nov', 'promtp enginering']) {
    const t = performance.now();
    search(q, items);
    times.push(performance.now() - t);
  }
  console.log('fuzzy ms per query:', times.map((t) => t.toFixed(1)).join(', '));
  assert.ok(Math.max(...times) < 50, `slowest ${Math.max(...times)} ms`);
});


test('exact: fragments in any order, not scattered letters', () => {
  const list = ['TDS 2026-09 ROE Practice', 'Tiny dog shampoo', 'Meeting prep: TDS GA3', 'Codex for TDS graders'];
  const items = prepare(list);
  assert.deepEqual(exact('tds', items).map((i) => list[i]), ['TDS 2026-09 ROE Practice', 'Meeting prep: TDS GA3', 'Codex for TDS graders']);
  assert.deepEqual(exact('ga3 tds', items).map((i) => list[i]), ['Meeting prep: TDS GA3']);
  assert.deepEqual(exact('prac', items).map((i) => list[i]), ['TDS 2026-09 ROE Practice']); // word fragment
});
test('quoted phrases stay together', () => {
  assert.deepEqual(parseQuery('"meeting prep" tds'), ['meeting prep', 'tds']);
  const items = prepare(['Meeting prep: TDS', 'Prep for meeting TDS']);
  assert.deepEqual(exact('"meeting prep"', items), [0]);
  assert.deepEqual(exact('meeting prep', items), [0, 1]);
});
test('exact highlights every occurrence', () => assert.deepEqual([...exactHighlights('ab', 'Ab ab')].sort(), [0, 1, 3, 4]));
