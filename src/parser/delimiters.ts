import { punctuation } from './punctuation-ranges';
import type { InlineToken } from './types';

const Neighbor = { Word: 0, White: 1, Punct: 2 } as const;
function neighbor(bytes: Uint8Array, i: number): number {
  const b = bytes[i];
  if (b < 128) {
    if (b === 32 || b === 9 || b === 10 || b === 12 || b === 13) return Neighbor.White;
    return (b >= 33 && b <= 47) || (b >= 58 && b <= 64) || (b >= 91 && b <= 96) || (b >= 123 && b <= 126)
      ? Neighbor.Punct : Neighbor.Word;
  }
  while (i > 0 && (bytes[i] & 192) === 128) i--;
  const head = bytes[i++];
  const count = head < 224 ? 1 : head < 240 ? 2 : 3;
  let cp = head & (count === 1 ? 31 : count === 2 ? 15 : 7);
  for (let n = 0; n < count; n++) cp = (cp << 6) | (bytes[i++] & 63);
  if (cp === 160 || cp === 0x1680 || (cp >= 0x2000 && cp <= 0x200a) ||
      cp === 0x202f || cp === 0x205f || cp === 0x3000) return Neighbor.White;
  let lo = 0, hi = punctuation.length / 2;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (cp < punctuation[mid * 2]) hi = mid;
    else if (cp > punctuation[mid * 2 + 1]) lo = mid + 1;
    else return Neighbor.Punct;
  }
  return Neighbor.Word;
}

interface Marker {
  kind: 'delimiter'; ch: number; s: number; e: number; left: number; right: number;
  open: boolean; close: boolean; opens?: InlineToken[]; closes?: InlineToken[];
}
export type Lexeme = InlineToken | Marker;

export function delimiter(bytes: Uint8Array, s: number, e: number, from: number, to: number): Lexeme {
  const ch = bytes[s];
  const before = s === from ? Neighbor.White : neighbor(bytes, s - 1);
  const after = e === to ? Neighbor.White : neighbor(bytes, e);
  const left = after !== Neighbor.White && (after !== Neighbor.Punct || before !== Neighbor.Word);
  const right = before !== Neighbor.White && (before !== Neighbor.Punct || after !== Neighbor.Word);
  const open = left && (ch !== 95 || !right || before === Neighbor.Punct);
  const close = right && (ch !== 95 || !left || after === Neighbor.Punct);
  if ((!open && !close) || (ch === 126 && e - s > 2)) return { kind: 'text', s, e };
  return { kind: 'delimiter', ch, s, e, left: s, right: e, open, close };
}

function* emit(item: Lexeme): Generator<InlineToken> {
  if (item.kind !== 'delimiter') { yield item; return; }
  if (item.closes) yield* item.closes;
  if (item.left < item.right) yield { kind: 'text', s: item.left, e: item.right };
  if (item.opens) for (let i = item.opens.length - 1; i >= 0; i--) yield item.opens[i];
}

// Only defer output after a possible opener. Six bounded buckets per marker
// implement the rule of three without repeatedly searching a growing stack.
// Popping intervening openers prevents crossing tags. Each is removed once.
export function* resolveDelimiters(items: Iterable<Lexeme>): Generator<InlineToken> {
  const active: Marker[] = [];
  const buckets = new Map<number, Marker[]>();
  const pending: Lexeme[] = [];
  const key = (m: Marker) => m.ch * 6 + (m.close ? 3 : 0) + (m.e - m.s) % 3;
  const pop = () => { const m = active.pop()!; buckets.get(key(m))!.pop(); };
  for (const item of items) {
    if (item.kind === 'delimiter') {
      while (item.close && item.left < item.right && active.length) {
        let opener: Marker | undefined;
        const len = item.e - item.s;
        for (let k = 0; k < 6; k++) {
          const m = buckets.get(item.ch * 6 + k)?.at(-1);
          if (!m) continue;
          const n = m.e - m.s;
          if (item.ch === 126 ? n !== len :
              (m.close || item.open) && (n + len) % 3 === 0 && len % 3 !== 0) continue;
          if (!opener || m.s > opener.s) opener = m;
        }
        if (!opener) break;
        while (active.at(-1) !== opener) pop();
        const count = Math.min(2, opener.right - opener.left, item.right - item.left);
        const tag = item.ch === 126 ? 'strike' : count === 2 ? 'strong' : 'em';
        (opener.opens ??= []).push({ kind: `${tag}Open` });
        (item.closes ??= []).push({ kind: `${tag}Close` });
        opener.right -= count;
        item.left += count;
        if (opener.right === opener.left) pop();
      }
      if (item.open && item.left < item.right) {
        const k = key(item), bucket = buckets.get(k) ?? [];
        bucket.push(item); buckets.set(k, bucket); active.push(item);
      }
    }
    if (active.length) pending.push(item);
    else {
      for (const p of pending) yield* emit(p);
      pending.length = 0;
      if (item.kind === 'delimiter') yield* emit(item);
      else yield item;
    }
  }
  for (const p of pending) yield* emit(p);
}
