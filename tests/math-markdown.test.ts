import assert from 'node:assert/strict';
import test from 'node:test';

import { blocks } from '../src/parser/block-parser.ts';
import { renderCanvasToContext } from '../src/parser/canvas-renderer.ts';
import { inlineTokens } from '../src/parser/inline-parser.ts';
import { renderPDFFromBlocks } from '../src/parser/pdf-renderer.ts';
import { u8 } from '../src/parser/index.ts';
import { MDParser } from '../src/parser/index.ts';
import { FONT_SIZE, LINE_HEIGHT_MULTIPLIER } from '../src/parser/constants.ts';
import { buildMathScene } from '../src/math/index.ts';

const decoder = new TextDecoder();

function inlineKinds(markdown: string, math = true): Array<string | [string, string]> {
  const bytes = u8(markdown);
  return [...inlineTokens(bytes, 0, bytes.length, { math })].map((token) =>
    token.kind === 'math'
      ? ['math', decoder.decode(bytes.subarray(token.s, token.e))]
      : token.kind,
  );
}

test('inline math preserves UTF-8 byte spans and shields code and escapes', () => {
  assert.deepEqual(inlineKinds('π before $x^2$ and \\(\\frac{a}{b}\\)'), [
    'text',
    ['math', 'x^2'],
    'text',
    ['math', '\\frac{a}{b}'],
  ]);
  assert.ok(inlineKinds('`$code$` and \\$literal').includes('code'));
  assert.equal(inlineKinds('`$code$` and \\$literal').some((item) => Array.isArray(item)), false);
});

test('currency, empty pairs, and unmatched inline delimiters remain literal', () => {
  for (const source of ['$5 and $10', '$ unclosed', '$$', '$$x$$']) {
    assert.equal(
      inlineKinds(source).some((item) => Array.isArray(item)),
      false,
      source,
    );
  }
});

test('unmatched inline math opener searches remain linear in byte reads', () => {
  for (const source of ['$1 '.repeat(4_096), '\\(x '.repeat(4_096)]) {
    const bytes = u8(source);
    let indexedReads = 0;
    const counted = new Proxy(bytes, {
      get(target, property) {
        if (
          typeof property === 'string' &&
          property.length > 0 &&
          property.charCodeAt(0) >= 0x30 &&
          property.charCodeAt(0) <= 0x39
        ) {
          indexedReads++;
        }
        return Reflect.get(target, property, target);
      },
    }) as Uint8Array;

    const tokens = [...inlineTokens(counted, 0, counted.length, { math: true })];
    assert.equal(tokens.some((token) => token.kind === 'math'), false);
    assert.ok(
      indexedReads < bytes.length * 8,
      `${bytes.length} source bytes caused ${indexedReads} indexed reads`,
    );
  }
});

test('math can be disabled without changing source spans', () => {
  assert.deepEqual(inlineKinds('before $x$ after', false), ['text', 'text', 'text']);
});

test('display delimiters and fenced math reuse bounded code events', () => {
  const bytes = u8('$$\n\\frac{a}{b}\n$$\n\n```math\nx_1\n```\n# After');
  const events = [...blocks(bytes)];
  const languages = events
    .filter((event) => event.type === 'codeOpen')
    .map((event) => event.info?.lang);
  assert.deepEqual(languages, ['math', 'math']);
  assert.equal(events.filter((event) => event.type === 'codeClose').length, 2);
  assert.equal(events.at(-1)?.type, 'heading');
});

test('compact display math closes on its line and never consumes following Markdown', () => {
  const bytes = u8('$$x^2$$\n## Following\n$$ unclosed\n### Still following');
  const events = [...blocks(bytes)];
  assert.deepEqual(
    events.map((event) => event.type),
    ['codeOpen', 'codeText', 'codeClose', 'heading', 'paraLine', 'heading'],
  );
  const mathText = events.find((event) => event.type === 'codeText');
  assert.ok(mathText && mathText.type === 'codeText');
  assert.equal(decoder.decode(bytes.subarray(mathText.s, mathText.e)), 'x^2');
});

test('unmatched delimiter-only display math cannot consume following blocks', async () => {
  for (const markdown of ['$$\nx^2\n# After', '\\[\nx^2\n# After']) {
    const events = [...blocks(u8(markdown), { math: true })];
    assert.equal(events.some((event) => event.type === 'codeOpen'), false);
    assert.equal(events.some((event) => event.type === 'heading'), true);

    const html = await new MDParser().parse(u8(markdown));
    assert.match(html, /<h1>After<\/h1>/);
    assert.doesNotMatch(html, /math-expression--display/);
  }
});

test('an oversized unmatched delimiter cannot suppress a later valid delimiter family', () => {
  const markdown = `\\[\n${'a'.repeat(1_048_580)}\n$$\nx\n$$\n# After`;
  const bytes = u8(markdown);
  const events = [...blocks(bytes, { math: true })];
  const mathOpen = events.filter((event) => event.type === 'codeOpen' && event.info?.lang === 'math');
  assert.equal(mathOpen.length, 1);
  const mathText = events.find((event) =>
    event.type === 'codeText' && decoder.decode(bytes.subarray(event.s, event.e)) === 'x',
  );
  assert.ok(mathText);
  assert.equal(events.at(-1)?.type, 'heading');
});

test('an unmatched outer delimiter cannot suppress cached math inside a blockquote', () => {
  for (const markdown of [
    '$$\nouter literal\n> $$\n> x\n> $$\n# After',
    '\\[\nouter literal\n> \\[\n> x\n> \\]\n# After',
  ]) {
    const bytes = u8(markdown);
    const events = [...blocks(bytes, { math: true })];
    const mathOpen = events.filter((event) =>
      event.type === 'codeOpen' && event.info?.lang === 'math'
    );
    assert.equal(mathOpen.length, 1);
    assert.equal(
      events.some((event) =>
        event.type === 'codeText' && decoder.decode(bytes.subarray(event.s, event.e)) === 'x'
      ),
      true,
    );
    assert.equal(events.at(-1)?.type, 'heading');
  }
});

test('display math closes only at its opening blockquote depth', () => {
  const bytes = u8('> $$\n> x\n$$\n> y\n> $$\n# After');
  const events = [...blocks(bytes, { math: true })];
  const mathText = events
    .filter((event) => event.type === 'codeText')
    .map((event) => decoder.decode(bytes.subarray(event.s, event.e)));

  assert.deepEqual(mathText, ['x', '$$', 'y']);
  assert.equal(events.filter((event) => event.type === 'codeClose').length, 1);
  assert.equal(events.at(-1)?.type, 'heading');
});

test('unmatched display delimiter lookahead remains linear in byte reads', () => {
  const bytes = u8('\\[\nx\n'.repeat(4_096));
  let indexedReads = 0;
  const counted = new Proxy(bytes, {
    get(target, property) {
      if (
        typeof property === 'string' &&
        property.length > 0 &&
        property.charCodeAt(0) >= 0x30 &&
        property.charCodeAt(0) <= 0x39
      ) {
        indexedReads++;
      }
      return Reflect.get(target, property, target);
    },
  }) as Uint8Array;

  const events = [...blocks(counted, { math: true })];
  assert.equal(events.some((event) => event.type === 'codeOpen'), false);
  assert.ok(
    indexedReads < bytes.length * 24,
    `${bytes.length} source bytes caused ${indexedReads} indexed reads`,
  );
});

test('HTML renders inline, display, and fenced math without consuming following content', async () => {
  const html = await new MDParser().parse(u8(`Before $x_i^2$.

$$
\\frac{a}{b}
$$

\`\`\`math
\\sqrt[3]{x}
\`\`\`

## After`));
  assert.match(html, /math-expression--inline/);
  assert.equal((html.match(/math-expression--display/g) ?? []).length, 2);
  assert.match(html, /<line /);
  assert.match(html, /<h2>After<\/h2>/);
  assert.doesNotMatch(html, /katex|mathjax|<script|<foreignObject/i);

  const literal = await new MDParser({ math: false }).parse(u8('Before $x$ after'));
  assert.doesNotMatch(literal, /math-expression/);
  assert.match(literal, /Before \$x\$ after/);
});

test('Canvas Markdown integration executes math glyph and rule commands', () => {
  const text: string[] = [];
  const target: Record<PropertyKey, unknown> = {
    canvas: { width: 720, height: 1200 },
    font: '',
    fillStyle: '',
    strokeStyle: '',
    textBaseline: 'top',
    textAlign: 'left',
    lineWidth: 1,
    globalAlpha: 1,
    measureText(value: string) { return { width: value.length * 8 }; },
    fillText(value: string) { text.push(value); },
    createLinearGradient() { return { addColorStop() {} }; },
  };
  const context = new Proxy(target, {
    get(object, property) {
      if (property in object) return object[property];
      return () => undefined;
    },
    set(object, property, value) {
      object[property] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
  const height = renderCanvasToContext(
    u8('Inline $x^2$.\n\n$$\\frac{a}{b}$$\n\nAfter'),
    context,
    false,
    { parserOptions: { canvasWorker: false } },
  );
  assert.ok(height > 0);
  assert.ok(text.includes('x'));
  assert.ok(text.includes('2'));
  assert.ok(text.includes('After'));
});

test('Canvas gives tall inline math a shared baseline and advances past its descent', () => {
  const draws: Array<{ text: string; y: number }> = [];
  const translations: Array<{ x: number; y: number }> = [];
  const target: Record<PropertyKey, unknown> = {
    canvas: { width: 312, height: 1200 },
    font: '',
    fillStyle: '',
    strokeStyle: '',
    textBaseline: 'top',
    textAlign: 'left',
    lineWidth: 1,
    globalAlpha: 1,
    measureText(value: string) { return { width: value.length * 8 }; },
    fillText(value: string, _x: number, y: number) { draws.push({ text: value, y }); },
    translate(x: number, y: number) { translations.push({ x, y }); },
    createLinearGradient() { return { addColorStop() {} }; },
  };
  const context = new Proxy(target, {
    get(object, property) {
      if (property in object) return object[property];
      return () => undefined;
    },
    set(object, property, value) {
      object[property] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
  const formula = String.raw`\frac{\sqrt{x}}{\frac{a}{b}}`;
  const leading = 'A'.repeat(35);
  const following = 'B'.repeat(35);

  renderCanvasToContext(u8(`${leading} $${formula}$ ${following}`), context, false, {
    parserOptions: { canvasWorker: false },
  });

  const firstLine = draws.find((draw) => draw.text === leading);
  const mathOrigin = translations[0];
  assert.ok(firstLine);
  assert.ok(mathOrigin);
  const ordinaryLineHeight = FONT_SIZE.base * LINE_HEIGHT_MULTIPLIER;
  assert.ok(
    mathOrigin.y >= firstLine.y + ordinaryLineHeight - 0.01,
    `math began at ${mathOrigin.y}, before its line at ${firstLine.y + ordinaryLineHeight}`,
  );

  const scene = buildMathScene(u8(formula), { fontSize: FONT_SIZE.base }).scene;
  assert.ok(scene);
  const followingLineY = Math.max(
    ...draws.filter((draw) => /^B+$/u.test(draw.text)).map((draw) => draw.y),
  );
  assert.ok(
    followingLineY >= mathOrigin.y + scene.height - 0.01,
    `following line began at ${followingLineY}, before math ended at ${mathOrigin.y + scene.height}`,
  );
});

test('PDF emits math as native searchable text and vector rules', async () => {
  const markdown = u8('Before $\\alpha + x^2$.\n\n$$\\frac{a}{b}$$\n\nAfter');
  for (const pdf of [renderPDFFromBlocks(markdown), await new MDParser().renderToPDF(markdown)]) {
    const source = decoder.decode(pdf);
    assert.ok(source.startsWith('%PDF-1.7\n'));
    assert.match(source, /4265666F7265/); // Before
    assert.match(source, /4166746572/); // After
    assert.match(source, /\/F6\s/); // Built-in Symbol font for Greek.
    assert.match(source, /\sm\s|\sl\s/); // Native fraction/radical paths.
    assert.doesNotMatch(source, /\/Subtype \/Image/);
  }
});

test('PDF maps the math minus sign to a visible built-in Symbol glyph', () => {
  const source = decoder.decode(renderPDFFromBlocks(u8('$$-b$$')));

  assert.match(source, /\/F6\s+[\d.]+ Tf[\s\S]*?<2D> Tj/);
  assert.match(source, /\/ActualText <FEFF2212>/);
});
