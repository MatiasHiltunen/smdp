import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { MDParser, u8 } from '../src/parser/index.ts';
import { lineSpans } from '../src/parser/line-parser.ts';
import { createWasmLineSpanIterator, getWasmCoreStatus, setWasmCoreEnabled } from '../src/wasm/core.ts';
import { canonicalHtml } from './conformance/html.ts';
import { canvasText, pdfDraws, pdfText, profile } from './conformance/paint.ts';
import { diagnostic, evaluate, examples, fixtures, known, knownFailures, suites } from './conformance/suite.ts';

const parser = new MDParser(profile);
const digest = { commonmark: '3ea86d857c00a478c5da2fb9f5c3f6aa1af240ae2516f04ac2946f40500995d2',
  gfm: 'da54cda595e58b64a130365828dd83f7fc8ecca141df0dc5930b33c28f646878' };
const size = { commonmark: 652, gfm: 677 };

for (const suite of suites) {
  test(suite + ': all official examples are present and unmodified', () => {
    const data = examples(suite);
    assert.equal(data.length, size[suite]);
    assert.deepEqual(data.map(x => x.example), Array.from({ length: size[suite] }, (_, i) => i + 1));
    assert.equal(createHash('sha256').update(readFileSync(new URL(suite + '.json', fixtures))).digest('hex'), digest[suite]);
  });
  for (const renderer of ['html', 'canvas', 'pdf'] as const) {
    test(`${suite}: ${renderer} agrees with the spec or its individually tracked mismatch`, async t => {
      const failures = knownFailures(renderer), differences: string[] = [];
      const actual: Record<string, number[]> = {};
      let total = 0, passed = 0;
      for await (const r of evaluate(s => s === suite, renderer)) {
        total++;
        if (r.ok) passed++;
        else (actual[r.section] ??= []).push(r.example);
        if (known(failures, r) === r.ok) differences.push((r.ok ? 'Resolved: ' : 'Regression: ') + diagnostic(r));
      }
      if (renderer === 'html') assert.equal(total, size[suite]);
      else assert.ok(total >= 400, 'portable oracle unexpectedly lost coverage');
      t.diagnostic(`${passed}/${total} matches (${total - passed} tracked mismatches)`);
      assert.deepEqual(differences, []);
      assert.deepEqual(actual, failures[suite], 'stale, duplicated, miscategorized or missing fixture IDs');
    });
  }
  test(suite + ': every input renders on Canvas and serializes a native PDF offline', () => {
    for (const ex of examples(suite)) {
      try { const bytes = u8(ex.markdown); canvasText(bytes); pdfDraws(bytes); }
      catch (cause) { throw new Error(suite + ' #' + ex.example, { cause }); }
    }
  });
  test(suite + ': LF, CRLF and CR agree at nonzero UTF-8 view offsets', async () => {
    for (const ex of examples(suite)) {
      const expected = await parser.parse(u8(ex.markdown));
      for (const sep of ['\r\n', '\r']) {
        const content = u8(ex.markdown.replaceAll('\n', sep));
        const slab = new Uint8Array(content.length + 13).fill(0xff);
        slab.set(content, 7);
        assert.equal(await parser.parse(slab.subarray(7, 7 + content.length)), expected, suite + ' #' + ex.example);
      }
    }
  });
}

test('comparison ignores serialization and highlighter paint, not Markdown semantics', () => {
  const same = (a: string, b: string) => assert.equal(canonicalHtml(a), canonicalHtml(b));
  const different = (a: string, b: string) => assert.notEqual(canonicalHtml(a), canonicalHtml(b));
  same('<img alt="&quot;" src="x">', '<img src="x" alt=\'"\' />');
  same('<pre class="code-block"><code><span class="tok-id">x</span>  &amp;\n</code></pre>', '<pre><code>x  &amp;\n</code></pre>');
  same('<td style="text-align:right">x</td>', '<td align="right">x</td>');
  different('<pre><code>a  b\n</code></pre>', '<pre><code>a b\n</code></pre>');
  different('<code> </code>', '<code></code>');
  different('<p>\u00a0</p>', '<p></p>');
  different('<pre class="code-block"><code><span class="tok-id">x</code></pre>', '<pre><code>x</code></pre>');
  different('<p>x</p>\n<p>y</p>', '<p>x\ny</p>');
  different('<em><strong>x</em></strong>', '<strong><em>x</em></strong>');
  different('<a href="x&amp;x">t</a>', '<a href="x&amp;amp;x">t</a>');
  different('<a href="x">t</a>', '<a href="y">t</a>');
  different('<p>foo bar</p>', '<p>foobar</p>');
  different('<th align="center">a</th>', '<th align="right">a</th>');
  different('<input disabled checked>', '<input disabled>');
});

test('scalar and actual WASM/SIMD scanners and HTML agree over multiple 64 KiB batches', async () => {
  const body = ('> ***café\r\n> 🚀***\r\n\r\n```js\r\nconst a = 1;\r\n```\r\n\r\n' +
    '- one\r\n  - two\r\n\r\n    café\r\n- three\r\n\r\n' +
    '<del>\r\n*literal*\r\n</del>\r\n\r\nRead https://ex.org/(a)).\r\n\r\n').repeat(720);
  const bytes = u8('[forward]\r\n\r\n' + body + '[forward]: /last\r\n');
  assert.ok(bytes.length > 65536);
  const original = getWasmCoreStatus().enabled;
  try {
    setWasmCoreEnabled(false);
    const scalar = [...lineSpans(bytes)], html = await parser.parse(bytes);
    assert.ok(html.startsWith('<p><a href="/last">forward</a></p>'));
    setWasmCoreEnabled(true);
    const wasm = createWasmLineSpanIterator(bytes);
    assert.ok(wasm && getWasmCoreStatus().usesSimd);
    assert.deepEqual([...wasm], scalar);
    assert.equal(await parser.parse(bytes), html);
  } finally { setWasmCoreEnabled(original); }
});

test('HTML, Canvas, sync and async PDF preserve soft flow, hard breaks, paragraphs and style', async () => {
  const src = u8('One *two\nthree*  \nfour\n\nfive\n\n> six\n> `seven\n> eight`');
  assert.equal(await parser.parse(src), '<p>One <em>two\nthree</em><br>\nfour</p>\n<p>five</p>\n<blockquote>\n<p>six\n<code>seven eight</code></p>\n</blockquote>\n');
  const sync = pdfDraws(src);
  assert.deepEqual(pdfText(await parser.renderToPDF(src)), sync);
  for (const [renderer, draws] of [['canvas', canvasText(src)], ['pdf', sync]] as const) {
    const chars = draws.flatMap(d => Array.from(d.text.replace(/\s/g, ''), char => ({ ...d, char })));
    assert.equal(chars.map(d => d.char).join(''), 'Onetwothreefourfivesixseveneight', renderer);
    const [one, two, three, four, five] = [0, 3, 6, 11, 15].map(i => chars[i]);
    assert.equal(draws.filter(d => d.y === one.y).map(d => d.text).join(''), 'One two three', renderer);
    assert.equal(one.y, three.y, renderer);
    assert.ok(one.x < two.x && two.x < three.x, renderer);
    assert.equal(two.font, three.font);
    assert.notEqual(two.font, one.font);
    const hard = Math.abs(four.y - three.y), paragraph = Math.abs(five.y - four.y);
    assert.ok(hard > 0 && paragraph > hard, renderer + ' must distinguish hard and paragraph breaks');
  }
});
