/**
 * Block event generator for parsing block-level structures
 * (headings, blockquotes, lists, code blocks, paragraphs, etc.)
 */

import type { BlockEvent, BlockState } from './types';
import { lineSpans } from './line-parser';
import { TD } from './constants';
import {
  isBlank,
  isHr,
  detectFence,
  parseListMarker,
  skipSpaces,
  hasRepeat,
  isSpace,
  isTableSeparator,
  parseTableRow,
  detectInfoBlock,
  parseFenceMeta,
  clampUtf8SliceEnd,
} from './utils';

export interface BlockParseOptions {
  allowRawHtml?: boolean;
  math?: boolean;
}

const MATH_FENCE_META = {
  infoString: 'math',
  lang: 'math',
  rawLang: 'math',
} as const;

const MAX_MATH_DELIMITER_LOOKAHEAD = 1_048_576;

interface MathLookaheadState {
  cursor: number;
  inPartialLine: boolean;
  dollar: Map<number, MathDelimiterQueue>;
  bracket: Map<number, MathDelimiterQueue>;
}

interface MathDelimiterQueue {
  positions: number[];
  ends: number[];
  cursor: number;
}

function trimLine(u8: Uint8Array, s: number, e: number): { s: number; e: number } {
  s = skipSpaces(u8, s, e);
  while (e > s && isSpace(u8[e - 1])) e--;
  return { s, e };
}

function isExactBytes(
  u8: Uint8Array,
  s: number,
  e: number,
  first: number,
  second: number,
): boolean {
  const span = trimLine(u8, s, e);
  return span.e - span.s === 2 && u8[span.s] === first && u8[span.s + 1] === second;
}

const RAW_HTML_BLOCK_TAGS = new Set([
  'details',
  'summary',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'th',
  'td',
  'caption',
  'colgroup',
  'col',
]);

function isAsciiAlphaNum(byte: number): boolean {
  const lower = byte | 32;
  return (lower >= 0x61 && lower <= 0x7a) || (byte >= 0x30 && byte <= 0x39);
}

type RawHtmlBlockTag = {
  tagName: string;
  isClosing: boolean;
};

function parseRawHtmlBlockTag(u8: Uint8Array, s: number, e: number): RawHtmlBlockTag | null {
  let i = skipSpaces(u8, s, e);
  if (i >= e || u8[i] !== 0x3c) return null; // <
  i++;
  let isClosing = false;
  if (i < e && u8[i] === 0x2f) {
    isClosing = true;
    i++;
  } // optional /
  const nameStart = i;
  while (i < e && isAsciiAlphaNum(u8[i])) i++;
  if (i <= nameStart) return null;
  const tagName = TD.decode(u8.subarray(nameStart, i)).toLowerCase();
  return { tagName, isClosing };
}

function hasSummaryCloseTagOnLine(u8: Uint8Array, s: number, e: number): boolean {
  return TD.decode(u8.subarray(s, e)).toLowerCase().includes('</summary');
}

function hasTablePipe(u8: Uint8Array, s: number, e: number): boolean {
  for (let i = s; i < e; i++) {
    if (u8[i] === 0x7c) return true; // |
  }
  return false;
}

type ParsedHeading = { level: number; s: number; e: number };

function parseAtxHeadingLine(
  u8: Uint8Array,
  s: number,
  e: number,
): ParsedHeading | null {
  let i = s;
  let level = 0;
  while (i < e && u8[i] === 0x23) { // #
    level++;
    i++;
  }
  if (level === 0 || level > 6 || (i < e && !isSpace(u8[i]))) return null;

  const contentStart = skipSpaces(u8, i, e);
  let contentEnd = e;
  while (contentEnd > contentStart && isSpace(u8[contentEnd - 1])) contentEnd--;

  let hashStart = contentEnd;
  while (hashStart > contentStart && u8[hashStart - 1] === 0x23) hashStart--;
  if (
    hashStart < contentEnd &&
    (hashStart === contentStart || isSpace(u8[hashStart - 1]))
  ) {
    contentEnd = hashStart;
    while (contentEnd > contentStart && isSpace(u8[contentEnd - 1])) contentEnd--;
  }

  return { level, s: contentStart, e: contentEnd };
}

function isAtxHeadingLine(u8: Uint8Array, s: number, e: number): boolean {
  return parseAtxHeadingLine(u8, s, e) !== null;
}

function detectSetextHeadingUnderline(
  u8: Uint8Array,
  s: number,
  e: number,
): 1 | 2 | null {
  let i = s;
  let indent = 0;
  while (i < e && isSpace(u8[i])) {
    indent += u8[i] === 0x09 ? 4 : 1;
    if (indent > 3) return null;
    i++;
  }
  if (i >= e) return null;

  const marker = u8[i];
  if (marker !== 0x3d && marker !== 0x2d) return null; // = or -
  let count = 0;
  while (i < e && u8[i] === marker) {
    count++;
    i++;
  }
  while (i < e && isSpace(u8[i])) i++;
  if (i !== e || count === 0) return null;
  // A lone dash is an empty list marker rather than a Setext underline.
  if (marker === 0x2d && count === 1) return null;
  return marker === 0x3d ? 1 : 2;
}

function canBeSetextHeadingText(
  u8: Uint8Array,
  s: number,
  e: number,
  allowRawHtml: boolean,
): boolean {
  if (isBlank(u8, s, e)) return false;
  if (isAtxHeadingLine(u8, s, e)) return false;
  if (u8[s] === 0x3e) return false; // >
  if (isFootnoteDefinitionLine(u8, s, e)) return false;
  if (detectInfoBlock(u8, s, e).isInfo) return false;
  if (detectFence(u8, s, e)) return false;
  if (parseListMarker(u8, s, e)) return false;
  if (isHr(u8, s, e)) return false;
  if (allowRawHtml) {
    const rawTag = parseRawHtmlBlockTag(u8, s, e);
    if (rawTag && RAW_HTML_BLOCK_TAGS.has(rawTag.tagName)) return false;
  }
  return true;
}

function parseParagraphLine(
  u8: Uint8Array,
  s: number,
  e: number,
): { e: number; hardBreak: boolean } {
  if (e <= s) return { e, hardBreak: false };

  let trailingSpaces = 0;
  while (e - trailingSpaces > s && u8[e - trailingSpaces - 1] === 0x20) {
    trailingSpaces++;
  }
  if (trailingSpaces >= 2) {
    return { e: e - trailingSpaces, hardBreak: true };
  }

  if (trailingSpaces === 0 && u8[e - 1] === 0x5c) { // \
    let slashCount = 0;
    let i = e;
    while (i > s && u8[i - 1] === 0x5c) {
      slashCount++;
      i--;
    }
    if ((slashCount & 1) === 1) {
      return { e: e - 1, hardBreak: true };
    }
  }

  return { e, hardBreak: false };
}

function isFootnoteDefinitionLine(
  u8: Uint8Array,
  s: number,
  e: number,
): boolean {
  if (s + 4 >= e || u8[s] !== 0x5b || u8[s + 1] !== 0x5e) return false; // [^
  let i = s + 2;
  while (i < e && u8[i] !== 0x5d) i++; // ]
  return i + 1 < e && u8[i + 1] === 0x3a; // :
}

function isTableRowContinuation(
  u8: Uint8Array,
  start: number,
  end: number,
  allowRawHtml: boolean,
): boolean {
  const i = skipSpaces(u8, start, end);
  if (i >= end || !hasTablePipe(u8, i, end)) return false;
  if (u8[i] === 0x7c) return true; // Explicit leading pipe.

  // Pipe-less rows are valid GFM table rows, but block constructs still end
  // the table instead of becoming cell content.
  if (u8[i] === 0x3e) return false; // >
  if (isAtxHeadingLine(u8, i, end)) return false;
  if (isFootnoteDefinitionLine(u8, i, end)) return false;
  if (detectInfoBlock(u8, i, end).isInfo) return false;
  if (detectFence(u8, i, end)) return false;
  if (parseListMarker(u8, i, end)) return false;
  if (isHr(u8, i, end)) return false;

  if (allowRawHtml) {
    const rawTag = parseRawHtmlBlockTag(u8, i, end);
    if (rawTag && RAW_HTML_BLOCK_TAGS.has(rawTag.tagName)) return false;
  }

  return true;
}

function skipBlockquotePrefixes(
  u8: Uint8Array,
  s: number,
  e: number,
  maxPrefixes: number,
): { index: number; count: number } {
  let i = s;
  let count = 0;

  while (i < e && count < maxPrefixes) {
    const c = u8[i];
    if (isSpace(c)) {
      i++;
      continue;
    }
    if (c === 0x3e) { // >
      count++;
      i++;
      if (i < e && u8[i] === 0x20) i++;
      continue;
    }
    break;
  }

  return { index: i, count };
}

function cacheMathDelimiterLine(
  u8: Uint8Array,
  lineStart: number,
  lineEnd: number,
  state: MathLookaheadState,
): void {
  const stripped = skipBlockquotePrefixes(u8, lineStart, lineEnd, lineEnd - lineStart + 1);
  const span = trimLine(u8, stripped.index, lineEnd);
  if (span.e - span.s !== 2) return;

  let buckets: Map<number, MathDelimiterQueue> | null = null;
  if (u8[span.s] === 0x24 && u8[span.s + 1] === 0x24) {
    buckets = state.dollar;
  } else if (u8[span.s] === 0x5c && u8[span.s + 1] === 0x5d) {
    buckets = state.bracket;
  }
  if (!buckets) return;

  let queue = buckets.get(stripped.count);
  if (!queue) {
    queue = { positions: [], ends: [], cursor: 0 };
    buckets.set(stripped.count, queue);
  }
  queue.positions.push(lineStart);
  queue.ends.push(lineEnd);
}

function scanNextMathDelimiterLine(
  u8: Uint8Array,
  limit: number,
  state: MathLookaheadState,
): boolean {
  const initialCursor = state.cursor;
  let i = initialCursor;

  // A prior bounded query may have stopped in the middle of a long line. Its
  // suffix cannot become a delimiter-only line merely because a later query
  // resumes there, so discard the remainder before inspecting another line.
  if (state.inPartialLine) {
    while (i < limit && u8[i] !== 0x0a && u8[i] !== 0x0d) i++;
    state.cursor = i;
    if (i === limit) return i > initialCursor;
    state.inPartialLine = false;
  }

  while (i < limit && (u8[i] === 0x0a || u8[i] === 0x0d)) i++;
  if (i === limit) {
    state.cursor = i;
    return i > initialCursor;
  }

  const lineStart = i;
  while (i < limit && u8[i] !== 0x0a && u8[i] !== 0x0d) i++;
  if (i === limit && limit < u8.length && u8[i] !== 0x0a && u8[i] !== 0x0d) {
    state.cursor = i;
    state.inPartialLine = true;
    return i > initialCursor;
  }

  cacheMathDelimiterLine(u8, lineStart, i, state);
  state.cursor = i;
  return i > initialCursor;
}

function hasCachedMathClose(
  buckets: Map<number, MathDelimiterQueue>,
  blockquoteLevel: number,
  start: number,
  limit: number,
): boolean {
  const queue = buckets.get(blockquoteLevel);
  if (!queue) return false;
  while (
    queue.cursor < queue.positions.length &&
    queue.positions[queue.cursor] < start
  ) {
    queue.cursor++;
  }
  return queue.cursor < queue.positions.length && queue.ends[queue.cursor] <= limit;
}

function findMathCloseAhead(
  u8: Uint8Array,
  start: number,
  delimiter: '$$' | '\\]',
  blockquoteLevel: number,
  state: MathLookaheadState,
): boolean {
  const limit = Math.min(u8.length, start + MAX_MATH_DELIMITER_LOOKAHEAD);
  const buckets = delimiter === '$$' ? state.dollar : state.bracket;

  if (hasCachedMathClose(buckets, blockquoteLevel, start, limit)) return true;

  // Opening-delimiter queries arrive in source order. If the main parser has
  // advanced beyond the lazy scanner, candidates in the skipped region can no
  // longer close this or any later opener.
  if (state.cursor < start) {
    state.cursor = start;
    state.inPartialLine = false;
  }

  while (state.cursor < limit) {
    if (!scanNextMathDelimiterLine(u8, limit, state)) break;
    if (hasCachedMathClose(buckets, blockquoteLevel, start, limit)) return true;
  }
  return false;
}

/**
 * Events:
 *  bqOpen / bqClose
 *  hr
 *  heading{level,s,e}
 *  listOpen{kind:'ul'|'ol', indent} / listItem{s,e} / listClose{kind}
 *  paraLine{s,e}
 *  codeOpen / codeText{s,e} / codeClose
 */
export function* blocks(
  u8: Uint8Array,
  options: BlockParseOptions = {},
): Generator<BlockEvent> {
  const allowRawHtml = options.allowRawHtml === true;
  const mathEnabled = options.math !== false;
  let mathClose: { delimiter: '$$' | '\\]'; blockquoteLevel: number } | null = null;
  const mathLookahead: MathLookaheadState = {
    cursor: 0,
    inPartialLine: false,
    dollar: new Map(),
    bracket: new Map(),
  };
  const st: BlockState = {
    bqLevel: 0,
    listStack: [],
    inFence: false,
    fenceCh: 0,
    fenceLen: 0,
    fenceInfo: undefined,
    inRawSummary: false,
    inTable: false,
    tableAlignments: [],
    inInfo: false,
  };
  
  const iterator = lineSpans(u8)[Symbol.iterator]();
  let current = iterator.next();
  let next = iterator.next();

  while (!current.done) {
    const { start, end } = current.value;
    let skipNext = false;
    try {

    // A table must close before any following block is emitted. Keeping this
    // check ahead of headings, info blocks, raw HTML, and footnotes prevents
    // those blocks from being nested inside <tbody> or reordered by buffered
    // renderers.
    if (st.inTable) {
      if (isTableRowContinuation(u8, start, end, allowRawHtml)) {
        const cells = parseTableRow(u8, start, end);
        yield { type: 'tableRow', cells };
        continue;
      }

      st.inTable = false;
      st.tableAlignments = [];
      yield { type: 'tableClose' };
      // Process the same non-table line normally below.
    }

    if (mathClose) {
      let lineStart = start;
      let exactBlockquoteDepth = mathClose.blockquoteLevel === 0;
      if (mathClose.blockquoteLevel > 0) {
        const stripped = skipBlockquotePrefixes(u8, start, end, mathClose.blockquoteLevel);
        exactBlockquoteDepth = stripped.count === mathClose.blockquoteLevel;
        if (stripped.count > 0) lineStart = stripped.index;
      }
      const closes = exactBlockquoteDepth && mathClose.delimiter === '$$'
        ? isExactBytes(u8, lineStart, end, 0x24, 0x24)
        : exactBlockquoteDepth && isExactBytes(u8, lineStart, end, 0x5c, 0x5d);
      if (closes) {
        mathClose = null;
        yield { type: 'codeClose' };
      } else {
        yield { type: 'codeText', s: lineStart, e: end };
      }
      continue;
    }
    
    // Handle info blocks
    const infoCheck = detectInfoBlock(u8, start, end);
    if (infoCheck.isInfo) {
      if (infoCheck.isClose) {
        if (st.inInfo) {
          st.inInfo = false;
          delete st.infoType;
          yield { type: 'infoClose' };
        }
        continue;
      } else if (infoCheck.type) {
        st.inInfo = true;
        st.infoType = infoCheck.type;
        yield { type: 'infoOpen', infoType: infoCheck.type as 'info' | 'warning' | 'error' | 'success' };
        continue;
      }
    }
    
    if (st.inFence) {
      let lineStart = start;
      if (st.bqLevel > 0) {
        const stripped = skipBlockquotePrefixes(u8, start, end, st.bqLevel);
        if (stripped.count > 0) {
          lineStart = stripped.index;
        }
      }

      let i = skipSpaces(u8, lineStart, end);
      if (hasRepeat(u8, i, end, st.fenceCh, st.fenceLen)) {
        st.inFence = false;
        st.fenceCh = 0;
        st.fenceLen = 0;
        st.fenceInfo = undefined;
        yield { type: 'codeClose' };
        continue;
      }
      yield { type: 'codeText', s: lineStart, e: end };
      continue;
    }

    // Blockquote prefixes
    let i = start;
    let bq = 0;
    
    while (i < end) {
      const c = u8[i];
      if (isSpace(c)) {
        i++;
        continue;
      }
      if (c === 0x3e) { // >
        bq++;
        i++;
        if (i < end && u8[i] === 0x20) i++;
        continue;
      }
      break;
    }
    
    while (st.bqLevel < bq) {
      st.bqLevel++;
      yield { type: 'bqOpen' };
    }
    while (st.bqLevel > bq) {
      st.bqLevel--;
      yield { type: 'bqClose' };
    }

    if (allowRawHtml && st.inRawSummary) {
      yield { type: 'rawHtmlLine', s: i, e: end };
      const rawTag = parseRawHtmlBlockTag(u8, i, end);
      if (rawTag && rawTag.tagName === 'summary' && rawTag.isClosing) {
        st.inRawSummary = false;
      }
      continue;
    }


    // Display math is represented with the existing buffered code events so
    // every renderer retains the streaming block contract. Both delimiter-only
    // and compact one-line forms are supported.
    if (mathEnabled) {
      const span = trimLine(u8, i, end);
      const dollarOpen = span.e - span.s >= 2 && u8[span.s] === 0x24 && u8[span.s + 1] === 0x24;
      const bracketOpen = span.e - span.s >= 2 && u8[span.s] === 0x5c && u8[span.s + 1] === 0x5b;
      if (dollarOpen || bracketOpen) {
        const closeA = dollarOpen ? 0x24 : 0x5c;
        const closeB = dollarOpen ? 0x24 : 0x5d;
        const contentStart = span.s + 2;
        const hasInlineClose = span.e - contentStart >= 2 &&
          u8[span.e - 2] === closeA && u8[span.e - 1] === closeB;
        let hasBlockClose = false;
        if (!hasInlineClose && span.e === contentStart) {
          hasBlockClose = findMathCloseAhead(
            u8,
            end,
            dollarOpen ? '$$' : '\\]',
            st.bqLevel,
            mathLookahead,
          );
        }
        if (hasInlineClose || hasBlockClose) {
          yield { type: 'codeOpen', info: MATH_FENCE_META };
          if (hasInlineClose) {
            if (span.e - 2 > contentStart) {
              yield { type: 'codeText', s: contentStart, e: span.e - 2 };
            }
            yield { type: 'codeClose' };
          } else if (hasBlockClose) {
            mathClose = {
              delimiter: dollarOpen ? '$$' : '\\]',
              blockquoteLevel: st.bqLevel,
            };
          }
          continue;
        }
        // An opening delimiter with trailing content must close on this line;
        // otherwise it falls through as literal text and cannot consume later
        // Markdown blocks.
      }
    }

    if (isBlank(u8, i, end)) {
      // Blank line closes lists
      while (st.listStack.length) {
        const item = st.listStack.pop()!;
        yield { type: 'listClose', kind: item.kind };
      }
      continue;
    }

    if (allowRawHtml) {
      const rawTag = parseRawHtmlBlockTag(u8, i, end);
      if (rawTag && RAW_HTML_BLOCK_TAGS.has(rawTag.tagName)) {
        if (
          rawTag.tagName === 'summary' &&
          !rawTag.isClosing &&
          !hasSummaryCloseTagOnLine(u8, i, end)
        ) {
          st.inRawSummary = true;
        } else if (rawTag.tagName === 'summary' && rawTag.isClosing) {
          st.inRawSummary = false;
        }
        yield { type: 'rawHtmlLine', s: i, e: end };
        continue;
      }
    }

    // ATX headings, including empty headings and optional closing hashes.
    const atxHeading = parseAtxHeadingLine(u8, i, end);
    if (atxHeading) {
      yield { type: 'heading', ...atxHeading };
      continue;
    }

    // Single-line Setext headings. The existing one-line lookahead lets the
    // parser consume the underline without buffering or constructing a tree.
    if (!next.done && canBeSetextHeadingText(u8, i, end, allowRawHtml)) {
      const nextContent = skipBlockquotePrefixes(
        u8,
        next.value.start,
        next.value.end,
        st.bqLevel,
      );
      if (nextContent.count === st.bqLevel) {
        const setextLevel = detectSetextHeadingUnderline(
          u8,
          nextContent.index,
          next.value.end,
        );
        if (setextLevel) {
          yield { type: 'heading', level: setextLevel, s: i, e: end };
          skipNext = true;
          continue;
        }
      }
    }

    // Footnote definitions [^id]: content
    if (i + 4 < end && u8[i] === 0x5b && u8[i + 1] === 0x5e) { // [^
      let j = i + 2;
      while (j < end && u8[j] !== 0x5d) j++; // Find ]
      if (j < end && j + 1 < end && u8[j + 1] === 0x3a) { // ]:
        const idS = i + 2;
        const idE = j;
        let contentStart = j + 2;
        // Skip whitespace after colon
        while (contentStart < end && u8[contentStart] === 0x20) contentStart++;
        yield {
          type: 'footnoteDef',
          idS,
          idE,
          contentS: contentStart,
          contentE: end,
        };
        continue;
      }
    }

    // Tables support optional outer pipes. At least one pipe is required in
    // the header to avoid treating a plain `---` line as a one-column table.
    if (i < end && hasTablePipe(u8, i, end) && !next.done) {
      const nextLine = next.value;
      const sepCheck = isTableSeparator(u8, nextLine.start, nextLine.end);
      const headerCells = parseTableRow(u8, i, end);

      if (
        sepCheck.isTable &&
        headerCells.length === sepCheck.alignments.length
      ) {
        st.inTable = true;
        st.tableAlignments = sepCheck.alignments;
        yield { type: 'tableOpen' };
        
        const headerWithAlign = headerCells.map((cell, idx) => ({
          ...cell,
          align: st.tableAlignments[idx] || 'left',
        }));
        yield { type: 'tableHeader', cells: headerWithAlign };
        
        skipNext = true; // Skip separator line
        continue;
      }
    }

    // HR
    if (isHr(u8, i, end)) {
      yield { type: 'hr' };
      continue;
    }

    // Fenced code start
    {
      const f = detectFence(u8, i, end);
      if (f) {
        st.inFence = true;
        st.fenceCh = f.ch;
        st.fenceLen = f.len;
        const info = parseFenceMeta(u8, i + f.len, end);
        st.fenceInfo = info;
        if (info) {
          yield { type: 'codeOpen', info };
        } else {
          yield { type: 'codeOpen' };
        }
        continue;
      }
    }

    // Lists
    const leadingIndent = i - start;
    const li = parseListMarker(u8, i, end);
    if (li) {
      li.indent += leadingIndent;

      // Step back up the stack until we reach a matching indent
      while (
        st.listStack.length &&
        st.listStack[st.listStack.length - 1].indent > li.indent
      ) {
        const item = st.listStack.pop()!;
        yield { type: 'listClose', kind: item.kind };
      }

      // Replace list at the same indent when the marker kind changes
      while (st.listStack.length) {
        const top = st.listStack[st.listStack.length - 1];
        if (top.indent === li.indent && top.kind !== li.type) {
          const item = st.listStack.pop()!;
          yield { type: 'listClose', kind: item.kind };
          continue;
        }
        break;
      }

      const top = st.listStack[st.listStack.length - 1];
      if (!top || top.indent !== li.indent || top.kind !== li.type) {
        st.listStack.push({ kind: li.type, indent: li.indent });
        yield {
          type: 'listOpen',
          kind: li.type,
          indent: li.indent,
          ...(li.type === 'ol' ? { start: li.start ?? 1 } : {}),
        };
      }

      // Detect GFM task list prefix [ ] or [x]
      let task = false;
      let checked = false;
      let afterStart = li.afterStart;
      if (afterStart + 3 <= end && u8[afterStart] === 0x5b && u8[afterStart + 2] === 0x5d) { // '[' _ ']'
        const rawMid = u8[afterStart + 1];
        const mid = rawMid | 32; // lowercased
        if (rawMid === 0x20 || rawMid === 0x09 || mid === 0x78) { // whitespace or x
          const suffix = afterStart + 3;
          if (suffix === end || isSpace(u8[suffix])) {
            task = true;
            checked = mid === 0x78; // 'x'
            afterStart = skipSpaces(u8, suffix, end);
          }
        }
      }

      yield { type: 'listItem', s: afterStart, e: li.afterEnd, task, checked };
      continue;
    }

    // Paragraph line (ensure we don't split inside a multibyte codepoint)
    const lineEnd = clampUtf8SliceEnd(u8, i, end, end);
    const paragraph = parseParagraphLine(u8, i, lineEnd);
    yield {
      type: 'paraLine',
      s: i,
      e: paragraph.e,
      ...(paragraph.hardBreak ? { hardBreak: true } : {}),
    };
    } finally {
      current = next;
      next = iterator.next();
      if (skipNext) {
        current = next;
        next = iterator.next();
      }
    }
  }

  // EOF flush
  if (st.inFence) {
    yield { type: 'codeClose' };
    st.inFence = false;
    st.fenceInfo = undefined;
  }

  if (mathClose) {
    yield { type: 'codeClose' };
    mathClose = null;
  }

  if (st.inTable) {
    yield { type: 'tableClose' };
    st.inTable = false;
    st.tableAlignments = [];
  }
  
  while (st.bqLevel > 0) {
    yield { type: 'bqClose' };
    st.bqLevel--;
  }
  
  while (st.listStack.length) {
    const item = st.listStack.pop()!;
    yield { type: 'listClose', kind: item.kind };
  }
}
