/**
 * Inline token generator for parsing emphasis, code, links, images, etc.
 */

import type { InlineToken } from './types';
import { delimiter, resolveDelimiters, type Lexeme } from './delimiters';
import { bareEmails, BareWebLinks } from './autolinks';
import { characterReference, escapable } from './markdown-strings';
import { LabelIndex, TickIndex } from './inline-links';
import { TD } from './constants';
import { readLabel, type ReferenceLookup } from './references';
import { rawTagEnd } from './raw-tag';

export interface InlineParseOptions {
  allowRawHtml?: boolean;
  math?: boolean;
  inLink?: boolean;
  tableCell?: boolean;
  references?: ReferenceLookup | undefined;
}

export function codeSpanBytes(src: Uint8Array, tok: Extract<InlineToken, { kind: 'code' }>): Uint8Array {
  const view = src.subarray(tok.s, tok.e);
  if (!tok.multiline && !tok.tableCell) return view;
  const normalized = new Uint8Array(view.length);
  let end = 0;
  for (let i = 0; i < view.length; i++) {
    if (tok.tableCell && view[i] === 92 && view[i + 1] === 124) i++;
    normalized[end++] = view[i] === 10 ? 32 : view[i];
  }
  return normalized.subarray(0, end);
}

// Image descriptions contain the inline label's text, never serialized tags.
export function labelText(src: Uint8Array, s: number, e: number, options: InlineParseOptions, depth = 0): string {
  if (depth >= 16) return TD.decode(src.subarray(s, e));
  let text = '';
  for (const t of inlineTokens(src, s, e, options)) {
    switch (t.kind) {
      case 'text': case 'math': case 'autolink': text += TD.decode(src.subarray(t.s, t.e)); break;
      case 'code': text += TD.decode(codeSpanBytes(src, t)); break;
      case 'entity': text += t.value; break;
      case 'lineBreak': text += '\n'; break;
      case 'img': text += labelText(src, t.altS, t.altE, options, depth + 1); break;
      case 'link': text += labelText(src, t.textS, t.textE, options, depth + 1); break;
      case 'footnoteRef': text += TD.decode(src.subarray(t.idS, t.idE)); break;
    }
  }
  return text;
}

function isAsciiAlpha(byte: number): boolean {
  const lower = byte | 32;
  return lower >= 0x61 && lower <= 0x7a;
}

function isAsciiDigit(byte: number): boolean {
  return byte >= 0x30 && byte <= 0x39;
}

function isAsciiWhitespace(byte: number): boolean {
  return byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d;
}

function findDollarMathClose(
  u8: Uint8Array,
  open: number,
  searchStart: number,
  e: number,
): number {
  for (let i = Math.max(open + 1, searchStart); i < e; i++) {
    if (u8[i] === 0x5c) { // Escaped punctuation is opaque to math delimiters.
      i++;
      continue;
    }
    if (u8[i] !== 0x24) continue; // $
    if (i === open + 1 || isAsciiWhitespace(u8[i - 1])) continue;
    if (i + 1 < e && isAsciiDigit(u8[i + 1])) continue;
    return i;
  }
  return -1;
}

function findParenMathClose(
  u8: Uint8Array,
  open: number,
  searchStart: number,
  e: number,
): number {
  for (let i = Math.max(open + 2, searchStart); i + 1 < e; i++) {
    if (u8[i] !== 0x5c) continue; // \
    if (u8[i + 1] === 0x29) return i; // )
    i++;
  }
  return -1;
}

function isEmailLocalByte(byte: number): boolean {
  return (
    isAsciiAlpha(byte) ||
    isAsciiDigit(byte) ||
    byte === 0x2e || // .
    byte === 0x21 || // !
    byte === 0x23 || // #
    byte === 0x24 || // $
    byte === 0x25 || // %
    byte === 0x26 || // &
    byte === 0x27 || // '
    byte === 0x2a || // *
    byte === 0x2b || // +
    byte === 0x2d || // -
    byte === 0x2f || // /
    byte === 0x3d || // =
    byte === 0x3f || // ?
    byte === 0x5e || // ^
    byte === 0x5f || // _
    byte === 0x60 || // `
    byte === 0x7b || // {
    byte === 0x7c || // |
    byte === 0x7d || // }
    byte === 0x7e    // ~
  );
}

function isAngleEmail(u8: Uint8Array, s: number, e: number): boolean {
  let at = -1;
  for (let i = s; i < e; i++) {
    if (u8[i] === 0x40) { // @
      if (at !== -1) return false;
      at = i;
      continue;
    }
    if (at === -1 && !isEmailLocalByte(u8[i])) return false;
  }
  if (at <= s || at + 1 >= e) return false;

  // Match one or more dot-separated domain labels. Each label is 1-63
  // characters, starts and ends with an alphanumeric byte, and may contain
  // hyphens internally.
  let labelStart = at + 1;
  for (let i = labelStart; i <= e; i++) {
    if (i < e && u8[i] !== 0x2e) continue;

    const labelLength = i - labelStart;
    if (labelLength < 1 || labelLength > 63) return false;
    if (
      (!isAsciiAlpha(u8[labelStart]) && !isAsciiDigit(u8[labelStart])) ||
      (!isAsciiAlpha(u8[i - 1]) && !isAsciiDigit(u8[i - 1]))
    ) {
      return false;
    }
    for (let j = labelStart + 1; j < i - 1; j++) {
      const byte = u8[j];
      if (!isAsciiAlpha(byte) && !isAsciiDigit(byte) && byte !== 0x2d) {
        return false;
      }
    }
    labelStart = i + 1;
  }
  return true;
}

function scanAngleAutolink(
  u8: Uint8Array,
  open: number,
  e: number,
): { s: number; e: number; isEmail: boolean } | null {
  const s = open + 1;
  let close = s;
  while (close < e && u8[close] !== 0x3e) { // >
    if (u8[close] <= 0x20 || u8[close] === 0x3c) return null;
    close++;
  }
  if (close >= e || close === s) return null;

  let colon = s;
  while (colon < close && u8[colon] !== 0x3a) colon++;
  if (colon < close) {
    const schemeLength = colon - s;
    if (schemeLength >= 2 && schemeLength <= 32 && isAsciiAlpha(u8[s])) {
      let validScheme = true;
      for (let i = s + 1; i < colon; i++) {
        const byte = u8[i];
        if (!isAsciiAlpha(byte) && !isAsciiDigit(byte) && byte !== 0x2b && byte !== 0x2d && byte !== 0x2e) {
          validScheme = false;
          break;
        }
      }
      if (validScheme) return { s, e: close, isEmail: false };
    }
  }

  return isAngleEmail(u8, s, close)
    ? { s, e: close, isEmail: true }
    : null;
}

/**
 * Yields inline tokens:
 *  - text{s,e}          (escaped as HTML)
 *  - code{s,e}
 *  - img{altS,altE,srcS,srcE}
 *  - link{hrefS,hrefE,textS,textE}
 *  - autolink{s,e,isWww}
 *  - emOpen / emClose
 *  - strongOpen / strongClose
 */
export function* inlineTokens(
  u8: Uint8Array,
  s: number,
  e: number,
  options: InlineParseOptions = {},
): Generator<InlineToken> {
  yield* resolveDelimiters(scan(u8, s, e, options));
}

function* scan(u8: Uint8Array, s: number, e: number, options: InlineParseOptions): Generator<Lexeme> {
  const allowRawHtml = options.allowRawHtml === true;
  const mathEnabled = options.math !== false;
  let i = s;
  const emails = options.inLink ? undefined : bareEmails(u8, s, e);
  let email = emails?.next().value;
  let rawAnchor = false;
  let web: BareWebLinks | undefined;
  let ticks: TickIndex | undefined, labelTicks: TickIndex | undefined, labels: LabelIndex | undefined;
  const labelCodeClose = (from: number, width: number) => (labelTicks ??= new TickIndex()).close(u8, from, e, width);
  const angleEnd = (at: number) => {
    const link = scanAngleAutolink(u8, at, e);
    return link ? link.e + 1 : allowRawHtml ? rawTagEnd(u8, at, e) : -1;
  };
  const referenceAt = (open: number, close: number) => {
    if (!options.references) return;
    const suffix = close + 1 < e ? readLabel(u8, close + 1, e) : undefined;
    const key = suffix?.key || readLabel(u8, open, close + 1)?.key;
    const ref = key ? options.references(key) : undefined;
    return ref ? { ref, end: suffix?.end ?? close + 1 } : undefined;
  };
  const refEnd = (open: number, close: number) => referenceAt(open, close)?.end ?? -1;
  // A failed opener search proves that no later opener of the same kind can
  // close either. Successful searches consume their close before iteration
  // resumes. Monotonic cursors therefore preserve matching while ensuring
  // each remaining byte is searched at most once per delimiter family.
  let dollarMathSearch = s;
  let parenMathSearch = s;

  while (i < e) {
    const c = u8[i];
    while (email && email.s < i) email = emails!.next().value;
    if (email && !rawAnchor && i === email.s) { yield email; i = email.e; continue; }

    // `code`
    if (c === 0x60) { // backtick
      const start = i;
      while (i < e && u8[i] === 96) i++;
      const width = i - start;
      const close = (ticks ??= new TickIndex()).close(u8, i, e, width);
      if (close < 0) { yield { kind: 'text', s: start, e: i }; continue; }
      let from = i, to = close, multiline = false, nonSpace = false;
      for (let p = from; p < to; p++) {
        if (u8[p] === 10) multiline = true;
        else if (u8[p] !== 32) nonSpace = true;
      }
      if (nonSpace && (u8[from] === 32 || u8[from] === 10) && (u8[to - 1] === 32 || u8[to - 1] === 10)) { from++; to--; }
      yield { kind: 'code', s: from, e: to, ...(multiline ? { multiline: true as const } : {}),
        ...(options.tableCell ? { tableCell: true as const } : {}) };
      i = close + width;
      continue;
    }

    if (c === 10 || (c === 92 && u8[i + 1] === 10 && i + 1 < e)) {
      const end = i + (c === 10 ? 1 : 2);
      yield { kind: 'lineBreak', s: i, e: end, hard: c === 92 };
      i = end;
      continue;
    }

    // TeX-style inline math. Code spans and escaped delimiters take
    // precedence, while unmatched delimiters remain source-backed text.
    if (mathEnabled && c === 0x24) { // $
      if (i + 1 < e && u8[i + 1] === 0x24) {
        yield { kind: 'text', s: i, e: i + 2 };
        i += 2;
        continue;
      }
      if (i + 1 < e && !isAsciiWhitespace(u8[i + 1])) {
        const close = findDollarMathClose(u8, i, dollarMathSearch, e);
        dollarMathSearch = close === -1 ? e : close + 1;
        if (close !== -1) {
          yield { kind: 'math', s: i + 1, e: close, display: false };
          i = close + 1;
          continue;
        }
      }
    }

    if (
      mathEnabled &&
      c === 0x5c &&
      i + 1 < e &&
      u8[i + 1] === 0x28 // \(
    ) {
      const close = findParenMathClose(u8, i, parenMathSearch, e);
      parenMathSearch = close === -1 ? e : close + 2;
      if (close !== -1 && close > i + 2) {
        yield { kind: 'math', s: i + 2, e: close, display: false };
        i = close + 2;
        continue;
      }
    }

    // A backslash removes the Markdown meaning of the following ASCII
    // punctuation character while retaining that character as source-backed
    // text. A trailing backslash is handled as a hard break by blocks().
    if (c === 0x5c && i + 1 < e && escapable(u8[i + 1])) { // \
      yield { kind: 'text', s: i + 1, e: i + 2 };
      i += 2;
      continue;
    }

    if (c === 38) {
      const ref = characterReference(u8, i, e);
      if (ref) { yield { kind: 'entity', s: i, ...ref }; i = ref.e; continue; }
    }

    // CommonMark angle autolinks: <scheme:value> and <name@example.com>.
    if (!options.inLink && !rawAnchor && c === 0x3c) { // <
      const angle = scanAngleAutolink(u8, i, e);
      if (angle) {
        yield {
          kind: 'autolink',
          s: angle.s,
          e: angle.e,
          ...(angle.isEmail ? { isEmail: true } : {}),
        };
        i = angle.e + 1; // Include the closing > in consumed source.
        continue;
      }
    }

    // Raw HTML tag passthrough when enabled (sanitized in renderer)
    if (allowRawHtml && c === 0x3c && i + 2 < e) { // <
      const end = rawTagEnd(u8, i, e);
      if (end > i) {
        const name = u8[i+1] === 47 ? i+2 : i+1;
        if ((u8[name] | 32) === 97 && (isAsciiWhitespace(u8[name+1]) || u8[name+1] === 62 || u8[name+1] === 47)) {
          rawAnchor = name === i+1;
        }
        yield { kind: 'rawHtml', s: i, e: end };
        i = end;
        continue;
      }
    }

    const image = c === 33 && i + 1 < e && u8[i + 1] === 91;
    if (image || (!options.inLink && !rawAnchor && c === 91)) {
      const start = image ? i + 1 : i;
      const label = (labels ??= new LabelIndex()).get(u8, start, e, labelCodeClose, angleEnd, refEnd);
      if (label?.target) {
        const { s: destS, e: destE, end, ...title } = label.target;
        yield image ? { kind: 'img', altS: start + 1, altE: label.close, srcS: destS, srcE: destE, ...title }
          : { kind: 'link', textS: start + 1, textE: label.close, hrefS: destS, hrefE: destE, ...title };
        i = end;
        continue;
      }
      if (!image && label && u8[start + 1] === 94) {
        yield { kind: 'footnoteRef', idS: start + 2, idE: label.close };
        i = label.close + 1;
        continue;
      }
      if (label && (image || !label.innerLink) && options.references) {
        const match = referenceAt(start, label.close);
        if (match) {
          const { ref, end } = match;
          const extras = { targetSource: ref.bytes, ...(ref.titleS !== undefined ? { titleS: ref.titleS, titleE: ref.titleE! } : {}) };
          yield image ? { kind: 'img', altS: start + 1, altE: label.close, srcS: ref.s, srcE: ref.e, ...extras } :
            { kind: 'link', textS: start + 1, textE: label.close, hrefS: ref.s, hrefE: ref.e, ...extras };
          i = end;
          continue;
        }
      }
    }

    if (!options.inLink && !rawAnchor && (c === 104 || c === 119)) {
      const link = (web ??= new BareWebLinks()).at(u8, i, s, e);
      if (link) { yield link; i = link.e; continue; }
    }

    if (c === 0x2a || c === 0x5f || c === 0x7e) {
      let j = i;
      while (j < e && u8[j] === c) j++;
      yield delimiter(u8, i, j, s, e);
      i = j;
      continue;
    }

    // Coalesce plain bytes until the next possible inline construct. UTF-8
    // continuation bytes cannot collide with these ASCII sentinels.
    let textEnd = i + 1;
    while (textEnd < e && textEnd !== email?.s) {
      const next = u8[textEnd];
      if (
        next === 10 || next === 38 ||
        next === 0x60 || // `
        next === 0x21 || // !
        next === 0x5b || // [
        (next === 104 && u8[textEnd+1] === 116 && u8[textEnd+2] === 116 && u8[textEnd+3] === 112) ||
        (next === 119 && u8[textEnd+1] === 119 && u8[textEnd+2] === 119 && u8[textEnd+3] === 46) ||
        next === 0x7e || // ~
        next === 0x2a || // *
        next === 0x5f || // _
        next === 0x5c || // \
        next === 0x3c // < (angle autolink or optional raw HTML)
        || next === 0x24 // $ (inline math)
      ) {
        break;
      }
      textEnd++;
    }
    if (textEnd < e && u8[textEnd] === 10) {
      let trimmed = textEnd;
      while (trimmed > i && (u8[trimmed - 1] === 32 || u8[trimmed - 1] === 9)) trimmed--;
      if (trimmed < textEnd) {
        if (trimmed > i) yield { kind: 'text', s: i, e: trimmed };
        yield { kind: 'lineBreak', s: trimmed, e: textEnd + 1, hard: u8[textEnd - 2] === 32 && u8[textEnd - 1] === 32 };
        i = textEnd + 1;
        continue;
      }
    }
    yield { kind: 'text', s: i, e: textEnd };
    i = textEnd;
  }

}
