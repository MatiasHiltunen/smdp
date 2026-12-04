# Markdown conformance and parser review

The oracle is the **complete published example set**, not another Markdown
implementation. Tests exercise SMDP's actual byte parser and renderers.
Passing the regression gate means no example changed status unexpectedly. It
does **not** mean SMDP is fully CommonMark- or GFM-conformant.

| HTML oracle | Examples | Before this review | Now | Still different |
| --- | ---: | ---: | ---: | ---: |
| [CommonMark 0.31.2](https://spec.commonmark.org/0.31.2/) | 652 | 194 | 531 | 121 |
| [GFM 0.29-gfm](https://github.github.com/gfm/) | 677 | 194 | 539 | 138 |

Both before columns were replayed against `67a3d2f` with the final comparator.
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
  actual PDF `Tj` operators. Each renderer currently matches **419/421** and
  **435/439**. This isn't pixel equivalence. Targeted tests separately assert
  word spacing, x/y positions, font changes, hard vs. paragraph breaks,
  table text/order, and sync/async PDF agreement.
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

Work still justified by failing examples, in priority order:

1. **Compound and loose list items.** For example, CommonMark 316 needs two
   paragraphs in the same item. The line parser still closes lists too early
   on blank lines. Item content columns, tab stops, nested code, and list-wide
   tightness need a container-level solution.
2. **Raw HTML block boundaries and policy.** Separate actual block recognition
   failures from cases that require unsafe/verbatim HTML. Do not remove the
   sanitizer or broaden URL schemes to make upstream examples pass. Task-list
   CSS classes and some fenced-language classes also intentionally differ.
3. **GFM bare autolinks.** Punctuation, email recognition and the treatment of
   bare `www.` links differ from GFM. The CLI exposes the exact cases. Angle
   URLs with disallowed schemes remain non-clickable by design.

Unicode punctuation ranges are generated offline from the recorded Unicode
version. Named character references use checked-in [WHATWG data](https://html.spec.whatwg.org/entities.json)
with 2,125 semicolon-terminated names, not an installed npm package. See
`scripts/generate-markdown-punctuation.mjs`, `scripts/import-markdown-entities.mjs`
and [LICENSE](../LICENSE) for regeneration and attribution.
