import { renderCanvasToContext } from '../../src/parser/canvas-renderer.ts';
import { renderPDFFromBlocks } from '../../src/parser/pdf-renderer.ts';
import type { ParserOptions } from '../../src/parser/index.ts';

export const profile = { allowRawHtml: true, diagram: false, math: false } as const;
export interface Draw { text: string; x: number; y: number; font: string; color: string }

export function canvasTrace(bytes: Uint8Array, width = 1000, options: ParserOptions = profile, measure = false) {
  const draws: Draw[] = [];
  const bullets: number[] = [], boxes: number[] = [];
  const target = {
    canvas: { width, height: 800 }, font: '', fillStyle: '', globalAlpha: 1,
    measureText(text: string) { return { width: Array.from(text).length * 7 }; },
    fillText(text: string, x: number, y: number) { draws.push({ text, x, y, font: this.font, color: this.fillStyle }); },
    arc(x: number) { bullets.push(x); },
    strokeRect(x: number) { boxes.push(x); },
    createLinearGradient() { return { addColorStop() {} }; },
  };
  const ctx = new Proxy(target, { get(o, k) { return Reflect.get(o, k) ?? (() => undefined); } }) as unknown as CanvasRenderingContext2D;
  const height = renderCanvasToContext(bytes, ctx, measure, { parserOptions: options, dpr: 1 });
  if (!Number.isFinite(height) || draws.some(d => !Number.isFinite(d.x) || !Number.isFinite(d.y))) throw new Error('Nonfinite Canvas layout');
  return { draws, height, bullets, boxes };
}
export const canvasText = (bytes: Uint8Array) => canvasTrace(bytes).draws;

// Inspect the true PDF text operators, not parser tokens or HTML reused as an
// oracle. These tests deliberately restrict exact glyph comparisons to ASCII.
export function pdfText(pdf: Uint8Array): Draw[] {
  const file = Buffer.from(pdf).toString('latin1');
  if (!file.startsWith('%PDF-') || !file.trimEnd().endsWith('%%EOF')) throw new Error('Incomplete PDF');
  return Array.from(file.matchAll(/\/(F\d+) [\d.]+ Tf\n([^\n]*) rg\n1 0 0 1 ([-\d.]+) ([-\d.]+) Tm\n<([0-9A-F]*)> Tj/g),
    ([, font, color, x, y, hex]) => ({ font, color, x: Number(x), y: Number(y), text: Buffer.from(hex, 'hex').toString('latin1') }));
}
export const pdfDraws = (bytes: Uint8Array) => pdfText(renderPDFFromBlocks(bytes, profile));

// A portable oracle for upstream examples containing just prose/headings,
// formatting and links. The standards specify HTML, not fonts/page layout.
// Do not pretend image fallbacks, bullets, table layout, or raw HTML are text.
export function portableText(html: string): string | undefined {
  const tags = /<\/?(?:p|h[1-6]|blockquote|em|strong|del|code|br|hr)\s*\/?>|<a href="[^"]*"(?: title="[^"]*")?>|<\/a>/g;
  const text = html.replace(tags, '');
  if (/[<>]/.test(text) || /&(?!amp;|lt;|gt;|quot;|#39;|apos;)[#a-zA-Z0-9]+;/.test(text)) return;
  const plain = text.replace(/&(amp|lt|gt|quot|#39|apos);/g, (_, key) =>
    ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", apos: "'" })[key]!);
  if (!/^[\t\n\r\x20-\x7e]*$/.test(plain)) return;
  return plain;
}
export const glyphs = (s: string) => s.replace(/[ \t\r\n]/g, '');
