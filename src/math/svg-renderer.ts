import { buildMathScene, resolveMathColor } from './scene-builder';
import type { MathFontFamily, MathScene, MathSceneCommand, MathSvgOptions } from './types';

const TD = new TextDecoder();

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return '0';
  return value.toFixed(3).replace(/\.?0+$/u, '');
}

function formatOffset(value: number): string {
  if (!Number.isFinite(value)) return '0';
  return String(Math.max(0, Math.min(1_048_576, Math.floor(value))));
}

function safeIdentifier(value: string): string {
  let result = '';
  const end = Math.min(value.length, 128);
  for (let index = 0; index < end; index++) {
    const code = value.charCodeAt(index);
    const safe =
      (code >= 0x30 && code <= 0x39) ||
      (code >= 0x41 && code <= 0x5a) ||
      (code >= 0x61 && code <= 0x7a) ||
      code === 0x2d || code === 0x5f;
    result += safe ? value[index] : '-';
  }
  if (result.length === 0) return 'smdp-math';
  const first = result.charCodeAt(0);
  if (first >= 0x30 && first <= 0x39) return `smdp-math-${result}`;
  return result;
}

function safeClassNames(value: string | undefined): string {
  if (!value) return '';
  const names: string[] = [];
  for (const candidate of value.slice(0, 2_048).split(/\s+/u)) {
    if (!candidate) continue;
    const safe = safeIdentifier(candidate);
    if (safe && !names.includes(safe)) names.push(safe);
    if (names.length >= 16) break;
  }
  return names.length === 0 ? '' : ` ${names.join(' ')}`;
}

function fontAttributes(font: MathFontFamily): string {
  const family = font === 'mono'
    ? 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
    : 'STIX Two Math, Cambria Math, Latin Modern Math, Noto Sans Math, serif';
  const italic = font === 'italic' || font === 'boldItalic';
  const bold = font === 'bold' || font === 'boldItalic';
  return `font-family="${family}"${italic ? ' font-style="italic"' : ''}${bold ? ' font-weight="700"' : ''}`;
}

function commandToSvg(command: MathSceneCommand): string {
  if (command.type === 'text') {
    const source = command.sourceStart === undefined || command.sourceEnd === undefined
      ? ''
      : ` data-source-start="${formatOffset(command.sourceStart)}" data-source-end="${formatOffset(command.sourceEnd)}"`;
    return `<text x="${formatNumber(command.x)}" y="${formatNumber(command.y)}" font-size="${formatNumber(command.size)}" ${fontAttributes(command.font)} fill="${resolveMathColor(command.color)}"${source}>${escapeXml(command.text)}</text>`;
  }
  if (command.type === 'line') {
    return `<line x1="${formatNumber(command.x1)}" y1="${formatNumber(command.y1)}" x2="${formatNumber(command.x2)}" y2="${formatNumber(command.y2)}" stroke="${resolveMathColor(command.color)}" stroke-width="${formatNumber(command.width)}" vector-effect="non-scaling-stroke"/>`;
  }
  const points = command.points.map((point) => `${formatNumber(point.x)},${formatNumber(point.y)}`).join(' ');
  return `<polyline points="${points}" fill="none" stroke="${resolveMathColor(command.color)}" stroke-width="${formatNumber(command.width)}" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>`;
}

function accessibleText(value: string): string {
  const normalized = value.slice(0, 4_096).replaceAll(/\s+/gu, ' ').trim();
  if (normalized.length === 0) return 'Mathematical expression';
  return normalized.length <= 2_048 ? normalized : `${normalized.slice(0, 2_047)}…`;
}

export function serializeMathScene(scene: MathScene, options: MathSvgOptions = {}): string {
  const title = accessibleText(options.title ?? 'Mathematical expression');
  const idPrefix = options.idPrefix === undefined ? undefined : safeIdentifier(options.idPrefix);
  const accessibility = idPrefix
    ? `aria-labelledby="${idPrefix}-title"`
    : `aria-label="${escapeXml(title)}"`;
  const titleElement = idPrefix
    ? `<title id="${idPrefix}-title">${escapeXml(title)}</title>`
    : `<title>${escapeXml(title)}</title>`;
  const commands = scene.commands.map(commandToSvg).join('');
  const classes = `math-expression${scene.display ? ' math-expression--display' : ' math-expression--inline'}${safeClassNames(options.className)}`;
  const baselineStyle = scene.display ? '' : ` style="vertical-align:-${formatNumber(scene.descent)}px"`;
  return `<span class="${classes}" data-math-renderer="smdp-experimental"${baselineStyle}><svg class="math-expression__svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${formatNumber(scene.width)} ${formatNumber(scene.height)}" width="${formatNumber(scene.width)}" height="${formatNumber(scene.height)}" role="img" ${accessibility} preserveAspectRatio="xMinYMid meet" overflow="visible">${titleElement}${commands}</svg></span>`;
}

export function renderMathToSvg(source: Uint8Array, options: MathSvgOptions = {}): string {
  const result = buildMathScene(source, options);
  if (!result.scene) {
    const message = result.diagnostics[0]?.message ?? 'Math rendering failed';
    throw new Error(message);
  }
  const title = options.title ?? accessibleText(TD.decode(source));
  return serializeMathScene(result.scene, { ...options, title });
}
