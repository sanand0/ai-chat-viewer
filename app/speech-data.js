// @ts-check
// Bounded, non-executing readers for structured formats commonly pasted into chats.

/** @typedef {{kind: string, entries: [string, Value][]} | string} Value */
export const endSentence = (/** @type {string} */ s) => /[.!?]$/.test(s) ? s : s + '.';

function describe(/** @type {Value} */ value, label = '') {
  /** @type {string[]} */
  const lines = [];
  function visit(/** @type {Value} */ node, /** @type {string} */ name) {
    if (typeof node === 'string') {
      lines.push(endSentence(name ? name + ': ' + (node || 'empty text') : node || 'Empty text'));
      return;
    }
    const { kind, entries } = node;
    if (!entries.length) { lines.push(endSentence([name, 'empty ' + kind].filter(Boolean).join(', '))); return; }
    if (name) lines.push(endSentence(name + ', ' + kind));
    for (const [key, child] of entries) visit(child, key);
    if (name) lines.push(endSentence('End ' + name));
  }
  visit(value, label);
  return lines;
}

/** Read JSON tokens in source order, keeping exact numeric spellings and repeated keys. */
function jsonValue(/** @type {string} */ source) {
  JSON.parse(source); // Validate first. Never use JS numbers for the output.
  const tokens = source.match(/"(?:\\.|[^"\\])*"|[{}\[\]:,]|[^\s{}\[\]:,"]+/g) ?? [];
  let i = 0;
  /** @returns {Value} */
  function read(/** @type {number} */ depth) {
    if (depth > 64) throw new Error('Deeply nested JSON');
    const token = tokens[i++];
    if (token !== '{' && token !== '[') return token.startsWith('"') ? JSON.parse(token) : token;
    const object = token === '{';
    const close = object ? '}' : ']';
    /** @type {[string, Value][]} */
    const entries = [];
    while (tokens[i] !== close) {
      const key = object ? JSON.parse(tokens[i++]) || 'Empty key' : 'Item ' + (entries.length + 1);
      if (object) i++; // colon
      entries.push([key, read(depth + 1)]);
      if (tokens[i] === ',') i++;
    }
    i++;
    return { kind: object ? 'object' : 'list', entries };
  }
  return read(0);
}

/** Interpret block mappings and sequences with one-line scalars. Other syntax stays literal. */
function yamlValue(/** @type {string} */ source) {
  const lines = [];
  const mapping = /^([-\w][\w .-]*):(?:[ ]+(.*)|$)/u;
  const item = /^-(?: +(.*)|$)/;
  for (const line of source.split('\n').filter((line) => line.trim())) {
    const indent = /^ */.exec(line)?.[0].length ?? 0;
    const body = line.slice(indent).trimEnd();
    const compact = item.exec(body)?.[1];
    if (compact && mapping.test(compact)) {
      lines.push({ indent, body: '-' }, { indent: line.indexOf(compact, indent + 1), body: compact });
    } else lines.push({ indent, body });
  }
  let i = 0;
  /** @returns {Value} */
  function read(/** @type {number} */ indent, /** @type {number} */ depth) {
    if (depth > 64) throw new Error('Deeply nested YAML');
    const list = item.test(lines[i].body);
    /** @type {[string, Value][]} */
    const entries = [];
    while (lines[i]?.indent === indent && (!list || item.test(lines[i].body))) {
      const match = (list ? item : mapping).exec(lines[i++].body);
      if (!match) throw new Error('Unsupported YAML entry');
      const key = list ? 'Item ' + (entries.length + 1) : match[1];
      const value = (list ? match[1] : match[2]) ?? '';
      if (!value) {
        const next = lines[i];
        entries.push([key, next && (next.indent > indent || (!list && next.indent === indent && item.test(next.body)))
          ? read(next.indent, depth + 1) : 'empty']);
        continue;
      }
      if (/^"(?:[^"\\]|\\.)*"$/.test(value)) {
        entries.push([key, JSON.parse(value)]);
      } else if (/^'(?:[^']|'')*'$/.test(value)) {
        entries.push([key, value.slice(1, -1).replaceAll("''", "'")]);
      } else if (/^[\[{]/.test(value)) {
        entries.push([key, jsonValue(value)]);
      } else {
        if (/^[!&*|>%@\x60"'[\]{}#?]/.test(value) || /:\s|\s#|\t/.test(value)) throw new Error('Unsupported YAML scalar');
        entries.push([key, value]);
      }
      if (lines[i]?.indent > indent) throw new Error('YAML continuation');
    }
    return { kind: list ? 'list' : 'mapping', entries };
  }
  if (!lines.length) throw new Error('Empty YAML');
  const value = read(lines[0].indent, 0);
  if (i !== lines.length) throw new Error('YAML indentation');
  return value;
}

function csvRows(/** @type {string} */ source, /** @type {string} */ delimiter) {
  const rows = [];
  let row = [], pos = 0;
  const field = delimiter === '\t' ? /(?:"((?:[^"]|"")*)"|([^\t\n"]*))([\t\n]|$)/y
    : /(?:"((?:[^"]|"")*)"|([^,\n"]*))([,\n]|$)/y;
  do {
    field.lastIndex = pos;
    const m = field.exec(source);
    if (!m) return null;
    row.push(m[1]?.replaceAll('""', '"') ?? m[2]);
    if (m[3] !== delimiter) { rows.push(row); row = []; }
    pos = field.lastIndex;
  } while (pos < source.length || row.length);
  return rows.every((r) => r.length === rows[0].length) ? rows : null;
}

/** CSV has no intrinsic header marker. Keep positional labels when the first row is ambiguous. */
function csv(/** @type {string} */ source, /** @type {string} */ delimiter) {
  const rows = csvRows(source.replace(/\r\n?/g, '\n'), delimiter);
  if (!rows?.length) return null;
  const [first, ...body] = rows;
  const headers = first.every((v) => /^\p{L}[\p{L}\p{N} ._()%/-]*$/u.test(v)) &&
    new Set(first).size === first.length && body.some((row) => row.some((v) => /^[-+]?\d/.test(v)));
  if (headers) return body.map((row) => row.map((value, i) => endSentence(first[i] + ': ' + (value || 'empty'))).join(' '));
  return rows.map((row, i) => 'Row ' + (i + 1) + '. ' +
    row.map((value, j) => endSentence('Column ' + (j + 1) + ': ' + (value || 'empty'))).join(' '));
}

/** XML is parsed inertly and its nodes never enter the page. Preserve mixed text and child order. */
function xml(/** @type {string} */ source) {
  if (/<!DOCTYPE|<!ENTITY/i.test(source)) return null;
  const doc = new DOMParser().parseFromString(source, 'application/xml');
  if (doc.getElementsByTagNameNS('http://www.mozilla.org/newlayout/xml/parsererror.xml', 'parsererror').length ||
      [...doc.childNodes].some((node) => node.nodeType !== 1)) return null;
  const root = doc.documentElement;
  // A row of positional DocBook entries needs no repeated "entry" labels.
  if (root.tagName === 'row' && root.children.length && !root.attributes.length &&
      [...root.childNodes].every((n) => n.nodeType === 3 && !n.textContent?.trim() || n instanceof Element &&
        n.tagName === 'entry' && !n.attributes.length && [...n.childNodes].every((c) => c.nodeType === 3))) {
    return [...root.children].map((e) => endSentence((e.textContent || '').trim().replace(/\?\s*=\s*(?=\p{L})/u, ' means ') || 'Empty entry'));
  }
  const lines = [];
  function visit(/** @type {Element} */ node, /** @type {number} */ depth) {
    if (depth > 64) throw new Error('Deeply nested XML');
    const attrs = [...node.attributes].map((a) => endSentence('Attribute ' + a.name + ': ' + (a.value || 'empty')));
    const kids = [...node.childNodes];
    if (!attrs.length && kids.length === 1 && [3, 4].includes(kids[0].nodeType)) {
      lines.push(endSentence(node.tagName + ': ' + (kids[0].textContent?.trim() || 'empty text')));
      return;
    }
    lines.push(endSentence(node.tagName), ...attrs);
    for (const child of kids) {
      if (child.nodeType === 1) visit(/** @type {Element} */ (child), depth + 1);
      else if ([3, 4].includes(child.nodeType)) {
        if (child.textContent?.trim()) lines.push(endSentence(child.textContent.trim()));
      } else if (child.nodeType === 8) lines.push(endSentence('Comment: ' + child.textContent));
      else throw new Error('Unsupported XML node');
    }
    if (kids.length || attrs.length) lines.push(endSentence('End ' + node.tagName));
  }
  visit(root, 0);
  return lines;
}

/** Return undefined for other languages, or null when a recognized format needs source fallback. */
export function structured(/** @type {string} */ source, /** @type {string} */ lang) {
  try {
    if (lang === 'json') return describe(jsonValue(source));
    if (lang === 'jsonl' || lang === 'ndjson') return source.split('\n').filter((line) => line.trim())
      .flatMap((line, i) => describe(jsonValue(line), 'Record ' + (i + 1)));
    if (lang === 'yaml' || lang === 'yml') return describe(yamlValue(source));
    if (lang === 'csv' || lang === 'tsv') return csv(source, lang === 'tsv' ? '\t' : ',');
    if (lang === 'xml' || lang === 'svg') return xml(source);
  } catch {
    // The original source remains visible when a format exceeds the supported subset.
    return null;
  }
}

export function directoryTree(/** @type {string} */ source, /** @type {(label: string) => string} */ speakPath) {
  if (!/[├└]/.test(source)) return null;
  const [root, ...lines] = source.split('\n').filter((line) => line.trim());
  if (!root || /^\s*[│├└]/.test(root) || !lines.length) return null;
  const parents = [root.trim()], relations = [];
  for (const line of lines) {
    const edge = /^((?:│ {3}| {4})*)[├└]─{1,2} +(\S.*)$/.exec(line);
    if (!edge) return null;
    const level = edge[1].length / 4;
    if (level >= parents.length) return null;
    const name = edge[2];
    relations.push(endSentence(speakPath(parents[level]) + ' contains ' + speakPath(name)));
    parents.length = level + 1;
    parents.push(name);
  }
  return relations;
}

const labelText = (/** @type {string} */ text) => text.trim().replace(/^"(.*)"$/, '$1');

export function mermaidFlow(/** @type {string} */ source) {
  const [head, ...lines] = source.trim().split('\n');
  if (!/^(?:flowchart|graph)\s+(?:TB|TD|BT|RL|LR)\s*;?$/i.test(head.trim())) return null;
  const labels = new Map(), edges = [];
  const node = /([A-Za-z_][\w-]*?)(?=\s|[\[({]|--|==|-\.-|<|$)(?:\[([^[\]]*)\]|\(\(([^()]*)\)\)|\(([^()]*)\)|\{([^{}]*)\})?\s*/y;
  const plainEdge = /(<-->|-->|---|-\s*\.->|==>)\s*(?:\|([^|]+)\|\s*)?/y;
  const labelledEdge = /--\s+([^<>|]+?)\s+-->\s*/y;
  const comments = [], seen = new Set();
  for (const input of lines) {
    const line = input.trim().replace(/;$/, '');
    if (!line) continue;
    if (line.startsWith('%%') && !line.startsWith('%%{')) { comments.push(endSentence(line.slice(2).trim())); continue; }
    let pos = 0, previous = '', connector;
    while (pos < line.length) {
      node.lastIndex = pos;
      const n = node.exec(line);
      if (!n) return null;
      const id = n[1], label = n.slice(2).find((part) => part !== undefined);
      if (label !== undefined) {
        const text = labelText(label).replace(/<br\s*\/?>/gi, ' ');
        if (labels.has(id) && labels.get(id) !== text) return null;
        labels.set(id, text || id);
      }
      seen.add(id);
      if (connector) edges.push({ from: previous, to: id, ...connector });
      pos = node.lastIndex;
      if (pos === line.length) break;
      plainEdge.lastIndex = labelledEdge.lastIndex = pos;
      const arrow = labelledEdge.exec(line);
      const link = arrow ? null : plainEdge.exec(line);
      if (!arrow && !link) return null;
      connector = arrow ? { type: '-->', condition: arrow[1] } : { type: link?.[1], condition: link?.[2] };
      previous = id;
      pos = arrow ? labelledEdge.lastIndex : plainEdge.lastIndex;
      if (pos === line.length) return null;
    }
  }
  if (!edges.length) return null;
  const connected = new Set(edges.flatMap(({ from, to }) => [from, to]));
  return [
    ...edges.map(({ from, to, type, condition }) => endSentence((labels.get(from) ?? from) +
      (type === '<-->' ? ' connects both ways with ' : type === '---' ? ' connects to ' : ' leads to ') +
      (labels.get(to) ?? to) + (condition ? ' if ' + labelText(condition) : ''))),
    ...[...seen].filter((id) => !connected.has(id)).map((id) => endSentence('Node: ' + (labels.get(id) ?? id))),
    ...comments,
  ];
}

const arrowLabel = /^[\p{L}\p{N}][\p{L}\p{N} ._/,?()'-]*$/u;

export function asciiFlow(/** @type {string} */ source) {
  const lines = source.trimEnd().split('\n').filter((line) => line.trim());
  if (!lines.length) return null;
  if (lines.some((line) => /(?:--?>|<--?|==>|→|←|↔)/.test(line))) {
    const result = [];
    for (const line of lines) {
      const parts = line.trim().split(/\s*(<-->|--?>|<--?|==>|→|←|↔)\s*/);
      if (parts.length === 1) return null;
      const arrows = parts.filter((_, i) => i % 2);
      const conditions = [];
      const nodes = parts.filter((_, i) => i % 2 === 0).map((part, i) => {
        const prefix = i > 0 ? /^\|([^|]+)\|\s*/.exec(part) : null;
        if (prefix) {
          conditions[i - 1] = prefix[1];
          part = part.slice(prefix[0].length);
        }
        const suffix = i < arrows.length ? / +-- +([^-][^|]*)$/.exec(part) : null;
        if (suffix) {
          conditions[i] = suffix[1].trim();
          part = part.slice(0, suffix.index);
        }
        return /^\[[^\[\]]+\]$/.test(part) ? part.slice(1, -1).trim() : part.trim();
      });
      if (!nodes.every((label) => arrowLabel.test(label))) return null;
      if (!conditions.length && arrows.every((arrow) => /^(?:--?>|==>|→)$/.test(arrow))) {
        const [first, second, ...rest] = nodes;
        result.push(endSentence(first + ' leads to ' + second + rest.map((name) => ', which leads to ' + name).join('')));
      }
      else for (const [i, arrow] of arrows.entries()) {
        const backwards = /^(?:<--?|←)$/.test(arrow);
        result.push(endSentence(nodes[backwards ? i + 1 : i] + (arrow === '<-->' || arrow === '↔' ? ' connects both ways with ' :
          ' leads to ') + nodes[backwards ? i : i + 1] + (conditions[i] ? ' if ' + conditions[i] : '')));
      }
    }
    return result;
  }
  if (lines.length < 3 || !lines.some((line) => /^\s*[v^↓↑]\s*$/.test(line))) return null;
  const result = [];
  let i = 0;
  while (i < lines.length - 1) {
    const top = lines[i++];
    const column = lines[i].search(/\S/);
    while (i < lines.length && /^\s*\|\s*$/.test(lines[i]) && lines[i].search(/\S/) === column) i++;
    const arrow = lines[i++];
    const bottom = lines[i];
    const inLabel = (/** @type {string} */ line) => arrowLabel.test(line.trim()) &&
      line.search(/\S/) <= column && line.trimEnd().length > column;
    if (!bottom || !/^\s*[v^↓↑]\s*$/.test(arrow ?? '') || arrow.search(/\S/) !== column ||
        !inLabel(top) || !inLabel(bottom)) return null;
    result.push(endSentence(/[v↓]/.test(arrow) ? top.trim() + ' leads to ' + bottom.trim() : bottom.trim() + ' leads to ' + top.trim()));
  }
  return result;
}
