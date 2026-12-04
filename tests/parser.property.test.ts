import assert from 'node:assert/strict';
import test from 'node:test';
import { inlineTokens } from '../src/parser/inline-parser.ts';
import { MDParser, u8 } from '../src/parser/index.ts';
const fatal = new TextDecoder('utf-8', { fatal: true });

test('literal UTF-8 bytes survive tokenization at nonzero offsets', () => {
  for (const value of ['hü 🚀', 'عربي 日本語', 'русский', 'e\u0301 🧑🏽‍💻']) {
    const bytes = u8('前' + value + '後'), start = u8('前').length, end = bytes.length - u8('後').length;
    let restored = '', pos = start;
    for (const t of inlineTokens(bytes, start, end)) {
      assert.equal(t.kind, 'text');
      if (t.kind !== 'text') assert.fail();
      assert.equal(t.s, pos);
      assert.ok(t.e > pos && t.e <= end);
      restored += fatal.decode(bytes.subarray(t.s, t.e));
      pos = t.e;
    }
    assert.equal(pos, end);
    assert.equal(restored, value);
  }
});

test('seeded combinations of formatting runs cannot cross or leave an open tag', () => {
  const pieces = ['*', '**', '***', '_', '__', '~~', '~', ' ', 'a', '!', '。', '🚀', '\n'];
  let state = 0x5eed1234;
  for (let n = 0; n < 800; n++) {
    let input = '';
    for (let i = 0; i < 32; i++) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      input += pieces[state % pieces.length];
    }
    const bytes = u8(input), stack: string[] = [];
    for (const t of inlineTokens(bytes, 0, bytes.length)) {
      if (t.kind.endsWith('Open')) stack.push(t.kind.slice(0, -4));
      if (t.kind.endsWith('Close')) assert.equal(stack.pop(), t.kind.slice(0, -5), input);
    }
    assert.deepEqual(stack, [], input);
  }
});

test('code spans are opaque; escaped or unmatched ticks never eat following text', async () => {
  const bytes = u8('前 ``*bold* ` [link](x) &amp;`` 後');
  const tokens = [...inlineTokens(bytes, 0, bytes.length)];
  assert.deepEqual(tokens.map(t => t.kind), ['text', 'code', 'text']);
  const tok = tokens[1];
  assert.ok(tok.kind === 'code');
  assert.equal(fatal.decode(bytes.subarray(tok.s, tok.e)), '*bold* ` [link](x) &amp;');
  assert.equal(await new MDParser().parse(u8('a `open *here* \\*tail')), '<p>a `open <em>here</em> *tail</p>\n');
});

test('link and image spans identify exact source bytes, including nested destinations and titles', () => {
  const bytes = u8('π [日本](<a b> "脚注") ![🚀](x(y))');
  const tokens = [...inlineTokens(bytes, 0, bytes.length)];
  assert.deepEqual(tokens.map(t => t.kind), ['text', 'link', 'text', 'img']);
  const [link, image] = [tokens[1], tokens[3]];
  assert.ok(link.kind === 'link' && image.kind === 'img');
  assert.deepEqual([[link.textS, link.textE], [link.hrefS, link.hrefE], [link.titleS!, link.titleE!],
    [image.altS, image.altE], [image.srcS, image.srcE]].map(([s, e]) => fatal.decode(bytes.subarray(s, e))),
  ['日本', 'a b', '脚注', '🚀', 'x(y)']);
});

test('unmatched labels, tick runs and conflicting markers have a linear source-read budget', () => {
  for (const value of ['[a'.repeat(10_000), 'a_*b**'.repeat(6_000),
    Array.from({ length: 240 }, (_, n) => '`'.repeat(n + 1) + 'x').join('')]) {
    const bytes = u8(value);
    let reads = 0;
    const counted = new Proxy(bytes, { get(target, prop) {
      if (typeof prop === 'string' && prop >= '0' && prop.charCodeAt(0) <= 57) reads++;
      return Reflect.get(target, prop, target);
    } });
    for (const _ of inlineTokens(counted, 0, bytes.length)) { /* exhaust */ }
    assert.ok(reads < bytes.length * 22, `${reads} reads for ${bytes.length} bytes`);
  }
});
