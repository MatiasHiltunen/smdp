# Experimental TeX math compatibility

SMDP math is an experimental, dependency-free TeX-style formula renderer. It is not a TeX engine and it does not claim LaTeX, KaTeX, MathJax, AMSMath, or MathML conformance. The supported language is intentionally bounded and recorded below.

## Architecture and output

The core reads a `Uint8Array` directly. Source locations in diagnostics and text scene commands are UTF-8 byte offsets, including for non-ASCII input. Parsing allocates nodes in a bounded, per-formula arena; layout converts those nodes to a renderer-neutral `MathScene` containing only text, line, and polyline commands. It does not build a browser DOM, execute source text, load modules, fetch fonts, or make network requests. This first math core is TypeScript; it does not claim to be a WASM or SIMD TeX engine.

The same scene is consumed by the output paths:

| Output | Current representation | Notes |
| --- | --- | --- |
| HTML | escaped inline SVG inside `.math-expression` | No `foreignObject`, links, event attributes, raw HTML, or URL paints are emitted. Display math also has `.math-expression--display`. |
| Canvas | native `fillText` and stroked paths | `drawMathSceneToCanvas` accepts an origin baseline and an optional maximum width. |
| PDF | native PDF text and vector paths | Formulae remain searchable text where the PDF font encoding supports the glyph; rules and radicals remain vector paths. They are not screenshots. |

Browser SVG and Canvas use installed system math/serif fallbacks. No webfont is bundled or fetched. This keeps the published build self-contained, but exact glyph design and text metrics can differ between platforms. The PDF renderer uses its existing built-in font and symbol mappings, so its Unicode glyph coverage is narrower than a browser with a comprehensive math font.

## Markdown delimiters

When Markdown math parsing is enabled, inline formulae use `$...$` or `\(...\)`. Display formulae use a `$$` block, `\[...\]` in compact same-line or delimiter-only multiline form, or a fenced code block whose language is `math`. Code spans, escaped dollar signs, empty pairs, currency-like dollar usage, and unmatched delimiters remain Markdown text rather than being treated as formulae. Delimiter-only blocks use a bounded closing-delimiter lookahead so malformed input cannot consume later Markdown blocks.

Delimiter recognition belongs to the Markdown parser. The public math module functions accept the formula bytes without the surrounding Markdown delimiters.

## Supported TeX-style input

The following constructs are implemented:

- brace groups, per-Unicode-character atoms, comments beginning with `%`, and ignored ordinary source whitespace;
- superscripts and subscripts with `^` and `_`, either grouped or single-atom;
- `\frac`, `\dfrac`, and `\tfrac`;
- `\sqrt{...}` and indexed roots such as `\sqrt[3]{...}`;
- `\binom`, `\dbinom`, and `\tbinom`;
- `\text{...}` and `\operatorname{...}`;
- named operators: `arccos`, `arcsin`, `arctan`, `arg`, `cos`, `cosh`, `cot`, `coth`, `csc`, `deg`, `det`, `dim`, `exp`, `gcd`, `hom`, `inf`, `ker`, `lg`, `lim`, `liminf`, `limsup`, `ln`, `log`, `max`, `min`, `Pr`, `sec`, `sin`, `sinh`, `sup`, `tan`, and `tanh`;
- font commands `\mathrm`, `\mathsf`, `\mathbf`, `\boldsymbol`, `\mathbb`, `\mathit`, `\mathnormal`, `\mathcal`, `\mathtt`, and `\emph`;
- paired `\left...\right` delimiters, including literal delimiters and `\lbrace`, `\rbrace`, `\langle`, `\rangle`, `\vert`, `\Vert`, `\lvert`, `\rvert`, `\lVert`, `\rVert`, `\lfloor`, `\rfloor`, `\lceil`, `\rceil`, and `\backslash`;
- explicit spacing `\,`, `\:`, `\;`, `\!`, escaped space, `\thinspace`, `\enspace`, `\quad`, and `\qquad`;
- `matrix`, `smallmatrix`, `pmatrix`, `bmatrix`, `Bmatrix`, `vmatrix`, `Vmatrix`, and `cases` environments with `&` cells and `\\` rows; and
- common Greek letters, arithmetic and set operators, relations, arrows, large operators, and miscellaneous mathematical symbols defined in `src/math/symbols.ts`.

ASCII letters are separate atoms. Consequently `mc^2` attaches the exponent to `c`, rather than treating `mc` as a single identifier. A minus sign is displayed as Unicode minus and an ASCII asterisk as a mathematical asterisk.

## Approximations

This experimental renderer deliberately uses stable heuristics rather than TeX font metrics:

- `\dfrac` and `\tfrac` currently share the same layout policy as `\frac`;
- large operators keep scripts to their right; `\limits` and `\nolimits` emit a diagnostic and do not change placement;
- delimiters are scaled font glyphs rather than assembled TeX delimiter pieces;
- `\mathsf` is rendered with the roman fallback, `\mathbb` with the bold fallback, and `\mathcal` with the italic fallback;
- binary/relation spacing, script shifts, fraction gaps, radical geometry, and matrix gaps are deterministic approximations; and
- `\text` preserves plain escaped text but does not implement the complete LaTeX text-mode grammar.

Callers that need output-specific width fidelity can provide `measureText`. Without it, the scene uses deterministic built-in character-width estimates so identical input and options produce identical geometry.

## Intentionally unsupported

The parser does not execute or expand macros. `\def`, `\newcommand`, package loading, file input, shell commands, URLs, hyperlinks, HTML, CSS, colors from source, and arbitrary callbacks are unsupported. Accents, over/under constructs, `align`, `aligned`, `array` column specifications, equation numbering, labels/references, and full TeX line breaking are also outside the current subset.

An unknown command is rendered as inert literal text and produces a warning. Malformed groups, scripts, delimiters, or environments produce byte-offset diagnostics. A formula can still produce a best-effort scene when recovery is safe; resource-limit failures produce diagnostics without a scene.

## Resource limits

| Limit | Default | Hard maximum |
| --- | ---: | ---: |
| formula source | 65,536 bytes | 1,048,576 bytes |
| arena nodes | 8,192 | 65,536 |
| nesting depth | 64 | 256 |
| scene commands | 16,384 | 131,072 |
| font size | 16 px | clamped to 6–256 px |

User-provided limits are clamped to the hard bounds. Layout also rejects non-finite values and dimensions whose absolute value exceeds 1,000,000 scene units. SVG identifiers and extra class names are reduced to inert identifier characters, SVG text and titles are XML-escaped, and paint options accept only `currentColor`, a small fixed keyword set, or hexadecimal colors.

## Public API

The package subpath `smdp/math` exports:

```ts
buildMathScene(source: Uint8Array, options?: MathRenderOptions): MathRenderResult
renderMathToSvg(source: Uint8Array, options?: MathSvgOptions): string
drawMathSceneToCanvas(
  context: CanvasRenderingContext2D,
  scene: MathScene,
  x: number,
  baseline: number,
  options?: MathCanvasDrawOptions,
): MathCanvasDrawResult
```

It also exports `renderMathToCanvas`, `serializeMathScene`, `parseMathFormula`, resource-limit helpers, and the renderer-neutral scene and diagnostic types. `MathScene.abiVersion` is `1`, and `MathScene.experimental` remains `true` so consumers can gate this compatibility level explicitly.

## Verification ledger

`tests/math-scene.test.ts` covers per-character script attachment, Unicode byte offsets, nested fractions/roots/scripts/binomials, symbols and font commands, paired delimiters, matrix families and cases, deterministic geometry, escaped accessible SVG, all resource-limit classes, and Canvas command replay. Markdown delimiter and HTML/Canvas/PDF integration have separate tests. Passing these tests verifies the documented subset; it does not establish general TeX or LaTeX compatibility.
