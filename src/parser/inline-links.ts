import { escapable } from './markdown-strings';

type Target = { s: number; e: number; end: number; titleS?: number; titleE?: number };
type Label = { close: number; innerLink: boolean; target?: Target };
const white = (b: number) => b === 32 || b === 9 || b === 10 || b === 13;

export function destination(src: Uint8Array, i: number, end: number): Target | undefined {
  let s = i, e: number;
  if (src[i] === 60) {
    s = ++i;
    for (; i < end && src[i] !== 62; i++) {
      if (src[i] === 60 || src[i] === 10) return;
      if (src[i] === 92 && escapable(src[i + 1])) i++;
    }
    if (i >= end) return;
    e = i++;
  } else {
    let depth = 0;
    for (; i < end && src[i] > 32 && src[i] !== 127; i++) {
      if (src[i] === 92 && escapable(src[i + 1])) { i++; continue; }
      if (src[i] === 40 && ++depth > 32) return;
      if (src[i] === 41) { if (!depth) break; depth--; }
    }
    if (depth > 0) return;
    e = i;
  }
  return { s, e, end: i };
}

export function linkTitle(src: Uint8Array, i: number, end: number) {
  if (src[i] !== 34 && src[i] !== 39 && src[i] !== 40) return;
  const closing = src[i] === 40 ? 41 : src[i], titleS = ++i;
  for (; i < end && src[i] !== closing; i++) {
    if (src[i] === 92 && escapable(src[i + 1])) i++;
    else if (closing === 41 && src[i] === 40) return;
  }
  if (i >= end) return;
  return { titleS, titleE: i, end: i + 1 };
}

function target(src: Uint8Array, i: number, end: number): Target | undefined {
  if (i >= end || src[i++] !== 40) return;
  while (i < end && white(src[i])) i++;
  const dest = destination(src, i, end);
  if (!dest) return;
  i = dest.end;
  while (i < end && white(src[i])) i++;
  if (i < end && src[i] === 41) return { ...dest, end: i + 1 };
  const title = i !== dest.end ? linkTitle(src, i, end) : undefined;
  if (!title) return;
  i = title.end;
  while (i < end && white(src[i])) i++;
  if (i < end && src[i] === 41) return { ...dest, ...title, end: i + 1 };
  return undefined;
}

// Monotonic, lazy index. A failed outer bracket must not rescan the suffix
// for each inner bracket, nor hide a valid inner link behind a failed one.
export class LabelIndex {
  private cursor = -1;
  private nested = new Map<number, Label>();

  get(src: Uint8Array, start: number, end: number, codeClose: (from: number, width: number) => number,
      angleEnd: (at: number) => number, refEnd: (open: number, close: number) => number): Label | undefined {
    if (start < this.cursor) return this.nested.get(start);
    const stack: Array<{ at: number; image: boolean; hasLink: boolean }> = [];
    for (let i = start; i < end; i++) {
      const b = src[i];
      if (b === 92 && escapable(src[i + 1])) { i++; continue; }
      if (b === 60) {
        const after = angleEnd(i);
        if (after > 0) { i = after - 1; continue; }
      }
      if (b === 96) {
        let j = i + 1;
        while (j < end && src[j] === 96) j++;
        const close = codeClose(j, j - i);
        i = close < 0 ? j - 1 : close + j - i - 1;
        continue;
      }
      if (b === 91) { stack.push({ at: i, image: i > 0 && src[i - 1] === 33, hasLink: false }); continue; }
      if (b !== 93) continue;
      const open = stack.pop()!;
      const dest = open.hasLink && !open.image ? undefined : target(src, i + 1, end);
      const label = { close: i, innerLink: open.hasLink, ...(dest ? { target: dest } : {}) };
      if (!stack.length) { this.cursor = i + 1; return label; }
      this.nested.set(open.at, label);
      const after = dest?.end ?? ((!open.hasLink || open.image) ? refEnd(open.at, i) : -1);
      if ((after > 0 && !open.image) || (open.hasLink && !(open.image && after > 0))) stack[stack.length - 1].hasLink = true;
      if (after > 0) i = after - 1;
    }
    this.cursor = end;
    return undefined;
  }
}

// Used separately by the forward inline scan and its bracket lookahead.
export class TickIndex {
  private cursor = 0;
  private skipped = new Map<number, { starts: number[]; used: number }>();
  close(src: Uint8Array, from: number, e: number, width: number): number {
    const cached = this.skipped.get(width);
    if (cached) {
      while (cached.used < cached.starts.length && cached.starts[cached.used] < from) cached.used++;
      if (cached.used < cached.starts.length) return cached.starts[cached.used++];
    }
    this.cursor = Math.max(from, this.cursor);
    while (this.cursor < e) {
      if (src[this.cursor] !== 96) { this.cursor++; continue; }
      const at = this.cursor++;
      while (this.cursor < e && src[this.cursor] === 96) this.cursor++;
      const n = this.cursor - at;
      if (n === width) return at;
      const batch = this.skipped.get(n) ?? { starts: [], used: 0 };
      batch.starts.push(at); this.skipped.set(n, batch);
    }
    return -1;
  }
}
