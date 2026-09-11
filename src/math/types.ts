export type MathDiagnosticSeverity = 'warning' | 'error';

export interface MathDiagnostic {
  readonly severity: MathDiagnosticSeverity;
  readonly message: string;
  /** Byte offset within the supplied formula source. */
  readonly offset: number;
  readonly length: number;
}

export type MathFontFamily = 'roman' | 'italic' | 'bold' | 'boldItalic' | 'mono' | 'symbol';

export type MathSceneCommand =
  | {
      readonly type: 'text';
      readonly x: number;
      /** Text baseline measured from the top of the scene. */
      readonly y: number;
      readonly text: string;
      readonly size: number;
      readonly font: MathFontFamily;
      readonly color: string;
      readonly sourceStart?: number;
      readonly sourceEnd?: number;
    }
  | {
      readonly type: 'line';
      readonly x1: number;
      readonly y1: number;
      readonly x2: number;
      readonly y2: number;
      readonly width: number;
      readonly color: string;
    }
  | {
      readonly type: 'polyline';
      readonly points: readonly MathPoint[];
      readonly width: number;
      readonly color: string;
    };

export interface MathPoint {
  readonly x: number;
  readonly y: number;
}

export interface MathScene {
  readonly abiVersion: 1;
  readonly experimental: true;
  readonly display: boolean;
  readonly width: number;
  readonly height: number;
  /** Baseline measured from the top of the scene. */
  readonly baseline: number;
  readonly ascent: number;
  readonly descent: number;
  readonly commands: readonly MathSceneCommand[];
  readonly diagnostics: readonly MathDiagnostic[];
}

export type MathTextMeasure = (
  text: string,
  size: number,
  font: MathFontFamily,
) => number;

export interface MathRenderOptions {
  readonly display?: boolean;
  readonly fontSize?: number;
  readonly color?: string;
  readonly measureText?: MathTextMeasure;
  readonly maxSourceBytes?: number;
  readonly maxNodes?: number;
  readonly maxDepth?: number;
  readonly maxCommands?: number;
}

export interface MathRenderResult {
  readonly scene?: MathScene;
  readonly diagnostics: readonly MathDiagnostic[];
}

export interface MathSvgOptions extends MathRenderOptions {
  readonly idPrefix?: string;
  readonly className?: string;
  readonly title?: string;
}

export interface MathCanvasDrawOptions {
  readonly color?: string;
  readonly maxWidth?: number;
}

export interface MathCanvasDrawResult {
  readonly width: number;
  readonly height: number;
  readonly ascent: number;
  readonly descent: number;
  readonly scale: number;
}
