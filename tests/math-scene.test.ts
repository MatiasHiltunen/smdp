import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildMathScene,
  drawMathSceneToCanvas,
  renderMathToSvg,
  resolveMathParserLimits,
} from '../src/math/index.ts';
import type { MathSceneCommand } from '../src/math/types.ts';

const encoder = new TextEncoder();

function sceneFor(source: string) {
  const result = buildMathScene(encoder.encode(source));
  assert.ok(result.scene, result.diagnostics.map((diagnostic) => diagnostic.message).join(', '));
  return result.scene;
}

function textCommands(source: string): Array<Extract<MathSceneCommand, { type: 'text' }>> {
  return sceneFor(source).commands.filter(
    (command): command is Extract<MathSceneCommand, { type: 'text' }> => command.type === 'text',
  );
}

test('parses one math atom per character so mc^2 attaches to c', () => {
  const scene = sceneFor('mc^2');
  const commands = scene.commands.filter(
    (command): command is Extract<MathSceneCommand, { type: 'text' }> => command.type === 'text',
  );
  assert.deepEqual(commands.map((command) => command.text), ['m', 'c', '2']);
  assert.ok(commands[0].x < commands[1].x);
  assert.ok(commands[1].x < commands[2].x);
  assert.equal(commands[0].sourceStart, 0);
  assert.equal(commands[1].sourceStart, 1);
  assert.equal(commands[2].sourceStart, 3);
  assert.ok(commands[2].y < scene.baseline);
});

test('keeps source offsets in UTF-8 bytes', () => {
  const commands = textCommands('α+x');
  assert.deepEqual(commands.map((command) => [command.text, command.sourceStart, command.sourceEnd]), [
    ['α', 0, 2],
    ['+', 2, 3],
    ['x', 3, 4],
  ]);
});

test('lays out nested fractions, indexed roots, scripts, and binomials', () => {
  const scene = sceneFor(String.raw`\frac{\sqrt[3]{x_i^2}}{\binom{n}{k}}`);
  const text = scene.commands
    .filter((command): command is Extract<MathSceneCommand, { type: 'text' }> => command.type === 'text')
    .map((command) => command.text);
  assert.deepEqual(text.filter((item) => ['3', 'x', 'i', '2', 'n', 'k'].includes(item)), [
    '3', 'x', '2', 'i', 'n', 'k',
  ]);
  assert.ok(scene.commands.some((command) => command.type === 'line'));
  assert.ok(scene.commands.some((command) => command.type === 'polyline'));
  assert.ok(scene.height > 32);
  assert.ok(Number.isFinite(scene.width));
});

test('supports common symbols, named operators, font variants, spacing, and paired delimiters', () => {
  const commands = textCommands(
    String.raw`\left\langle \mathbf{x}\,\leq\mathit{y}\quad\operatorname{max}(\alpha,\Omega)\right\rangle`,
  );
  const text = commands.map((command) => command.text);
  for (const expected of ['⟨', 'x', '≤', 'y', 'max', '(', 'α', ',', 'Ω', ')', '⟩']) {
    assert.ok(text.includes(expected), `${expected}: ${text.join(' ')}`);
  }
  assert.equal(commands.find((command) => command.text === 'x')?.font, 'bold');
  assert.equal(commands.find((command) => command.text === 'max')?.font, 'roman');
});

test('supports matrix, bracketed matrix, and cases environments', () => {
  for (const source of [
    String.raw`\begin{matrix}a&b\\c&d\end{matrix}`,
    String.raw`\begin{pmatrix}a&b\\c&d\end{pmatrix}`,
    String.raw`\begin{bmatrix}a&b\\c&d\end{bmatrix}`,
    String.raw`\begin{cases}x&x>0\\-x&x\leq0\end{cases}`,
  ]) {
    const scene = sceneFor(source);
    const commands = scene.commands.filter(
      (command): command is Extract<MathSceneCommand, { type: 'text' }> => command.type === 'text',
    );
    const cellCommands = commands.filter((command) => !['(', ')', '[', ']', '{'].includes(command.text));
    assert.ok(cellCommands.length >= 4, source);
    assert.ok(new Set(cellCommands.map((command) => command.y)).size >= 2, source);
    assert.ok(Number.isFinite(scene.width));
    assert.ok(Number.isFinite(scene.height));
  }
});

test('produces deterministic renderer-neutral geometry', () => {
  const source = encoder.encode(String.raw`\frac{a_1+b^2}{\sqrt{x}}`);
  assert.deepEqual(buildMathScene(source), buildMathScene(source));
});

test('serializes scoped accessible SVG and escapes hostile text and options', () => {
  const svg = renderMathToSvg(
    encoder.encode(String.raw`\text{<script onload="boom">}&x`),
    {
      display: true,
      idPrefix: '9 bad"id',
      className: 'custom"class second',
      title: '<unsafe math>',
      color: 'url(javascript:alert(1))',
    },
  );
  assert.match(svg, /^<span class="math-expression math-expression--display /);
  assert.match(svg, /class="math-expression__svg"/);
  assert.match(svg, /role="img"/);
  assert.match(svg, /aria-labelledby="smdp-math-9-bad-id-title"/);
  assert.match(svg, /<title id="smdp-math-9-bad-id-title">&lt;unsafe math&gt;<\/title>/);
  assert.match(svg, /&lt;script onload=&quot;boom&quot;&gt;/);
  assert.doesNotMatch(svg, /<script|<foreignObject|\shref=|<[^>]+\son[a-z]+=/iu);
  assert.doesNotMatch(svg, /url\(/iu);
});

test('enforces bounded source, arena depth, node, and command limits with diagnostics', () => {
  const limits = resolveMathParserLimits({ maxSourceBytes: 8, maxNodes: 8, maxDepth: 4 });
  assert.deepEqual(limits, { maxSourceBytes: 8, maxNodes: 8, maxDepth: 4 });

  const oversized = buildMathScene(encoder.encode('123456789'), { maxSourceBytes: 8 });
  assert.equal(oversized.scene, undefined);
  assert.match(oversized.diagnostics[0]?.message ?? '', /byte source limit/);

  const deep = buildMathScene(encoder.encode('{{{{{{x}}}}}}'), { maxDepth: 4 });
  assert.equal(deep.scene, undefined);
  assert.match(deep.diagnostics[0]?.message ?? '', /nesting limit/);

  const nodes = buildMathScene(encoder.encode('abcdefghij'), { maxNodes: 4 });
  assert.equal(nodes.scene, undefined);
  assert.match(nodes.diagnostics[0]?.message ?? '', /node limit/);

  const commands = buildMathScene(encoder.encode('abcdefghij'), { maxCommands: 3 });
  assert.equal(commands.scene, undefined);
  assert.match(commands.diagnostics.at(-1)?.message ?? '', /command limit/);
});

test('draws the same scene to a Canvas-compatible command sink', () => {
  const calls: Array<readonly unknown[]> = [];
  const context = {
    save: () => calls.push(['save']),
    restore: () => calls.push(['restore']),
    translate: (x: number, y: number) => calls.push(['translate', x, y]),
    scale: (x: number, y: number) => calls.push(['scale', x, y]),
    beginPath: () => calls.push(['beginPath']),
    moveTo: (x: number, y: number) => calls.push(['moveTo', x, y]),
    lineTo: (x: number, y: number) => calls.push(['lineTo', x, y]),
    stroke: () => calls.push(['stroke']),
    fillText: (text: string, x: number, y: number) => calls.push(['fillText', text, x, y]),
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    font: '',
    textAlign: 'start',
    textBaseline: 'alphabetic',
  } as unknown as CanvasRenderingContext2D;
  const scene = sceneFor(String.raw`\frac{x}{\sqrt{y}}`);
  const draw = drawMathSceneToCanvas(context, scene, 12, 40, { maxWidth: scene.width / 2 });
  assert.equal(draw.scale, 0.5);
  assert.equal(draw.width, scene.width / 2);
  assert.ok(calls.some((call) => call[0] === 'fillText'));
  assert.ok(calls.some((call) => call[0] === 'stroke'));
  assert.deepEqual(calls.at(0), ['save']);
  assert.deepEqual(calls.at(-1), ['restore']);
});
