import assert from 'node:assert/strict';
import test from 'node:test';
import { blocks } from '../src/parser/block-parser.ts';
import { inlineTokens, markdownDocument, MDParser, u8 } from '../src/parser/index.ts';
import { canvasText, pdfDraws } from './conformance/paint.ts';

test('a custom renderer can consume the same paragraph stream and resolve external target spans', () => {
  const src = u8('> [part\r\n> two][label]\r\n\r\n[label]: /destination "title"');
  const { events, lookup } = markdownDocument(src);
  const paragraphs = [...events].filter(ev => ev.type === 'paraLine');
  assert.equal(paragraphs.length, 1);
  const p = paragraphs[0], bytes = p.input ?? src;
  const tokens = [...inlineTokens(bytes, p.s, p.e, { references: lookup })];
  assert.equal(tokens.length, 1);
  const token = tokens[0];
  assert.ok(token.kind === 'link');
  const decoder = new TextDecoder(), target = token.targetSource ?? bytes;
  assert.equal(decoder.decode(bytes.subarray(token.textS, token.textE)), 'part\ntwo');
  assert.equal(decoder.decode(target.subarray(token.hrefS, token.hrefE)), '/destination');
});

test('references use the first real definition, even when it follows the use in another container', async () => {
  const parser = new MDParser(), source = u8([
    '> [*first*][Straße] and ![a **map**][asset]', '> continued', '',
    '```', '[strasse]: /wrong', '```', '',
    '[STRASSE]: <a b> "the &amp; title"', '[asset]: <map 1.jpg>', '[Straße]: /later',
  ].join('\r\n'));
  const html = await parser.parse(source);
  assert.match(html, /<a href="a%20b" title="the &amp; title"><em>first<\/em><\/a>/);
  assert.match(html, /<img alt="a map" src="map%201.jpg">\ncontinued/);
  assert.ok(html.includes('[strasse]: /wrong\n</code></pre>'));
  assert.doesNotMatch(html, /\/later/);
  const resolved: string[][] = [];
  await parser.renderToPDF(source, { imageResolver(src, context) {
    resolved.push([src, context.altText]); return null;
  } });
  assert.deepEqual(resolved, [['map%201.jpg', 'a map']]);
  // No resolver or index from a previous document is shared by this instance.
  const [a, b] = await Promise.all(['one', 'two'].map(value => parser.parse(u8('[x]\n\n[x]: /' + value))));
  assert.equal(a, '<p><a href="/one">x</a></p>\n');
  assert.equal(b, '<p><a href="/two">x</a></p>\n');
});

test('table cells and their neighbors keep their text in every renderer', async () => {
  const src = u8('A | B\n--: | :--\n`a\\|b` | [label][ref]\nshort\nx | y | discard\n# After\n\n[ref]: /ok');
  const html = await new MDParser().parse(src);
  assert.ok(html.includes('<td style="text-align:right"><code>a|b</code></td>'));
  assert.ok(html.includes('<a href="/ok">label</a>'));
  assert.ok(html.includes('</table>\n<h1>After</h1>'));
  for (const draws of [canvasText(src), pdfDraws(src)]) {
    assert.equal(draws.map(d => d.text).join('').replace(/\s/g, ''), 'ABa|blabelshortxyAfter');
  }
});

test('blank lines, literal delimiters and fenced directives cannot swallow neighboring content', async () => {
  const src = u8('a\\\n\nb\n\n  ```\n  ::: warning\n  ```suffix\n  text\n  ```\n\n:::\n\nend\\');
  const html = await new MDParser().parse(src);
  assert.equal(html, '<p>a\\</p>\n<p>b</p>\n<pre class="code-block"><code>::: warning\n```suffix\ntext\n</code></pre>\n<p>:::</p>\n<p>end\\</p>\n');
  const lines = [...blocks(src)].filter(ev => ev.type === 'paraLine');
  assert.deepEqual(lines.map(ev => new TextDecoder().decode(src.subarray(ev.s, ev.e))), ['a\\', 'b', ':::', 'end\\']);
  assert.ok(lines.every(ev => !ev.hardBreak));
});

test('source anchors map CR-only input and projected UTF-8 quote spans to physical lines', async () => {
  const src = u8('> [d]: /destination\r> [d]\r> café\r\r# End\r');
  const html = await new MDParser({ sourceLineAttributes: true }).parse(src);
  assert.deepEqual([...html.matchAll(/data-md-source-line="(\d+)"/g)].map(m => Number(m[1])), [2, 3, 5]);
  assert.ok(html.includes('<a href="/destination">d</a>'));
});
