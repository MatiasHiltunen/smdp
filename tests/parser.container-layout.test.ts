import assert from 'node:assert/strict';
import test from 'node:test';
import { blocks, inlineTokens, markdownDocument, MDParser, u8 } from '../src/parser/index.ts';
import { renderPDFFromBlocks } from '../src/parser/pdf-renderer.ts';
import { getWasmCoreStatus, setWasmCoreEnabled } from '../src/wasm/core.ts';
import { canonicalHtml } from './conformance/html.ts';
import { canvasTrace, pdfDraws, pdfText, profile, glyphs, type Draw } from './conformance/paint.ts';
import { examples, suites } from './conformance/suite.ts';

const parser = new MDParser(profile);

test('known comment and bare-email policy mismatches cannot hide unrelated HTML regressions', async () => {
  for (const suite of suites) {
    const data = examples(suite);
    for (const id of suite === 'commonmark' ? [308, 309] : [288, 289]) {
      const { markdown, html } = data[id-1];
      assert.equal(canonicalHtml(await parser.parse(u8(markdown))), canonicalHtml(html.replace('<!-- -->', '')));
    }
    const core = data[suite === 'commonmark' ? 611 : 620];
    assert.equal(core.html, '<p>foo@bar.example.com</p>\n');
    assert.equal(await parser.parse(u8(core.markdown)), '<p><a href="mailto:foo@bar.example.com">foo@bar.example.com</a></p>\n');
  }
});

// An independent oracle from the *published HTML*, not SMDP events. Compare
// the text, actual ordered counters and number of painted unordered markers.
function listOracle(html: string) {
  const stack: Array<number | null> = [];
  let bullets = 0;
  const text = html.replace(/<!--[\s\S]*?-->|<[^>]+>/g, tag => {
    if (tag === '<ul>') stack.push(null);
    if (tag.startsWith('<ol')) stack.push(Number(/start="(\d+)"/.exec(tag)?.[1] ?? 1));
    if (tag === '</ul>' || tag === '</ol>') stack.pop();
    if (tag === '<li>') {
      const top = stack.at(-1);
      if (top == null) bullets++;
      else { stack[stack.length - 1] = top + 1; return top + '.'; }
    }
    return '';
  }).replaceAll('&amp;', '&').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"');
  return { text: glyphs(text), bullets };
}
for (const suite of suites) {
  test(suite + ': every upstream list/item example preserves content and markers on Canvas and PDF', () => {
    for (const ex of examples(suite).filter(x => x.section === 'Lists' || x.section === 'List items')) {
      const want = listOracle(ex.html), bytes = u8(ex.markdown);
      const canvas = canvasTrace(bytes), pdf = pdfDraws(bytes);
      const label = suite + ' #' + ex.example;
      assert.equal(canvas.bullets.length, want.bullets, label + ' Canvas bullet count');
      assert.equal(glyphs(canvas.draws.map(d => d.text).join('')), want.text, label + ' Canvas text');
      const pdfString = pdf.map(d => d.text).join('');
      assert.equal(pdfString.split('\x95').length-1, want.bullets, label + ' PDF WinAnsi bullet count');
      assert.equal(glyphs(pdfString.replaceAll('\x95', '')), want.text, label + ' PDF text');
    }
  });
}

test('wrapped loose items, nested blocks and task boxes keep their text column and word spacing', async () => {
  const src = u8('Lead\n\n1. Alpha café\n2. Bravo\n\n   Delta prose\n   - Echo\n     > Quote\n\n3. Foxtrot\n\nOutside\n\n- [x] Done');
  const canvas = canvasTrace(src, 232), pdf = pdfDraws(src);
  assert.equal(canvasTrace(src, 232, profile, true).height, canvas.height);
  assert.equal(canvas.bullets.length, 1);
  assert.equal(canvas.boxes.length, 1, 'a task has one box and no extra bullet');
  assert.deepEqual(pdfText(await parser.renderToPDF(src)), pdf);
  const lines = (ds: Draw[]) => {
    const out: string[] = []; let y = NaN;
    for (const d of ds) {
      if (d.y !== y) out.push('');
      out[out.length-1] += d.text; y = d.y;
    }
    return out.map(l => l.trim());
  };
  for (const draws of [canvas.draws, pdf]) {
    const at = (word: string) => draws.find(d => d.text.trim() === word)!.x;
    assert.equal(at('Alpha'), at('Bravo'));
    assert.equal(at('Bravo'), at('Delta'));
    assert.equal(at('Delta'), at('Foxtrot'));
    assert.equal(at('Lead'), at('Outside'));
    assert.ok(at('Outside') < at('Bravo') && at('Bravo') < at('Echo') && at('Echo') < at('Quote'));
    assert.ok(lines(draws).some(l => l.endsWith('Alpha café')));
    assert.ok(lines(draws).includes('Delta prose'));
    assert.ok(lines(draws).some(l => l.endsWith('Done')));
  }
  const prose = 'Café naïve résumé après crème avant déjà';
  const wrapped = canvasTrace(u8('- ' + prose), 128).draws;
  assert.ok(new Set(wrapped.map(d => d.y)).size >= 3);
  assert.equal(lines(wrapped).join(' '), prose);
  for (const d of wrapped) assert.ok(d.x >= 0 && d.x + Array.from(d.text).length * 7 <= 128);
  const largeStart = u8('123456789. Item\n\n           Follow');
  for (const draws of [canvasTrace(largeStart, 180).draws, pdfDraws(largeStart)]) {
    assert.ok(draws.find(d => d.text.trim() === '123456789.')!.x >= 0, 'wide marker is visible');
    assert.equal(draws.find(d => d.text.trim() === 'Item')!.x, draws.find(d => d.text.trim() === 'Follow')!.x);
  }
});

test('loose-list ownership, source offsets and direct-child vs quoted paragraphs survive slicing and CRLF', async () => {
  const md = '- café\r\n- bravo\r\n\r\n  delta\r\n  > écho\r\n- fin\r\n';
  const slab = u8('外' + md + '外'), src = slab.subarray(3, slab.length-3);
  assert.deepEqual([...markdownDocument(src).events].map(e => e.type), [
    'listOpen','listItem','listItem','paragraphBreak','paraLine','bqOpen','paraLine','bqClose','listItem','listClose',
  ]);
  const html = await parser.parse(src, { sourceLineAttributes: true });
  assert.deepEqual([...html.matchAll(/data-md-source-line="(\d+)"/g)].map(m => +m[1]), [1,2,4,5,6]);
  assert.match(html, /delta<\/p>\n<blockquote>/);
  assert.match(html, /écho<\/p>\n<\/blockquote>\n<\/li>/);
  const compound = await parser.parse(u8('- alpha\n  beta\n  ===\n- [ref]: /dest\n\n[ref]'));
  assert.match(compound, /<li>\n<h1>alpha\nbeta<\/h1>/);
  assert.match(compound, /<a href="\/dest">ref<\/a>/);
});

test('raw recognition is independent of permission; literal text survives in all three sinks', async () => {
  const src = u8('> <a\n> title="x">\n> *literal*\n> </a>\n\nAfter');
  // An incomplete type-7 tag cannot start a block; a complete one can.
  const block = u8('> <a href="/safe">\n> *literal* &amp; text\n> </a>\n\nAfter');
  assert.match(await parser.parse(src), /<em>literal<\/em>/);
  assert.match(await parser.parse(block), /<a href="\/safe">\n\*literal\* &amp; text\n<\/a>/);
  assert.match(await new MDParser().parse(block), /&lt;a href=&quot;\/safe&quot;&gt;\n\*literal\*/);
  const mixed = u8('<div>before<table><tr><td>cell</td></tr></table>after</div>\n\n' +
    '<!-- multi\n\nnot visible\n-->\n\n<script>\n# hidden\n</script>\n\n' +
    'visible <script>also hidden</script> tail');
  for (const bytes of [block, mixed]) {
    for (const draws of [canvasTrace(bytes).draws, pdfDraws(bytes)]) {
      const text = glyphs(draws.map(d => d.text).join(''));
      assert.equal(text, bytes === block ? '*literal*&textAfter' : 'beforecellaftervisibletail');
    }
  }
});

test('all 14 GFM bare-link examples match link boundaries and destinations under explicit protocol policy', async () => {
  for (const ex of examples('gfm').filter(e => e.section === 'Autolinks (extension)')) {
    // The strict oracle still records these differences. This supplementary
    // oracle checks everything else, including punctuation *outside* a link.
    const https = ex.html.replaceAll('href="http://www.', 'href="https://www.');
    assert.equal(canonicalHtml(await parser.parse(u8(ex.markdown), { urlAllowlist: () => true })),
      canonicalHtml(https), 'GFM #' + ex.example);
    assert.equal(canonicalHtml(await parser.parse(u8(ex.markdown))),
      canonicalHtml(https.replace(/<a href="xmpp:[^"]*">([^<]+)<\/a>/g, '$1')), 'policy #' + ex.example);
  }
  const src = u8('plain https://ex.org/(a)). foo@example.org and xmpp:foo@example.org.');
  const html = await parser.parse(src);
  assert.match(html, /href="https:\/\/ex.org\/\(a\)">https:\/\/ex.org\/\(a\)<\/a>\)\./);
  for (const ds of [canvasTrace(src).draws, pdfDraws(src)]) {
    const color = ds.find(d => d.text.includes('plain'))!.color;
    assert.equal(ds.filter(d => d.color !== color).map(d => d.text).join(''), 'https://ex.org/(a)foo@example.org');
  }
  const narrow = canvasTrace(u8('Prefix text https://example.org/a_(b)).'), 120).draws;
  const colored = narrow.filter(d => d.color !== narrow[0].color);
  assert.ok(new Set(colored.map(d => d.y)).size > 1);
  assert.equal(colored.map(d => d.text).join(''), 'https://example.org/a_(b)');
  const isolated = await parser.parse(u8('`foo@example.org` [www.ex.org](/local) prewww.ex.org'));
  assert.equal((isolated.match(/<a /g) ?? []).length, 1);
  const rawAnchor = await parser.parse(u8('x <a href="/local"> www.ex.org foo@example.org </a> www.after.org'));
  assert.equal((rawAnchor.match(/<a /g) ?? []).length, 2);
});

test('container-local extensions cannot consume the next item or an outside paragraph', async () => {
  const md = u8('- $$\n  literal\n- sibling\n\n$$\n\n# Outside');
  const events = [...blocks(md)];
  assert.equal(events.filter(e => e.type === 'codeOpen').length, 0);
  assert.match(await new MDParser().parse(md), /<li>sibling\n<\/li>\n<\/ul>/);
  const scoped = [...blocks(u8('- $$\n  x\n  $$\n- :::info\n  note\n- third'))].map(e => e.type);
  assert.deepEqual(scoped, ['listOpen','listItem','codeOpen','codeText','codeClose','listItem',
    'infoOpen','paraLine','infoClose','listItem','listClose']);
  const html = await parser.parse(u8('- | left | right |\n  | --- | ---: |\n  | a | b |\n- after\n\nOutside'));
  assert.match(html, /<li>\n<table>[\s\S]*<\/table>\n<\/li>\n<li>after/);
});

test('searchable native PDF retains ordered counters and the continuation column across pages', async () => {
  const n = 48;
  const md = u8(Array.from({ length: n }, (_, i) => (i+1) + '. Item' + (i+1) + '\n\n    Follow' + (i+1)).join('\n\n'));
  const options = { ...profile, pageSize: { width: 290, height: 245 }, margin: 28 };
  const bytes = renderPDFFromBlocks(md, options), draws = pdfText(bytes);
  const native = Buffer.from(bytes).toString('latin1');
  assert.ok((native.match(/\/Type \/Page\b/g) ?? []).length > 2);
  assert.doesNotMatch(native, /\/Subtype \/Image/);
  assert.deepEqual(pdfText(await parser.renderToPDF(md, options)), draws);
  const text = draws.map(d => d.text.trim());
  for (let i = 1; i <= n; i++) {
    const pos = text.indexOf('Item' + i);
    assert.deepEqual(text.slice(pos-1, pos+2), [i + '.', 'Item' + i, 'Follow' + i]);
    assert.ok(Math.abs(draws[pos].x - draws[pos+1].x) < 0.02);
  }
});

test('deep same-line containers and failed autolinks have a bounded byte-read cost', () => {
  const original = getWasmCoreStatus().enabled;
  try {
    setWasmCoreEnabled(false);
    const check = (source: string, run: (b: Uint8Array) => void, limit: number) => {
      const bytes = u8(source); let reads = 0;
      const counted = new Proxy(bytes, { get(t, k) {
        if (typeof k === 'string' && /^\d+$/.test(k)) reads++;
        const v = Reflect.get(t, k, t);
        return typeof v === 'function' ? v.bind(t) : v;
      } });
      run(counted);
      assert.ok(reads < bytes.length * limit, `${reads} reads / ${bytes.length} bytes`);
    };
    check('- '.repeat(1400) + 'café\r\n\r\nend', b => {
      let n = 0; for (const e of blocks(b)) if (e.type === 'listOpen') n++;
      assert.equal(n, 1400);
    }, 40);
    check('www.bad_'.repeat(2400) + 'x_y ' + 'name@invalid '.repeat(600), b => {
      assert.ok(![...inlineTokens(b, 0, b.length)].some(t => t.kind === 'autolink'));
    }, 35);
  } finally { setWasmCoreEnabled(original); }
});
