import { isSpace, parseListMarker } from './utils';
import type { BlockEvent, ListMarker } from './types';

// Source offsets stay in bytes; indentation lives in columns. A container
// can consume only part of a tab, leaving up to three virtual spaces.
export class LineCursor {
  pos: number;
  col = 0;
  pad = 0;
  next: number;
  nextCol = 0;
  private ruleFrom = -1;
  private ruleThrough = -1;
  readonly src: Uint8Array;
  readonly end: number;
  constructor(src: Uint8Array, start: number, end: number) {
    this.src = src; this.end = end;
    this.pos = this.next = start;
    this.scan();
  }
  private scan() {
    this.next = this.pos;
    this.nextCol = this.col + this.pad;
    while (this.next < this.end && isSpace(this.src[this.next])) {
      this.nextCol += this.src[this.next++] === 9 ? 4 - this.nextCol % 4 : 1;
    }
  }
  get indent() { return this.nextCol - this.col; }
  get blank() { return this.next === this.end; }
  strip(n: number) {
    const target = this.col + Math.min(n, this.indent);
    if (target === this.nextCol) {
      this.pos = this.next; this.pad = 0;
    } else {
      let endCol = this.col + this.pad;
      while (endCol < target) endCol += this.src[this.pos++] === 9 ? 4 - endCol % 4 : 1;
      this.pad = endCol - target;
    }
    this.col = target;
  }
  marker(end: number) {
    this.col = this.nextCol + end - this.next;
    this.pos = end;
    this.pad = 0;
    this.scan();
  }
  quote() {
    if (this.indent >= 4 || this.src[this.next] !== 62) return false;
    this.marker(this.next + 1);
    this.strip(1);
    return true;
  }
  span() { return { s: this.pos, e: this.end, ...(this.pad ? { pad: this.pad } : {}) }; }
  thematic() {
    // A chain of markers on one physical line must not rescan its entire
    // suffix at every level. Only the final run could be a thematic break.
    if (this.ruleFrom < 0) {
      let j = this.end, marker = 0, count = 0;
      while (j > this.next) {
        const c = this.src[j-1];
        if (!isSpace(c)) {
          if ((c !== 42 && c !== 45 && c !== 95) || (marker && marker !== c)) break;
          marker = c;
          if (++count === 3) this.ruleThrough = j-1;
        }
        j--;
      }
      this.ruleFrom = j;
    }
    return this.next >= this.ruleFrom && this.next <= this.ruleThrough;
  }
}

type Frame = { kind: 'quote' } | {
  kind: 'ul' | 'ol'; marker: number; width: number; loose: boolean; empty: boolean;
};
export class Containers {
  frames: Frame[] = [];
  quotes = 0;
  version = 0;
  private blankFloor = -1;
  get depth() { return this.frames.length; }
  get inItem() { return !!this.depth && this.frames[this.depth - 1].kind !== 'quote'; }
  match(line: LineCursor) {
    if (line.blank && !line.indent && !this.quotes) return this.depth;
    let n = 0;
    for (const f of this.frames) {
      if (f.kind === 'quote') { if (!line.quote()) break; }
      else if (line.blank) line.strip(f.width);
      else if (line.indent >= f.width && !(f.empty && this.blankFloor >= 0)) line.strip(f.width);
      else break;
      n++;
    }
    return n;
  }
  blank() {
    if (!this.inItem) { this.blankFloor = -1; return; }
    if (this.blankFloor >= 0) return;
    let n = this.depth - 1;
    while (n && this.frames[n - 1].kind !== 'quote') n--;
    this.blankFloor = n;
  }
  // Only the list that actually resumes after the blank becomes loose.
  resume(depth: number, sibling = false) {
    const f = this.frames[depth - 1];
    if (f && f.kind !== 'quote') {
      if (this.blankFloor >= 0 && depth > this.blankFloor && (!f.empty || sibling)) f.loose = true;
      f.empty = false;
    }
    this.blankFloor = -1;
  }
  *close(depth: number): Generator<BlockEvent> {
    while (this.depth > depth) {
      this.version++;
      const f = this.frames.pop()!;
      if (f.kind === 'quote') { this.quotes--; yield { type: 'bqClose' }; }
      else yield { type: 'listClose', kind: f.kind, ...(f.loose ? { loose: true } : {}) };
    }
  }
  openQuote() { this.frames.push({ kind: 'quote' }); this.quotes++; this.version++; }
  list(line: LineCursor): ListMarker | null {
    if (line.indent >= 4) return null;
    const li = parseListMarker(line.src, line.next, line.end);
    return li && !line.thematic() ? li : null;
  }
  sibling(depth: number, li: ListMarker | null, src: Uint8Array) {
    const f = this.frames[depth];
    return !!li && f && f.kind === li.type && f.marker === src[li.markerEnd - 1];
  }
  *item(line: LineCursor, li: ListMarker, sibling: boolean): Generator<BlockEvent> {
    this.version++;
    const parentCol = line.col, indent = line.nextCol, marker = line.src[li.markerEnd - 1];
    line.marker(li.markerEnd);
    const padding = line.blank || line.indent > 4 ? 1 : line.indent;
    const width = line.col - parentCol + padding;
    line.strip(padding);
    if (sibling) {
      const f = this.frames[this.depth - 1];
      if (f.kind !== 'quote') { f.width = width; f.empty = line.blank; }
    } else {
      this.frames.push({ kind: li.type, marker, width, loose: false, empty: line.blank });
      yield { type: 'listOpen', kind: li.type, indent, ...(li.type === 'ol' ? { start: li.start } : {}) };
    }
    const p = line.next, src = line.src;
    const task = line.indent < 4 && p + 3 <= line.end && src[p] === 91 && src[p + 2] === 93 &&
      (isSpace(src[p + 1]) || (src[p + 1] | 32) === 120) && (p + 3 === line.end || isSpace(src[p + 3]));
    if (task) { line.marker(p + 3); line.strip(line.indent); }
    yield { type: 'listItem', s: line.pos, e: line.pos, task, checked: task && (src[p + 1] | 32) === 120 };
  }
}
