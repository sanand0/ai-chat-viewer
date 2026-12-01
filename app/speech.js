// @ts-check
// Listen only. Input is the reader's safe HTML plus existing raw Markdown when needed to recover UI components.
import { escapeHtml, renderBlocks, renderMarkdown } from './parse.js';
import { asciiFlow, directoryTree, endSentence, mermaidFlow, structured } from './speech-data.js';

const exactCitation = /^(?:turn\d+(?:search|view|news|image|product|business|finance|file|reddit|forecast|sports)\d+|cite[^]*)$/i;
const genericLink = /^(?:here|link|source|website|click here|read more|details|\[\d+\])$/i;
const codeTicks = '\x60';
const knownUI = new Set(('card row box grid grid-item text caption badge icon divider spacer WritingBlock table table-row table-cell ' +
  'stack column AsyncImage AsyncImageGroup Cite MemoryCite Image chart Chart Entity Link CodeBlock MapWidgetV2 title ' +
  'path rect circle line polyline polygon svg').split(' '));
const blockUI = /^(?:card|box|grid|grid-item|row|column|stack|table|table-row|divider|spacer|WritingBlock|title)$/;
const exporterSignal = /<(?:WritingBlock|CodeBlock|Chart|MapWidgetV2|Entity|Link|Cite|MemoryCite|AsyncImage(?:Group)?|card|row|box|grid(?:-item)?|text|caption|badge|icon|divider|spacer|table-(?:row|cell)|stack|column|Image|chart)\b/;
const genericAttrs = /(?:^|\s)([A-Za-z_][\w:-]*)=(?:"((?:\\.|[^"\\])*)"|'([^']*)')/g;
// Match a paired inline code span before looking for component tags inside it.
const componentToken = /(?<!\x60)(\x60+)(?!\x60).*?(?<!\x60)\1(?!\x60)|<(\/?)([A-Za-z][\w:-]*)((?:[^<>"']|"(?:\\.|[^"\\])*"|'[^']*')*)>/g;
const codeClose = '</CodeBlock>';

function fence(/** @type {string} */ body, /** @type {string} */ language) {
  let length = 3;
  for (const run of body.matchAll(/\x60+/g)) length = Math.max(length, run[0].length + 1);
  const ticks = codeTicks.repeat(length);
  return '\n\n' + ticks + language + '\n' + body + '\n' + ticks + '\n\n';
}

const markdownText = (/** @type {string} */ value) => escapeHtml(value).replace(/[\\[\x60*_~]/g, '\\$&');

/** Recover a literal structured attribute, without evaluating JSX expressions. */
function componentData(/** @type {string} */ attrs) {
  const attr = /(?:^|\s)(?:content|points|data)=\{(?=[\[{])/.exec(attrs);
  if (!attr) return '';
  const start = attr.index + attr[0].length;
  let depth = 0;
  for (const match of attrs.slice(start).matchAll(/"(?:\\.|[^"\\])*"|[\[\]{}]/g)) {
    if (/^[\[{]$/.test(match[0])) depth++;
    if (/^[\]}]$/.test(match[0]) && --depth === 0) return attrs.slice(start, start + match.index + 1);
  }
  return '';
}

/** Unwrap evidenced ChatGPT UI. Literal fences, inline code and ordinary HTML/XML stay source text. */
export function cleanSpeechComponents(/** @type {string} */ source) {
  if (!exporterSignal.test(source)) return source;
  const stack = [], literal = [];
  let marker = '';
  /** @typedef {{ lines: string[], lang: string }} CodeBlock */
  /** @type {CodeBlock | null} */
  let codeBlock = null;
  /** Consume literal code through its closing tag or continue onto the next line. */
  function readCode(/** @type {CodeBlock} */ block, /** @type {string} */ line, /** @type {number} */ from) {
    const close = line.indexOf(codeClose, from);
    if (close < 0) {
      block.lines.push(line.slice(from));
      return { text: '', next: line.length };
    }
    block.lines.push(line.slice(from, close));
    codeBlock = null;
    return { text: fence(block.lines.join('\n').trimEnd(), block.lang), next: close + codeClose.length };
  }
  return source.split('\n').map((line) => {
    let prefix = '';
    if (codeBlock) {
      const code = readCode(codeBlock, line, 0);
      if (codeBlock) return '';
      prefix = code.text;
      line = line.slice(code.next);
    }
    const boundary = /^ {0,3}(\x60{3,}|~{3,})(.*)$/.exec(stack.length ? line.trimStart() : line);
    if (marker) {
      if (boundary && boundary[1][0] === marker[0] && boundary[1].length >= marker.length && !boundary[2].trim()) marker = '';
      return prefix + (stack.length ? line.trimStart() : line);
    }
    if (boundary) { marker = boundary[1]; return prefix + (stack.length ? line.trimStart() : line); }
    if (!stack.length && /^(?: {4}|\t)/.test(line)) return prefix + line;
    const wasUI = stack.length > 0;
    let cursor = 0, out = '';
    componentToken.lastIndex = 0;
    for (let match; (match = componentToken.exec(line));) {
      const [tag, inlineCode, closing, name, attrs] = match;
      out += line.slice(cursor, match.index);
      cursor = componentToken.lastIndex;
      if (inlineCode) { out += tag; continue; }
      const self = /\/\s*$/.test(attrs);
      if (literal.length) {
        if (closing && literal.at(-1) === name) literal.pop();
        else if (!closing && !self && literal.at(-1) === name) literal.push(name);
        out += tag;
        continue;
      }
      if (closing) {
        if (stack.at(-1) !== name) out += tag;
        else {
          stack.pop();
          out += blockUI.test(name) ? '\n\n' : /^(?:table-cell|badge|caption|text)$/.test(name) ? ' ' : '';
        }
        continue;
      }
      const signature = /^(?:Cite|MemoryCite|AsyncImage(?:Group)?|Chart|MapWidgetV2|Entity|WritingBlock|CodeBlock|Link)$/.test(name);
      const layout = /^(?:card|box|row|grid|grid-item|stack|column|text|caption|badge|icon|spacer|divider|Image|chart)$/.test(name) &&
        /(?:^|\s)(?:gap|align|justify|size|color|weight|fontSize|aspectRatio|variant)=/.test(attrs);
      const nested = stack.length && (knownUI.has(name) || /[A-Z].*[A-Z]|-/.test(name));
      if (!(layout || signature && (self || /\S/.test(attrs)) || nested)) {
        if (!self && /^(?:svg|html|math|script|style|pre|template)$/i.test(name)) literal.push(name);
        out += tag;
        continue;
      }
      if (name === 'Cite' || name === 'MemoryCite') continue;
      const fields = Object.fromEntries([...attrs.matchAll(genericAttrs)].map((m) => [m[1], m[2] ?? m[3]]));
      if (name === 'CodeBlock' && (self || fields.language !== undefined)) {
        const lang = (fields.language ?? '').replace(/[^\w+#.-]/g, '');
        if (self) {
          const body = fields.code ?? fields.content;
          if (body) out += fence(body, lang);
        } else {
          codeBlock = { lines: [], lang };
          const code = readCode(codeBlock, line, cursor);
          out += code.text;
          cursor = componentToken.lastIndex = code.next;
        }
        continue;
      }
      const label = fields.title ?? fields.label ?? fields.text ?? fields.value ?? fields.alt ??
        fields.caption ?? fields.description ?? fields.ariaLabel ?? fields['aria-label'] ??
        fields.content ?? (name === 'icon' ? '' : fields.name) ?? '';
      if (name === 'Link') {
        const href = fields.url ?? fields.href ?? '';
        out += markdownText(!label ? href : genericLink.test(label) && href ? label + ': ' + href : label);
      } else if (name === 'Entity') {
        out += markdownText(label + (fields.disambig ? ' (' + fields.disambig + ')' : ''));
      } else {
        if (!self) stack.push(name);
        const data = componentData(attrs);
        out += (blockUI.test(name) ? '\n\n' : '') + markdownText(label) +
          (label && !self ? ': ' : '') + (data ? fence(data, 'json') : self && label ? ' ' : '');
      }
    }
    out += line.slice(cursor);
    return prefix + (wasUI || stack.length ? out.replace(/^ +/gm, '') : out);
  }).join('\n') + (codeBlock ? fence(codeBlock.lines.join('\n'), codeBlock.lang) : '');
}

const currencies = /** @type {Record<string, [string, string]>} */ ({
  '$': ['dollar', 'dollars'], '₹': ['rupee', 'rupees'], '€': ['euro', 'euros'], '£': ['pound', 'pounds'],
});
const acronyms = /\b(?:API|CLI|CDP|CPU|CSS|CSV|GPU|HTML|HTTP|HTTPS|ID|LLM|SQL|SSH|TTS|UI|URL|USB|UUID|XML)\b/g;
const ops = /** @type {Record<string, string>} */ ({
  '≤': 'at most', '≥': 'at least', '≠': 'is not equal to', '≈': 'approximately', '±': 'plus or minus', '÷': 'divided by',
  '−': 'minus', '×': 'times', '+': 'plus', '=': 'equals', '<': 'is less than', '>': 'is greater than', '*': 'times',
  '<=': 'is at most', '>=': 'is at least', '!=': 'is not equal to',
});

export function speakText(/** @type {string} */ text) {
  return text
    .replace(/cite[^]*|\[turn\d+(?:search|view|news|image|product|business)\d+\]/gi, '')
    .replace(/(^|[\s(])(?:☑|\[x\])\s*/gi, '$1Completed: ')
    .replace(/(^|[\s(])(?:☐|\[ \])\s*/g, '$1To do: ')
    .replace(/^[ \t]*(?:✅|❌|❗|⚠️?|📌|🔹|🔸)[ \t]*/gu, (mark) =>
      /✅/.test(mark) ? 'Yes: ' : /❌/.test(mark) ? 'No: ' : /⚠|❗/.test(mark) ? 'Warning: ' : '')
    .replace(/(?<![\w~])~(?=\d)/g, 'approximately ')
    .replace(/([$₹€£])(\d[\d,]*(?:\.\d+)?)\s*[-–—]\s*\1(?=\d)/g, '$1$2 to $1')
    .replace(/([$₹€£])(\d[\d,]*(?:\.\d+)?)(?:\s+(lakh|crore|million|billion|trillion))?/gi,
      (_, currency, amount, scale) => amount + (scale ? ' ' + scale : '') + ' ' +
        currencies[currency][!scale && Number(amount.replaceAll(',', '')) === 1 ? 0 : 1])
    .replace(/(?<![\p{L}\p{N}_.-])(\d[\d,]*(?:\.\d+)?)(%?)\s*([–—-])\s*(\d[\d,]*(?:\.\d+)?)(%?)(?![\p{L}\p{N}_.-])/gu,
      (match, a, start, dash, b, finish) => dash !== '-' || start || finish || match.includes(' ') ?
        a + (start ? ' percent' : '') + ' to ' + b + (finish ? '%' : '') : match)
    .replace(/(\d)\s*%(?![\p{L}\p{N}_])/gu, '$1 percent')
    .replace(/(?<![\w.])(\d+(?:\.\d+)?)\s*×(?!\s*\d|[\w.])/g, '$1 times')
    .replace(/(?<![\w.])(\d+(?:\.\d+)?)x(?![\w.])/g, '$1 times')
    .replace(/(?<![\d.:])(\d+(?:\.\d+)?):(\d|\d{3,})(?![\d:.])/g, '$1 to $2')
    .replace(/(?<=\d)\s*(<=|>=|!=|[≤≥≠≈±÷−×+=<>*])\s*(?=[-−]?\d)/g, (_, op) => ' ' + ops[op] + ' ')
    .replace(/(^|[\s(])([≤≥≈±−])\s*(?=\d)/g, (_, space, op) => space + ops[op] + ' ')
    .replace(/\s*→\s*([^→\n]+?)\s*→\s*/g, ' leads to $1, which leads to ')
    .replace(/\s*→\s*/g, ' leads to ').replace(/\s*←\s*/g, ' comes from ').replace(/\s*↔\s*/g, ' connects both ways with ')
    .replace(acronyms, (a) => [...a].join(' '));
}

const commandMarks = /** @type {Record<string, string>} */ ({
  '&&': ', double ampersand,', '||': ', double pipe,', '|': ', pipe,', '>>': ', append redirect,', '<<': ', here document redirect,',
  '>': ', redirect,', '<': ', input redirect,', '--': 'double hyphen', '-': 'hyphen', '/': 'slash', '\\': 'backslash',
  '~': 'tilde', '.': 'dot', '"': 'double quote', "'": 'single quote', '=': 'equals', '&': 'ampersand', ';': 'semicolon',
  '$': 'dollar sign', '(': 'open parenthesis', ')': 'close parenthesis', '{': 'open brace', '}': 'close brace',
  '[': 'open bracket', ']': 'close bracket', '*': 'asterisk', '?': 'question mark', '!': 'exclamation mark',
  '%': 'percent sign', '@': 'at sign', ':': 'colon', ',': 'comma', '#': 'hash', '+': 'plus', '\x60': 'backtick',
  '^': 'caret',
});

export function speakCommand(/** @type {string} */ command) {
  return command.replace(/&&|\|\||>>|<<|--|[|<>\/\\~."'=&;$()[\]{}*?!%@:,#+\x60^-]/g,
    (mark) => ' ' + commandMarks[mark] + ' ').replace(/\s+/g, ' ').replace(/\s+,/g, ',').trim();
}

const shell = /^(?:bash|sh|shell|zsh|fish|ksh|powershell|ps1|pwsh|cmd|bat|batch|dos)$/;
const session = /^(?:console|shell-session|zsh-session)$/;
const plain = /^(?:text|txt|plain|plaintext)?$/;
const draft = /^(?:md|markdown|prompt|prose|email)$/;
const diagram = /^(?:ascii|diagram|tree)$/;
const sessionPrompt = /^(?:\$ |PS [^>]+> )/;

function looksCommand(/** @type {string} */ line) {
  return /^(?:(?:\$|PS [^>]+>)\s+)?(?:(?:sudo|time|env) +)*(?:(?:git|uvx?|npm|npx|pnpm|yarn|bun|docker|kubectl|gh|cat|cd|ls|rm|mkdir|printf|echo|just|ssh|scp|rsync|rg|grep|curl|wget|jq|jaq|adb|node|python3?|pipx?|ffmpeg|systemctl|tailscale|chmod|cp|mv|tmux|make|cargo|java|dotnet|winget|Get-[A-Z]\w*|Set-[A-Z]\w*) +(?:--?[\w-]+|[~./\\$"'*][^ ]*|\w[^ ]*)|\.{1,2}\/\S+)(?:\s|$)/.test(line.trim()) &&
    !/^(?:cat|cd|echo|go|just|make) (?:a|an|the|it|to|sure|check|use|because|if|do|so)\b/i.test(line.trim());
}

function speakPath(/** @type {string} */ path) {
  return path.replace(/[./\\~]/g, (mark) => ' ' + commandMarks[mark] + ' ').replace(/\s+/g, ' ').trim();
}

const pathOnly = /^(?:(?:[A-Za-z]:[\\/]|\.{1,2}\/|~\/|\/)\S+|[\w.-]+(?:[\\/][\w.@+-]+)+(?:[\\/])?)$/;
const proseNotation = (/** @type {string} */ value) => /^https?:\/\/\S+$/i.test(value) ? value :
  pathOnly.test(value) ? speakPath(value) : speakText(value);

/** @returns {{kind: 'source', label: string} | {kind: 'prose'} | {kind: 'lines', lines: string[]}} */
export function speakBlock(/** @type {string} */ source, /** @type {string} */ language) {
  const lang = language.toLowerCase(), body = source.trim();
  if (!body) return { kind: 'lines', lines: [] };
  if (draft.test(lang)) return { kind: 'prose' };
  const isPlain = plain.test(lang);
  if (isPlain || shell.test(lang) || session.test(lang)) {
    const lines = source.split('\n').filter((line) => line.trim());
    if (session.test(lang)) return { kind: 'lines', lines: lines.map((line) =>
      sessionPrompt.test(line) ? speakCommand(line.replace(sessionPrompt, '')) : line) };
    if (!isPlain || lines.every((line) => /^\s*#\s/.test(line) || looksCommand(line)) && lines.some(looksCommand)) {
      return { kind: 'lines', lines: lines.map((line) => /^\s*#\s/.test(line) ? speakText(line.trim().slice(2)) : speakCommand(line)) };
    }
  }
  const inferredJson = isPlain && /^(?:\{[\s\S]*\}|\[[\s\S]*\])$/.test(body);
  const data = structured(source, inferredJson ? 'json' : lang);
  if (data?.length) return { kind: 'lines', lines: data };
  if (data !== undefined && !inferredJson) return { kind: 'source', label: lang.toUpperCase() + ' source' };
  if (lang === 'mermaid' || isPlain && /^(?:flowchart|graph) [A-Z]{2}\b/.test(body)) {
    const flow = mermaidFlow(source);
    return flow ? { kind: 'lines', lines: flow } :
      { kind: 'source', label: 'Mermaid diagram source. Relationships may not be represented in speech.' };
  }
  if (isPlain || diagram.test(lang)) {
    const rel = directoryTree(source, speakPath) ?? asciiFlow(source);
    if (rel) return { kind: 'lines', lines: rel };
    if (diagram.test(lang) || /[┬┴├└┐┌┤┼▼▲]|(?:-->|<--|==>|^\s*[│|]\s*$)/m.test(source)) {
      return { kind: 'source', label: 'Diagram source. Relationships may not be represented in speech.' };
    }
  }
  if (isPlain) return { kind: 'prose' };
  const family = /^(?:html?|css|ini|toml|conf|config|ssh-config|dotenv|env|diff|patch|log)$/;
  return { kind: 'source', label: lang + (family.test(lang) ? ' source' : ' code') };
}

/** Recognizable envelopes in older Claude exports that predate the details wrappers. */
function claudeEnvelope(/** @type {Element} */ el) {
  if (el.tagName !== 'PRE' || el.getAttribute('data-lang') !== 'json') return false;
  const text = el.textContent ?? '';
  if (!/"type"\s*:\s*"(?:tool_use|tool_result)"/.test(text) || !/"stop_timestamp"\s*:/.test(text)) return false;
  try {
    const data = JSON.parse(text);
    return data.type === 'tool_use' && /^toolu_/.test(data.id) && 'input' in data ||
      data.type === 'tool_result' && /^toolu_/.test(data.tool_use_id) && 'content' in data;
  } catch { return false; }
}

function toolBlocks(/** @type {Element[]} */ blocks, /** @type {string} */ source) {
  const skip = new Set();
  if (source !== 'claude') return skip;
  const envelopes = blocks.map(claudeEnvelope);
  if (!envelopes.some(Boolean)) return skip;
  for (const [i, el] of blocks.entries()) {
    if (envelopes[i]) skip.add(i);
    const heading = el.tagName === 'P' ? el.textContent?.trim() ?? '' : '';
    if (!/^(?:\*\* result\*\*|[\w.-]+ result)$/i.test(heading)) continue;
    if (!envelopes[i - 1] && el.firstElementChild?.tagName !== 'STRONG' && heading !== '** result**') continue;
    skip.add(i);
    const next = blocks[i + 1];
    // Old exports did not delimit free-form results. Remove a fenced payload or an unmistakable status line.
    if (next?.tagName === 'PRE' || /^(?:Launching skill:|Task #\d+ (?:created successfully|status updated)|\[executed on device:)/i
      .test(next?.textContent ?? '')) skip.add(i + 1);
  }
  return skip;
}

const literalTokens = /(?:https?:\/\/|mailto:)[^\s<>"\]]+|(?<![\w/])(?:(?:~|\.\.?|[\w.-]+)?\/[\w.@+~-]+(?:\/[\w.@+~-]+)*\/?|[A-Za-z]:\\[\w.@+~-]+(?:\\[\w.@+~-]+)*\\?)(?![\w/])/g;

function speakProse(/** @type {string} */ text) {
  let start = 0, spoken = '';
  for (const token of text.matchAll(literalTokens)) {
    spoken += speakText(text.slice(start, token.index));
    spoken += /^(?:https?:|mailto:)/i.test(token[0]) ? token[0] : speakPath(token[0]);
    start = token.index + token[0].length;
  }
  return spoken + speakText(text.slice(start));
}

function readTable(/** @type {HTMLTableElement} */ table) {
  const head = [...(table.tHead?.rows[0]?.cells ?? [])].map((cell) => cell.textContent?.trim() || '');
  const rows = [...table.tBodies].flatMap((body) => [...body.rows]);
  if (!rows.length) return head.filter(Boolean).map(endSentence);
  const metric = head.length === 2 && /^(?:metric|measure|item|field|statistic)$/i.test(head[0]) && /^value$/i.test(head[1]);
  return rows.map((row, r) => {
    const values = [...row.cells].map((cell) => cell.textContent?.trim() || 'blank');
    if (metric && values[0] !== 'blank') return endSentence(values[0] + ': ' + values[1]);
    const sentence = values.map((value, i) => endSentence((head[i] || 'Column ' + (i + 1)) + ': ' + value)).join(' ');
    return (head[0] ? '' : 'Row ' + (r + 1) + '. ') + sentence;
  });
}

const boilerplate = /^(?:hi|hello|hey),?\s*[!.]?$|^(?:thanks in advance|thank you for your help|thanks for your help)[.!]?$/i;

function shortenPrompt(/** @type {DocumentFragment} */ fragment) {
  const blocks = [...fragment.children];
  if (blocks.length < 2) return;
  const outer = [blocks[0], blocks.at(-1)];
  for (const p of outer) {
    if (fragment.children.length > 1 && p?.tagName === 'P' && !p.children.length && boilerplate.test(p.textContent?.trim() ?? '')) p.remove();
  }
  let previous = '';
  for (const el of fragment.children) {
    const text = el.textContent?.trim() ?? '';
    const value = el.tagName === 'P' && !el.matches('.raw') && /^\p{L}.{4,}[.!?]$/su.test(text) ? el.innerHTML : '';
    if (value && value === previous) el.remove();
    previous = value;
  }
}

/** Existing cached HTML is sufficient except when ChatGPT's reader normalization obscured a component. */
export function renderSpeech(/** @type {string} */ html, { raw = '', source = '', prompt = false, results = false, interimUntil = -1, depth = 0 } = {}) {
  if (source === 'chatgpt' && exporterSignal.test(raw)) {
    const { blocks, lastDetails } = renderBlocks(raw, cleanSpeechComponents);
    html = blocks.join('\n');
    interimUntil = lastDetails < blocks.length - 1 ? lastDetails : -1;
  }
  const template = document.createElement('template');
  template.innerHTML = html; // Only escape-by-default HTML from parse.js or the existing rendered cache.
  const fragment = template.content;
  const blocks = [...fragment.children];
  const logs = toolBlocks(blocks, source);
  if (results && logs.size) {
    const lastLog = [...logs].at(-1) ?? -1;
    if (blocks.slice(lastLog + 1).some((el) => el.tagName !== 'DETAILS' && el.textContent?.trim())) {
      interimUntil = Math.max(interimUntil, lastLog);
    }
  }
  for (const [i, el] of blocks.entries()) {
    if (logs.has(i) || results && i < interimUntil) el.remove();
  }
  fragment.querySelectorAll('details').forEach((el) => el.remove());
  if (prompt) shortenPrompt(fragment);
  fragment.querySelectorAll('.img-ref').forEach((el) => {
    const label = el.textContent?.replace(/^🖼\s*/u, '').trim();
    if (!label || label === 'image') (el.closest('a') ?? el).remove();
    else el.textContent = 'Image: ' + label;
  });
  fragment.querySelectorAll('a').forEach((el) => {
    const label = el.textContent?.trim() ?? '';
    if (exactCitation.test(label)) { el.remove(); return; }
    if (!label || genericLink.test(label)) {
      el.textContent = (label ? label + ': ' : '') + (el.getAttribute('href') ?? '');
    }
  });

  // Convert original text only. Generated command and data phrases must not be interpreted again as prose.
  const walker = document.createTreeWalker(fragment, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement?.closest('pre, code, .raw')) continue;
    const text = node.nodeValue ?? '';
    node.nodeValue = speakProse(text);
  }
  fragment.querySelectorAll('br').forEach((el) => el.before('\n'));
  fragment.querySelectorAll('code').forEach((el) => {
    if (el.parentElement?.tagName === 'PRE') return;
    const text = el.textContent ?? '';
    el.replaceWith(looksCommand(text) || /^--?(?:[\w-]+(?:=\S+)?)?$/.test(text) ? speakCommand(text) :
      /^</.test(text) ? text : proseNotation(text));
  });
  // Citations can leave a separator or a standalone empty paragraph.
  fragment.querySelectorAll('p, li').forEach((el) => {
    if (!el.textContent?.trim() && !el.children.length || exactCitation.test(el.textContent?.trim() ?? '')) el.remove();
  });

  const paragraphs = (/** @type {Element} */ el, /** @type {string[]} */ lines) => {
    const nodes = document.createDocumentFragment();
    for (const line of lines) {
      const p = document.createElement('p');
      p.textContent = line;
      nodes.append(p, '\n');
    }
    el.replaceWith(nodes);
  };
  fragment.querySelectorAll('table').forEach((el) => paragraphs(el.closest('.table-wrap') ?? el, readTable(el)));
  fragment.querySelectorAll('pre').forEach((el) => {
    const rawBlock = el.textContent ?? '';
    const language = el.dataset.lang ?? '';
    const block = speakBlock(rawBlock, language);
    if (block.kind === 'source') {
      const p = document.createElement('p');
      p.textContent = block.label;
      el.before(p, '\n');
      return;
    }
    if (block.kind === 'lines') { paragraphs(el, block.lines); return; }
    if (depth === 0 && (draft.test(language.toLowerCase()) ||
      /^(?:#{1,6}\s|[-*]\s|\d+[.)]\s|> )/m.test(rawBlock))) {
      el.replaceWith(renderSpeech(renderMarkdown(rawBlock, (s) => s), { depth: 1 }).fragment);
    } else {
      paragraphs(el, rawBlock.split(/\n\s*\n/).map(speakProse));
    }
  });

  // Count exactly the resulting visible message text, with a boundary between paragraphs and list items.
  const text = [...fragment.childNodes].map((node) => node.textContent ?? '').join(' ');
  const words = (text.match(/[\p{L}\p{N}][\p{L}\p{N}'’.-]*/gu) ?? []).length;
  return { fragment, words };
}
