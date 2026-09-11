import { parseMathFormula, type MathNode, type ParsedMathFormula } from './parser';
import type {
  MathDiagnostic,
  MathFontFamily,
  MathRenderOptions,
  MathRenderResult,
  MathScene,
  MathSceneCommand,
} from './types';
import type { MathAtomClass } from './symbols';

interface BoxMetrics {
  readonly width: number;
  readonly ascent: number;
  readonly descent: number;
  readonly em: number;
  readonly atomClass: MathAtomClass;
}

interface MatrixMetrics extends BoxMetrics {
  readonly columnWidths: readonly number[];
  readonly rowAscents: readonly number[];
  readonly rowDescents: readonly number[];
  readonly columnGap: number;
  readonly rowGap: number;
  readonly contentWidth: number;
  readonly contentHeight: number;
  readonly leftWidth: number;
  readonly rightWidth: number;
  readonly delimiterSize: number;
}

class MathLayoutAbort extends Error {}

const MAX_FINITE_LAYOUT_VALUE = 1_000_000;

function clampInteger(value: number, fallback: number, hardMaximum: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(1, Math.min(hardMaximum, Math.floor(value)));
}

function resolveFontSize(value: number | undefined): number {
  if (!Number.isFinite(value)) return 16;
  return Math.max(6, Math.min(256, value ?? 16));
}

function isHexDigit(code: number): boolean {
  return (
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x46) ||
    (code >= 0x61 && code <= 0x66)
  );
}

/** Keep SVG paint values inert: no URL paints, variables, or attribute payloads. */
export function resolveMathColor(value: string | undefined): string {
  if (value === undefined || value === '' || value === 'currentColor') return 'currentColor';
  if (value === 'black' || value === 'white' || value === 'transparent') return value;
  if (value.charCodeAt(0) !== 0x23) return 'currentColor'; // #
  const digits = value.length - 1;
  if (digits !== 3 && digits !== 4 && digits !== 6 && digits !== 8) return 'currentColor';
  for (let index = 1; index < value.length; index++) {
    if (!isHexDigit(value.charCodeAt(index))) return 'currentColor';
  }
  return value;
}

function fallbackCharacterWidth(character: string, size: number, font: MathFontFamily): number {
  const codePoint = character.codePointAt(0) ?? 0;
  if (codePoint === 0x20) return size * 0.25;
  if (font === 'mono') return size * 0.6;
  if (codePoint >= 0x30 && codePoint <= 0x39) return size * 0.55;
  if (codePoint >= 0x41 && codePoint <= 0x5a) return size * 0.66;
  if (codePoint >= 0x61 && codePoint <= 0x7a) return size * 0.52;
  if (
    codePoint === 0x28 || codePoint === 0x29 || codePoint === 0x5b || codePoint === 0x5d ||
    codePoint === 0x7b || codePoint === 0x7d || codePoint === 0x7c
  ) return size * 0.38;
  if (codePoint === 0x2c || codePoint === 0x2e || codePoint === 0x3a || codePoint === 0x3b) {
    return size * 0.28;
  }
  if (codePoint >= 0x370 && codePoint <= 0x3ff) return size * 0.58;
  if (codePoint >= 0x2190 && codePoint <= 0x22ff) return size * 0.72;
  if (codePoint > 0xffff) return size;
  return size * 0.58;
}

function fallbackTextWidth(text: string, size: number, font: MathFontFamily): number {
  let width = 0;
  for (const character of text) width += fallbackCharacterWidth(character, size, font);
  if (font === 'bold' || font === 'boldItalic') width *= 1.025;
  return width;
}

function interAtomSpacing(previous: MathAtomClass | null, next: MathAtomClass, em: number): number {
  if (previous === null || previous === 'open' || next === 'close' || next === 'punctuation') return 0;
  if (previous === 'relation' || next === 'relation') return em * (5 / 18);
  if (previous === 'binary' || next === 'binary') {
    if (previous === 'binary' && next === 'binary') return 0;
    return em * (2 / 9);
  }
  if (previous === 'punctuation') return em / 6;
  if (previous === 'operator') return em / 6;
  return 0;
}

function isFiniteLayoutValue(value: number): boolean {
  return Number.isFinite(value) && Math.abs(value) <= MAX_FINITE_LAYOUT_VALUE;
}

class MathSceneBuilder {
  private readonly parsed: ParsedMathFormula;
  private readonly fontSize: number;
  private readonly color: string;
  private readonly maxCommands: number;
  private readonly diagnostics: MathDiagnostic[];
  private readonly commands: MathSceneCommand[] = [];
  private readonly metrics: Array<BoxMetrics | undefined>;
  private readonly measureTextOption: MathRenderOptions['measureText'];
  private measureWarningEmitted = false;

  constructor(parsed: ParsedMathFormula, options: MathRenderOptions, diagnostics: MathDiagnostic[]) {
    this.parsed = parsed;
    this.fontSize = resolveFontSize(options.fontSize);
    this.color = resolveMathColor(options.color);
    this.maxCommands = clampInteger(options.maxCommands ?? 16_384, 16_384, 131_072);
    this.diagnostics = diagnostics;
    this.metrics = new Array(parsed.nodes.length);
    this.measureTextOption = options.measureText;
  }

  build(display: boolean): MathScene {
    const root = this.measure(this.parsed.root);
    const ascent = Math.max(this.fontSize * 0.05, root.ascent);
    const descent = Math.max(this.fontSize * 0.05, root.descent);
    const width = Math.max(0.01, root.width);
    const height = ascent + descent;
    this.paint(this.parsed.root, 0, ascent);
    return {
      abiVersion: 1,
      experimental: true,
      display,
      width,
      height,
      baseline: ascent,
      ascent,
      descent,
      commands: this.commands,
      diagnostics: this.diagnostics,
    };
  }

  private node(index: number): MathNode {
    const node = this.parsed.nodes[index];
    if (!node) throw new MathLayoutAbort('Math arena contains an invalid node reference');
    return node;
  }

  private measureText(text: string, size: number, font: MathFontFamily): number {
    if (this.measureTextOption) {
      try {
        const measured = this.measureTextOption(text, size, font);
        if (isFiniteLayoutValue(measured) && measured >= 0) return measured;
      } catch {
        // Fall through to deterministic metrics.
      }
      if (!this.measureWarningEmitted) {
        this.measureWarningEmitted = true;
        this.diagnostics.push({
          severity: 'warning',
          message: 'Invalid custom math text measurement; deterministic fallback metrics were used',
          offset: 0,
          length: 0,
        });
      }
    }
    return fallbackTextWidth(text, size, font);
  }

  private delimiterMetrics(text: string, size: number): BoxMetrics {
    if (text === '.') return { width: 0, ascent: 0, descent: 0, em: size, atomClass: 'ordinary' };
    return {
      width: this.measureText(text, size, 'symbol'),
      ascent: size * 0.82,
      descent: size * 0.18,
      em: size,
      atomClass: 'ordinary',
    };
  }

  private measure(index: number): BoxMetrics {
    const cached = this.metrics[index];
    if (cached) return cached;
    const node = this.node(index);
    let result: BoxMetrics;

    if (node.kind === 'glyph') {
      const size = this.fontSize * node.scale;
      result = {
        width: this.measureText(node.text, size, node.font),
        ascent: size * 0.78,
        descent: size * 0.22,
        em: size,
        atomClass: node.atomClass,
      };
    } else if (node.kind === 'space') {
      const size = this.fontSize * node.scale;
      result = {
        width: size * node.em,
        ascent: 0,
        descent: 0,
        em: size,
        atomClass: node.atomClass,
      };
    } else if (node.kind === 'row') {
      let width = 0;
      let ascent = 0;
      let descent = 0;
      let previous: MathAtomClass | null = null;
      for (const childIndex of node.children) {
        const childNode = this.node(childIndex);
        const child = this.measure(childIndex);
        if (childNode.kind === 'space') {
          width = Math.max(0, width + child.width);
          continue;
        }
        width += interAtomSpacing(previous, child.atomClass, Math.min(child.em, this.fontSize * node.scale));
        width += child.width;
        ascent = Math.max(ascent, child.ascent);
        descent = Math.max(descent, child.descent);
        previous = child.atomClass;
      }
      const em = this.fontSize * node.scale;
      result = {
        width,
        ascent: Math.max(ascent, node.children.length === 0 ? em * 0.05 : 0),
        descent: Math.max(descent, node.children.length === 0 ? em * 0.05 : 0),
        em,
        atomClass: node.atomClass,
      };
    } else if (node.kind === 'fraction') {
      const numerator = this.measure(node.numerator);
      const denominator = this.measure(node.denominator);
      const size = this.fontSize * node.scale;
      const padding = size * 0.18;
      const gap = size * 0.14;
      const ruleWidth = node.rule ? Math.max(0.65, size * 0.052) : 0;
      const axis = -size * 0.12;
      const numeratorBaseline = axis - gap - ruleWidth / 2 - numerator.descent;
      const denominatorBaseline = axis + gap + ruleWidth / 2 + denominator.ascent;
      result = {
        width: Math.max(numerator.width, denominator.width) + padding * 2,
        ascent: Math.max(-numeratorBaseline + numerator.ascent, -axis + ruleWidth / 2),
        descent: Math.max(denominatorBaseline + denominator.descent, axis + ruleWidth / 2),
        em: size,
        atomClass: node.atomClass,
      };
    } else if (node.kind === 'radical') {
      const body = this.measure(node.body);
      const indexMetrics = node.index === undefined ? undefined : this.measure(node.index);
      const size = this.fontSize * node.scale;
      const rootWidth = Math.max(size * 0.62, size * 0.3 + (indexMetrics?.width ?? 0) * 0.62);
      const topPadding = size * 0.1;
      result = {
        width: rootWidth + body.width + size * 0.08,
        ascent: Math.max(body.ascent + topPadding, indexMetrics ? indexMetrics.ascent + size * 0.42 : 0),
        descent: Math.max(body.descent, size * 0.1),
        em: size,
        atomClass: node.atomClass,
      };
    } else if (node.kind === 'script') {
      const base = this.measure(node.base);
      const superscript = node.superscript === undefined ? undefined : this.measure(node.superscript);
      const subscript = node.subscript === undefined ? undefined : this.measure(node.subscript);
      const size = this.fontSize * node.scale;
      let superscriptBaseline = superscript ? Math.min(-size * 0.5, -size * 0.12 - superscript.descent) : 0;
      let subscriptBaseline = subscript ? Math.max(size * 0.3, base.descent * 0.55 + subscript.ascent * 0.25) : 0;
      if (superscript && subscript) {
        const gap = (subscriptBaseline - subscript.ascent) - (superscriptBaseline + superscript.descent);
        const required = size * 0.16;
        if (gap < required) {
          const adjustment = (required - gap) / 2;
          superscriptBaseline -= adjustment;
          subscriptBaseline += adjustment;
        }
      }
      result = {
        width: base.width + (superscript || subscript ? size * 0.08 + Math.max(superscript?.width ?? 0, subscript?.width ?? 0) : 0),
        ascent: Math.max(base.ascent, superscript ? -superscriptBaseline + superscript.ascent : 0),
        descent: Math.max(base.descent, subscript ? subscriptBaseline + subscript.descent : 0),
        em: size,
        atomClass: node.atomClass,
      };
    } else if (node.kind === 'delimited') {
      const body = this.measure(node.body);
      const size = this.fontSize * node.scale;
      const delimiterSize = Math.max(size, (body.ascent + body.descent) * 1.08);
      const left = this.delimiterMetrics(node.left, delimiterSize);
      const right = this.delimiterMetrics(node.right, delimiterSize);
      result = {
        width: left.width + body.width + right.width,
        ascent: Math.max(body.ascent, left.ascent, right.ascent),
        descent: Math.max(body.descent, left.descent, right.descent),
        em: size,
        atomClass: node.atomClass,
      };
    } else {
      result = this.measureMatrix(node);
    }

    if (![result.width, result.ascent, result.descent, result.em].every(isFiniteLayoutValue)) {
      throw new MathLayoutAbort('Math layout produced a non-finite or excessive dimension');
    }
    this.metrics[index] = result;
    return result;
  }

  private measureMatrix(node: Extract<MathNode, { kind: 'matrix' }>): MatrixMetrics {
    const size = this.fontSize * node.scale;
    let columnCount = 1;
    for (const row of node.rows) columnCount = Math.max(columnCount, row.length);
    const columnWidths = new Array<number>(columnCount).fill(0);
    const rowAscents: number[] = [];
    const rowDescents: number[] = [];
    for (const row of node.rows) {
      let ascent = size * 0.3;
      let descent = size * 0.2;
      for (let column = 0; column < row.length; column++) {
        const cell = this.measure(row[column]);
        columnWidths[column] = Math.max(columnWidths[column], cell.width);
        ascent = Math.max(ascent, cell.ascent);
        descent = Math.max(descent, cell.descent);
      }
      rowAscents.push(ascent);
      rowDescents.push(descent);
    }
    if (rowAscents.length === 0) {
      rowAscents.push(size * 0.3);
      rowDescents.push(size * 0.2);
    }
    const columnGap = size * 0.8;
    const rowGap = size * 0.42;
    const contentWidth = columnWidths.reduce((total, width) => total + width, 0) + columnGap * (columnCount - 1);
    const contentHeight = rowAscents.reduce((total, ascent, index) => total + ascent + rowDescents[index], 0) +
      rowGap * Math.max(0, rowAscents.length - 1);
    const delimiterSize = Math.max(size, contentHeight * 1.06);
    const leftWidth = this.delimiterMetrics(node.left, delimiterSize).width;
    const rightWidth = this.delimiterMetrics(node.right, delimiterSize).width;
    return {
      width: leftWidth + contentWidth + rightWidth,
      ascent: contentHeight / 2 + size * 0.06,
      descent: Math.max(0, contentHeight / 2 - size * 0.06),
      em: size,
      atomClass: node.atomClass,
      columnWidths,
      rowAscents,
      rowDescents,
      columnGap,
      rowGap,
      contentWidth,
      contentHeight,
      leftWidth,
      rightWidth,
      delimiterSize,
    };
  }

  private addCommand(command: MathSceneCommand): void {
    if (this.commands.length >= this.maxCommands) {
      throw new MathLayoutAbort(`Math scene exceeds the ${this.maxCommands}-command limit`);
    }
    this.commands.push(command);
  }

  private paint(index: number, x: number, baseline: number): void {
    const node = this.node(index);
    const metrics = this.measure(index);
    if (node.kind === 'glyph') {
      if (!node.text) return;
      this.addCommand({
        type: 'text',
        x,
        y: baseline,
        text: node.text,
        size: this.fontSize * node.scale,
        font: node.font,
        color: this.color,
        sourceStart: node.sourceStart,
        sourceEnd: node.sourceEnd,
      });
      return;
    }
    if (node.kind === 'space') return;
    if (node.kind === 'row') {
      let cursor = x;
      let previous: MathAtomClass | null = null;
      for (const childIndex of node.children) {
        const childNode = this.node(childIndex);
        const child = this.measure(childIndex);
        if (childNode.kind === 'space') {
          cursor = Math.max(x, cursor + child.width);
          continue;
        }
        cursor += interAtomSpacing(previous, child.atomClass, Math.min(child.em, this.fontSize * node.scale));
        this.paint(childIndex, cursor, baseline);
        cursor += child.width;
        previous = child.atomClass;
      }
      return;
    }
    if (node.kind === 'fraction') {
      const numerator = this.measure(node.numerator);
      const denominator = this.measure(node.denominator);
      const size = this.fontSize * node.scale;
      const padding = size * 0.18;
      const gap = size * 0.14;
      const ruleWidth = node.rule ? Math.max(0.65, size * 0.052) : 0;
      const axis = baseline - size * 0.12;
      const numeratorBaseline = axis - gap - ruleWidth / 2 - numerator.descent;
      const denominatorBaseline = axis + gap + ruleWidth / 2 + denominator.ascent;
      this.paint(node.numerator, x + (metrics.width - numerator.width) / 2, numeratorBaseline);
      if (node.rule) {
        this.addCommand({
          type: 'line',
          x1: x + padding * 0.45,
          y1: axis,
          x2: x + metrics.width - padding * 0.45,
          y2: axis,
          width: ruleWidth,
          color: this.color,
        });
      }
      this.paint(node.denominator, x + (metrics.width - denominator.width) / 2, denominatorBaseline);
      return;
    }
    if (node.kind === 'radical') {
      const body = this.measure(node.body);
      const indexMetrics = node.index === undefined ? undefined : this.measure(node.index);
      const size = this.fontSize * node.scale;
      const rootWidth = Math.max(size * 0.62, size * 0.3 + (indexMetrics?.width ?? 0) * 0.62);
      const bodyX = x + rootWidth;
      const top = baseline - body.ascent - size * 0.08;
      const stroke = Math.max(0.65, size * 0.052);
      this.addCommand({
        type: 'polyline',
        points: [
          { x: x + size * 0.03, y: baseline - size * 0.02 },
          { x: x + rootWidth * 0.28, y: baseline + Math.min(size * 0.16, body.descent * 0.8) },
          { x: x + rootWidth * 0.62, y: top },
          { x: bodyX + body.width + size * 0.06, y: top },
        ],
        width: stroke,
        color: this.color,
      });
      if (node.index !== undefined && indexMetrics) {
        this.paint(node.index, x, top + size * 0.08);
      }
      this.paint(node.body, bodyX, baseline);
      return;
    }
    if (node.kind === 'script') {
      const base = this.measure(node.base);
      const superscript = node.superscript === undefined ? undefined : this.measure(node.superscript);
      const subscript = node.subscript === undefined ? undefined : this.measure(node.subscript);
      const size = this.fontSize * node.scale;
      let superscriptBaseline = superscript ? Math.min(-size * 0.5, -size * 0.12 - superscript.descent) : 0;
      let subscriptBaseline = subscript ? Math.max(size * 0.3, base.descent * 0.55 + subscript.ascent * 0.25) : 0;
      if (superscript && subscript) {
        const gap = (subscriptBaseline - subscript.ascent) - (superscriptBaseline + superscript.descent);
        const required = size * 0.16;
        if (gap < required) {
          const adjustment = (required - gap) / 2;
          superscriptBaseline -= adjustment;
          subscriptBaseline += adjustment;
        }
      }
      this.paint(node.base, x, baseline);
      const scriptX = x + base.width + size * 0.08;
      if (node.superscript !== undefined) this.paint(node.superscript, scriptX, baseline + superscriptBaseline);
      if (node.subscript !== undefined) this.paint(node.subscript, scriptX, baseline + subscriptBaseline);
      return;
    }
    if (node.kind === 'delimited') {
      const body = this.measure(node.body);
      const size = this.fontSize * node.scale;
      const delimiterSize = Math.max(size, (body.ascent + body.descent) * 1.08);
      const left = this.delimiterMetrics(node.left, delimiterSize);
      const right = this.delimiterMetrics(node.right, delimiterSize);
      const bodyCenter = (body.descent - body.ascent) / 2;
      const paintDelimiter = (text: string, dx: number, delimiter: BoxMetrics): void => {
        if (text === '.') return;
        const delimiterCenter = (delimiter.descent - delimiter.ascent) / 2;
        this.addCommand({
          type: 'text', x: dx, y: baseline + bodyCenter - delimiterCenter, text,
          size: delimiterSize, font: 'symbol', color: this.color,
        });
      };
      paintDelimiter(node.left, x, left);
      this.paint(node.body, x + left.width, baseline);
      paintDelimiter(node.right, x + left.width + body.width, right);
      return;
    }
    this.paintMatrix(index, node, x, baseline);
  }

  private paintMatrix(
    index: number,
    node: Extract<MathNode, { kind: 'matrix' }>,
    x: number,
    baseline: number,
  ): void {
    const matrix = this.measure(index) as MatrixMetrics;
    const left = this.delimiterMetrics(node.left, matrix.delimiterSize);
    const right = this.delimiterMetrics(node.right, matrix.delimiterSize);
    const bodyCenter = (matrix.descent - matrix.ascent) / 2;
    const delimiterBaseline = (delimiter: BoxMetrics): number =>
      baseline + bodyCenter - (delimiter.descent - delimiter.ascent) / 2;

    if (node.left !== '.') {
      this.addCommand({
        type: 'text', x, y: delimiterBaseline(left), text: node.left,
        size: matrix.delimiterSize, font: 'symbol', color: this.color,
      });
    }

    const contentX = x + matrix.leftWidth;
    let rowTop = baseline - matrix.contentHeight / 2;
    for (let rowIndex = 0; rowIndex < matrix.rowAscents.length; rowIndex++) {
      const row = node.rows[rowIndex] ?? [];
      const rowBaseline = rowTop + matrix.rowAscents[rowIndex];
      let columnX = contentX;
      for (let column = 0; column < matrix.columnWidths.length; column++) {
        const cellIndex = row[column];
        if (cellIndex !== undefined) {
          const cell = this.measure(cellIndex);
          this.paint(cellIndex, columnX + (matrix.columnWidths[column] - cell.width) / 2, rowBaseline);
        }
        columnX += matrix.columnWidths[column] + matrix.columnGap;
      }
      rowTop += matrix.rowAscents[rowIndex] + matrix.rowDescents[rowIndex] + matrix.rowGap;
    }

    if (node.right !== '.') {
      this.addCommand({
        type: 'text', x: contentX + matrix.contentWidth, y: delimiterBaseline(right), text: node.right,
        size: matrix.delimiterSize, font: 'symbol', color: this.color,
      });
    }
  }
}

export function buildMathScene(source: Uint8Array, options: MathRenderOptions = {}): MathRenderResult {
  const parsed = parseMathFormula(source, options);
  const diagnostics = [...parsed.diagnostics];
  if (!('nodes' in parsed)) return { diagnostics };

  try {
    const scene = new MathSceneBuilder(parsed, options, diagnostics).build(options.display === true);
    return { scene, diagnostics };
  } catch (error) {
    diagnostics.push({
      severity: 'error',
      message: error instanceof Error ? error.message : 'Math layout failed',
      offset: 0,
      length: source.length,
    });
    return { diagnostics };
  }
}
