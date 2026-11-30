// @ts-check
// Listen view: renders responses from the offline cache as one plain article for Edge Read Aloud.
// #c=<id>&s=one|from|unread|all&m=<i>&p=<include prompts>&r=<results only>   or   #feed=1&h=<hours>&p=..
import * as db from './db.js';
import { escapeHtml } from './parse.js';

const params = new URLSearchParams(location.hash.slice(1));
const includePrompts = params.get('p') !== '0';
const WPM = 170;
const SOURCES = { chatgpt: 'ChatGPT', claude: 'Claude' };

/** Strip things that are noise when heard: tool logs, thinking, code, image refs. */
function clean(/** @type {string} */ html, /** @type {number} */ interimUntil, /** @type {boolean} */ results) {
  const t = document.createElement('template');
  t.innerHTML = html; // produced by parse.js's escape-by-default renderer
  const kids = [...t.content.children];
  kids.forEach((el, k) => { if (results && k < interimUntil) el.remove(); });
  t.content.querySelectorAll('details, .img-ref').forEach((el) => el.remove());
  t.content.querySelectorAll('pre').forEach((el) => {
    const lines = el.textContent?.split('\n').length ?? 0;
    el.outerHTML = `<p class="omitted">Code block omitted, ${lines} lines.</p>`;
  });
  return t.innerHTML;
}

const unreadFrom = (/** @type {any} */ state, /** @type {any} */ entry) => {
  const r = state?.f?.read?.v;
  return r ? (r.u ?? -1) + 1 : entry.n;
};

/** Pick message indices for a scope. */
function pick(/** @type {any} */ model, /** @type {string} */ scope, /** @type {number} */ m, /** @type {number} */ from) {
  const all = model.msgs.map((/** @type {any} */ _, /** @type {number} */ i) => i);
  if (scope === 'one') {
    // The response plus the prompt that asked for it.
    let start = m;
    while (start > 0 && model.msgs[start].role !== 'user') start--;
    return all.filter((i) => i === m || (i === start && model.msgs[i].role === 'user'));
  }
  if (scope === 'from') return all.filter((i) => i >= m);
  if (scope === 'unread') {
    // Unread responses, with the prompt each one answers.
    let start = from;
    while (start > 0 && model.msgs[start]?.role !== 'user') start--;
    return all.filter((i) => i >= start);
  }
  return all;
}

function section(/** @type {any} */ model, /** @type {number[]} */ idx, /** @type {boolean} */ results) {
  let html = '', words = 0, n = 0;
  for (const i of idx) {
    const msg = model.msgs[i];
    if (msg.role === 'user') {
      if (!includePrompts) continue;
      n++;
      html += `${n > 1 ? '<hr>' : ''}<h2>Prompt</h2><blockquote>${clean(msg.html, -1, false)}</blockquote>`;
      continue;
    }
    if (results && !msg.last) continue;
    words += msg.words;
    html += clean(msg.html, msg.interimUntil, results);
  }
  return { html, words };
}

async function main() {
  const article = /** @type {HTMLElement} */ (document.getElementById('article'));
  const back = /** @type {HTMLAnchorElement} */ (document.getElementById('back'));
  if (params.get('feed')) {
    const hours = Number(params.get('h') ?? 24);
    const since = hours ? Date.now() - hours * 3600e3 : 0;
    const [entries, states] = await Promise.all([db.getAll('index'), db.getAll('state')]);
    const stateOf = new Map(states.map((s) => [s.id, s]));
    const list = entries.filter((e) => {
      const r = stateOf.get(e.id)?.f?.read?.v;
      return r && (r.m || e.n - 1 > (r.u ?? -1)) && (e.updated || e.mtime) >= since;
    }).sort((a, b) => (a.updated || a.mtime) - (b.updated || b.mtime));
    let html = '', words = 0, missing = 0;
    for (const e of list) {
      const model = await db.get('convs', e.id);
      if (!model) { missing++; continue; }
      const from = unreadFrom(stateOf.get(e.id), e);
      const s = section(model, pick(model, 'unread', 0, from), false);
      words += s.words;
      html += `<h1>${escapeHtml(model.title || e.title)}</h1><p class="meta">${SOURCES[e.source] ?? e.source}</p>${s.html}<hr>`;
    }
    document.title = `Listen: unread feed`;
    article.innerHTML = `<p class="meta">Unread from ${list.length - missing} chats · about ${Math.round(words / WPM)} minutes` +
      (missing ? ` · ${missing} not cached offline` : '') + `</p>${html || '<p>Nothing unread.</p>'}`;
    back.href = `/app/#/feed?h=${hours}`;
    return;
  }
  const id = params.get('c') ?? '';
  const [model, entry, state] = await Promise.all([db.get('convs', id), db.get('index', id), db.get('state', id)]);
  back.href = `/app/#/c/${encodeURIComponent(id)}`;
  if (!model) { article.innerHTML = '<p>This chat is not cached on this device. Open it in the app first.</p>'; return; }
  const scope = params.get('s') ?? 'all';
  const m = Number(params.get('m') ?? 0);
  const results = params.get('r') === '1';
  const s = section(model, pick(model, scope, m, unreadFrom(state, entry ?? { n: model.msgs.length })), results);
  const label = { one: 'One response', from: 'From here', unread: 'Unread responses', all: 'Whole chat' }[scope] ?? '';
  document.title = `Listen: ${model.title}`;
  article.innerHTML = `<h1>${escapeHtml(model.title || 'Untitled')}</h1>` +
    `<p class="meta">${SOURCES[model.source] ?? model.source} · ${label} · about ${Math.max(1, Math.round(s.words / WPM))} min</p>` +
    (s.html || '<p>Nothing to read here.</p>');
}

main();
