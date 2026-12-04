import { readFileSync } from 'node:fs';
import { MDParser, u8 } from '../../src/parser/index.ts';
import { canonicalHtml } from './html.ts';
import { canvasText, glyphs, pdfDraws, portableText, profile } from './paint.ts';

export const suites = ['commonmark', 'gfm'] as const;
export type Suite = typeof suites[number];
export type Renderer = 'html' | 'canvas' | 'pdf';
export interface Example { example: number; section: string; markdown: string; html: string }
export interface Result extends Example { suite: Suite; actual: string; expected: string; ok: boolean }
export const fixtures = new URL('../fixtures/markdown/', import.meta.url);
export function examples(suite: Suite): Example[] {
  return JSON.parse(readFileSync(new URL(suite + '.json', fixtures), 'utf8'));
}
export type Failures = Record<Suite, Record<string, number[]>>;
export function knownFailures(renderer: Renderer = 'html'): Failures {
  return JSON.parse(readFileSync(new URL(renderer + '-failures.json', fixtures), 'utf8'));
}
export function known(failures: Failures, r: Result) {
  return failures[r.suite][r.section]?.includes(r.example) ?? false;
}

// Exercise the public API with the shipping sanitizer and URL policy. A
// security/profile divergence remains a mismatch, never a skipped example.
const parser = new MDParser(profile);
export async function* evaluate(select: (suite: Suite, ex: Example) => boolean = () => true, renderer: Renderer = 'html') {
  for (const suite of suites) {
    for (const ex of examples(suite)) {
      if (!select(suite, ex)) continue;
      const expected = renderer === 'html' ? ex.html : portableText(ex.html);
      if (expected === undefined) continue;
      try {
        const bytes = u8(ex.markdown);
        const actual = renderer === 'html' ? await parser.parse(bytes) :
          (renderer === 'pdf' ? pdfDraws(bytes) : canvasText(bytes)).map(d => d.text).join('');
        const compare = renderer === 'html' ? canonicalHtml : glyphs;
        yield { ...ex, suite, actual, expected, ok: compare(actual) === compare(expected) };
      } catch (cause) { throw new Error(`${renderer}: ${suite} #${ex.example} (${ex.section}) threw`, { cause }); }
    }
  }
}
export function diagnostic(r: Result) {
  return `${r.suite} #${r.example} — ${r.section}\nMarkdown: ${JSON.stringify(r.markdown)}\nExpected: ${JSON.stringify(r.expected)}\nActual:   ${JSON.stringify(r.actual)}`;
}
