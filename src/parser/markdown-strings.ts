import { TD } from './constants';
import { entityNames } from './entity-names';

export function escapable(b: number): boolean {
  return (b >= 33 && b <= 47) || (b >= 58 && b <= 64) || (b >= 91 && b <= 96) || (b >= 123 && b <= 126);
}

// Markdown requires the terminating semicolon. Do not apply legacy HTML
// recovery, decode recursively, or feed decoded characters back as markup.
export function characterReference(src: Uint8Array, s: number, e: number): { value: string; e: number } | undefined {
  let i = s + 1;
  if (src[i] === 35) {
    i++;
    const hex = (src[i] | 32) === 120;
    if (hex) i++;
    const start = i;
    let cp = 0;
    for (; i < e && i - start < (hex ? 6 : 7); i++) {
      const b = src[i];
      const digit = b >= 48 && b <= 57 ? b - 48 : (b | 32) - 87;
      if (!(b >= 48 && b <= 57) && !(hex && (b | 32) >= 97 && (b | 32) <= 102)) break;
      cp = cp * (hex ? 16 : 10) + digit;
    }
    if (i === start || i >= e || src[i] !== 59) return;
    return { value: String.fromCodePoint(cp && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? cp : 0xfffd), e: i + 1 };
  }
  const start = i;
  for (; i < e && i - start < 31; i++) {
    const b = src[i];
    if (!((b >= 48 && b <= 57) || ((b | 32) >= 97 && (b | 32) <= 122))) break;
  }
  if (i === start || i >= e || src[i] !== 59) return;
  const name = TD.decode(src.subarray(start, i));
  if (Object.hasOwn(entityNames, name)) return { value: entityNames[name], e: i + 1 };
  return undefined;
}

export function markdownString(src: Uint8Array, s: number, e: number): string {
  let result = '', chunk = s;
  for (let i = s; i < e; i++) {
    if (src[i] === 92 && i + 1 < e && escapable(src[i + 1])) {
      result += TD.decode(src.subarray(chunk, i));
      chunk = ++i;
    } else if (src[i] === 38) {
      const ref = characterReference(src, i, e);
      if (!ref) continue;
      result += TD.decode(src.subarray(chunk, i)) + ref.value;
      chunk = ref.e; i = chunk - 1;
    }
  }
  return result + TD.decode(src.subarray(chunk, e));
}

export function markdownUrl(src: Uint8Array, s: number, e: number): string {
  return encodeDestination(markdownString(src, s, e));
}

export function encodeDestination(value: string): string {
  // URL parsers discard ASCII TAB/CR/LF. Expose the effective scheme to
  // the existing URL allowlist before locating the authority or encoding.
  value = value.replace(/[\t\n\r]/g, '');

  // Only an IP-literal host's delimiters are URL syntax. Brackets in
  // userinfo, paths, queries and fragments must be percent-encoded.
  // Locate the pair without reserializing the URL or changing its policy.
  let hostOpen = -1, hostClose = -1;
  const authority = /^(?:[a-z][a-z0-9+.-]*:)?\/\/[^/?#]*/i.exec(value)?.[0];
  if (authority) {
    const host = Math.max(authority.indexOf('//') + 2, authority.lastIndexOf('@') + 1);
    if (authority[host] === '[') {
      const end = authority.indexOf(']', host + 1);
      if (end > host && (end + 1 === authority.length || authority[end + 1] === ':') &&
          !authority.slice(host + 1, end).includes('[')) {
        hostOpen = host; hostClose = end;
      }
    }
  }

  let out = '', start = 0;
  for (let i = 0; i < value.length; i++) {
    const cp = value.codePointAt(i)!;
    if (i === hostOpen || i === hostClose) continue;
    if (cp > 32 && cp < 127 && !'"<>\\^`{|}[]'.includes(value[i])) continue;
    const width = cp > 0xffff ? 2 : 1;
    out += value.slice(start, i) + encodeURIComponent(value.slice(i, i + width));
    i += width - 1;
    start = i + 1;
  }
  return out + value.slice(start);
}
