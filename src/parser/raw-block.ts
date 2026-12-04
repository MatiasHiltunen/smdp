import { TD } from './constants';
import { rawTagEnd } from './raw-tag';
import { characterReference } from './markdown-strings';
import type { InlineToken } from './types';

const blockTags = new Set(('address article aside base basefont blockquote body caption center col colgroup ' +
  'dd details dialog dir div dl dt fieldset figcaption figure footer form frame frameset h1 h2 h3 h4 h5 h6 ' +
  'head header hr html iframe legend li link main menu menuitem nav noframes ol optgroup option p param ' +
  'search section summary table tbody td tfoot th thead title tr track ul').split(' '));
const literalTags = ['script', 'style', 'pre', 'textarea'];
export type HtmlBoundary = 'literal' | '-->' | '?>' | '>' | ']]>' | 'blank';
const space = (b: number) => b === 9 || b === 32;
const alpha = (b: number) => (b | 32) >= 97 && (b | 32) <= 122;
function prefix(src: Uint8Array, i: number, e: number, word: string, fold = false) {
  if (i + word.length > e) return false;
  for (let k = 0; k < word.length; k++) {
    const b = src[i + k];
    if ((fold && alpha(b) ? b | 32 : b) !== word.charCodeAt(k)) return false;
  }
  return true;
}

// All seven CommonMark block starts. Only a complete, otherwise unlisted tag
// (type 7) needs its own line and cannot interrupt an existing paragraph.
export function htmlBlockStart(src: Uint8Array, s: number, e: number, paragraph: boolean): HtmlBoundary | undefined {
  if (src[s] !== 60) return;
  if (src[s + 1] === 33) {
    if (prefix(src, s, e, '<!--')) return '-->';
    if (prefix(src, s, e, '<![CDATA[')) return ']]>';
    if (alpha(src[s + 2])) return '>';
    return;
  }
  if (src[s + 1] === 63) return '?>';
  const closing = src[s + 1] === 47;
  const start = s + (closing ? 2 : 1);
  if (!alpha(src[start])) return;
  let i = start + 1;
  while (i < e && (alpha(src[i]) || (src[i] >= 48 && src[i] <= 57) || src[i] === 45)) i++;
  if (i - start <= 10 && (i === e || space(src[i]) || src[i] === 62 || (src[i] === 47 && src[i+1] === 62))) {
    const tag = TD.decode(src.subarray(start, i)).toLowerCase();
    if (!closing && literalTags.includes(tag) && src[i] !== 47) return 'literal';
    if (blockTags.has(tag)) return 'blank';
  }
  if (paragraph) return;
  i = rawTagEnd(src, s, e);
  if (i < 0) return;
  while (i < e && space(src[i])) i++;
  if (i === e) return 'blank';
  return undefined;
}

export function endsHtmlBlock(src: Uint8Array, s: number, e: number, boundary: HtmlBoundary) {
  if (boundary === 'blank') return false;
  for (let i = s; i < e; i++) {
    if (boundary === 'literal') {
      if (src[i] === 60 && src[i + 1] === 47 && literalTags.some(tag => prefix(src, i + 2, e, tag + '>', true))) return true;
    } else if (prefix(src, i, e, boundary)) return true;
  }
  return false;
}

// Tokenize a raw block, not Markdown. Incomplete comments/declarations are
// never interpreted as visible markup, even when the block runs to EOF.
export function* rawParts(src: Uint8Array, s: number, e: number) {
  let chunk = s;
  for (let i = s; i < e; i++) {
    if (src[i] !== 60) continue;
    let end: number;
    if (prefix(src, i, e, '<!--') || prefix(src, i, e, '<![CDATA[') ||
        src[i+1] === 63 || (src[i+1] === 33 && alpha(src[i+2]))) {
      const terminator = src[i+1] === 63 ? '?>' : src[i+2] === 45 ? '-->' : src[i+2] === 91 ? ']]>' : '>';
      end = i + 2;
      while (end < e && !prefix(src, end, e, terminator)) end++;
      end = Math.min(e, end + terminator.length);
    } else {
      end = rawTagEnd(src, i, e);
      if (end < 0) continue;
    }
    if (chunk < i) yield { tag: false, s: chunk, e: i };
    yield { tag: true, s: i, e: end };
    chunk = end; i = end - 1;
  }
  if (chunk < e) yield { tag: false, s: chunk, e };
}

// Text-only sinks do not parse emphasis, URLs or math inside an HTML block.
export function* rawTokens(src: Uint8Array, s: number, e: number): Generator<InlineToken> {
  for (const part of rawParts(src, s, e)) {
    if (part.tag) {
      yield { kind: 'rawHtml', s: part.s, e: part.e };
      continue;
    }
    let start = part.s;
    for (let i = start; i < part.e; i++) {
      if (src[i] !== 38) continue;
      const ref = characterReference(src, i, part.e);
      if (ref) {
        if (i > start) yield { kind: 'text', s: start, e: i };
        yield { kind: 'entity', s: i, ...ref };
        start = ref.e; i = start - 1;
      }
    }
    if (part.e > start) yield { kind: 'text', s: start, e: part.e };
  }
}

export function* visibleTokens(src: Uint8Array, tokens: Iterable<InlineToken>): Generator<InlineToken> {
  let hidden = '';
  for (const tok of tokens) {
    if (tok.kind === 'rawHtml') {
      const closing = src[tok.s + 1] === 47;
      const start = tok.s + (closing ? 2 : 1);
      const name = named(src, start, tok.e, 'script') ? 'script' : named(src, start, tok.e, 'style') ? 'style' : '';
      if (name) {
        if (!closing && !hidden) hidden = name;
        if (closing && name === hidden) hidden = '';
        continue;
      }
    }
    if (!hidden) yield tok;
  }
}

function named(src: Uint8Array, start: number, end: number, word: string) {
  const b = src[start + word.length];
  return (b <= 32 || b === 47 || b === 62) && prefix(src, start, end, word, true);
}
const textSeparators = ['br', 'td', 'th', 'tr', 'table', 'p', 'div', 'li', 'blockquote'];
export function rawVisibleText(src: Uint8Array, s: number, e: number): string {
  let result = '';
  for (const tok of visibleTokens(src, rawTokens(src, s, e))) {
    if (tok.kind === 'text') result += TD.decode(src.subarray(tok.s, tok.e));
    else if (tok.kind === 'entity') result += tok.value;
    else if (tok.kind === 'rawHtml') {
      const start = tok.s + (src[tok.s+1] === 47 ? 2 : 1);
      if (textSeparators.some(word => named(src, start, tok.e, word))) result += ' ';
    }
  }
  return result;
}
