import { buildMathScene, resolveMathColor } from './scene-builder';
import type {
  MathCanvasDrawOptions,
  MathCanvasDrawResult,
  MathFontFamily,
  MathRenderOptions,
  MathRenderResult,
  MathScene,
  MathSceneCommand,
} from './types';

function canvasColor(value: string | undefined): string {
  const resolved = resolveMathColor(value);
  return resolved === 'currentColor' ? '#111827' : resolved;
}

function canvasFont(font: MathFontFamily, size: number): string {
  const style = font === 'italic' || font === 'boldItalic' ? 'italic ' : '';
  const weight = font === 'bold' || font === 'boldItalic' ? '700 ' : '';
  const family = font === 'mono'
    ? 'ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace'
    : '"STIX Two Math", "Cambria Math", "Latin Modern Math", "Noto Sans Math", serif';
  return `${style}${weight}${size}px ${family}`;
}

function drawCommand(
  context: CanvasRenderingContext2D,
  command: MathSceneCommand,
  colorOverride: string | undefined,
): void {
  const color = colorOverride === undefined ? canvasColor(command.color) : canvasColor(colorOverride);
  if (command.type === 'text') {
    context.fillStyle = color;
    context.font = canvasFont(command.font, command.size);
    context.textAlign = 'left';
    context.textBaseline = 'alphabetic';
    context.fillText(command.text, command.x, command.y);
    return;
  }

  context.strokeStyle = color;
  context.lineWidth = command.width;
  context.lineCap = 'round';
  context.lineJoin = 'round';
  context.beginPath();
  if (command.type === 'line') {
    context.moveTo(command.x1, command.y1);
    context.lineTo(command.x2, command.y2);
  } else {
    const first = command.points[0];
    if (!first) return;
    context.moveTo(first.x, first.y);
    for (let index = 1; index < command.points.length; index++) {
      const point = command.points[index];
      context.lineTo(point.x, point.y);
    }
  }
  context.stroke();
}

export function drawMathSceneToCanvas(
  context: CanvasRenderingContext2D,
  scene: MathScene,
  x: number,
  baseline: number,
  options: MathCanvasDrawOptions = {},
): MathCanvasDrawResult {
  const requestedWidth = options.maxWidth;
  const scale = requestedWidth === undefined || !Number.isFinite(requestedWidth)
    ? 1
    : Math.min(1, Math.max(0.0001, requestedWidth) / Math.max(0.0001, scene.width));
  context.save();
  try {
    context.translate(x, baseline - scene.baseline * scale);
    context.scale(scale, scale);
    for (const command of scene.commands) drawCommand(context, command, options.color);
  } finally {
    context.restore();
  }
  return {
    width: scene.width * scale,
    height: scene.height * scale,
    ascent: scene.ascent * scale,
    descent: scene.descent * scale,
    scale,
  };
}

export function renderMathToCanvas(
  context: CanvasRenderingContext2D,
  source: Uint8Array,
  x: number,
  baseline: number,
  options: MathRenderOptions & MathCanvasDrawOptions = {},
): MathRenderResult & { readonly draw?: MathCanvasDrawResult } {
  const result = buildMathScene(source, options);
  if (!result.scene) return result;
  return {
    ...result,
    draw: drawMathSceneToCanvas(context, result.scene, x, baseline, options),
  };
}
