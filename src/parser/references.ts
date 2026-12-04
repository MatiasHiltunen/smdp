import { TD } from './constants';
import { destination, linkTitle } from './inline-links';
import { escapable } from './markdown-strings';

export interface Reference {
  bytes: Uint8Array; s: number; e: number; titleS?: number; titleE?: number;
}
export type ReferenceLookup = (key: string) => Reference | undefined;

// Called only at a possible label. The spec caps a label at 999 Unicode
// characters. Preserve escapes in the key: they are part of label identity.
export function readLabel(src: Uint8Array, open: number, limit: number) {
  if (src[open] !== 91) return;
  let count = 0, escaped = false;
  for (let p = open + 1; p < limit; p++) {
    const b = src[p];
    if (!escaped && b === 93) {
      let key = '', space = false;
      for (const char of TD.decode(src.subarray(open + 1, p))) {
        const cp = char.codePointAt(0)!;
        if (cp === 32 || cp === 9 || cp === 10 || cp === 13 || cp === 12 || cp === 160 ||
            cp === 0x1680 || (cp >= 0x2000 && cp <= 0x200a) || cp === 0x202f || cp === 0x205f || cp === 0x3000) {
          space = !!key; continue;
        }
        if (space) { key += ' '; space = false; }
        key += cp < 128 ? char.toLowerCase() : char === 'ı' ? char : char.toLowerCase().toUpperCase().toLowerCase();
      }
      return { key, end: p + 1 };
    }
    if (!escaped && b === 91) return;
    if ((b & 192) !== 128 && ++count > 999) return;
    escaped = !escaped && b === 92 && escapable(src[p + 1]);
  }
  return undefined;
}

function horizontal(src: Uint8Array, i: number, e: number) {
  while (i < e && (src[i] === 9 || src[i] === 32)) i++;
  return i;
}

export function readDefinition(bytes: Uint8Array, s: number, e: number) {
  const label = readLabel(bytes, s, e);
  if (!label?.key || label.end >= e || bytes[label.end] !== 58) return;
  let pos = horizontal(bytes, label.end + 1, e);
  if (bytes[pos] === 10) pos = horizontal(bytes, pos + 1, e);
  const dest = destination(bytes, pos, e);
  if (!dest || dest.end <= pos) return;
  const ref: Reference = { bytes, s: dest.s, e: dest.e };
  const gap = horizontal(bytes, dest.end, e);
  const nextLine = gap < e && bytes[gap] === 10;
  const start = nextLine ? horizontal(bytes, gap + 1, e) : gap;
  const title = start !== dest.end && start < e ? linkTitle(bytes, start, e) : undefined;
  if (title) {
    pos = horizontal(bytes, title.end, e);
    if (pos === e || bytes[pos] === 10) return {
      key: label.key, ref: { ...ref, titleS: title.titleS, titleE: title.titleE }, end: Math.min(e, pos + 1),
    };
  }
  if (gap === e || nextLine) return { key: label.key, ref, end: Math.min(e, gap + 1) };
  return undefined;
}
