/**
 * Inline token generator for parsing emphasis, code, links, images, etc.
 */

import type { InlineToken } from './types';
import { findBracket, matchHttp, matchWww, scanUrl } from './utils';

export interface InlineParseOptions {
  allowRawHtml?: boolean;
  math?: boolean;
}

function isAsciiAlpha(byte: number): boolean {
  const lower = byte | 32;
  return lower >= 0x61 && lower <= 0x7a;
}

function isAsciiDigit(byte: number): boolean {
  return byte >= 0x30 && byte <= 0x39;
}

function isEscapablePunctuation(byte: number): boolean {
  return (
    (byte >= 0x21 && byte <= 0x2f) ||
    (byte >= 0x3a && byte <= 0x40) ||
    (byte >= 0x5b && byte <= 0x60) ||
    (byte >= 0x7b && byte <= 0x7e)
  );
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
 *  - emOpen / emClose   (simplified emphasis)
 *  - strongOpen / strongClose
 */
export function* inlineTokens(
  u8: Uint8Array,
  s: number,
  e: number,
  options: InlineParseOptions = {},
): Generator<InlineToken> {
  const allowRawHtml = options.allowRawHtml === true;
  const mathEnabled = options.math !== false;
  const emStack: Array<{ char: number; pos: number }> = [];
  const strongStack: Array<{ char: number; pos: number }> = [];
  const strikeStack: number[] = [];
  let i = s;
  let inCode = false;
  let codeTicks = 0;
  let codeStart = -1;
  // A failed opener search proves that no later opener of the same kind can
  // close either. Successful searches consume their close before iteration
  // resumes. Monotonic cursors therefore preserve matching while ensuring
  // each remaining byte is searched at most once per delimiter family.
  let dollarMathSearch = s;
  let parenMathSearch = s;

  while (i < e) {
    const c = u8[i];

    // `code`
    if (c === 0x60) { // backtick
      let t = 0;
      while (i < e && u8[i] === 0x60) {
        t++;
        i++;
      }
      
      if (!inCode) {
        inCode = true;
        codeTicks = t;
        codeStart = i;
        continue;
      }
      
      if (t === codeTicks) {
        yield { kind: 'code', s: codeStart, e: i - t };
        inCode = false;
        codeTicks = 0;
        codeStart = -1;
        continue;
      }
      
      for (; t > 0; t--) {
        yield { kind: 'text', s: i - t, e: i - t + 1 };
      }
      continue;
    }
    
    if (inCode) {
      // Skip characters inside code spans - they'll be yielded as a single 'code' token
      i++;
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
    if (c === 0x5c && i + 1 < e && isEscapablePunctuation(u8[i + 1])) { // \
      yield { kind: 'text', s: i + 1, e: i + 2 };
      i += 2;
      continue;
    }

    // CommonMark angle autolinks: <scheme:value> and <name@example.com>.
    if (c === 0x3c) { // <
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
      let probe = i + 1;
      if (u8[probe] === 0x2f) probe++; // optional /
      const first = probe < e ? u8[probe] : 0;
      if (isAsciiAlpha(first) || first === 0x21) { // letter or ! (comments/doctype)
        let close = probe + 1;
        while (close < e && u8[close] !== 0x3e) close++; // >
        if (close < e) {
          yield { kind: 'rawHtml', s: i, e: close + 1 };
          i = close + 1;
          continue;
        }
      }
    }

    // ![alt](src)
    if (c === 0x21 && i + 1 < e && u8[i + 1] === 0x5b) { // ![ 
      const altClose = findBracket(u8, i + 2, e, 0x5d);
      if (altClose !== -1 && altClose + 1 < e && u8[altClose + 1] === 0x28) { // ](
        const srcClose = findBracket(u8, altClose + 2, e, 0x29); // )
        if (srcClose !== -1) {
          yield {
            kind: 'img',
            altS: i + 2,
            altE: altClose,
            srcS: altClose + 2,
            srcE: srcClose,
          };
          i = srcClose + 1;
          continue;
        }
      }
    }

    // [text](url) or [^footnote]
    if (c === 0x5b) { // [
      // Check for footnote reference [^id]
      if (i + 2 < e && u8[i + 1] === 0x5e) { // [^
        const close = findBracket(u8, i + 2, e, 0x5d); // ]
        if (close !== -1) {
          yield {
            kind: 'footnoteRef',
            idS: i + 2,
            idE: close,
          };
          i = close + 1;
          continue;
        }
      }
      
      // Regular link [text](url)
      const close = findBracket(u8, i + 1, e, 0x5d); // ]
      if (close !== -1 && close + 1 < e && u8[close + 1] === 0x28) { // (
        const endParen = findBracket(u8, close + 2, e, 0x29); // )
        if (endParen !== -1) {
          yield {
            kind: 'link',
            hrefS: close + 2,
            hrefE: endParen,
            textS: i + 1,
            textE: close,
          };
          i = endParen + 1;
          continue;
        }
      }
    }

    // Autolinks: http(s)://... OR www....
    if (
      (c === 0x68 && matchHttp(u8, i, e)) || // h (http)
      (c === 0x77 && matchWww(u8, i, e))     // w (www)
    ) {
      const isWww = c === 0x77;
      const { hrefStart, hrefEnd } = scanUrl(u8, i, e);
      yield { kind: 'autolink', s: hrefStart, e: hrefEnd, isWww };
      i = hrefEnd;
      continue;
    }

    // Strikethrough ~~text~~
    if (c === 0x7e) { // ~
      let j = i;
      while (j < e && u8[j] === 0x7e) j++;
      const runLen = j - i;
      if (runLen >= 2) {
        if (strikeStack.length > 0) {
          strikeStack.pop();
          yield { kind: 'strikeClose' };
        } else {
          strikeStack.push(i);
          yield { kind: 'strikeOpen' };
        }
        i = j;
        continue;
      }
    }

    // Emphasis (simple toggling for * and _, with separate handling for singles/doubles)
    if (c === 0x2a || c === 0x5f) { // * or _
      let j = i;
      while (j < e && u8[j] === c) j++;
      const runLen = j - i;
      
      if (runLen === 1 || runLen === 2) {
        const isStrong = runLen === 2;
        const stk = isStrong ? strongStack : emStack;
        
        // Check if this closes an existing emphasis
        const matchIdx = stk.findIndex(item => item.char === c);
        if (matchIdx !== -1) {
          // Close the emphasis
          stk.splice(matchIdx, 1);
          yield { kind: isStrong ? 'strongClose' : 'emClose' };
        } else {
          // Open new emphasis
          stk.push({ char: c, pos: i });
          yield { kind: isStrong ? 'strongOpen' : 'emOpen' };
        }
      } else {
        // Treat long runs as literal text
        yield { kind: 'text', s: i, e: j };
      }
      
      i = j;
      continue;
    }

    // Coalesce plain bytes until the next possible inline construct. UTF-8
    // continuation bytes cannot collide with these ASCII sentinels.
    let textEnd = i + 1;
    while (textEnd < e) {
      const next = u8[textEnd];
      if (
        next === 0x60 || // `
        next === 0x21 || // !
        next === 0x5b || // [
        next === 0x68 || // h (http)
        next === 0x77 || // w (www)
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
    yield { kind: 'text', s: i, e: textEnd };
    i = textEnd;
  }

  // Close any unclosed emphasis markers at the end of the span
  // This prevents deeply nested tags from cascading through the document
  while (strongStack.length > 0) {
    strongStack.pop();
    yield { kind: 'strongClose' };
  }
  while (emStack.length > 0) {
    emStack.pop();
    yield { kind: 'emClose' };
  }
  while (strikeStack.length > 0) {
    strikeStack.pop();
    yield { kind: 'strikeClose' };
  }
}
