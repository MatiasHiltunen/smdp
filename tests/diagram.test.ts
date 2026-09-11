import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  drawDiagramSceneToCanvas,
  getDiagramWasmStatus,
  hashDiagramToken,
  MERMAID_COMPATIBILITY_VERSION,
  renderDiagram,
  renderDiagramToSvg,
  scanDiagramSource,
  serializeDiagramScene,
} from '../src/diagram/index.ts';
import { MDParser, u8 } from '../src/parser/index.ts';
import { renderPDFFromBlocks } from '../src/parser/pdf-renderer.ts';
import { SMDP_DIAGRAM_CORE_WASM_BASE64 } from '../src/wasm/smdp-diagram-core-binary.ts';
import { isSafeSvgPaint } from '../src/client/dom.ts';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

test('loads a separate no-import SIMD diagram ABI', () => {
  const status = getDiagramWasmStatus();
  assert.equal(status.available, true, status.failure);
  assert.equal(status.abiVersion, 1);
  assert.equal(status.usesSimd, true);

  const module = new WebAssembly.Module(Buffer.from(SMDP_DIAGRAM_CORE_WASM_BASE64, 'base64'));
  assert.deepEqual(WebAssembly.Module.imports(module), []);
  assert.ok(WebAssembly.Module.exports(module).some((item) => item.name === 'diagram_scan_lines'));
});

test('SIMD scanner preserves offsets, indentation, comments, and declaration hashes', () => {
  const source = encoder.encode('---\r\ntitle: Demo\r\n---\nflowchart LR\n  A --> B\n%% comment');
  const lines = scanDiagramSource(source);
  assert.equal(lines.length, 6);
  assert.equal(decoder.decode(source.subarray(lines[3].start, lines[3].end)), 'flowchart LR');
  assert.equal(lines[3].firstTokenHash, hashDiagramToken('flowchart'));
  assert.equal(lines[4].indent, 2);
  assert.equal(lines[4].flags & 4, 4);
  assert.equal(lines[5].flags & 2, 2);
});

test('SIMD scanner drains more than one fixed-size result batch', () => {
  const source = encoder.encode(Array.from({ length: 2_050 }, (_, index) => `node_${index}`).join('\r\n'));
  const lines = scanDiagramSource(source, 2_100);
  assert.equal(lines.length, 2_050);
  assert.equal(decoder.decode(source.subarray(lines[1_024].start, lines[1_024].end)), 'node_1024');
  assert.equal(decoder.decode(source.subarray(lines[2_049].start, lines[2_049].end)), 'node_2049');
});

const dialectFixtures = [
  ['flowchart', 'flowchart LR\nA[Start] --> B{Choose}'],
  ['swimlanes', 'swimlane-beta\nsection Team\nBuild : active'],
  ['sequence', 'sequenceDiagram\nparticipant A as Alice\nA->>B: Hello'],
  ['class', 'classDiagram\nAnimal <|-- Duck'],
  ['state', 'stateDiagram-v2\n[*] --> Still\nStill --> Moving'],
  ['er', 'erDiagram\nCUSTOMER ||--o{ ORDER : places'],
  ['journey', 'journey\nsection Work\nBuild: 5: Team'],
  ['gantt', 'gantt\nsection Build\nParser :done, 2026-01-01, 3d'],
  ['pie', 'pie title Pets\n"Dogs" : 4\n"Cats" : 3'],
  ['quadrant', 'quadrantChart\nFast: [0.8, 0.7]'],
  ['requirement', 'requirementDiagram\nA --> B'],
  ['gitGraph', 'gitGraph\ncommit id: "one"\nbranch feature'],
  ['c4', 'C4Context\nPerson(user, "User")\nSystem(app, "App")\nRel(user, app, "Uses")'],
  ['mindmap', 'mindmap\n  root((SMDP))\n    Parser\n    Renderer'],
  ['timeline', 'timeline\nsection 2026\nSeptember : Native diagrams'],
  ['zenuml', 'zenuml\nAlice->Bob: Hello'],
  ['sankey', 'sankey-beta\nInput,Parser,10\nParser,HTML,6'],
  ['xychart', 'xychart-beta\nbar [2, 4, 3]\nline [1, 3, 5]'],
  ['block', 'block-beta\nA[Input] --> B[Output]'],
  ['packet', 'packet-beta\n0-15: "Source port"\n16-31: "Destination port"'],
  ['kanban', 'kanban\nTodo[Todo]\n  task[Implement parser]'],
  ['architecture', 'architecture-beta\nservice api(server)[API]\napi:R -- L:db'],
  ['radar', 'radar-beta\naxis Speed, Quality, Safety\ncurve app{4, 5, 3}'],
  ['eventModeling', 'eventModeling\nUser command\nDomain event'],
  ['treemap', 'treemap-beta\nParser: 6\nRenderer: 4'],
  ['venn', 'venn-beta\nset A[Parser]\nset B[Renderer]'],
  ['ishikawa', 'ishikawa-beta\n  Quality\n    Tests\n    Review'],
  ['wardley', 'wardley-beta\ncomponent User [0.9, 0.8]\ncomponent Parser [0.5, 0.4]'],
  ['cynefin', 'cynefin-beta\nProbe\nAnalyse\nAct\nSense'],
  ['treeView', 'treeview-beta\n  Root\n    Child'],
  ['railroad', 'railroad-beta\nvalue ::= number | string'],
] as const;

test('recognizes every pinned Mermaid 11.17.2 family and emits a bounded baseline scene', () => {
  for (const [expectedKind, fixture] of dialectFixtures) {
    const result = renderDiagram(encoder.encode(fixture), { width: 720 });
    assert.ok(result.scene, `${expectedKind}: ${result.diagnostics.map((item) => item.message).join(', ')}`);
    assert.equal(result.scene.kind, expectedKind);
    assert.equal(result.scene.compatibilityVersion, MERMAID_COMPATIBILITY_VERSION);
    assert.equal(result.scene.usesSimd, true);
    assert.ok(result.scene.width >= 280);
    assert.ok(result.scene.height >= 120);
    assert.ok(result.scene.commands.length > 0, expectedKind);
  }
});

test('accepts the official experimental declaration names and railroad grammar variants', () => {
  const fixtures = [
    ['swimlanes', 'swimlane-beta\nsection Team\nBuild : active'],
    ['wardley', 'wardley-beta\ncomponent User [0.9, 0.8]'],
    ['railroad', 'railroad-beta\nvalue ::= number'],
    ['railroad', 'railroad-ebnf-beta\nvalue ::= number'],
    ['railroad', 'railroad-abnf-beta\nvalue = number'],
    ['railroad', 'railroad-peg-beta\nvalue <- number'],
  ] as const;

  for (const [kind, source] of fixtures) {
    const result = renderDiagram(encoder.encode(source));
    assert.ok(result.scene, `${source.split('\n', 1)[0]}: ${result.diagnostics.map((item) => item.message).join(', ')}`);
    assert.equal(result.scene.kind, kind);
  }
});

test('flowcharts support same-line statements, quoted arrows, chains, groups, and open links', () => {
  const result = renderDiagram(encoder.encode(
    'flowchart LR; A["x --> y"] --> B & C --> D; D --- E; E -- final --> F; F -->|pipe --> label; kept| G',
  ));
  assert.ok(result.scene, result.diagnostics.map((item) => item.message).join(', '));
  const text = result.scene.commands
    .filter((command) => command.type === 'text')
    .map((command) => command.text);
  for (const label of ['x --> y', 'B', 'C', 'D', 'E', 'F', 'G', 'final', 'pipe --> label; kept']) assert.ok(text.includes(label), label);
  const links = result.scene.commands.filter((command) => command.type === 'line');
  assert.equal(links.length, 7);
  assert.equal(links.filter((command) => command.markerEnd).length, 6);
  assert.equal(result.diagnostics.some((diagnostic) => diagnostic.message.includes('annotation')), false);
});

test('sequence diagrams keep autonumber, notes, activations, and self-messages on the timeline', () => {
  const result = renderDiagram(encoder.encode(`sequenceDiagram
participant A as Alice
participant B as Bob
autonumber 4 2
A->>+B: Start
Note right of B: Working
B-->>-A: Done
activate A
A->>A: Self check
deactivate A`));
  assert.ok(result.scene, result.diagnostics.map((item) => item.message).join(', '));
  const text = result.scene.commands.filter((command) => command.type === 'text');
  for (const label of ['4. Start', 'Working', '6. Done', '8. Self check']) {
    assert.ok(text.some((command) => command.text === label), label);
  }
  assert.ok(result.scene.commands.some((command) => command.type === 'rect' && command.width === 10));
  assert.ok(result.scene.commands.some((command) => command.type === 'polyline' && command.markerEnd));
  assert.equal(result.diagnostics.some((diagnostic) => diagnostic.message.includes('without a matching activation')), false);
  const working = text.find((command) => command.text === 'Working');
  assert.ok(working && working.x > result.scene.width / 2);
});

test('radar uses official axis and curve forms, including keyed values', () => {
  const result = renderDiagram(encoder.encode(`radar-beta
axis speed["Speed"], quality["Quality"], safety["Safety"]
curve current["Current"]{speed: 4, quality: 2, safety: 3}
curve target["Target"]{5, 5, 4}`));
  assert.ok(result.scene, result.diagnostics.map((item) => item.message).join(', '));
  const labels = result.scene.commands
    .filter((command) => command.type === 'text')
    .map((command) => command.text);
  for (const label of ['Speed', 'Quality', 'Safety', 'Current', 'Target']) assert.ok(labels.includes(label), label);
  const curves = result.scene.commands.filter((command) => command.type === 'polygon' && command.opacity === 0.2);
  assert.equal(curves.length, 2);
  assert.ok(curves.every((curve) => new Set(curve.points.map((point) => `${point.x},${point.y}`)).size > 1));
});

test('pie accepts inline showData and title directives', () => {
  const result = renderDiagram(encoder.encode('pie showData title Pets\n"Dogs" : 4\n"Cats" : 3'));
  assert.ok(result.scene, result.diagnostics.map((item) => item.message).join(', '));
  assert.equal(result.scene.title, 'Pets');
  assert.ok(result.scene.commands.some((command) => command.type === 'text' && command.text === 'Pets'));
});

test('SVG fragment IDs are deterministic and caller-namespaced', () => {
  const source = encoder.encode('flowchart LR\nA --> B');
  const first = renderDiagramToSvg(source, { idPrefix: 'chapter-1' });
  const repeat = renderDiagramToSvg(source, { idPrefix: 'chapter-1' });
  const second = renderDiagramToSvg(source, { idPrefix: 'chapter-2' });
  const marker = /<marker id="([^"]+-arrow)"/u.exec(first)?.[1];
  const otherMarker = /<marker id="([^"]+-arrow)"/u.exec(second)?.[1];
  assert.ok(marker?.startsWith('smdp-diagram-chapter-1-'));
  assert.ok(otherMarker?.startsWith('smdp-diagram-chapter-2-'));
  assert.notEqual(marker, otherMarker);
  assert.equal(first, repeat);
  assert.match(first, new RegExp(`marker-end="url\\(#${marker}\\)"`, 'u'));
  assert.doesNotMatch(first, /id="arrow"|url\(#arrow\)/u);

  const longPrefix = `chapter-${'x'.repeat(600)}`;
  const longPrefixVariant = `${longPrefix}y`;
  const longSvg = renderDiagramToSvg(source, { idPrefix: longPrefix });
  const variantSvg = renderDiagramToSvg(source, { idPrefix: longPrefixVariant });
  const longMarker = /<marker id="([^"]+-arrow)"/u.exec(longSvg)?.[1];
  const variantMarker = /<marker id="([^"]+-arrow)"/u.exec(variantSvg)?.[1];
  assert.ok(longMarker);
  assert.ok(variantMarker);
  assert.notEqual(longMarker, variantMarker);
  assert.match(`url(#${longMarker})`, /^url\(#smdp-diagram-[a-zA-Z0-9_-]{1,256}-arrow\)$/u);
  assert.match(longSvg, new RegExp(`marker-end="url\\(#${longMarker}\\)"`, 'u'));

  const scene = renderDiagram(source).scene;
  assert.ok(scene);
  const serialized = serializeDiagramScene(scene, `smdp-diagram-${'y'.repeat(700)}`);
  const serializedMarker = /<marker id="([^"]+-arrow)"/u.exec(serialized)?.[1];
  assert.ok(serializedMarker);
  assert.match(`url(#${serializedMarker})`, /^url\(#smdp-diagram-[a-zA-Z0-9_-]{1,256}-arrow\)$/u);
  assert.match(serialized, new RegExp(`marker-end="url\\(#${serializedMarker}\\)"`, 'u'));
});

test('Markdown rendering scopes repeated identical diagrams to distinct SVG fragments', async () => {
  const html = await new MDParser().parse(u8(`\`\`\`mermaid
flowchart LR
A --> B
\`\`\`

\`\`\`mermaid
flowchart LR
A --> B
\`\`\``));
  const markerIds = [...html.matchAll(/<marker id="([^"]+-arrow)"/gu)].map((match) => match[1]);
  assert.equal(markerIds.length, 2);
  assert.equal(new Set(markerIds).size, 2);
  for (const markerId of markerIds) assert.ok(html.includes(`marker-end="url(#${markerId})"`));
});

test('preserves common class, state-boundary, and ER graph semantics', () => {
  const fixtures = [
    {
      source: 'classDiagram\nclass Animal {\n+String name\n}\nAnimal <|-- Duck',
      labels: ['Animal', 'Duck'],
    },
    {
      source: 'stateDiagram-v2\n[*] --> Still\nStill --> Moving\nMoving --> [*]',
      labels: ['Start', 'Still', 'Moving', 'End'],
    },
    {
      source: 'erDiagram\nCUSTOMER ||--o{ ORDER : places',
      labels: ['CUSTOMER', 'ORDER', 'places'],
    },
  ] as const;

  for (const fixture of fixtures) {
    const result = renderDiagram(encoder.encode(fixture.source), { width: 720 });
    assert.ok(result.scene, result.diagnostics.map((item) => item.message).join(', '));
    const text = result.scene.commands
      .filter((command) => command.type === 'text')
      .map((command) => command.text);
    for (const label of fixture.labels) assert.ok(text.includes(label), `${label}: ${text.join(', ')}`);
    assert.ok(result.scene.commands.some((command) => command.type === 'line' && command.markerEnd));
  }
});

test('serializes accessible safe SVG without arbitrary HTML or script surfaces', () => {
  const svg = renderDiagramToSvg(
    encoder.encode('flowchart LR\naccTitle: Safe graph\naccDescr: Input to output\nA[Input] --> B[Output]'),
    { width: 640 },
  );
  assert.match(svg, /<figure class="mermaid-diagram"/);
  assert.match(svg, /<svg[^>]+role="img"/);
  assert.match(svg, /<title[^>]*>Safe graph<\/title>/);
  assert.match(svg, /<desc[^>]*>Input to output<\/desc>/);
  assert.match(svg, />Input<\/text>/);
  assert.match(svg, />Output<\/text>/);
  assert.doesNotMatch(svg, /<script|<foreignObject|\son[a-z]+=/i);
});

test('application SVG sanitizer accepts safe diagram functional colors only', () => {
  const svg = renderDiagramToSvg(
    encoder.encode('flowchart LR\nA[Input] --> B[Output]'),
    {
      theme: {
        surface: 'rgba(12, 34, 56, 50%)',
        border: 'hsl(210deg, 60%, 45%)',
        text: 'hsla(210deg, 20%, 50%, 0.75)',
      },
    },
  );
  const paints = [...svg.matchAll(/(?:fill|stroke)="([^"]+)"/gu)].map((match) => match[1]);
  assert.ok(paints.some((paint) => paint.includes('rgba(')));
  assert.ok(paints.some((paint) => paint.includes('hsl(')));
  assert.ok(paints.some((paint) => paint.includes('hsla(')));
  assert.ok(paints.every(isSafeSvgPaint));

  for (const safe of [
    'rgb(12, 34, 56)',
    'rgba(12, 34, 56, 50%)',
    'hsl(210deg, 60%, 45%)',
    'hsla(210deg, 20%, 50%, 0.75)',
    'var(--diagram-accent, rgba(12, 34, 56, 50%))',
    'CONTEXT-STROKE',
  ]) {
    assert.equal(isSafeSvgPaint(safe), true, safe);
  }

  for (const unsafe of [
    'url(https://example.com/paint.svg#x)',
    'url(#foreign-marker)',
    'var(--not-diagram, #fff)',
    'var(--diagram-accent, url(#foreign-marker))',
    'var(--diagram-accent, rgb(1, 2, 3)); stroke: red',
  ]) {
    assert.equal(isSafeSvgPaint(unsafe), false, unsafe);
  }
});

test('rejects unsafe callbacks and preserves the Mermaid source and following Markdown', async () => {
  const parser = new MDParser();
  const html = await parser.parse(u8(`Before

\`\`\`mermaid
flowchart LR
A --> B
click A call dangerous()
\`\`\`

After`));
  assert.match(html, /Before/);
  assert.match(html, /mermaid-diagram--error/);
  assert.match(html, /callbacks are not permitted/);
  assert.match(html, /click A call dangerous\(\)/);
  assert.match(html, /After/);
  assert.doesNotMatch(html, /<svg class="mermaid-diagram__svg"/);
});

test('directive screening rejects callback actions without rejecting ordinary label text', () => {
  for (const action of ['callback', 'call dangerous()', 'handleClick']) {
    const callback = renderDiagram(encoder.encode(`flowchart LR\nA --> B\nclick A ${action} "tip"`));
    assert.equal(callback.scene, undefined);
    assert.ok(callback.diagnostics.some((diagnostic) => diagnostic.message === 'callbacks are not permitted'));
  }

  for (const source of [
    'flowchart LR; click A callback',
    'flowchart LR; callback dangerous',
    'flowchart LR\nA --> B; click A call dangerous()',
    'flowchart LR\nA --> B; callback dangerous',
    'flowchart LR\nA --> B; click A "javascript:alert(1)"',
  ]) {
    const unsafe = renderDiagram(encoder.encode(source));
    assert.equal(unsafe.scene, undefined, source);
    assert.ok(unsafe.diagnostics.some((diagnostic) => diagnostic.severity === 'error'), source);
  }

  const label = renderDiagram(encoder.encode('flowchart LR\nA["javascript: guide"] --> B'));
  assert.ok(label.scene, label.diagnostics.map((diagnostic) => diagnostic.message).join(', '));
  assert.ok(label.scene.commands.some((command) => command.type === 'text' && command.text === 'javascript: guide'));

  for (const source of [
    'flowchart LR; A["safe; click A callback"] --> B',
    'flowchart LR\nA -->|safe; click A callback| B',
  ]) {
    const benign = renderDiagram(encoder.encode(source));
    assert.ok(benign.scene, `${source}: ${benign.diagnostics.map((diagnostic) => diagnostic.message).join(', ')}`);
    assert.equal(benign.diagnostics.some((diagnostic) => diagnostic.severity === 'error'), false);
  }

  const sequenceLabel = renderDiagram(encoder.encode('sequenceDiagram\nA->>B: continue; click is label text'));
  assert.ok(sequenceLabel.scene, sequenceLabel.diagnostics.map((diagnostic) => diagnostic.message).join(', '));
  assert.ok(sequenceLabel.scene.commands.some((command) =>
    command.type === 'text' && command.text === 'continue; click is label text'));
});

test('scene command limits fail closed instead of returning truncated geometry', () => {
  const source = encoder.encode('flowchart LR\nA[Start] --> B[Finish]');
  const result = renderDiagram(source, { maxCommands: 1 });
  assert.equal(result.scene, undefined);
  assert.ok(result.diagnostics.some((diagnostic) =>
    diagnostic.severity === 'error' && diagnostic.message === 'Diagram scene exceeds the 1-command limit'));
  assert.throws(() => renderDiagramToSvg(source, { maxCommands: 1 }), /1-command limit/u);
});

test('graph ranking has a deterministic work budget and fails closed', () => {
  const left = Array.from({ length: 160 }, (_, index) => `a${index}`).join(' & ');
  const right = Array.from({ length: 160 }, (_, index) => `b${index}`).join(' & ');
  const result = renderDiagram(encoder.encode(`flowchart LR\n${left} --> ${right}`));
  assert.equal(result.scene, undefined);
  assert.ok(result.diagnostics.some((diagnostic) =>
    diagnostic.severity === 'error' && diagnostic.message.includes('Graph ranking exceeds the')));
});

test('packet range and expansion budgets reject pathological work without partial scenes', () => {
  const oversized = renderDiagram(encoder.encode('packet-beta\n0-999999999: Huge'));
  assert.equal(oversized.scene, undefined);
  assert.ok(oversized.diagnostics.some((diagnostic) =>
    diagnostic.severity === 'error' && diagnostic.message.includes('Packet bit range exceeds the')));

  const overlapping = Array.from({ length: 17 }, (_, index) => `0-16383: Field ${index}`).join('\n');
  const expanded = renderDiagram(encoder.encode(`packet-beta\n${overlapping}`));
  assert.equal(expanded.scene, undefined);
  assert.ok(expanded.diagnostics.some((diagnostic) =>
    diagnostic.severity === 'error' && diagnostic.message.includes('Packet expansion exceeds the')));
});

test('renders a Mermaid fence inline and never consumes the following block', async () => {
  const html = await new MDParser().parse(u8(`## Diagram

\`\`\`mermaid
flowchart LR
A[Parse] --> B[Render]
\`\`\`

## Following heading`));
  assert.match(html, /data-diagram-kind="flowchart"/);
  assert.match(html, />Parse<\/text>/);
  assert.match(html, />Render<\/text>/);
  assert.match(html, /<h2>Following heading<\/h2>/);
});

test('canvas adapter executes the renderer-neutral scene', () => {
  const result = renderDiagram(encoder.encode('flowchart LR\nA[Parse] --> B[Render]'), { width: 640 });
  assert.ok(result.scene);
  const text: string[] = [];
  const target: Record<PropertyKey, unknown> = {
    globalAlpha: 1,
    lineWidth: 1,
    fillStyle: '',
    strokeStyle: '',
    font: '',
    textAlign: 'start',
    textBaseline: 'alphabetic',
    fillText(value: string) { text.push(value); },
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
  const height = drawDiagramSceneToCanvas(result.scene, context, { maxWidth: 320 });
  assert.ok(height > 0 && height <= result.scene.height);
  assert.ok(text.includes('Parse'));
  assert.ok(text.includes('Render'));
});

test('PDF renderer emits Mermaid diagrams as native vectors with searchable text', () => {
  const pdf = renderPDFFromBlocks(u8(`Before

\`\`\`mermaid
flowchart LR
A[Start] --> B[Finish]
\`\`\`

After`));
  const source = decoder.decode(pdf);
  assert.ok(source.startsWith('%PDF-1.7\n'));
  assert.match(source, /5374617274/); // Start
  assert.match(source, /46696E697368/); // Finish
  assert.match(source, /4166746572/); // After
  assert.match(source, /\sm\n|\sm\s/);
  assert.doesNotMatch(source, /\/Subtype \/Image/);
});

test('diagram runtime keeps the package dependency graph empty', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
    dependencies?: Record<string, string>;
  };
  assert.deepEqual(pkg.dependencies ?? {}, {});
});
