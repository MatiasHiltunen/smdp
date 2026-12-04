// A comparison format for the spec's HTML fragments, not an HTML renderer.
// Never parse Markdown here. Unknown markup stays literal; do not repair
// nesting, drop tags or use a browser DOM that could silently repair bad HTML.
const tags = /<!--[\s\S]*?-->|<\/?[A-Za-z][\w:-]*(?:\s+(?:[^>"']|"[^"]*"|'[^']*')*)?\s*\/?>/g;
const attributes = /\s+([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/gy;
const container = /^(?:blockquote|ul|ol|table|thead|tbody|tr)$/;
const block = /^(?:p|h[1-6]|pre|blockquote|ul|ol|li|hr|table|thead|tbody|tr|th|td|div)$/;
const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s: string) => s.replace(/&(amp|lt|gt|quot|apos|#39|#x27|#34);/gi,
  (whole, key: string) => entities[key] ?? ({ '#39': "'", '#x27': "'", '#34': '"' }[key.toLowerCase()] ?? whole));

export function canonicalHtml(html: string): string {
  const tokens: Array<{ name: string; value: string; text?: true; closing?: boolean }> = [];
  let end = 0, decoratedCode = false, inPre = false, highlightDepth = 0;
  const addText = (value: string) => {
    if (!value) return;
    const last = tokens.at(-1);
    if (last?.text) last.value += decode(value);
    else tokens.push({ name: '', value: decode(value), text: true });
  };
  for (const match of html.matchAll(tags)) {
    addText(html.slice(end, match.index));
    const raw = match[0];
    end = match.index! + raw.length;
    const tag = /^<(\/?)([\w:-]+)/.exec(raw);
    if (!tag) { tokens.push({ name: '', value: raw }); continue; }
    const [, close, name] = tag;
    if (!close && name === 'pre') {
      inPre = true;
      decoratedCode = raw === '<pre class="code-block">';
    }
    if (decoratedCode && highlightDepth && raw === '</span>') { highlightDepth--; continue; }
    if (highlightDepth) {
      // Only a complete, text-only highlight span is decorative.
      tokens.push({ name: '', value: 'unclosed highlight span' }); highlightDepth = 0;
    }
    if (decoratedCode && inPre && /^<span class="tok-[\w-]+">$/.test(raw)) { highlightDepth++; continue; }
    const attrs: Array<[string, string]> = [];
    let tail = raw.slice(tag[0].length, -1);
    if (/^(?:img|hr|br|input)$/.test(name)) tail = tail.replace(/\s*\/$/, '');
    attributes.lastIndex = 0;
    let pos = 0, attr: RegExpExecArray | null;
    while ((attr = attributes.exec(tail))) {
      pos = attributes.lastIndex;
      let [, key, quoted, single, unquoted] = attr;
      let value = decode(quoted ?? single ?? unquoted ?? '');
      if (decoratedCode && name === 'pre' && key === 'class' && value === 'code-block') continue;
      if ((name === 'th' || name === 'td') && key === 'style' && /^text-align:(left|center|right)$/.test(value)) {
        key = 'align'; value = value.slice(11);
      }
      if (name === 'input' && (key === 'checked' || key === 'disabled') && value === key) value = '';
      attrs.push([key, value]);
    }
    // Unknown syntax isn't equivalent to a known tag.
    const value = tail.slice(pos).trim() ? raw : JSON.stringify([close + name, attrs.sort()]);
    tokens.push({ name, value, closing: close === '/' });
    if (name === 'pre' && close) { inPre = false; decoratedCode = false; highlightDepth = 0; }
    // Mark preformatted text boundaries, even when they are whitespace-only.
    if (inPre) tokens[tokens.length - 1].name = 'verbatim';
  }
  addText(html.slice(end));
  return JSON.stringify(tokens.flatMap((t, i) => {
    if (!t.text) return [['tag', t.value]];
    const prev = tokens[i - 1], next = tokens[i + 1];
    if (/^[ \r\n\t]*$/.test(t.value) && ((!prev && (!next || block.test(next.name))) ||
        (!next && prev && block.test(prev.name)) ||
        (prev && next && block.test(prev.name) && block.test(next.name) &&
          (container.test(prev.name) || container.test(next.name) || (prev.closing && !next.closing) || prev.name === 'hr')))) return [];
    // The emitter places one layout LF after tight list items.
    const value = next?.value === '["/li",[]]' || (next && container.test(next.name))
      ? t.value.replace(/\n$/, '') : t.value;
    return [['text', value]];
  }));
}
