// @ts-check
// Title search. Two modes:
// - exact(): every term is a contiguous, case-insensitive fragment of the title, in any order. What I use when I
//   remember words or word fragments and want results in my chosen sort order (e.g. most recently updated).
// - search(): VS Code / fzf-style fuzzy ranking, for the "Relevance" sort and as a fallback when nothing matches exactly.
// - Space-separated terms match independently, in any order. All terms must match.
// - Prefers contiguous runs, word starts and earlier positions. Tolerates one missing char per term (len ≥ 4).
// Budget: < 50 ms for 10,000 titles. Inner loops use char codes on pre-lowercased strings.

const isWordChar = (/** @type {number} */ c) => (c >= 48 && c <= 57) || (c >= 97 && c <= 122) || c > 127;

/**
 * Precompute lowercase text and word-start flags.
 * @param {string[]} texts
 */
export function prepare(texts) {
  return texts.map((text) => {
    const lower = text.toLowerCase();
    const starts = new Uint8Array(lower.length);
    const words = new Uint16Array(lower.length); // word number at each position
    for (let i = 0; i < lower.length; i++) {
      const prev = i ? text.charCodeAt(i - 1) : 32;
      const cur = text.charCodeAt(i);
      // Word start: after a non-word char, or a camelCase hump (lower → Upper), or letter ↔ digit.
      const prevLower = prev >= 97 && prev <= 122, curUpper = cur >= 65 && cur <= 90;
      starts[i] = !isWordChar(lower.charCodeAt(i - 1) || 32) || (prevLower && curUpper) ||
        ((prev >= 48 && prev <= 57) !== (cur >= 48 && cur <= 57)) ? 1 : 0;
      words[i] = (i ? words[i - 1] : 0) + starts[i];
    }
    return { text, lower, starts, words };
  });
}

/**
 * Score one term against one prepared item. Returns -1 if no match.
 * Tries every occurrence of the first character as a start (bounded) and keeps the best greedy alignment.
 * @param {string} term lowercase
 * @param {string} raw term as typed: an uppercase query char that matches case exactly earns a bonus
 * @param {{text: string, lower: string, starts: Uint8Array, words: Uint16Array}} item
 * @param {number[] | null} hits collects matched positions when provided
 */
function scoreTerm(term, raw, item, hits) {
  const { text, lower, starts, words } = item;
  const caps = raw !== term;
  const n = lower.length, m = term.length;
  // Fast path: substring at a word start is the best possible match.
  let best = -1, bestHits = null;
  const sub = lower.indexOf(term);
  if (sub >= 0) {
    let at = sub;
    // Prefer an occurrence at a word start, if any.
    for (let p = sub; p >= 0 && !starts[at]; p = lower.indexOf(term, p + 1)) if (starts[p]) at = p;
    best = 100 + m * 16 + (starts[at] ? 40 : 0) - Math.min(at, 40) * 0.5;
    if (caps) for (let k = 0; k < m; k++) if (raw[k] !== term[k] && text[at + k] === raw[k]) best += 10;
    if (hits) bestHits = Array.from({ length: m }, (_, k) => at + k);
  } else {
    const allowMiss = m >= 4 ? 1 : 0;
    for (let s = lower.indexOf(term[0]), tries = 0; tries < 8; s = lower.indexOf(term[0], s + 1), tries++) {
      if (s < 0) break;
      let score = 0, qi = 0, miss = 0, last = -2, run = 0;
      const pos = hits ? [] : null;
      for (let i = s; i < n && qi < m; ) {
        if (lower.charCodeAt(i) === term.charCodeAt(qi)) {
          run = last === i - 1 ? run + 1 : 0;
          score += 16 + (starts[i] ? (qi === 0 ? 24 : 12) : 0) + run * 10 - (last >= 0 && last !== i - 1 ? Math.min(i - last, 8) : 0);
          if (caps && raw[qi] !== term[qi] && text[i] === raw[qi]) score += 10;
          // Jumping into the middle of a later word is a weak, scattered match.
          if (last >= 0 && !starts[i] && words[i] !== words[last]) score -= 15;
          pos?.push(i);
          last = i; qi++; i++;
        } else i++;
        // Ran off the end with query chars left: skip one query char (typo tolerance).
        if (i === n && qi < m && miss < allowMiss) { miss++; qi++; i = last + 1; }
      }
      if (qi < m) continue;
      score -= miss * 25 + Math.min(s, 40) * 0.5;
      if (score > best) { best = score; bestHits = pos; }
    }
  }
  if (hits && bestHits) hits.push(...bestHits);
  return best;
}

/** Split a query into lowercase terms. "Quoted phrases" stay together (spaces included). */
export function parseQuery(/** @type {string} */ query) {
  return [...query.matchAll(/"([^"]+)"?|(\S+)/g)].map((m) => (m[1] ?? m[2]).trim().toLowerCase()).filter(Boolean);
}

/**
 * Indices of items whose title contains every term as a fragment.
 * @param {string} query
 * @param {ReturnType<typeof prepare>} items
 */
export function exact(query, items) {
  const terms = parseQuery(query);
  const out = [];
  outer: for (let i = 0; i < items.length; i++) {
    for (const t of terms) if (!items[i].lower.includes(t)) continue outer;
    out.push(i);
  }
  return out;
}

/** Character positions of exact fragments, for highlighting. */
export function exactHighlights(/** @type {string} */ query, /** @type {string} */ text) {
  const lower = text.toLowerCase();
  const hits = new Set();
  for (const t of parseQuery(query)) {
    for (let at = lower.indexOf(t); at >= 0; at = lower.indexOf(t, at + t.length))
      for (let k = 0; k < t.length; k++) hits.add(at + k);
  }
  return hits;
}

/**
 * Rank items for a query.
 * @param {string} query
 * @param {ReturnType<typeof prepare>} items
 * @param {number[]} [tiebreak] higher wins on equal scores (e.g. updated time)
 * @returns {{i: number, score: number}[]}
 */
export function search(query, items, tiebreak) {
  const raws = [...query.matchAll(/"([^"]+)"?|(\S+)/g)].map((m) => (m[1] ?? m[2]).trim()).filter(Boolean);
  const terms = raws.map((t) => t.toLowerCase());
  const out = [];
  outer: for (let i = 0; i < items.length; i++) {
    let total = -items[i].text.length * 0.2; // slight preference for shorter, more specific titles
    for (let t = 0; t < terms.length; t++) {
      const s = scoreTerm(terms[t], raws[t], items[i], null);
      if (s < 0) continue outer;
      total += s;
    }
    out.push({ i, score: total });
  }
  out.sort((a, b) => b.score - a.score || (tiebreak ? tiebreak[b.i] - tiebreak[a.i] : 0));
  return out;
}

/** Matched character positions for highlighting. */
export function highlights(/** @type {string} */ query, /** @type {ReturnType<typeof prepare>[number]} */ item) {
  const hits = [];
  for (const raw of query.split(/\s+/).filter(Boolean)) scoreTerm(raw.toLowerCase(), raw, item, hits);
  return [...new Set(hits)].sort((a, b) => a - b);
}
