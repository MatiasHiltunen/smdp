import type { MathDiagnostic, MathFontFamily } from './types';
import {
  DELIMITER_COMMANDS,
  MATH_SYMBOLS,
  NAMED_OPERATORS,
  type MathAtomClass,
} from './symbols';

export type MathNode =
  | {
      readonly kind: 'glyph';
      readonly text: string;
      readonly font: MathFontFamily;
      readonly scale: number;
      readonly atomClass: MathAtomClass;
      readonly sourceStart: number;
      readonly sourceEnd: number;
    }
  | {
      readonly kind: 'space';
      readonly em: number;
      readonly scale: number;
      readonly atomClass: 'ordinary';
    }
  | {
      readonly kind: 'row';
      readonly children: readonly number[];
      readonly scale: number;
      readonly atomClass: 'inner';
    }
  | {
      readonly kind: 'fraction';
      readonly numerator: number;
      readonly denominator: number;
      readonly rule: boolean;
      readonly scale: number;
      readonly atomClass: 'inner';
    }
  | {
      readonly kind: 'radical';
      readonly body: number;
      readonly index?: number;
      readonly scale: number;
      readonly atomClass: 'ordinary';
    }
  | {
      readonly kind: 'script';
      readonly base: number;
      readonly superscript?: number;
      readonly subscript?: number;
      readonly scale: number;
      readonly atomClass: MathAtomClass;
    }
  | {
      readonly kind: 'delimited';
      readonly body: number;
      readonly left: string;
      readonly right: string;
      readonly scale: number;
      readonly atomClass: 'inner';
    }
  | {
      readonly kind: 'matrix';
      readonly rows: readonly (readonly number[])[];
      readonly left: string;
      readonly right: string;
      readonly scale: number;
      readonly atomClass: 'inner';
    };

export interface ParsedMathFormula {
  readonly source: Uint8Array;
  readonly nodes: readonly MathNode[];
  readonly root: number;
  readonly diagnostics: readonly MathDiagnostic[];
}

interface ParseStyle {
  readonly font: MathFontFamily;
  readonly scale: number;
}

interface SequenceStop {
  readonly byte?: number;
  readonly rightDelimiter?: boolean;
  readonly matrixEnvironment?: string;
}

interface MatrixTerminator {
  readonly kind: 'cell' | 'row' | 'end';
  readonly length: number;
}

class MathParseAbort extends Error {}

class MathArena {
  readonly nodes: MathNode[] = [];
  private readonly maxNodes: number;

  constructor(maxNodes: number) {
    this.maxNodes = maxNodes;
  }

  add(node: MathNode): number {
    if (this.nodes.length >= this.maxNodes) {
      throw new MathParseAbort(`Math expression exceeds the ${this.maxNodes}-node limit`);
    }
    this.nodes.push(node);
    return this.nodes.length - 1;
  }
}

const TD = new TextDecoder();
const EMPTY = new Uint8Array(0);

function isAsciiAlpha(byte: number): boolean {
  const lower = byte | 0x20;
  return lower >= 0x61 && lower <= 0x7a;
}

function isAsciiSpace(byte: number): boolean {
  return byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d || byte === 0x0c;
}

function utf8CharacterEnd(source: Uint8Array, start: number, end: number): number {
  const first = source[start];
  let length = 1;
  if ((first & 0xe0) === 0xc0) length = 2;
  else if ((first & 0xf0) === 0xe0) length = 3;
  else if ((first & 0xf8) === 0xf0) length = 4;
  if (start + length > end) return Math.min(start + 1, end);
  for (let index = start + 1; index < start + length; index++) {
    if ((source[index] & 0xc0) !== 0x80) return index;
  }
  return start + length;
}

function literalAtomClass(text: string): MathAtomClass {
  if (text === '+' || text === '\u2212' || text === '*' || text === '\u2217' || text === '/') return 'binary';
  if (text === '=' || text === '<' || text === '>') return 'relation';
  if (text === '(' || text === '[' || text === '{') return 'open';
  if (text === ')' || text === ']' || text === '}') return 'close';
  if (text === ',' || text === ';' || text === ':') return 'punctuation';
  return 'ordinary';
}

function displayLiteral(byte: number): string {
  if (byte === 0x2d) return '\u2212';
  if (byte === 0x2a) return '\u2217';
  return String.fromCharCode(byte);
}

function clampInteger(value: number, fallback: number, hardMaximum: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(1, Math.min(hardMaximum, Math.floor(value)));
}

export function resolveMathParserLimits(options: {
  readonly maxSourceBytes?: number;
  readonly maxNodes?: number;
  readonly maxDepth?: number;
}): { maxSourceBytes: number; maxNodes: number; maxDepth: number } {
  return {
    maxSourceBytes: clampInteger(options.maxSourceBytes ?? 64 * 1024, 64 * 1024, 1024 * 1024),
    maxNodes: clampInteger(options.maxNodes ?? 8_192, 8_192, 65_536),
    maxDepth: clampInteger(options.maxDepth ?? 64, 64, 256),
  };
}

class MathParser {
  private readonly source: Uint8Array;
  private readonly end: number;
  private readonly arena: MathArena;
  private readonly diagnostics: MathDiagnostic[];
  private readonly maxDepth: number;
  private pos = 0;

  constructor(
    source: Uint8Array,
    arena: MathArena,
    diagnostics: MathDiagnostic[],
    maxDepth: number,
  ) {
    this.source = source;
    this.end = source.length;
    this.arena = arena;
    this.diagnostics = diagnostics;
    this.maxDepth = maxDepth;
  }

  parse(): number {
    return this.parseSequence({ font: 'italic', scale: 1 }, 0);
  }

  private diagnostic(
    severity: 'warning' | 'error',
    message: string,
    offset: number,
    length = 1,
  ): void {
    this.diagnostics.push({
      severity,
      message,
      offset: Math.max(0, Math.min(this.end, offset)),
      length: Math.max(0, Math.min(this.end - Math.max(0, offset), length)),
    });
  }

  private checkDepth(depth: number): void {
    if (depth <= this.maxDepth) return;
    throw new MathParseAbort(`Math expression exceeds the ${this.maxDepth}-level nesting limit`);
  }

  private addRow(children: readonly number[], style: ParseStyle): number {
    return this.arena.add({ kind: 'row', children: [...children], scale: style.scale, atomClass: 'inner' });
  }

  private parseSequence(style: ParseStyle, depth: number, stop: SequenceStop = {}): number {
    this.checkDepth(depth);
    const children: number[] = [];
    while (this.pos < this.end && !this.shouldStop(stop)) {
      const byte = this.source[this.pos];
      if (isAsciiSpace(byte)) {
        this.pos++;
        continue;
      }
      if (byte === 0x25) { // % comment
        this.skipComment();
        continue;
      }
      const before = this.pos;
      const atom = this.parseAtomWithScripts(style, depth);
      if (atom !== null) children.push(atom);
      if (this.pos <= before) this.pos++;
    }
    return this.addRow(children, style);
  }

  private shouldStop(stop: SequenceStop): boolean {
    if (this.pos >= this.end) return true;
    if (stop.byte !== undefined && this.source[this.pos] === stop.byte) return true;
    if (stop.rightDelimiter && this.controlWordAt(this.pos, 'right')) return true;
    return stop.matrixEnvironment !== undefined && this.matrixTerminator(stop.matrixEnvironment) !== null;
  }

  private skipComment(): void {
    while (this.pos < this.end && this.source[this.pos] !== 0x0a && this.source[this.pos] !== 0x0d) this.pos++;
  }

  private skipSpaces(): void {
    while (this.pos < this.end && isAsciiSpace(this.source[this.pos])) this.pos++;
  }

  private parseAtomWithScripts(style: ParseStyle, depth: number): number | null {
    const base = this.parseAtom(style, depth);
    if (base === null) return null;

    let superscript: number | undefined;
    let subscript: number | undefined;
    for (;;) {
      this.skipSpaces();
      const marker = this.source[this.pos];
      if (marker !== 0x5e && marker !== 0x5f) break; // ^ or _
      const markerOffset = this.pos++;
      const scriptStyle: ParseStyle = { font: style.font, scale: style.scale * 0.7 };
      const argument = this.parseScriptArgument(scriptStyle, depth + 1, markerOffset);
      if (marker === 0x5e) {
        if (superscript !== undefined) {
          this.diagnostic('error', 'Repeated superscript', markerOffset);
        } else {
          superscript = argument;
        }
      } else if (subscript !== undefined) {
        this.diagnostic('error', 'Repeated subscript', markerOffset);
      } else {
        subscript = argument;
      }
    }

    if (superscript === undefined && subscript === undefined) return base;
    const baseNode = this.arena.nodes[base];
    return this.arena.add({
      kind: 'script',
      base,
      ...(superscript === undefined ? {} : { superscript }),
      ...(subscript === undefined ? {} : { subscript }),
      scale: style.scale,
      atomClass: baseNode.atomClass,
    });
  }

  private parseScriptArgument(style: ParseStyle, depth: number, markerOffset: number): number {
    this.checkDepth(depth);
    this.skipSpaces();
    if (this.pos >= this.end) {
      this.diagnostic('error', 'Missing script argument', markerOffset);
      return this.addRow([], style);
    }
    if (this.source[this.pos] === 0x7b) return this.parseRequiredGroup(style, depth, 'script');
    return this.parseAtom(style, depth) ?? this.addRow([], style);
  }

  private parseAtom(style: ParseStyle, depth: number): number | null {
    if (this.pos >= this.end) return null;
    const start = this.pos;
    const byte = this.source[this.pos];

    if (byte === 0x7b) return this.parseRequiredGroup(style, depth + 1, 'group');
    if (byte === 0x7d) {
      this.diagnostic('error', 'Stray closing brace', start);
      this.pos++;
      return this.addGlyph('}', style, 'close', start, this.pos);
    }
    if (byte === 0x5e || byte === 0x5f) {
      this.diagnostic('error', `Stray ${byte === 0x5e ? 'superscript' : 'subscript'} marker`, start);
      this.pos++;
      return this.addGlyph(String.fromCharCode(byte), { ...style, font: 'mono' }, 'ordinary', start, this.pos);
    }
    if (byte === 0x5c) return this.parseCommand(style, depth);

    if (byte < 0x80) {
      this.pos++;
      const text = displayLiteral(byte);
      const font: MathFontFamily = isAsciiAlpha(byte) ? style.font : 'roman';
      return this.addGlyph(text, { ...style, font }, literalAtomClass(text), start, this.pos);
    }

    this.pos = utf8CharacterEnd(this.source, this.pos, this.end);
    const text = TD.decode(this.source.subarray(start, this.pos));
    return this.addGlyph(text, { ...style, font: 'symbol' }, 'ordinary', start, this.pos);
  }

  private addGlyph(
    text: string,
    style: ParseStyle,
    atomClass: MathAtomClass,
    sourceStart: number,
    sourceEnd: number,
    scaleMultiplier = 1,
  ): number {
    return this.arena.add({
      kind: 'glyph',
      text,
      font: style.font,
      scale: style.scale * scaleMultiplier,
      atomClass,
      sourceStart,
      sourceEnd,
    });
  }

  private parseCommand(style: ParseStyle, depth: number): number {
    const slash = this.pos++;
    if (this.pos >= this.end) {
      return this.addGlyph('\\', { ...style, font: 'mono' }, 'ordinary', slash, this.pos);
    }

    if (!isAsciiAlpha(this.source[this.pos])) {
      const byte = this.source[this.pos++];
      const spacing = byte === 0x2c ? 1 / 6 : byte === 0x3a ? 2 / 9 : byte === 0x3b ? 5 / 18 :
        byte === 0x21 ? -1 / 6 : byte === 0x20 ? 1 / 3 : undefined;
      if (spacing !== undefined) {
        return this.arena.add({ kind: 'space', em: spacing, scale: style.scale, atomClass: 'ordinary' });
      }
      if (byte === 0x5c) {
        this.diagnostic('warning', 'Line break is only meaningful inside a matrix environment', slash, 2);
        return this.arena.add({ kind: 'space', em: 0, scale: style.scale, atomClass: 'ordinary' });
      }
      const text = displayLiteral(byte);
      return this.addGlyph(text, { ...style, font: 'roman' }, literalAtomClass(text), slash, this.pos);
    }

    const nameStart = this.pos;
    while (this.pos < this.end && isAsciiAlpha(this.source[this.pos])) this.pos++;
    const nameEnd = this.pos;
    const name = TD.decode(this.source.subarray(nameStart, nameEnd));

    const symbol = MATH_SYMBOLS[name];
    if (symbol) {
      return this.addGlyph(
        symbol.text,
        { ...style, font: symbol.font ?? style.font },
        symbol.atomClass,
        slash,
        nameEnd,
        symbol.scale ?? 1,
      );
    }

    if (NAMED_OPERATORS.has(name)) {
      return this.addGlyph(name, { ...style, font: 'roman' }, 'operator', slash, nameEnd);
    }

    if (name === 'frac' || name === 'dfrac' || name === 'tfrac') {
      const numerator = this.parseRequiredGroup({ ...style, scale: style.scale * 0.82 }, depth + 1, `\\${name}`);
      const denominator = this.parseRequiredGroup({ ...style, scale: style.scale * 0.82 }, depth + 1, `\\${name}`);
      return this.arena.add({
        kind: 'fraction', numerator, denominator, rule: true, scale: style.scale, atomClass: 'inner',
      });
    }

    if (name === 'binom' || name === 'dbinom' || name === 'tbinom') {
      const numerator = this.parseRequiredGroup({ ...style, scale: style.scale * 0.82 }, depth + 1, `\\${name}`);
      const denominator = this.parseRequiredGroup({ ...style, scale: style.scale * 0.82 }, depth + 1, `\\${name}`);
      const fraction = this.arena.add({
        kind: 'fraction', numerator, denominator, rule: false, scale: style.scale, atomClass: 'inner',
      });
      return this.arena.add({
        kind: 'delimited', body: fraction, left: '(', right: ')', scale: style.scale, atomClass: 'inner',
      });
    }

    if (name === 'sqrt') {
      this.skipSpaces();
      let index: number | undefined;
      if (this.source[this.pos] === 0x5b) {
        const open = this.pos++;
        index = this.parseSequence({ ...style, scale: style.scale * 0.48 }, depth + 1, { byte: 0x5d });
        if (this.source[this.pos] === 0x5d) this.pos++;
        else this.diagnostic('error', 'Unclosed optional root index', open, this.pos - open);
      }
      const body = this.parseRequiredGroup(style, depth + 1, '\\sqrt');
      return this.arena.add({
        kind: 'radical', body, ...(index === undefined ? {} : { index }), scale: style.scale, atomClass: 'ordinary',
      });
    }

    if (name === 'text' || name === 'operatorname') {
      const bounds = this.readRawRequiredGroup(`\\${name}`, slash);
      if (!bounds) return this.addGlyph(`\\${name}`, { ...style, font: 'mono' }, 'ordinary', slash, nameEnd);
      const text = this.decodeText(bounds.start, bounds.end);
      return this.addGlyph(
        text,
        { ...style, font: 'roman' },
        name === 'operatorname' ? 'operator' : 'ordinary',
        bounds.start,
        bounds.end,
      );
    }

    const font = this.fontCommand(name, style.font);
    if (font !== null) {
      return this.parseRequiredGroup({ ...style, font }, depth + 1, `\\${name}`);
    }

    if (name === 'left') return this.parseDelimited(style, depth + 1, slash);
    if (name === 'right') {
      this.diagnostic('error', 'Stray \\right delimiter', slash, nameEnd - slash);
      const delimiter = this.readDelimiter();
      return this.addGlyph(delimiter || '.', { ...style, font: 'symbol' }, 'close', slash, this.pos);
    }

    if (name === 'quad' || name === 'qquad' || name === 'enspace' || name === 'thinspace') {
      const em = name === 'qquad' ? 2 : name === 'quad' ? 1 : name === 'enspace' ? 0.5 : 1 / 6;
      return this.arena.add({ kind: 'space', em, scale: style.scale, atomClass: 'ordinary' });
    }

    if (name === 'begin') {
      const environmentBounds = this.readRawRequiredGroup('\\begin', slash);
      if (!environmentBounds) return this.addGlyph('\\begin', { ...style, font: 'mono' }, 'ordinary', slash, nameEnd);
      const environment = TD.decode(this.source.subarray(environmentBounds.start, environmentBounds.end)).trim();
      const delimiters = this.matrixDelimiters(environment);
      if (delimiters) return this.parseMatrix(environment, delimiters.left, delimiters.right, style, depth + 1, slash);
      this.diagnostic('warning', `Unsupported math environment: ${environment}`, slash, this.pos - slash);
      return this.addGlyph(`\\begin{${environment}}`, { ...style, font: 'mono' }, 'ordinary', slash, this.pos);
    }

    if (name === 'limits' || name === 'nolimits') {
      this.diagnostic('warning', `\\${name} placement is approximated`, slash, nameEnd - slash);
      return this.arena.add({ kind: 'space', em: 0, scale: style.scale, atomClass: 'ordinary' });
    }

    this.diagnostic('warning', `Unsupported math command: \\${name}`, slash, nameEnd - slash);
    return this.addGlyph(`\\${name}`, { ...style, font: 'mono' }, 'ordinary', slash, nameEnd);
  }

  private fontCommand(name: string, current: MathFontFamily): MathFontFamily | null {
    if (name === 'mathrm' || name === 'mathsf') return 'roman';
    if (name === 'mathbf' || name === 'boldsymbol' || name === 'mathbb') return 'bold';
    if (name === 'mathit' || name === 'mathnormal' || name === 'mathcal') return 'italic';
    if (name === 'mathtt') return 'mono';
    if (name === 'emph') return current === 'bold' ? 'boldItalic' : 'italic';
    return null;
  }

  private parseRequiredGroup(style: ParseStyle, depth: number, command: string): number {
    this.checkDepth(depth);
    this.skipSpaces();
    const open = this.pos;
    if (this.source[this.pos] !== 0x7b) {
      this.diagnostic('error', `${command} requires a brace group`, this.pos, 0);
      return this.addRow([], style);
    }
    this.pos++;
    const row = this.parseSequence(style, depth, { byte: 0x7d });
    if (this.source[this.pos] === 0x7d) this.pos++;
    else this.diagnostic('error', `Unclosed brace group for ${command}`, open, this.pos - open);
    return row;
  }

  private readRawRequiredGroup(command: string, commandStart: number): { start: number; end: number } | null {
    this.skipSpaces();
    if (this.source[this.pos] !== 0x7b) {
      this.diagnostic('error', `${command} requires a brace group`, this.pos, 0);
      return null;
    }
    const start = ++this.pos;
    let depth = 1;
    while (this.pos < this.end) {
      const byte = this.source[this.pos];
      if (byte === 0x5c) {
        this.pos = Math.min(this.end, this.pos + 2);
        continue;
      }
      if (byte === 0x7b) depth++;
      else if (byte === 0x7d) {
        depth--;
        if (depth === 0) {
          const end = this.pos++;
          return { start, end };
        }
      }
      this.pos++;
    }
    this.diagnostic('error', `Unclosed brace group for ${command}`, commandStart, this.pos - commandStart);
    return { start, end: this.end };
  }

  private decodeText(start: number, end: number): string {
    let result = '';
    let chunkStart = start;
    let index = start;
    while (index < end) {
      if (this.source[index] !== 0x5c || index + 1 >= end) {
        index++;
        continue;
      }
      result += TD.decode(this.source.subarray(chunkStart, index));
      const escaped = this.source[index + 1];
      if (escaped === 0x5c) result += ' ';
      else result += TD.decode(this.source.subarray(index + 1, index + 2));
      index += 2;
      chunkStart = index;
    }
    result += TD.decode(this.source.subarray(chunkStart, end));
    return result;
  }

  private parseDelimited(style: ParseStyle, depth: number, commandStart: number): number {
    this.checkDepth(depth);
    this.skipSpaces();
    const left = this.readDelimiter();
    const body = this.parseSequence(style, depth, { rightDelimiter: true });
    let right = '.';
    if (this.controlWordAt(this.pos, 'right')) {
      this.pos += '\\right'.length;
      this.skipSpaces();
      right = this.readDelimiter();
    } else {
      this.diagnostic('error', 'Missing \\right for \\left delimiter', commandStart, this.pos - commandStart);
    }
    return this.arena.add({ kind: 'delimited', body, left, right, scale: style.scale, atomClass: 'inner' });
  }

  private readDelimiter(): string {
    if (this.pos >= this.end) return '.';
    const byte = this.source[this.pos];
    if (byte !== 0x5c) {
      this.pos++;
      return byte === 0x2e ? '.' : displayLiteral(byte);
    }
    this.pos++;
    if (this.pos >= this.end) return '\\';
    if (!isAsciiAlpha(this.source[this.pos])) {
      const symbol = displayLiteral(this.source[this.pos++]);
      return symbol;
    }
    const start = this.pos;
    while (this.pos < this.end && isAsciiAlpha(this.source[this.pos])) this.pos++;
    const name = TD.decode(this.source.subarray(start, this.pos));
    return DELIMITER_COMMANDS[name] ?? name;
  }

  private matrixDelimiters(environment: string): { left: string; right: string } | null {
    if (environment === 'matrix' || environment === 'smallmatrix') return { left: '.', right: '.' };
    if (environment === 'pmatrix') return { left: '(', right: ')' };
    if (environment === 'bmatrix') return { left: '[', right: ']' };
    if (environment === 'Bmatrix') return { left: '{', right: '}' };
    if (environment === 'vmatrix') return { left: '|', right: '|' };
    if (environment === 'Vmatrix') return { left: '\u2016', right: '\u2016' };
    if (environment === 'cases') return { left: '{', right: '.' };
    return null;
  }

  private parseMatrix(
    environment: string,
    left: string,
    right: string,
    style: ParseStyle,
    depth: number,
    commandStart: number,
  ): number {
    this.checkDepth(depth);
    const rows: number[][] = [];
    let row: number[] = [];
    const cellStyle: ParseStyle = { ...style, scale: style.scale * 0.9 };
    let closed = false;

    while (this.pos < this.end) {
      const leadingTerminator = this.matrixTerminator(environment);
      if (row.length === 0 && leadingTerminator?.kind === 'end') {
        this.pos += leadingTerminator.length;
        closed = true;
        break;
      }
      const cell = this.parseSequence(cellStyle, depth, { matrixEnvironment: environment });
      row.push(cell);
      const terminator = this.matrixTerminator(environment);
      if (!terminator) break;
      this.pos += terminator.length;
      if (terminator.kind === 'cell') continue;
      rows.push(row);
      row = [];
      if (terminator.kind === 'end') {
        closed = true;
        break;
      }
      this.skipOptionalRowSpacing();
    }

    if (row.length > 0) rows.push(row);
    if (!closed) {
      this.diagnostic('error', `Missing \\end{${environment}}`, commandStart, this.pos - commandStart);
    }
    return this.arena.add({ kind: 'matrix', rows, left, right, scale: style.scale, atomClass: 'inner' });
  }

  private skipOptionalRowSpacing(): void {
    this.skipSpaces();
    if (this.source[this.pos] !== 0x5b) return;
    const open = this.pos++;
    while (this.pos < this.end && this.source[this.pos] !== 0x5d) this.pos++;
    if (this.source[this.pos] === 0x5d) this.pos++;
    else this.diagnostic('warning', 'Unclosed matrix row spacing option', open, this.pos - open);
  }

  private matrixTerminator(environment: string): MatrixTerminator | null {
    if (this.source[this.pos] === 0x26) return { kind: 'cell', length: 1 }; // &
    if (this.source[this.pos] === 0x5c && this.source[this.pos + 1] === 0x5c) {
      return { kind: 'row', length: 2 };
    }
    const closing = `\\end{${environment}}`;
    if (this.asciiAt(this.pos, closing)) return { kind: 'end', length: closing.length };
    return null;
  }

  private controlWordAt(position: number, name: string): boolean {
    const value = `\\${name}`;
    if (!this.asciiAt(position, value)) return false;
    const next = position + value.length;
    return next >= this.end || !isAsciiAlpha(this.source[next]);
  }

  private asciiAt(position: number, value: string): boolean {
    if (position < 0 || position + value.length > this.end) return false;
    for (let index = 0; index < value.length; index++) {
      if (this.source[position + index] !== value.charCodeAt(index)) return false;
    }
    return true;
  }
}

export function parseMathFormula(
  source: Uint8Array,
  options: {
    readonly maxSourceBytes?: number;
    readonly maxNodes?: number;
    readonly maxDepth?: number;
  } = {},
): ParsedMathFormula | { source: Uint8Array; diagnostics: readonly MathDiagnostic[] } {
  const limits = resolveMathParserLimits(options);
  if (source.length > limits.maxSourceBytes) {
    return {
      source,
      diagnostics: [{
        severity: 'error',
        message: `Math expression exceeds the ${limits.maxSourceBytes}-byte source limit`,
        offset: 0,
        length: source.length,
      }],
    };
  }

  const diagnostics: MathDiagnostic[] = [];
  const arena = new MathArena(limits.maxNodes);
  try {
    const parser = new MathParser(source, arena, diagnostics, limits.maxDepth);
    const root = parser.parse();
    return { source, nodes: arena.nodes, root, diagnostics };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Math parsing failed';
    diagnostics.push({ severity: 'error', message, offset: 0, length: source.length });
    return { source, diagnostics };
  }
}

export function emptyParsedMathFormula(): ParsedMathFormula {
  const arena = new MathArena(1);
  const root = arena.add({ kind: 'row', children: [], scale: 1, atomClass: 'inner' });
  return { source: EMPTY, nodes: arena.nodes, root, diagnostics: [] };
}
