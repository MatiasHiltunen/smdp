# Markdown conformance and parser review

The oracle is the **complete published example set**, not another Markdown
implementation. Tests exercise SMDP's actual byte parser and renderers.
Passing the regression gate means no example changed status unexpectedly. It
does **not** mean SMDP is fully CommonMark- or GFM-conformant.

| HTML oracle | Examples | Before the framework | Initial gate | Now | Still different |
| --- | ---: | ---: | ---: | ---: | ---: |
| [CommonMark 0.31.2](https://spec.commonmark.org/0.31.2/) | 652 | 194 | 531 | 596 | 56 |
| [GFM 0.29-gfm](https://github.github.com/gfm/) | 677 | 194 | 539 | 610 | 67 |

The first measurements were replayed against `67a3d2f`; the initial gate was `841c727`.
Some differences are product or safety policy, others are parser bugs. The
counts include both. See the [fixture origins and licenses](../tests/fixtures/markdown/README.md).

## Running and extending the gate

```sh
npm test
npm run test:conformance
npm run test:conformance -- --strict
npm run test:conformance -- --suite commonmark --section "List items" --verbose
npm run test:conformance -- --suite gfm --example 200
npm run test:conformance -- --renderer canvas --suite commonmark --section "Code spans"
npm run test:conformance -- --renderer pdf --json
```

The CLI reports exact matches per section. Use `--example` for the Markdown,
expected and actual output of a single case, or `--verbose` for all mismatches.
`--strict` exits nonzero for **any** remaining mismatch in the selected scope.
The default gate exits nonzero on a new failure **or a newly passing case**.
An exception, an unknown option, and an empty selection are errors.

1. Reproduce the upstream suite, section and example ID. If the bug isn't in a
   spec, add a small project regression instead of editing the upstream data.
2. Locate the first wrong block event, inline token, or renderer operation.
   Fix shared syntax before touching individual renderers.
3. Rerun the affected section. Remove only the resolved IDs from the relevant
   [per-renderer baselines](../tests/fixtures/markdown/). Do not regenerate a
   baseline to make CI green. A new accepted policy difference needs a reason.
4. Run `npm test` and `npm run verify:package`. CI runs both without publishing.

## What is actually compared

- **HTML:** all 1,329 upstream fragments. The comparison accounts for HTML5
  void-element spelling, attribute ordering, equivalent basic escapes, table
  alignment attribute vs. CSS, first-party syntax highlighting and structural
  formatting newlines. It preserves tag nesting, link targets, titles, code
  whitespace, alignment and visible text. It doesn't ask a browser to repair
  malformed output. Project golden tests also cover the exact serialization.
- **Canvas and native PDF:** every document is drawn/serialized offline.
  For the 421 CommonMark and 439 GFM examples whose expected HTML is portable
  ASCII prose, headings, links or inline formatting, we independently compare
  the ordered non-whitespace glyphs to recorded Canvas `fillText` calls and
  actual PDF `Tj` operators. Each renderer matches **421/421** and **439/439**.
  A separate oracle reads expected content and counters from all **148** upstream
  list/list-item examples and compares real paint operations, including bullet counts.
  Layout tests check hanging markers, child columns, a single task checkbox,
  soft vs. hard breaks, word spacing, Unicode wrapping on a 128px Canvas,
  table text/order, and native PDF text across page boundaries. These checks do
  not imply pixel equivalence or support for every font.
- **Byte/runtime contracts:** every upstream HTML result is replayed with
  CRLF, standalone CR and offset UTF-8 views. A multi-batch document crosses
  the actual WASM dispatch threshold and checks scalar/SIMD spans and HTML.
  Seeded delimiter tests check real tag nesting, not just equal open/close
  counts; source-read budgets cover long unmatched labels and delimiters.

The upstream profile disables experimental math and diagram rendering. It
enables the existing **sanitized** HTML option and retains the normal URL
allowlist. The public default still escapes raw HTML. GFM features and project
extensions are not silently removed to inflate the CommonMark score.

## Parser changes and remaining work

Paragraph boundaries previously disappeared, unmatched backticks could discard
the rest of the line, and toggled emphasis could invent closing tags. The
renderers now consume a logical paragraph, heading or tight list item built
from source spans. Ordinary LF input is zero-copy; stripping quote prefixes or
normalizing line endings can require a buffer for **one** inline block.
Delimiter runs are matched before markup is emitted. Forward links use a lazy,
document-local definition index: only an unresolved label in a document with
a possible definition can trigger an auxiliary block scan. Definitions in code
are excluded; the first definition wins. There is no document AST or external
parser, renderer, Unicode library, or network request.

All examples in the CommonMark heading, paragraph, blockquote, emphasis,
code-span, image, soft-break and hard-break sections and the GFM table and
strikethrough sections now match. Table cells handle escaped pipes even in
code, pad short rows and discard extra cells. Fenced directives remain code.

The shared quote/list stack now tracks content columns and partial tabs.
Blank lines can loosen only the list that actually resumes. The low-level
`blocks()` API retains first-paragraph `listItem` and `listContinuation` spans;
a block-first item emits its marker before its children. The logical stream
uses one monotonic lookahead scan when lists occur, retaining one tight/loose
flag per list in the current region, not a document tree. All upstream
“List items” and “Tabs” examples pass. The remaining two “Lists” differences
per suite are stripped comments; tests still verify both lists on either side.

Raw block starts and terminations are recognized independently of the HTML
allowlist. Inside a raw block, Markdown punctuation is literal. With HTML
enabled, unsafe markup and script/style bodies are not emitted. Malformed
inline comments follow GFM's literal-text rules. Default rendering still
escapes raw markup rather than executing it.

All 14 GFM extended-autolink examples have a second test for exact labels,
boundaries and destinations under SMDP's navigation policy. Only 4/14 match
the unmodified HTML oracle: seven expect HTTP for bare `www.` (SMDP uses
HTTPS), and three expect clickable `xmpp:` (blocked unless explicitly allowed).
The strict baseline also records CommonMark 612 and GFM 621: their core
autolink section expects a plain email, whereas the shipping GFM extension
links it. The upstream expected output is never changed.

Shared URL serialization now percent-encodes brackets outside an authority's
bracketed host, preserving IPv6 delimiters and existing percent escapes.
CommonMark 526, 538 and 603 and GFM 535, 547 and 612 now match. Regression
tests cover the shared HTML, Canvas and PDF paths without changing the URL
allowlist or raw-HTML sanitizer.

Remaining work: distinguish sanitizer-only differences from actual parsing
errors in each raw-HTML case; and decide how language identifiers with Unicode
or punctuation should map to safe highlighting classes. Keep the strict
mismatches visible even when a separate policy test passes.

Unicode punctuation ranges are generated offline from the recorded Unicode
version. Named character references use checked-in [WHATWG data](https://html.spec.whatwg.org/entities.json)
with 2,125 semicolon-terminated names, not an installed npm package. See
`scripts/generate-markdown-punctuation.mjs`, `scripts/import-markdown-entities.mjs`
and [LICENSE](../LICENSE) for regeneration and attribution.
