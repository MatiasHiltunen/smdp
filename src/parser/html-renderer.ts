/**
 * HTML renderer - converts parsed blocks and inline tokens to HTML
 */

import { HtmlArena } from './arena';
import { TAG, TD, TE } from './constants';
import { markdownDocument } from './paragraphs';
import type { ReferenceLookup } from './references';
import { rawTagEnd } from './raw-tag';
import { codeSpanBytes, inlineTokens, labelText } from './inline-parser';
import { markdownString, markdownUrl, encodeDestination } from './markdown-strings';
import type { ListStackItem } from './types';
import { highlightCodeBlock } from '../highlight';
import { bufferCodeBlock } from './code-block-buffer';
import type { ParserOptions } from './index';
import { defaultUrlAllowlist, resolveUrlRelativeToBase } from './utils';
import { renderMathToSvg } from '../math/index';

function decodeSpan(u8: Uint8Array, s: number, e: number): string {
  return TD.decode(u8.subarray(s, e));
}

type RawHtmlState = {
  suppressedTag: 'script' | 'style' | null;
};

const ALLOWED_RAW_HTML_TAGS = new Set([
  'a',
  'abbr',
  'b',
  'br',
  'code',
  'details',
  'del',
  'em',
  'i',
  'img',
  'kbd',
  'mark',
  's',
  'small',
  'span',
  'strong',
  'sub',
  'summary',
  'sup',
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
  'u',
]);

const VOID_RAW_HTML_TAGS = new Set(['br', 'img', 'col']);

const GLOBAL_ALLOWED_ATTRS = new Set([
  'class',
  'id',
  'title',
  'role',
  'aria-label',
  'aria-hidden',
]);

const A_ALLOWED_ATTRS = new Set(['href', 'title', 'target', 'rel']);
const IMG_ALLOWED_ATTRS = new Set([
  'src',
  'alt',
  'title',
  'width',
  'height',
  'loading',
]);
const TABLE_CELL_ALLOWED_ATTRS = new Set(['rowspan', 'colspan', 'scope']);
const COLGROUP_ALLOWED_ATTRS = new Set(['span']);
const COL_ALLOWED_ATTRS = new Set(['span']);
const DETAILS_ALLOWED_ATTRS = new Set(['open', 'name']);

const ATTR_RE = /([^\s"'<>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

function escapeAttr(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function isAttrAllowed(tagName: string, attrName: string): boolean {
  if (GLOBAL_ALLOWED_ATTRS.has(attrName)) return true;
  if (tagName === 'a') return A_ALLOWED_ATTRS.has(attrName);
  if (tagName === 'img') return IMG_ALLOWED_ATTRS.has(attrName);
  if (tagName === 'details') return DETAILS_ALLOWED_ATTRS.has(attrName);
  if (tagName === 'th' || tagName === 'td') return TABLE_CELL_ALLOWED_ATTRS.has(attrName);
  if (tagName === 'colgroup') return COLGROUP_ALLOWED_ATTRS.has(attrName);
  if (tagName === 'col') return COL_ALLOWED_ATTRS.has(attrName);
  return false;
}

function sanitizeRawHtmlTag(
  rawTag: string,
  urlAllowlist: (url: string) => boolean,
  baseUrl: string | undefined,
  state: RawHtmlState,
): string {
  const tag = rawTag.trim();
  if (!tag.startsWith('<') || !tag.endsWith('>')) {
    return '';
  }
  if (tag.startsWith('<!--')) {
    return '';
  }

  let inner = tag.slice(1, -1).trim();
  if (!inner) return '';

  let isClosing = false;
  if (inner.startsWith('/')) {
    isClosing = true;
    inner = inner.slice(1).trim();
  }

  let isSelfClosing = false;
  if (inner.endsWith('/')) {
    isSelfClosing = true;
    inner = inner.slice(0, -1).trim();
  }

  const tagNameMatch = /^([a-zA-Z][a-zA-Z0-9:-]*)/.exec(inner);
  if (!tagNameMatch) {
    return '';
  }
  const tagName = tagNameMatch[1].toLowerCase();

  if (tagName === 'script' || tagName === 'style') {
    if (!isClosing) {
      state.suppressedTag = tagName;
    } else if (state.suppressedTag === tagName) {
      state.suppressedTag = null;
    }
    return '';
  }

  if (state.suppressedTag) {
    if (isClosing && tagName === state.suppressedTag) {
      state.suppressedTag = null;
    }
    return '';
  }

  if (!ALLOWED_RAW_HTML_TAGS.has(tagName)) {
    return '';
  }

  if (isClosing) {
    if (VOID_RAW_HTML_TAGS.has(tagName)) return '';
    return `</${tagName}>`;
  }

  const attrText = inner.slice(tagNameMatch[0].length);
  const attrs = new Map<string, string>();
  let targetBlank = false;

  ATTR_RE.lastIndex = 0;
  for (const match of attrText.matchAll(ATTR_RE)) {
    const attrName = match[1].toLowerCase();
    if (!attrName || attrName === 'style' || attrName.startsWith('on')) continue;
    if (!isAttrAllowed(tagName, attrName)) continue;

    let value = match[2] ?? match[3] ?? match[4] ?? '';
    if (attrName === 'href' || attrName === 'src') {
      if (!value) continue;
      const resolved = resolveUrlRelativeToBase(value, baseUrl);
      if (!urlAllowlist(resolved)) continue;
      value = resolved;
    }
    if (attrName === 'target') {
      const lower = value.toLowerCase();
      if (lower !== '_blank' && lower !== '_self' && lower !== '_parent' && lower !== '_top') {
        continue;
      }
      value = lower;
      if (lower === '_blank') {
        targetBlank = true;
      }
    }
    attrs.set(attrName, value);
  }

  if (tagName === 'a' && targetBlank) {
    const relTokens = new Set(
      (attrs.get('rel') ?? '')
        .split(/\s+/)
        .filter(Boolean)
        .map((token) => token.toLowerCase()),
    );
    relTokens.delete('opener');
    relTokens.add('noopener');
    relTokens.add('noreferrer');
    attrs.set('rel', Array.from(relTokens).join(' '));
  }

  const renderedAttrs: string[] = [];
  for (const [name, value] of attrs.entries()) {
    renderedAttrs.push(`${name}="${escapeAttr(value)}"`);
  }
  const attrSuffix = renderedAttrs.length > 0 ? ` ${renderedAttrs.join(' ')}` : '';
  if (VOID_RAW_HTML_TAGS.has(tagName) || isSelfClosing) {
    return `<${tagName}${attrSuffix}>`;
  }
  return `<${tagName}${attrSuffix}>`;
}

function writeEscapedHtmlTextInRawContext(
  out: HtmlArena,
  bytes: Uint8Array,
  s: number,
  e: number,
): void {
  let start = s;

  for (let i = s; i < e; i++) {
    const c = bytes[i];
    if (c === 0x3c || c === 0x3e || c === 0x22 || c === 0x27) {
      if (i > start) {
        out.writeBytes(bytes.subarray(start, i));
      }
      if (c === 0x3c) out.writeBytes(TAG.lt); // <
      else if (c === 0x3e) out.writeBytes(TAG.gt); // >
      else if (c === 0x22) out.writeBytes(TAG.quot); // "
      else out.writeBytes(TAG.apos); // '
      start = i + 1;
    }
  }

  if (start < e) {
    out.writeBytes(bytes.subarray(start, e));
  }
}

function renderRawHtmlLine(
  u8: Uint8Array,
  s: number,
  e: number,
  out: HtmlArena,
  options: ParserOptions,
  rawHtmlState: RawHtmlState,
): void {
  if (!options.allowRawHtml) {
    out.writeEscaped(u8, s, e);
    return;
  }

  const urlAllowlist = options.urlAllowlist ?? defaultUrlAllowlist;
  const baseUrl = options.baseUrl;

  let i = s;
  let textStart = s;
  while (i < e) {
    if (u8[i] === 0x3c && i + 2 < e) { // <
      const after = rawTagEnd(u8, i, e);
      if (after > i) {
        if (i > textStart && !rawHtmlState.suppressedTag) {
          writeEscapedHtmlTextInRawContext(out, u8, textStart, i);
        }
        const tag = sanitizeRawHtmlTag(decodeSpan(u8, i, after), urlAllowlist, baseUrl, rawHtmlState);
        if (tag) out.writeUtf8(tag);
        i = textStart = after;
        continue;
      }
    }
    i++;
  }

  if (textStart < e && !rawHtmlState.suppressedTag) {
    writeEscapedHtmlTextInRawContext(out, u8, textStart, e);
  }
}

/**
 * Renders inline tokens to HTML
 */
function renderInline(
  u8: Uint8Array,
  s: number,
  e: number,
  out: HtmlArena,
  options: ParserOptions & { references?: ReferenceLookup } = {},
  rawHtmlState: RawHtmlState = { suppressedTag: null },
  anchorThrough?: (offset: number) => void,
  inLink = false,
  tableCell = false,
): void {
  const urlAllowlist = options.urlAllowlist ?? defaultUrlAllowlist;
  const baseUrl = options.baseUrl;

  const inlineParseOptions = {
    inLink,
    tableCell,
    references: options.references,
    ...(options.allowRawHtml ? { allowRawHtml: true } : {}),
    math: options.math !== false,
  };
  for (const tok of inlineTokens(u8, s, e, inlineParseOptions)) {
    if (anchorThrough && 's' in tok) anchorThrough(tok.s);
    if (rawHtmlState.suppressedTag && tok.kind !== 'rawHtml') {
      continue;
    }

    switch (tok.kind) {
      case 'entity': {
        const value = TE.encode(tok.value);
        out.writeEscaped(value, 0, value.length);
        break;
      }
      case 'text':
        out.writeEscaped(u8, tok.s, tok.e);
        break;
      case 'lineBreak':
        out.writeBytes(tok.hard ? TAG.hardBreak : TAG.br);
        anchorThrough?.(tok.e);
        break;
        
      case 'code':
        out.writeBytes(TAG.codeOpen);
        if (tok.multiline || tok.tableCell) {
          const bytes = codeSpanBytes(u8, tok);
          out.writeEscaped(bytes, 0, bytes.length);
        } else out.writeEscaped(u8, tok.s, tok.e);
        out.writeBytes(TAG.codeClose);
        break;

      case 'math': {
        const configured = options.math === false ? {} : (options.math ?? {});
        try {
          out.writeUtf8(renderMathToSvg(u8.subarray(tok.s, tok.e), {
            ...configured,
            display: false,
          }));
        } catch {
          out.writeAscii('<code class="math-expression math-expression--error">$');
          out.writeEscaped(u8, tok.s, tok.e);
          out.writeAscii('$</code>');
        }
        break;
      }
        
      case 'img': {
        out.writeBytes(TAG.imgPre);
        const alt = TE.encode(labelText(u8, tok.altS, tok.altE, inlineParseOptions));
        out.writeEscaped(alt, 0, alt.length);
        out.writeBytes(TAG.imgMid);
        const srcText = markdownUrl(tok.targetSource ?? u8, tok.srcS, tok.srcE);
        const resolvedSrc = resolveUrlRelativeToBase(srcText, baseUrl);
        if (urlAllowlist(resolvedSrc)) {
          const encoded = TE.encode(resolvedSrc);
          out.writeEscaped(encoded, 0, encoded.length);
        }
        writeTitle(tok.targetSource ?? u8, tok, out);
        out.writeBytes(TAG.imgClose);
        break;
      }

      case 'link': {
        const hrefText = markdownUrl(tok.targetSource ?? u8, tok.hrefS, tok.hrefE);
        const resolvedHref = resolveUrlRelativeToBase(hrefText, baseUrl);
        const allowed = urlAllowlist(resolvedHref);
        if (allowed) {
          out.writeBytes(TAG.aOpenPre);
          const encoded = TE.encode(resolvedHref);
          out.writeEscaped(encoded, 0, encoded.length);
          writeTitle(tok.targetSource ?? u8, tok, out);
          out.writeBytes(TAG.aMid);
          renderInline(u8, tok.textS, tok.textE, out, options, rawHtmlState, anchorThrough, true, tableCell);
          out.writeBytes(TAG.aClose);
        } else {
          // Fallback to plain text if URL is not allowed
          renderInline(u8, tok.textS, tok.textE, out, options, rawHtmlState, anchorThrough, true, tableCell);
        }
        break;
      }

      case 'rawHtml': {
        if (!options.allowRawHtml) {
          out.writeEscaped(u8, tok.s, tok.e);
          break;
        }
        const rawTag = decodeSpan(u8, tok.s, tok.e);
        const sanitizedTag = sanitizeRawHtmlTag(
          rawTag,
          urlAllowlist,
          baseUrl,
          rawHtmlState,
        );
        if (sanitizedTag) {
          out.writeUtf8(sanitizedTag);
        }
        break;
      }

      case 'footnoteRef': {
        out.writeAscii('<sup class="footnote-ref"><a href="#fn-');
        out.writeEscaped(u8, tok.idS, tok.idE);
        out.writeAscii('" id="fnref-');
        out.writeEscaped(u8, tok.idS, tok.idE);
        out.writeAscii('">');
        out.writeEscaped(u8, tok.idS, tok.idE);
        out.writeAscii('</a></sup>');
        break;
      }

      case 'autolink': {
        const label = decodeSpan(u8, tok.s, tok.e);
        const hrefText = tok.isEmail
          ? 'mailto:' + label
          : tok.isWww
            ? 'https://' + label
            : label;
        const resolvedHref = resolveUrlRelativeToBase(encodeDestination(hrefText), baseUrl);
        const allowed = urlAllowlist(resolvedHref);
        if (allowed) {
          out.writeBytes(TAG.aOpenPre);
          const encoded = TE.encode(resolvedHref);
          out.writeEscaped(encoded, 0, encoded.length);
          out.writeBytes(TAG.aMid);
          out.writeEscaped(u8, tok.s, tok.e);
          out.writeBytes(TAG.aClose);
        } else {
          out.writeEscaped(u8, tok.s, tok.e);
        }
        break;
      }
        
      case 'emOpen':
        out.writeBytes(TAG.emOpen);
        break;
        
      case 'emClose':
        out.writeBytes(TAG.emClose);
        break;
        
      case 'strongOpen':
        out.writeBytes(TAG.strongOpen);
        break;
        
      case 'strongClose':
        out.writeBytes(TAG.strongClose);
        break;
      case 'strikeOpen':
        out.writeAscii('<del>');
        break;
      case 'strikeClose':
        out.writeAscii('</del>');
        break;
    }
  }
}

function writeTitle(src: Uint8Array, tok: { titleS?: number; titleE?: number }, out: HtmlArena) {
  if (tok.titleS === undefined || tok.titleE === undefined) return;
  out.writeAscii('" title="');
  const title = TE.encode(markdownString(src, tok.titleS, tok.titleE));
  out.writeEscaped(title, 0, title.length);
}

export async function renderHTMLFromBlocks(u8: Uint8Array, options: ParserOptions = {}): Promise<string> {
  const out = new HtmlArena();
  // Heuristic: output is usually within ~1.2x of input plus tags
  const reserveApprox = (u8.length + (u8.length >>> 2) + 1024) | 0;
  out.reserve(reserveApprox);
  // Lightweight list/bq tracking to add structure around items
  const listStack: ListStackItem[] = [];
  let bqDepth = 0;
  let inCode = false;
  let codeBuffer: Array<{ s: number; e: number }> | null = null;
  let codeLang: string | undefined;
  let diagramIndex = 0;
  let tableAlignments: Array<'left' | 'center' | 'right' | undefined> = [];
  let tableBodyOpen = false;
  const footnotes: Array<{ idS: number; idE: number; contentS: number; contentE: number }> = [];
  const rawHtmlState: RawHtmlState = { suppressedTag: null };
  let sourceOffset = 0;
  let sourceLine = 1;

  const getSourceLine = (offset: number): number => {
    const target = Math.max(sourceOffset, Math.min(offset, u8.length));
    while (sourceOffset < target) {
      const byte = u8[sourceOffset];
      if (byte === 0x0d || (byte === 0x0a && (sourceOffset === 0 || u8[sourceOffset - 1] !== 0x0d))) sourceLine++;
      sourceOffset++;
    }
    return sourceLine;
  };

  const writeSourceAnchorAtLine = (line: number): void => {
    if (!options.sourceLineAttributes) return;
    out.writeAscii('<span class="md-source-anchor" data-md-source-line="');
    out.writeAscii(String(line));
    out.writeAscii('" aria-hidden="true"></span>');
  };

  const writeSourceAnchor = (offset: number): void => {
    if (options.sourceLineAttributes) writeSourceAnchorAtLine(getSourceLine(offset));
  };

  const writeHighlightedCode = (
    highlighted: Uint8Array,
    lines: readonly number[],
  ): void => {
    if (!options.sourceLineAttributes || lines.length === 0) {
      out.writeBytes(highlighted);
      return;
    }

    let codeContentStart = -1;
    for (let index = 0; index + 5 < highlighted.length; index++) {
      if (
        highlighted[index] === 0x3c &&
        highlighted[index + 1] === 0x63 &&
        highlighted[index + 2] === 0x6f &&
        highlighted[index + 3] === 0x64 &&
        highlighted[index + 4] === 0x65
      ) {
        let cursor = index + 5;
        while (cursor < highlighted.length && highlighted[cursor] !== 0x3e) {
          cursor++;
        }
        if (cursor < highlighted.length) codeContentStart = cursor + 1;
        break;
      }
    }

    if (codeContentStart < 0) {
      out.writeBytes(highlighted);
      return;
    }

    out.writeBytes(highlighted.subarray(0, codeContentStart));
    writeSourceAnchorAtLine(lines[0]);
    let chunkStart = codeContentStart;
    let lineIndex = 1;
    for (
      let index = codeContentStart;
      index < highlighted.length && lineIndex < lines.length;
      index++
    ) {
      if (highlighted[index] !== 0x0a) continue;
      out.writeBytes(highlighted.subarray(chunkStart, index + 1));
      writeSourceAnchorAtLine(lines[lineIndex]);
      chunkStart = index + 1;
      lineIndex++;
    }
    out.writeBytes(highlighted.subarray(chunkStart));
  };

  const flushCodeBlock = async (): Promise<void> => {
    if (!codeBuffer) return;

    const sourceLines = options.sourceLineAttributes
      ? codeBuffer.map((span) => getSourceLine(span.s))
      : [];
    if (sourceLines.length > 0) {
      writeSourceAnchorAtLine(Math.max(1, sourceLines[0] - 1));
    }

    const { bytes: codeBytes } = bufferCodeBlock(u8, codeBuffer);
    if (codeLang?.trim().toLowerCase() === 'math' && options.math !== false) {
      try {
        const configured = options.math ?? {};
        out.writeUtf8(renderMathToSvg(codeBytes, {
          ...configured,
          display: true,
        }));
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Math rendering failed';
        const messageBytes = TE.encode(message);
        out.writeAscii('<figure class="math-expression math-expression--error"><div role="alert">Math error: ');
        out.writeEscaped(messageBytes, 0, messageBytes.length);
        out.writeAscii('</div>');
        const highlighted = await highlightCodeBlock(codeBytes, codeLang);
        writeHighlightedCode(highlighted, sourceLines);
        out.writeAscii('</figure>');
      }
      codeBuffer = null;
      codeLang = undefined;
      return;
    }
    if (codeLang?.trim().toLowerCase() === 'mermaid' && options.diagram !== false) {
      try {
        const { renderDiagramToSvg } = await import('../diagram/svg-renderer');
        const diagramOptions = options.diagram ?? {};
        const callerPrefix = diagramOptions.idPrefix ? `${diagramOptions.idPrefix}-` : '';
        out.writeUtf8(renderDiagramToSvg(codeBytes, {
          ...diagramOptions,
          width: diagramOptions.width ?? 760,
          idPrefix: `${callerPrefix}block-${diagramIndex++}`,
        }));
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Diagram rendering failed';
        const messageBytes = TE.encode(message);
        out.writeAscii('<figure class="mermaid-diagram mermaid-diagram--error"><div class="mermaid-diagram__error" role="alert">Diagram error: ');
        out.writeEscaped(messageBytes, 0, messageBytes.length);
        out.writeAscii('</div>');
        const highlighted = await highlightCodeBlock(codeBytes, codeLang);
        writeHighlightedCode(highlighted, sourceLines);
        out.writeAscii('</figure>');
      }
      codeBuffer = null;
      codeLang = undefined;
      return;
    }
    const highlighted = await highlightCodeBlock(codeBytes, codeLang);
    writeHighlightedCode(highlighted, sourceLines);

    codeBuffer = null;
    codeLang = undefined;
  };
  
  const closeListsAll = (): void => {
    while (listStack.length) {
      const top = listStack.pop()!;
      if (top.liOpen) out.writeBytes(TAG.liClose);
      out.writeBytes(top.kind === 'ul' ? TAG.ulClose : TAG.olClose);
    }
  };
  
  const openList = (kind: 'ul' | 'ol', start = 1): void => {
    listStack.push({ kind, liOpen: false });
    if (kind === 'ul') {
      out.writeBytes(TAG.ulOpen);
    } else if (start === 1) {
      out.writeBytes(TAG.olOpen);
    } else {
      out.writeAscii(`<ol start="${start}">\n`);
    }
  };
  
  const startLi = (task: boolean): void => {
    const top = listStack[listStack.length - 1];
    if (!top) return;
    if (top.liOpen) out.writeBytes(TAG.liClose);
    out.writeBytes(task ? TAG.taskLiOpen : TAG.liOpen);
    top.liOpen = true;
  };

  const blockParseOptions = {
    ...(options.allowRawHtml ? { allowRawHtml: true } : {}),
    math: options.math !== false,
  };
  const renderParagraphInline = (ev: { s: number; e: number; input?: Uint8Array; mapping?: Array<{ offset: number; source: number }> }) => {
    if (!ev.mapping) {
      writeSourceAnchor(ev.s);
      renderInline(ev.input ?? u8, ev.s, ev.e, out, inlineOptions, rawHtmlState);
      return;
    }
    const mapping = ev.mapping;
    let index = 0;
    const through = (offset: number) => {
      while (index < mapping.length && mapping[index].offset <= offset) writeSourceAnchor(mapping[index++].source);
    };
    through(ev.s);
    renderInline(ev.input ?? u8, ev.s, ev.e, out, inlineOptions, rawHtmlState, through);
    through(ev.e);
  };
  const doc = markdownDocument(u8, blockParseOptions, options.sourceLineAttributes);
  const inlineOptions = { ...options, references: doc.lookup };
  for (const ev of doc.events) {
    switch (ev.type) {
      case 'bqOpen':
        closeListsAll();
        out.writeBytes(TAG.bqOpen);
        bqDepth++;
        break;

      case 'bqClose':
        closeListsAll();
        out.writeBytes(TAG.bqClose);
        bqDepth = Math.max(0, bqDepth - 1);
        break;

      case 'hr':
        closeListsAll();
        out.writeBytes(TAG.hr);
        break;

      case 'heading':
        closeListsAll();
        out.writeBytes(TAG.hPre[ev.level - 1]);
        renderParagraphInline(ev);
        out.writeBytes(TAG.hClose[ev.level - 1]);
        break;

      case 'listOpen':
        openList(ev.kind, ev.start);
        break;

      case 'listItem':
        startLi(ev.task === true);
        if (ev.task) {
          out.writeAscii('<input class="task-list-item-checkbox" type="checkbox" disabled');
          if (ev.checked) out.writeAscii(' checked');
          out.writeAscii('> ');
        }
        renderParagraphInline(ev);
        if (ev.task || ev.s < ev.e) out.writeBytes(TAG.lf);
        break;

      case 'listClose':
        // Pop until matching kind (blocks() guarantees well-formedness)
        while (listStack.length) {
          const top = listStack.pop()!;
          if (top.liOpen) out.writeBytes(TAG.liClose);
          out.writeBytes(top.kind === 'ul' ? TAG.ulClose : TAG.olClose);
          if (top.kind === ev.kind) break;
        }
        break;

      case 'paraLine':
        closeListsAll();
        out.writeBytes(TAG.pOpen);
        renderParagraphInline(ev);
        out.writeBytes(TAG.pClose);
        break;

      case 'paragraphBreak':
        // renderBlocks has already flushed the complete inline paragraph.
        break;

      case 'rawHtmlLine':
        closeListsAll();
        writeSourceAnchor(ev.s);
        renderRawHtmlLine(u8, ev.s, ev.e, out, options, rawHtmlState);
        out.writeBytes(TAG.lf);
        break;

      case 'codeOpen':
        closeListsAll();
        inCode = true;
        codeBuffer = [];
        codeLang = ev.info?.lang ?? ev.info?.rawLang;
        break;

      case 'codeText':
        if (inCode && codeBuffer) {
          codeBuffer.push({ s: ev.s, e: ev.e });
        }
        break;

      case 'codeClose':
        if (inCode) {
          await flushCodeBlock();
          inCode = false;
        }
        break;

      case 'tableOpen':
        closeListsAll();
        out.writeBytes(TAG.tableOpen);
        break;

      case 'tableHeader':
        tableAlignments = ev.cells.map((cell) => cell.implicit ? undefined : cell.align);
        out.writeBytes(TAG.theadOpen);
        for (let index = 0; index < ev.cells.length; index++) {
          const cell = ev.cells[index];
          const thTag = cell.implicit ? TAG.thOpen : cell.align === 'center' ? TAG.thCenter :
                        cell.align === 'right' ? TAG.thRight : TAG.thLeft;
          out.writeBytes(thTag);
          if (index === 0) writeSourceAnchor(cell.s);
          renderInline(u8, cell.s, cell.e, out, inlineOptions, rawHtmlState, undefined, false, true);
          out.writeBytes(TAG.thClose);
        }
        out.writeBytes(TAG.theadClose);
        break;

      case 'tableRow':
        if (!tableBodyOpen) { out.writeBytes(TAG.tbodyOpen); tableBodyOpen = true; }
        out.writeBytes(TAG.trOpen);
        for (let index = 0; index < ev.cells.length; index++) {
          const cell = ev.cells[index];
          const align = tableAlignments[index];
          const tdTag = !align ? TAG.tdOpen : align === 'center' ? TAG.tdCenter :
                        align === 'right' ? TAG.tdRight : TAG.tdLeft;
          out.writeBytes(tdTag);
          if (index === 0) writeSourceAnchor(cell.s);
          renderInline(u8, cell.s, cell.e, out, inlineOptions, rawHtmlState, undefined, false, true);
          out.writeBytes(TAG.tdClose);
        }
        out.writeBytes(TAG.trClose);
        break;

      case 'tableClose':
        if (tableBodyOpen) out.writeBytes(TAG.tbodyClose);
        tableBodyOpen = false;
        out.writeBytes(TAG.tableClose);
        tableAlignments = [];
        break;

      case 'infoOpen':
        closeListsAll();
        switch (ev.infoType) {
          case 'info':
            out.writeBytes(TAG.infoBlockInfo);
            break;
          case 'warning':
            out.writeBytes(TAG.infoBlockWarning);
            break;
          case 'error':
            out.writeBytes(TAG.infoBlockError);
            break;
          case 'success':
            out.writeBytes(TAG.infoBlockSuccess);
            break;
        }
        break;

      case 'infoClose':
        out.writeBytes(TAG.infoBlockClose);
        break;

      case 'footnoteDef':
        // Collect footnote definitions to render at the end
        footnotes.push({
          idS: ev.idS,
          idE: ev.idE,
          contentS: ev.contentS,
          contentE: ev.contentE,
        });
        break;
    }
  }

  closeListsAll();
  if (inCode) {
    await flushCodeBlock();
    inCode = false;
  }

  // Render footnotes section if any exist
  if (footnotes.length > 0) {
    out.writeAscii('<div class="footnotes"><hr><ol>');
    for (const fn of footnotes) {
      out.writeAscii('<li id="fn-');
      out.writeEscaped(u8, fn.idS, fn.idE);
      out.writeAscii('">');
      renderInline(u8, fn.contentS, fn.contentE, out, inlineOptions, rawHtmlState);
      out.writeAscii(' <a href="#fnref-');
      out.writeEscaped(u8, fn.idS, fn.idE);
      out.writeAscii('" class="footnote-backref">');
      out.writeUtf8('↩');
      out.writeAscii('</a></li>');
    }
    out.writeAscii('</ol></div>');
  }

  return out.toString();
}
