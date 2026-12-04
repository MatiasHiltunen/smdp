import { TD } from './constants';
import { encodeDestination } from './markdown-strings';
import { resolveUrlRelativeToBase } from './utils';
import type { InlineToken } from './types';

type Link = Extract<InlineToken, { kind: 'autolink' }>;
const alnum = (b: number) => b >= 48 && b <= 57 || (b | 32) >= 97 && (b | 32) <= 122;
const domainByte = (b: number) => alnum(b) || b === 45 || b === 95;
const emailLocal = (b: number) => domainByte(b) || b === 43 || b === 46;
function prefix(src: Uint8Array, i: number, e: number, value: string) {
  if (i < 0 || i + value.length > e) return false;
  for (let j = 0; j < value.length; j++) if (src[i+j] !== value.charCodeAt(j)) return false;
  return true;
}
function whitespace(src: Uint8Array, i: number) {
  const b = src[i];
  if (b < 128) return b <= 32;
  // UTF-8 encodings of Unicode whitespace; never split a non-ASCII label.
  const c = src[i+1], d = src[i+2];
  return b === 0xc2 && c === 0xa0 || b === 0xe1 && c === 0x9a && d === 0x80 ||
    b === 0xe2 && (c === 0x80 && (d >= 0x80 && d <= 0x8a || d === 0xa8 || d === 0xa9 || d === 0xaf) || c === 0x81 && d === 0x9f) ||
    b === 0xe3 && c === 0x80 && d === 0x80;
}
function boundary(src: Uint8Array, i: number, start: number) {
  if (i === start) return true;
  const b = src[i-1];
  if (b <= 32 || b === 42 || b === 95 || b === 126 || b === 40) return true;
  return b >= 128 && (i >= start + 2 && src[i-2] === 0xc2 && whitespace(src, i-2) ||
    i >= start + 3 && src[i-3] >= 0xe0 && whitespace(src, i-3));
}

// Each @ is visited once. No probing every possible starting letter, and no
// rewinding already emitted inline tokens when a local part contains '_'.
export function* bareEmails(src: Uint8Array, s: number, e: number): Generator<Link> {
  for (let at = s; at < e; at++) {
    if (src[at] !== 64) continue;
    let start = at;
    while (start > s && emailLocal(src[start-1])) start--;
    if (start === at || !alnum(src[at + 1])) continue;
    let end = at + 1, dots = 0;
    while (end < e && domainByte(src[end])) {
      while (end < e && domainByte(src[end])) end++;
      if (end + 1 >= e || src[end] !== 46 || !domainByte(src[end+1])) break;
      end++; dots++;
    }
    if (!dots || !alnum(src[end-1])) continue;
    const mailto = start >= s + 7 && prefix(src, start-7, e, 'mailto:');
    const xmpp = start >= s + 5 && prefix(src, start-5, e, 'xmpp:');
    if (mailto || xmpp) start -= mailto ? 7 : 5;
    if (!boundary(src, start, s)) continue;
    if (xmpp && src[end] === 47 && end + 1 < e && alnum(src[end+1])) {
      end++;
      while (end < e && (alnum(src[end]) || src[end] === 64 || src[end] === 46)) end++;
      while (src[end-1] === 46) end--;
    }
    yield { kind: 'autolink', s: start, e: end, ...(!mailto && !xmpp ? { isEmail: true } : {}) };
    at = end - 1;
  }
}

export class BareWebLinks {
  private invalidDomainEnd = -1;
  at(src: Uint8Array, i: number, s: number, e: number): Link | undefined {
    if (!boundary(src, i, s)) return;
    const www = src[i] === 119;
    const length = www ? 4 : src[i+4] === 115 ? 8 : 7;
    if (!prefix(src, i, e, www ? 'www.' : length === 8 ? 'https://' : 'http://')) return;
    const host = i + length;
    if (host < this.invalidDomainEnd) return;
    let j = host, dots = 0, under = false, previousUnder = false;
    while (j < e && domainByte(src[j])) {
      while (j < e && domainByte(src[j])) { if (src[j++] === 95) under = true; }
      if (j + 1 >= e || src[j] !== 46 || !domainByte(src[j+1])) break;
      previousUnder = under; under = false; dots++; j++;
    }
    if (!dots || under || previousUnder) {
      this.invalidDomainEnd = j;
      return;
    }
    let balance = 0;
    for (; j < e && src[j] !== 60 && !whitespace(src, j); j++) {
      if (src[j] === 40) balance++;
      if (src[j] === 41) balance--;
    }
    while (j > host) {
      const b = src[j-1];
      if (b === 41 && balance < 0) { j--; balance++; continue; }
      if (b === 63 || b === 33 || b === 46 || b === 44 || b === 58 || b === 42 || b === 95 || b === 126) { j--; continue; }
      if (b === 59) {
        let k = j-1;
        while (k > host && alnum(src[k-1])) k--;
        if (k < j-1 && src[k-1] === 38) { j = k-1; continue; }
      }
      break;
    }
    return { kind: 'autolink', s: i, e: j, ...(www ? { isWww: true } : {}) };
  }
}

// Recognition and navigation policy are separate; keep the HTTPS default.
export function autolinkTarget(src: Uint8Array, tok: Link, base?: string) {
  const label = TD.decode(src.subarray(tok.s, tok.e));
  return resolveUrlRelativeToBase(encodeDestination((tok.isEmail ? 'mailto:' : tok.isWww ? 'https://' : '') + label), base);
}
