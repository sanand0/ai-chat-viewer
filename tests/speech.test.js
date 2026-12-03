import assert from 'node:assert/strict';
import test from 'node:test';
import { renderBlocks } from '../app/parse.js';
import { cleanSpeechComponents, speakBlock, speakCommand, speakText } from '../app/speech.js';

test('speaks technical notation without rewriting identifiers, versions or dates', () => {
  assert.equal(speakText('15–20%, 3×, ₹11.19 lakh, $0.00762, 4:1, ≤5 ms, 5−2'), '15 to 20 percent, 3 times, 11.19 lakh rupees, 0.00762 dollars, 4 to 1, at most 5 ms, 5 minus 2');
  assert.equal(speakText('A → B → C'), 'A leads to B, which leads to C');
  assert.equal(speakText('2026-12-01, cost_usd, x-y, v1.2.3, 4:30 PM, No. 5'), '2026-12-01, cost_usd, x-y, v1.2.3, 4:30 PM, No. 5');
  assert.equal(speakText('API and FFmpeg, [x] Deploy the application'), 'A P I and FFmpeg, Completed: Deploy the application');
});

test('speaks flags, paths, quoting and redirects in their original order', () => {
  assert.equal(speakCommand('git status --short | rg "app/" >> ~/log.txt'),
    'git status double hyphen short, pipe, rg double quote app slash double quote, append redirect, tilde slash log dot txt');
  assert.match(speakCommand('ssh -p 22 node && ./run.sh 2>&1'), /hyphen p 22 node, double ampersand, dot slash run dot sh 2, redirect, ampersand 1/);
  assert.deepEqual(speakBlock('# Inspect changes\ngit diff --stat\ngit status --short', 'bash').lines,
    ['Inspect changes', 'git diff double hyphen stat', 'git status double hyphen short']);
  assert.equal(speakBlock('git commit --message "#1"', '').lines.length, 1);
});

test('preserves JSON order, duplicate keys and exact numeric text', () => {
  assert.deepEqual(speakBlock('{"price":120,"quantity":3}', 'json').lines, ['price: 120.', 'quantity: 3.']);
  const { lines } = speakBlock('{"10":1.00,"2":9007199254740993,"2":null,"items":[false,{"id":"001"}]}', 'json');
  assert.deepEqual(lines, ['10: 1.00.', '2: 9007199254740993.', '2: null.', 'items, list.', 'Item 1: false.',
    'Item 2, object.', 'id: 001.', 'End Item 2.', 'End items.']);
  assert.equal(speakBlock('{ "price": }', 'json').label, 'JSON source');
});

test('reads indentation, CSV quoting and tree relationships conservatively', () => {
  assert.deepEqual(speakBlock('service:\n  retries: 3\n  keep:\n    - live\n    - test', 'yaml').lines,
    ['service, mapping.', 'retries: 3.', 'keep, list.', 'Item 1: live.', 'Item 2: test.', 'End keep.', 'End service.']);
  assert.equal(speakBlock('value: &ref 4\ncopy: *ref', 'yaml').label, 'YAML source');
  assert.deepEqual(speakBlock('Name,Count\n"Blue, green",3\n"O""Brien",4', 'csv').lines,
    ['Name: Blue, green. Count: 3.', 'Name: O"Brien. Count: 4.']);
  assert.match(speakBlock('1,2\n3,4', 'csv').lines[0], /Row 1. Column 1: 1. Column 2: 2/);
  assert.deepEqual(speakBlock('app/\n├── src/\n│   └── main.js\n└── readme.md', 'text').lines,
    ['app slash contains src slash.', 'src slash contains main dot js.', 'app slash contains readme dot md.']);
});

test('reads Mermaid conditions and direction, and keeps unsupported diagrams intact', () => {
  const diagram = 'flowchart LR\nA{Ready?} -->|yes| B[Run check] --> C[Publish]\nA -- no --> D[Wait]\nD --> A';
  assert.deepEqual(speakBlock(diagram, 'mermaid').lines,
    ['Ready? leads to Run check if yes.', 'Run check leads to Publish.', 'Ready? leads to Wait if no.', 'Wait leads to Ready?']);
  assert.deepEqual(speakBlock('Browser --> Capture --> Encoder', 'text').lines, ['Browser leads to Capture, which leads to Encoder.']);
  assert.deepEqual(speakBlock('[Ready?] -->|yes| [Publish]\n[Ready?] -- no --> [Wait]', 'text').lines,
    ['Ready? leads to Publish if yes.', 'Ready? leads to Wait if no.']);
  assert.deepEqual(speakBlock('Input\n  |\n  v\nOutput', 'text').lines, ['Input leads to Output.']);
  assert.equal(speakBlock('pie\n"Done" : 3\n"Open" : 2', 'mermaid').label, 'Mermaid diagram source. Relationships may not be represented in speech.');
  assert.equal(speakBlock('const x = 2;', 'js').label, 'js code');
  assert.equal(speakBlock('Hello,\n\nPlease reply only if you disagree.', 'markdown').kind, 'prose');
});

test('unwraps known and nested unknown exporter components while preserving literal examples', () => {
  const input = '<card gap={2}>\n  <row align="start"><UnknownWidget title="Trade-offs">Keep 25%.</UnknownWidget><badge>Draft</badge></row>\n  <Link title="Primary source" url="https://example.test/long"/> <Cite refs={["turn123view0"]}/>\n</card>';
  const result = cleanSpeechComponents(input);
  assert.match(result, /Trade-offs.*Keep 25%/s);
  assert.match(result, /Draft/);
  assert.match(result, /Primary source/);
  assert.match(cleanSpeechComponents('<Link title="here" url="https://example.test/substantive"/>'), /\[here\]\(<https:\/\/example.test\/substantive>\)/);
  assert.doesNotMatch(result, /<card|<UnknownWidget|turn123view0/);
  for (const literal of ['`<text color="red">SVG</text>`', '```xml\n<card id="42"><text>Example</text></card>\n```', '<card id="42"><text>Example</text></card>']) {
    assert.equal(cleanSpeechComponents(literal), literal);
  }
  assert.match(cleanSpeechComponents('<CodeBlock language="bash">git status --short</CodeBlock>'), /```bash\ngit status --short/);
  const code = '<CodeBlock language="javascript">console.log(`<item>`);</CodeBlock>\n\nFollowing paragraph.';
  const [block, following] = renderBlocks(code, cleanSpeechComponents).blocks;
  assert.match(block, /console\.log\(`&lt;item&gt;`\);/);
  assert.equal(following.trim(), '<p>Following paragraph.</p>');
  const reader = renderBlocks(input).blocks.join('');
  assert.doesNotMatch(reader, /<UnknownWidget|&lt;UnknownWidget/);
  assert.match(reader, /Trade-offs/);
});

test('archive wrappers are invisible in normal and Listen output, preserving their body', () => {
  const body = '**Status**\n\n| Name | Count |\n|---|---|\n| A | 2 |';
  const wrapped = '<box data-markdown>\n\n'+body+'\n\n</box>';
  assert.equal(cleanSpeechComponents(wrapped),body);
  assert.deepEqual(renderBlocks(wrapped).blocks,renderBlocks(body).blocks);
  assert.match(renderBlocks(wrapped).blocks.join(''), /<table>/);
  const draft = '<writing-block data-markdown>\n\nDear team,\n\n~~~xml\n</writing-block>\n<box gap={1}>Literal</box>\n~~~\n\nThanks.\n\n</writing-block>';
  assert.equal(cleanSpeechComponents(draft),draft.slice(draft.indexOf('Dear team'),draft.lastIndexOf('\n\n</writing-block>')));
  const code = '~~~xml\n<box data-markdown>\n\nLiteral\n\n</box>\n~~~';
  assert.equal(cleanSpeechComponents(code),code);
});
