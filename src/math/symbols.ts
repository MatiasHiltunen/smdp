export type MathAtomClass =
  | 'ordinary'
  | 'operator'
  | 'binary'
  | 'relation'
  | 'open'
  | 'close'
  | 'punctuation'
  | 'inner';

export interface MathSymbolDefinition {
  readonly text: string;
  readonly atomClass: MathAtomClass;
  readonly font?: 'roman' | 'italic' | 'symbol';
  readonly scale?: number;
}

const ORDINARY_GREEK = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ϵ', varepsilon: 'ε',
  zeta: 'ζ', eta: 'η', theta: 'θ', vartheta: 'ϑ', iota: 'ι', kappa: 'κ',
  lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', omicron: 'ο', pi: 'π', varpi: 'ϖ',
  rho: 'ρ', varrho: 'ϱ', sigma: 'σ', varsigma: 'ς', tau: 'τ', upsilon: 'υ',
  phi: 'ϕ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
} as const;

const UPPER_GREEK = {
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π',
  Sigma: 'Σ', Upsilon: 'Υ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
} as const;

function symbols(
  values: Readonly<Record<string, string>>,
  atomClass: MathAtomClass,
  font: 'roman' | 'italic' | 'symbol' = 'symbol',
  scale?: number,
): Record<string, MathSymbolDefinition> {
  const result: Record<string, MathSymbolDefinition> = {};
  for (const [name, text] of Object.entries(values)) {
    result[name] = {
      text,
      atomClass,
      font,
      ...(scale === undefined ? {} : { scale }),
    };
  }
  return result;
}

export const MATH_SYMBOLS: Readonly<Record<string, MathSymbolDefinition>> = Object.freeze({
  ...symbols(ORDINARY_GREEK, 'ordinary', 'italic'),
  ...symbols(UPPER_GREEK, 'ordinary', 'symbol'),

  ...symbols({
    pm: '±', mp: '∓', times: '×', div: '÷', cdot: '⋅', ast: '∗', star: '⋆',
    circ: '∘', bullet: '∙', oplus: '⊕', ominus: '⊖', otimes: '⊗', oslash: '⊘',
    odot: '⊙', cup: '∪', cap: '∩', setminus: '∖', smallsetminus: '∖',
    wedge: '∧', land: '∧', vee: '∨', lor: '∨',
  }, 'binary'),

  ...symbols({
    equals: '=', le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠', neq: '≠',
    approx: '≈', sim: '∼', simeq: '≃', equiv: '≡', propto: '∝',
    in: '∈', notin: '∉', ni: '∋', owns: '∋', subset: '⊂', supset: '⊃',
    subseteq: '⊆', supseteq: '⊇', ll: '≪', gg: '≫', perp: '⟂', parallel: '∥',
    mid: '∣', nmid: '∤', models: '⊨', vdash: '⊢', dashv: '⊣',
  }, 'relation'),

  ...symbols({
    to: '→', gets: '←', rightarrow: '→', leftarrow: '←', leftrightarrow: '↔',
    Rightarrow: '⇒', Leftarrow: '⇐', Leftrightarrow: '⇔', mapsto: '↦',
    uparrow: '↑', downarrow: '↓', updownarrow: '↕', Uparrow: '⇑', Downarrow: '⇓',
    Updownarrow: '⇕', longrightarrow: '⟶', longleftarrow: '⟵', longleftrightarrow: '⟷',
  }, 'relation'),

  ...symbols({
    sum: '∑', prod: '∏', coprod: '∐', int: '∫', iint: '∬', iiint: '∭', oint: '∮',
    bigcup: '⋃', bigcap: '⋂', bigvee: '⋁', bigwedge: '⋀',
  }, 'operator', 'symbol', 1.22),

  ...symbols({
    infty: '∞', partial: '∂', nabla: '∇', forall: '∀', exists: '∃', nexists: '∄',
    neg: '¬', lnot: '¬', emptyset: '∅', varnothing: '∅', angle: '∠',
    ell: 'ℓ', hbar: 'ℏ', Re: 'ℜ', Im: 'ℑ', aleph: 'ℵ', wp: '℘',
    prime: '′', degree: '°', triangle: '△', square: '□',
    ldots: '…', dots: '…', cdots: '⋯', vdots: '⋮', ddots: '⋱',
  }, 'ordinary'),
});

export const NAMED_OPERATORS: ReadonlySet<string> = new Set([
  'arccos', 'arcsin', 'arctan', 'arg', 'cos', 'cosh', 'cot', 'coth', 'csc', 'deg', 'det', 'dim',
  'exp', 'gcd', 'hom', 'inf', 'ker', 'lg', 'lim', 'liminf', 'limsup', 'ln', 'log', 'max', 'min',
  'Pr', 'sec', 'sin', 'sinh', 'sup', 'tan', 'tanh',
]);

export const DELIMITER_COMMANDS: Readonly<Record<string, string>> = Object.freeze({
  lbrace: '{', rbrace: '}', langle: '⟨', rangle: '⟩', vert: '|', Vert: '‖',
  lvert: '|', rvert: '|', lVert: '‖', rVert: '‖', lfloor: '⌊', rfloor: '⌋',
  lceil: '⌈', rceil: '⌉', backslash: '\\',
});
