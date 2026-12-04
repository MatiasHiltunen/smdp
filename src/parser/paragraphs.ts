import { blocks, type BlockParseOptions } from './block-parser';
import type { BlockEvent } from './types';
import { readDefinition, type Reference, type ReferenceLookup } from './references';

type InlineBlock = Extract<BlockEvent, { type: 'paraLine' | 'heading' | 'listItem' }>;
type Continuation = Extract<BlockEvent, { type: 'paraLine' | 'listContinuation' | 'heading' }>;
interface Prepared {
  input?: Uint8Array;
  // First logical byte of each line -> byte in the original document.
  mapping?: Array<{ offset: number; source: number }>;
}
type RawLine = Extract<BlockEvent, { type: 'rawHtmlLine' }>;
export type MarkdownRenderBlock = Exclude<BlockEvent, InlineBlock | RawLine | { type: 'listContinuation' }> | ((InlineBlock | RawLine) & Prepared);

function prepare(src: Uint8Array, first: InlineBlock | RawLine, rest: Array<Continuation | RawLine> | undefined, anchors: boolean): (InlineBlock | RawLine) & Prepared {
  if (!rest) return first;
  const lines = [first, ...rest];
  const last = lines[lines.length - 1];
  const ends: number[] = [];
  let length = 0, contiguous = true;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let e = line.e;
    if (i + 1 < lines.length) {
      // Include literal trailing spaces/backslashes for code spans. Container
      // prefixes and indentation on the next line are not inline content.
      while (e < src.length && src[e] !== 10 && src[e] !== 13) e++;
      contiguous &&= src[e] === 10 && e + 1 === lines[i + 1].s;
    }
    length += e - line.s + (i ? 1 : 0);
    ends.push(e);
  }
  const data = contiguous ? src : new Uint8Array(length);
  let offset = contiguous ? first.s : 0;
  const mapping = anchors ? [] as NonNullable<Prepared['mapping']> : undefined;
  for (let i = 0; i < lines.length; i++) {
    const { s } = lines[i];
    mapping?.push({ offset, source: s });
    if (!contiguous) {
      if (i) data[offset - 1] = 10;
      data.set(src.subarray(s, ends[i]), offset);
    }
    offset += ends[i] - s + 1;
  }
  return { ...(last.type === 'heading' ? last : first), s: contiguous ? first.s : 0, e: offset - 1, input: data, ...(mapping ? { mapping } : {}) };
}

// Tightness may only become known at the last item. A single monotonic scout
// reads ahead on demand to the outer list's close and keeps one bit per list
// in that region, never an event tape, a subtree rescan, or a document AST.
function* listLayout(src: Uint8Array, options: BlockParseOptions): Generator<BlockEvent> {
  let scout: Generator<BlockEvent> | undefined;
  let flags: boolean[] = [], index = 0;
  try {
    for (const ev of blocks(src, options)) {
      if (ev.type === 'listOpen') {
        if (index === flags.length) {
          scout ??= blocks(src, options);
          flags = []; index = 0;
          const stack: number[] = [];
          for (let step = scout.next(); !step.done; step = scout.next()) {
            const look = step.value;
            if (look.type === 'listOpen') { stack.push(flags.length); flags.push(false); }
            if (look.type === 'listClose') {
              flags[stack.pop()!] = !!look.loose;
              if (!stack.length) break;
            }
          }
        }
        yield flags[index++] ? { ...ev, loose: true } : ev;
      } else yield ev;
    }
  } finally { scout?.return(undefined); }
}

// Keep the low-level line event API. Renderers resolve inline syntax over
// one logical paragraph, never a document AST. Ordinary LF input is zero-copy.
function* renderBlocks(src: Uint8Array, options: BlockParseOptions, anchors = false, layout = true): Generator<MarkdownRenderBlock> {
  let first: InlineBlock | RawLine | undefined, rest: Array<Continuation | RawLine> | undefined;
  for (const ev of layout ? listLayout(src, options) : blocks(src, options)) {
    if ((first?.type === 'rawHtmlLine' && ev.type === 'rawHtmlLine' && !ev.start) || ev.type === 'listContinuation' || (first?.type === 'paraLine' && ev.type === 'paraLine')) {
      (rest ??= []).push(ev);
      continue;
    }
    if ((first?.type === 'paraLine' || (first?.type === 'listItem' && !first.blockFirst)) && ev.type === 'heading' && ev.setext) {
      (rest ??= []).push(ev);
      if (first.type === 'listItem') yield { ...first, e: first.s, blockFirst: true };
      yield prepare(src, first, rest, anchors);
      first = rest = undefined;
      continue;
    }
    if (first) { yield prepare(src, first, rest, anchors); first = rest = undefined; }
    if (ev.type === 'paraLine' || ev.type === 'listItem' || ev.type === 'rawHtmlLine') { first = ev; continue; }
    yield ev;
  }
  if (first) yield prepare(src, first, rest, anchors);
}

// Backward references resolve from the normal block stream. Only an unknown
// label in a document containing "]:" can require lookahead. Reuse the block
// parser so a definition-looking line inside code never becomes a definition.
// The auxiliary pass retains definition spans only and is performed at most
// once per document. No global cache or document tree.
export function markdownDocument(src: Uint8Array, options: BlockParseOptions = {}, anchors = false) {
  const definitions = new Map<string, Reference>();
  let indexed = false;
  function consume(ev: MarkdownRenderBlock): number | undefined {
    if (ev.type !== 'paraLine' && ev.type !== 'listItem' && !(ev.type === 'heading' && ev.setext)) return;
    const input = ev.input ?? src;
    let s = ev.s;
    while (s < ev.e && input[s] === 91) {
      const def = readDefinition(input, s, ev.e);
      if (!def) break;
      if (!definitions.has(def.key)) definitions.set(def.key, def.ref);
      s = def.end;
    }
    return s;
  }
  const lookup: ReferenceLookup = key => {
    if (!indexed && !definitions.has(key)) {
      indexed = true;
      for (let i = src.indexOf(93); i >= 0; i = src.indexOf(93, i + 1)) {
        if (src[i + 1] !== 58) continue;
        for (const ev of renderBlocks(src, options, false, false)) consume(ev);
        break;
      }
    }
    return definitions.get(key);
  };
  function* events(): Generator<MarkdownRenderBlock> {
    for (const ev of renderBlocks(src, options, anchors)) {
      if (ev.type === 'paraLine' || ev.type === 'listItem' || (ev.type === 'heading' && ev.setext)) {
        const s = consume(ev)!;
        if (s === ev.e && s !== ev.s && ev.type !== 'listItem') continue;
        if (s !== ev.s) {
          yield { ...ev, s, ...(ev.mapping ? { mapping: ev.mapping.filter(p => p.offset >= s) } : {}) };
          continue;
        }
      }
      yield ev;
    }
  }
  return { events: events(), lookup };
}
