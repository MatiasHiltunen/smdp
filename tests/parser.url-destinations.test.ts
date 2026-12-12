import assert from 'node:assert/strict';
import test from 'node:test';
import { clearCanvasImageCache, setCanvasImageLoadHook } from '../src/parser/canvas-renderer.ts';
import { MDParser, u8, type ParserOptions } from '../src/parser/index.ts';
import { renderPDFFromBlocks, type PdfImageResolverContext } from '../src/parser/pdf-renderer.ts';
import { defaultUrlAllowlist } from '../src/parser/utils.ts';
import { canvasTrace, glyphs, pdfText, portableText, profile } from './conformance/paint.ts';
import { examples } from './conformance/suite.ts';

// These renderers paint links, rather than emitting HTML href attributes.
// Observe the actual target passed to their policy callback as well as glyphs.
async function assertPaintTargets(source: Uint8Array, targets: string[], text: string, extra: ParserOptions = {}) {
  for (const renderer of ['canvas', 'pdf', 'async pdf'] as const) {
    const seen: string[] = [];
    const options = { ...profile, ...extra, urlAllowlist(url: string) {
      seen.push(url);
      return (extra.urlAllowlist ?? defaultUrlAllowlist)(url);
    } };
    const draws = renderer === 'canvas' ? canvasTrace(source, 1000, options).draws :
      pdfText(renderer === 'pdf' ? renderPDFFromBlocks(source, options) :
        await new MDParser(options).renderToPDF(source));
    assert.deepEqual([...new Set(seen)].sort(), [...new Set(targets)].sort(), renderer + ' destinations');
    assert.equal(glyphs(draws.map(d => d.text).join('')), glyphs(text), renderer + ' labels');
  }
}

for (const [suite, ids] of [['commonmark', [526, 538, 603]], ['gfm', [535, 547, 612]]] as const) {
  for (const id of ids) {
    test(`${suite} ${id}: brackets are encoded in destinations, not visible autolink labels`, async () => {
      const example = examples(suite).find(ex => ex.example === id)!;
      const source = u8(example.markdown);
      assert.equal(await new MDParser(profile).parse(source), example.html);
      const target = /href="([^"]*)"/.exec(example.html)![1];
      await assertPaintTargets(source, [target], portableText(example.html)!);
    });
  }
}

const destinations = [
  ['docs/[x]?a=[y]#z[0]', 'docs/%5Bx%5D?a=%5By%5D#z%5B0%5D'],
  ['https://[2001:db8::1]:8443/[a]?q=[b]#c[d]', 'https://[2001:db8::1]:8443/%5Ba%5D?q=%5Bb%5D#c%5Bd%5D'],
  ['//[::1]:8080/a[0]', '//[::1]:8080/a%5B0%5D'],
  ['https://user[p]:p[ass]@[::ffff:192.0.2.1]:443/a[0]', 'https://user%5Bp%5D:p%5Bass%5D@[::ffff:192.0.2.1]:443/a%5B0%5D'],
  ['/%5b[x]%5D?q=%25%2F[y]%5d', '/%5b%5Bx%5D%5D?q=%25%2F%5By%5D%5d'],
  ['/a\\[b\\]/&#91;c&#93;', '/a%5Bb%5D/%5Bc%5D'],
] as const;

test('inline and reference destinations share bracket encoding and preserve IPv6 and existing percent escapes', async () => {
  const markdown: string[] = [], html: string[] = [], labels: string[] = [], targets: string[] = [];
  for (const [index, [raw, encoded]] of destinations.entries()) {
    const inline = 'inline' + index, reference = 'reference' + index;
    markdown.push(`[${inline}](<${raw}>)`, `[${reference}][ref${index}]`);
    html.push(`<p><a href="${encoded}">${inline}</a></p>`, `<p><a href="${encoded}">${reference}</a></p>`);
    labels.push(inline, reference);
    targets.push(encoded);
  }
  for (const [index, [raw]] of destinations.entries()) markdown.push(`[ref${index}]: <${raw}>`);
  const source = u8(markdown.join('\n\n'));
  assert.equal(await new MDParser(profile).parse(source), html.join('\n') + '\n');
  await assertPaintTargets(source, targets, labels.join(' '));
});

test('IPv6 angle autolinks retain host brackets while encoding path, query and fragment brackets', async () => {
  const raw = 'https://[2001:db8::1]:8443/[a]?q=[b]#c[d]';
  const encoded = 'https://[2001:db8::1]:8443/%5Ba%5D?q=%5Bb%5D#c%5Bd%5D';
  const source = u8('<' + raw + '>');
  assert.equal(await new MDParser(profile).parse(source), `<p><a href="${encoded}">${raw}</a></p>\n`);
  await assertPaintTargets(source, [encoded], raw);
});

test('bare autolinks encode brackets without changing labels or the HTTPS default for www', async () => {
  const labels = ['https://example.com/a[0]', 'www.example.com/a[1]%5d'];
  const targets = ['https://example.com/a%5B0%5D', 'https://www.example.com/a%5B1%5D%5d'];
  const source = u8(labels.join(' '));
  assert.equal(await new MDParser(profile).parse(source),
    '<p>' + targets.map((target, i) => `<a href="${target}">${labels[i]}</a>`).join(' ') + '</p>\n');
  await assertPaintTargets(source, targets, labels.join(' '));
});

test('relative link targets are encoded before resolution against an IPv6 base', async () => {
  const source = u8('[guide](../[guide]%5d.md?q=[0])');
  const baseUrl = 'https://[2001:db8::1]:8443/docs/readme.md';
  const target = 'https://[2001:db8::1]:8443/%5Bguide%5D%5d.md?q=%5B0%5D';
  assert.equal(await new MDParser({ baseUrl }).parse(source), `<p><a href="${target}">guide</a></p>\n`);
  await assertPaintTargets(source, [target], 'guide', { baseUrl });
});

test('HTML, Canvas and sync/async PDF image paths use encoded targets and still block unsafe schemes', async () => {
  const baseUrl = 'https://[::1]:8443/docs/readme.md';
  const source = u8('![inline](<./image[0]%5b.png?q=[x]>)\n\n![reference][asset]\n\n' +
    '![blocked](<java&#9;script:alert([1])>)\n\n[asset]: <https://[2001:db8::1]/image[0].svg>');
  const targets = ['https://[::1]:8443/docs/image%5B0%5D%5b.png?q=%5Bx%5D',
    'https://[2001:db8::1]/image%5B0%5D.svg'];
  assert.equal(await new MDParser({ baseUrl }).parse(source),
    `<p><img alt="inline" src="${targets[0]}"></p>\n<p><img alt="reference" src="${targets[1]}"></p>\n` +
    '<p><img alt="blocked" src=""></p>\n');
  const loaded: string[] = [];
  clearCanvasImageCache();
  setCanvasImageLoadHook((url, _resolve, reject) => { loaded.push(url); reject(); });
  try {
    canvasTrace(source, 1000, { ...profile, baseUrl });
    assert.deepEqual(loaded, targets, 'Canvas must load only allowed, encoded image URLs');
  } finally {
    setCanvasImageLoadHook(null);
    clearCanvasImageCache();
  }
  for (const asynchronous of [false, true]) {
    const resolved: { url: string; context: PdfImageResolverContext }[] = [];
    const collect = (url: string, context: PdfImageResolverContext) => { resolved.push({ url, context }); return null; };
    const options = { ...profile, baseUrl,
      imageResolver: asynchronous ? async (url: string, context: PdfImageResolverContext) => collect(url, context) : collect,
    };
    const pdf = asynchronous ? await new MDParser().renderToPDF(source, options) : renderPDFFromBlocks(source, options);
    pdfText(pdf);
    assert.deepEqual(resolved, [
      { url: targets[0], context: { src: './image%5B0%5D%5b.png?q=%5Bx%5D', resolvedSrc: targets[0], altText: 'inline', baseUrl } },
      { url: targets[1], context: { src: targets[1], resolvedSrc: targets[1], altText: 'reference', baseUrl } },
    ], asynchronous ? 'async PDF image URLs' : 'sync PDF image URLs');
  }
});

test('bracket encoding preserves the default URL policy and explicit custom allowlists', async () => {
  const source = u8('[plain](javascript:alert([1])) [tab](<java&#9;script:alert([2])>) ' +
    '[line](java&#10;&#13;script:alert([3])) [data](data:text/html,[x]) ' +
    '[mail](mailto:a@example.com?subject=[x]) [custom](xmpp:user[0]@example.com)');
  const targets = ['javascript:alert(%5B1%5D)', 'javascript:alert(%5B2%5D)', 'javascript:alert(%5B3%5D)',
    'data:text/html,%5Bx%5D', 'mailto:a@example.com?subject=%5Bx%5D', 'xmpp:user%5B0%5D@example.com'];
  const parser = new MDParser(profile);
  assert.equal(await parser.parse(source),
    '<p>plain tab line data <a href="mailto:a@example.com?subject=%5Bx%5D">mail</a> custom</p>\n');
  await assertPaintTargets(source, targets, 'plain tab line data mail custom');
  const urlAllowlist = (url: string) => defaultUrlAllowlist(url) || url.startsWith('xmpp:');
  assert.equal(await parser.parse(source, { urlAllowlist }),
    '<p>plain tab line data <a href="mailto:a@example.com?subject=%5Bx%5D">mail</a> ' +
    '<a href="xmpp:user%5B0%5D@example.com">custom</a></p>\n');
  await assertPaintTargets(source, targets, 'plain tab line data mail custom', { urlAllowlist });
  for (const render of [
    (options: ParserOptions) => canvasTrace(u8('[custom](xmpp:user[0]@example.com)'), 1000, options).draws,
    (options: ParserOptions) => pdfText(renderPDFFromBlocks(u8('[custom](xmpp:user[0]@example.com)'), options)),
  ]) {
    assert.notEqual(render(profile)[0].color, render({ ...profile, urlAllowlist })[0].color,
      'custom allowlist must control link styling');
  }
});

test('URL encoding keeps HTML attribute escaping and raw HTML sanitization intact', async () => {
  const parser = new MDParser(profile);
  assert.equal(await parser.parse(u8('[label](<https://[::1]/[x]?q=&quot;&amp;a=1> "&quot; onmouseover=&quot;x")')),
    '<p><a href="https://[::1]/%5Bx%5D?q=%22&amp;a=1" title="&quot; onmouseover=&quot;x">label</a></p>\n');
  const raw = '<a href="javascript:alert([1])" onclick="x()">bad</a> ' +
    '<a href="https://[::1]/a[0]" target="_blank" rel="opener" style="x" onclick="x()">safe</a> ' +
    '<img src="javascript:alert([1])" onerror="x()" alt="bad"> <script>alert([1])</script>';
  const html = await parser.parse(u8(raw));
  assert.ok(html.includes('<a>bad</a>'));
  assert.ok(html.includes('<a href="https://[::1]/a[0]" target="_blank" rel="noopener noreferrer">safe</a>'));
  assert.ok(html.includes('<img alt="bad">'));
  assert.doesNotMatch(html, /javascript:|onclick=|onerror=|style=|<script|alert\(/);
  assert.ok((await new MDParser().parse(u8(raw))).includes('&lt;a href='));
});
