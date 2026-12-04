/**
 * Byte-level utility functions for parsing
 */

import type { FenceInfo, FenceMeta, ListMarker, UrlScan } from './types';
import { TD } from './constants';
import { markdownString } from './markdown-strings';

export const isSpace = (c: number): boolean => c === 0x20 || c === 0x09;

export const isDigit = (c: number): boolean => c >= 0x30 && c <= 0x39;

export const isUrlChar = (c: number): boolean =>
  !(
    c <= 0x20 ||
    c === 0x3c || // <
    c === 0x3e || // >
    c === 0x5d || // ]
    c === 0x29 || // )
    c === 0x22 || // "
    c === 0x27    // '
  );

export function skipSpaces(u8: Uint8Array, s: number, e: number): number {
  while (s < e && isSpace(u8[s])) s++;
  return s;
}

export function isBlank(u8: Uint8Array, s: number, e: number): boolean {
  for (let i = s; i < e; i++) {
    if (!isSpace(u8[i])) return false;
  }
  return true;
}

export function hasRepeat(
  u8: Uint8Array,
  s: number,
  e: number,
  ch: number,
  n: number,
): boolean {
  for (let k = 0; k < n; k++) {
    if (s + k >= e || u8[s + k] !== ch) return false;
  }
  return true;
}

export function isHr(u8: Uint8Array, s: number, e: number): boolean {
  let marker = 0;
  let count = 0;

  for (let i = s; i < e; i++) {
    const c = u8[i];
    if (isSpace(c)) continue;
    if (c !== 0x2a && c !== 0x2d && c !== 0x5f) return false; // *, -, _
    if (marker !== 0 && c !== marker) return false;
    marker = c;
    count++;
  }

  return count >= 3;
}

export function detectFence(
  u8: Uint8Array,
  s: number,
  e: number,
): FenceInfo | null {
  if (s >= e) return null;
  
  const c = u8[s];
  if (c !== 0x60 && c !== 0x7e) return null; // ` or ~
  
  let i = s;
  let len = 0;
  
  while (i < e && u8[i] === c) {
    len++;
    i++;
  }
  
  if (len < 3) return null;
  if (c === 0x60) {
    for (let j = i; j < e; j++) if (u8[j] === c) return null;
  }
  return { ch: c, len };
}

/* export function parseFenceMeta(u8: Uint8Array, s: number, e: number): FenceMeta | undefined {
  // Skip leading and trailing spaces
  let start = s;
  let end = e;
  
  while (start < end && isSpace(u8[start])) start++;
  while (end > start && isSpace(u8[end - 1])) end--;
  
  if (start >= end) return undefined;

  // Initialize result
  const result: FenceMeta = {};
  
  // Track positions for language and meta parts
  let langStart = start;
  let langEnd = start;
  let metaStart = -1;
  let metaEnd = end;
  let colonFound = false;
  
  // Single pass to identify language and meta
  for (let i = start; i < end; i++) {
    if (isSpace(u8[i])) {
      if (langEnd === start) {
        // First space after language
        langEnd = i;
        metaStart = i + 1;
        while (metaStart < end && isSpace(u8[metaStart])) metaStart++;
        if (metaStart >= end) metaStart = -1;
      } 
        // 0x3A = ':' 
    } else if (u8[i] === 0x3A  && langEnd === start && !colonFound) {
      // First colon in language part
      langEnd = i;
      colonFound = true;
      metaStart = i + 1;
      while (metaStart < end && isSpace(u8[metaStart])) metaStart++;
      if (metaStart >= end) metaStart = -1;
    }
  }
  
  // If no spaces or colon found, entire content is language
  if (langEnd === start) langEnd = end;
  
  // Process language if present
  if (langEnd > langStart) {
    result.rawLang = utf8ToString(u8, langStart, langEnd); // Optional: implement direct copy if needed
    result.lang = utf8ToString(u8, langStart, langEnd).toLowerCase(); // Optional: implement lowercase in-place
  }
  
  // Process meta if present
  if (metaStart !== -1 && metaEnd > metaStart) {
    result.meta = utf8ToString(u8, metaStart, metaEnd); // Optional: implement direct copy
  }
  
  // Store infoString (entire trimmed content)
  result.infoString = utf8ToString(u8, start, end); // Optional: implement direct copy
  
  return result.infoString.length > 0 ? result : undefined;
} */

export function parseFenceMeta(
  u8: Uint8Array,
  s: number,
  e: number,
): FenceMeta | undefined {
  let start = skipSpaces(u8, s, e);
  let end = e;

  while (end > start && isSpace(u8[end - 1])) {
    end--;
  }

  if (end <= start) {
    return undefined;
  }

  const infoString = markdownString(u8, start, end).trim();

  if (!infoString) {
    return undefined;
  }

  const parts = infoString.split(/\s+/);
  let rawLang = parts.shift();
  const metaParts: string[] = [];

  if (rawLang && rawLang.includes(':')) {
    const [langPart, ...rest] = rawLang.split(':');
    rawLang = langPart;
    if (rest.length) {
      metaParts.push(rest.join(':'));
    }
  }

  if (parts.length) {
    metaParts.push(parts.join(' '));
  }

  const meta = metaParts.join(' ').trim();

  const result: FenceMeta = { infoString };

  if (rawLang && rawLang.length) {
    result.rawLang = rawLang;
    result.lang = rawLang.toLowerCase();
  }

  if (meta) {
    result.meta = meta;
  }

  return result;
}

function contentStartAfterListMarker(
  u8: Uint8Array,
  markerEnd: number,
  lineEnd: number,
): number | null {
  if (markerEnd === lineEnd) return lineEnd;

  let i = markerEnd;
  if (u8[i] === 0x09) return i + 1; // tab

  let spaces = 0;
  while (i < lineEnd && u8[i] === 0x20 && spaces < 4) {
    i++;
    spaces++;
  }
  return spaces > 0 ? i : null;
}

export function parseListMarker(
  u8: Uint8Array,
  s: number,
  e: number,
): ListMarker | null {
  let i = s;
  let indent = 0;
  
  while (i < e && isSpace(u8[i])) {
    indent += u8[i] === 0x09 ? 4 : 1;
    i++;
  }
  
  if (i >= e) return null;
  
  const c = u8[i];
  
  // Unordered list: -, *, +
  if (
    c === 0x2d || c === 0x2a || c === 0x2b
  ) {
    const afterStart = contentStartAfterListMarker(u8, i + 1, e);
    if (afterStart !== null) {
      return { type: 'ul', indent, afterStart, afterEnd: e };
    }
  }
  
  // Ordered list: 1. / 1) with a bounded 1-9 digit start number.
  if (isDigit(c)) {
    let j = i;
    let digits = 0;
    let start = 0;
    while (j < e && isDigit(u8[j]) && digits < 9) {
      start = start * 10 + (u8[j] - 0x30);
      j++;
      digits++;
    }
    if (
      digits > 0 &&
      (j >= e || !isDigit(u8[j])) &&
      j < e &&
      (u8[j] === 0x2e || u8[j] === 0x29)
    ) {
      const afterStart = contentStartAfterListMarker(u8, j + 1, e);
      if (afterStart !== null) {
        return { type: 'ol', indent, afterStart, afterEnd: e, start };
      }
    }
  }
  
  return null;
}

export function findBracket(
  u8: Uint8Array,
  s: number,
  e: number,
  closing: number,
): number {
  let depth = 0;
  
  for (let i = s; i < e; i++) {
    const c = u8[i];
    if (c === 0x5b) depth++; // [
    if (c === closing) {
      if (depth === 0) return i;
      depth--;
    }
  }
  
  return -1;
}

export function matchHttp(u8: Uint8Array, i: number, e: number): boolean {
  if (
    i + 7 < e &&
    u8[i] === 0x68 &&     // h
    u8[i + 1] === 0x74 && // t
    u8[i + 2] === 0x74 && // t
    u8[i + 3] === 0x70    // p
  ) {
    let j = i + 4;
    if (j < e && u8[j] === 0x73) j++; // optional 's'
    return (
      j + 2 < e &&
      u8[j] === 0x3a &&     // :
      u8[j + 1] === 0x2f && // /
      u8[j + 2] === 0x2f    // /
    );
  }
  return false;
}

export function matchWww(u8: Uint8Array, i: number, e: number): boolean {
  return (
    i + 3 < e &&
    u8[i] === 0x77 &&     // w
    u8[i + 1] === 0x77 && // w
    u8[i + 2] === 0x77 && // w
    u8[i + 3] === 0x2e    // .
  );
}

export function scanUrl(u8: Uint8Array, i: number, e: number): UrlScan {
  let j = i;
  
  if (u8[i] === 0x77) {
    // www.
    while (j < e && isUrlChar(u8[j])) j++;
  } else {
    // http:// or https://
    const offset = u8[i + 4] === 0x73 ? 8 : 7; // https:// or http://
    j = i + offset;
    while (j < e && isUrlChar(u8[j])) j++;
  }
  
  return { hrefStart: i, hrefEnd: j };
}

/**
 * Detect if line is a table separator: |---|:---:|---:|
 * Outer pipes are optional.
 * Returns alignments for each column
 */
export function isTableSeparator(
  u8: Uint8Array,
  start: number,
  end: number,
): { isTable: boolean; alignments: Array<'left' | 'center' | 'right' | undefined> } {
  let i = skipSpaces(u8, start, end);
  const alignments: Array<'left' | 'center' | 'right' | undefined> = [];

  if (i < end && u8[i] === 0x7c) i++; // Optional leading |.
  
  while (i < end) {
    i = skipSpaces(u8, i, end);
    if (i >= end) break;
    
    // Check for alignment markers
    let leftColon = false;
    let rightColon = false;
    
    if (u8[i] === 0x3a) { // :
      leftColon = true;
      i++;
    }
    
    // Must have at least one dash
    let hasDash = false;
    while (i < end && u8[i] === 0x2d) { // -
      hasDash = true;
      i++;
    }
    
    if (!hasDash) {
      return { isTable: false, alignments: [] };
    }
    
    if (i < end && u8[i] === 0x3a) { // :
      rightColon = true;
      i++;
    }
    
    // Determine alignment
    if (leftColon && rightColon) {
      alignments.push('center');
    } else if (rightColon) {
      alignments.push('right');
    } else {
      alignments.push(leftColon ? 'left' : undefined);
    }
    
    i = skipSpaces(u8, i, end);
    
    // Should have | or end
    if (i < end && u8[i] === 0x7c) { // |
      i++;
      i = skipSpaces(u8, i, end);
      if (i >= end) break; // Optional trailing |.
    } else if (i < end) {
      return { isTable: false, alignments: [] };
    }
  }
  
  return { isTable: alignments.length > 0, alignments };
}

/**
 * Parse table row into cells
 */
export function parseTableRow(
  u8: Uint8Array,
  start: number,
  end: number,
): Array<{ s: number; e: number }> {
  const cells: Array<{ s: number; e: number }> = [];
  while (end > start && isSpace(u8[end - 1])) end--;
  let i = skipSpaces(u8, start, end);
  
  // Skip leading |
  if (i < end && u8[i] === 0x7c) { // |
    i++;
  }
  
  while (i < end) {
    i = skipSpaces(u8, i, end);
    const cellStart = i;
    
    // Find next | or end
    while (i < end && u8[i] !== 0x7c) {
      if (u8[i] === 0x5c && i + 1 < end) i++;
      i++;
    }
    
    // Trim trailing spaces from cell content
    let cellEnd = i;
    while (cellEnd > cellStart && isSpace(u8[cellEnd - 1])) {
      cellEnd--;
    }
    
    if (cellEnd > cellStart) {
      cells.push({ s: cellStart, e: cellEnd });
    } else {
      cells.push({ s: cellStart, e: cellStart }); // Empty cell
    }
    
    // Skip |
    if (i < end && u8[i] === 0x7c) { // |
      i++;
    }
  }
  
  return cells;
}

/**
 * Detect info block start: ::: info, ::: warning, etc.
 */
export function detectInfoBlock(
  u8: Uint8Array,
  start: number,
  end: number,
): { isInfo: boolean; type?: string; isClose?: boolean } {
  let i = skipSpaces(u8, start, end);
  
  // Check for :::
  if (i + 3 > end || u8[i] !== 0x3a || u8[i + 1] !== 0x3a || u8[i + 2] !== 0x3a) { // :::
    return { isInfo: false };
  }
  i += 3;
  
  i = skipSpaces(u8, i, end);
  
  // If nothing after :::, it's a closing tag
  if (i >= end) {
    return { isInfo: true, isClose: true };
  }
  
  // Extract type
  const typeStart = i;
  while (i < end && !isSpace(u8[i])) {
    i++;
  }
  
  const typeBytes = u8.subarray(typeStart, i);
  const type = TD.decode(typeBytes).toLowerCase();
  
  if (type === 'info' || type === 'warning' || type === 'error' || type === 'success') {
    return { isInfo: true, type };
  }
  
  return { isInfo: false };
}

/**
 * Determine the expected length (in bytes) of a UTF-8 sequence from its lead byte.
 * Returns 0 for invalid lead bytes.
 */
function utf8SequenceLength(lead: number): number {
  if (lead <= 0x7f) return 1;
  if ((lead & 0b1110_0000) === 0b1100_0000) return 2;
  if ((lead & 0b1111_0000) === 0b1110_0000) return 3;
  if ((lead & 0b1111_1000) === 0b1111_0000) return 4;
  return 0;
}

/**
 * Clamp the end offset of a slice so it never splits a UTF-8 code point.
 * If the provided end already aligns with a code point boundary it is returned as-is.
 * If the end lands inside a code point and the full sequence fits within maxEnd,
 * the end is extended to include the remaining continuation bytes. Otherwise the
 * partial sequence is dropped to preserve well-formed UTF-8.
 */
export function clampUtf8SliceEnd(
  u8: Uint8Array,
  start: number,
  end: number,
  maxEnd: number = end,
): number {
  if (end <= start) return end;
  if (end > u8.length) end = u8.length;
  if (maxEnd > u8.length) maxEnd = u8.length;

  const last = u8[end - 1];
  if ((last & 0b1000_0000) === 0) {
    // ASCII, already aligned.
    return end;
  }

  let leadIndex = end - 1;
  while (leadIndex > start && (u8[leadIndex] & 0b1100_0000) === 0b1000_0000) {
    leadIndex--;
  }

  const leadByte = u8[leadIndex];
  if ((leadByte & 0b1100_0000) === 0b1000_0000) {
    // We ran out of buffer before finding a lead byte; treat as aligned.
    return end;
  }

  const expected = utf8SequenceLength(leadByte);
  if (expected === 0) {
    return end;
  }

  const have = end - leadIndex;
  if (have === expected) {
    return end;
  }

  if (have < expected) {
    const extended = end + (expected - have);
    if (extended <= maxEnd) {
      return extended;
    }
    return leadIndex;
  }

  // have > expected: clamp back to the end of this code point
  const clamped = leadIndex + expected;
  return clamped <= end ? clamped : end;
}

/**
 * Determine if a URL is allowed based on protocol allowlist.
 * - Allowed protocols: http, https, mailto
 * - Relative URLs (no protocol before first '/' or '?') are allowed
 */
export function isUrlAllowed(u8: Uint8Array, s: number, e: number): boolean {
  let i = s;
  let colonAt = -1;
  while (i < e) {
    const c = u8[i];
    if (c === 0x3a) { // ':'
      colonAt = i;
      break;
    }
    if (c === 0x2f || c === 0x3f || c === 0x23) { // '/', '?', '#'
      // No protocol before path/query/fragment → relative
      return true;
    }
    i++;
  }
  if (colonAt === -1) {
    // No ':' found → relative or hostname-only → allow
    return true;
  }
  // Compare lowercase protocol prefix
  const protEnd = colonAt;
  const len = protEnd - s;
  if (len <= 0) return false;

  // Fast-path checks for 'http' and 'mailto'
  // http / https
  if (len === 4 &&
      (u8[s] | 32) === 0x68 && // h
      (u8[s+1] | 32) === 0x74 && // t
      (u8[s+2] | 32) === 0x74 && // t
      (u8[s+3] | 32) === 0x70) { // p
    return true;
  }
  // mailto
  if (len === 6 &&
      (u8[s] | 32) === 0x6d && // m
      (u8[s+1] | 32) === 0x61 && // a
      (u8[s+2] | 32) === 0x69 && // i
      (u8[s+3] | 32) === 0x6c && // l
      (u8[s+4] | 32) === 0x74 && // t
      (u8[s+5] | 32) === 0x6f) { // o
    return true;
  }
  return false;
}

const ABSOLUTE_PROTOCOL_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const URL_RESOLUTION_BASE = 'https://smdp.invalid/';
const MARKDOWN_PATH_RE = /\.(md|markdown|mdown|mdx)$/i;
const IMAGE_PATH_RE = /\.(apng|avif|bmp|gif|ico|jpe?g|png|svg|tiff?|webp)$/i;

function splitPathSegments(pathname: string): string[] {
  return pathname.split('/').filter(Boolean);
}

function normalizeGitHubContentUrl(urlLike: string): string {
  let parsed: URL;
  try {
    parsed = new URL(urlLike);
  } catch {
    return urlLike;
  }

  if (parsed.hostname === 'raw.githubusercontent.com') {
    return urlLike;
  }

  if (parsed.hostname !== 'github.com') {
    return urlLike;
  }

  const segments = splitPathSegments(parsed.pathname);
  if (segments.length < 5) {
    return urlLike;
  }

  const owner = segments[0];
  const repo = segments[1];
  const marker = segments[2];
  const ref = segments[3];
  const restPath = segments.slice(4).join('/');

  if (!owner || !repo || !ref || !restPath) {
    return urlLike;
  }

  if (marker !== 'blob' && marker !== 'raw') {
    return urlLike;
  }

  const lowerPath = restPath.toLowerCase();
  if (!MARKDOWN_PATH_RE.test(lowerPath) && !IMAGE_PATH_RE.test(lowerPath)) {
    return urlLike;
  }

  const normalized = new URL(
    `https://raw.githubusercontent.com/${owner}/${repo}/${ref}/${restPath}`,
  );
  normalized.search = parsed.search;
  normalized.hash = parsed.hash;
  return normalized.toString();
}

export function defaultUrlAllowlist(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return true;
  try {
    // Resolve against a stable base to normalize obfuscated schemes like
    // "java\tscript:" before protocol checks.
    const parsed = new URL(trimmed, URL_RESOLUTION_BASE);
    const protocol = parsed.protocol.toLowerCase();
    return protocol === 'http:' || protocol === 'https:' || protocol === 'mailto:';
  } catch {
    return false;
  }
}

export function resolveUrlRelativeToBase(url: string, baseUrl: string | undefined): string {
  const trimmed = url.trim();
  if (!trimmed) {
    return url;
  }

  const normalizedDirect = normalizeGitHubContentUrl(trimmed);
  const directResult = normalizedDirect === trimmed ? url : normalizedDirect;

  if (!baseUrl) {
    return directResult;
  }

  if (trimmed.startsWith('//') || ABSOLUTE_PROTOCOL_RE.test(trimmed)) {
    return directResult;
  }
  try {
    const resolved = new URL(trimmed, baseUrl);
    return normalizeGitHubContentUrl(resolved.toString());
  } catch {
    return directResult;
  }
}
