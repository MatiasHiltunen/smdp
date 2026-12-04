const alpha = (b: number) => (b | 32) >= 97 && (b | 32) <= 122;
const digit = (b: number) => b >= 48 && b <= 57;
const white = (b: number) => b === 9 || b === 10 || b === 12 || b === 13 || b === 32;

// Exclusive end of a complete inline HTML tag. Recognition is separate from
// the renderer allowlist: malformed angle text must not disappear as a tag.
export function rawTagEnd(src: Uint8Array, s: number, e: number): number {
  let i = s + 1;
  if (src[i] === 33) {
    const comment = src[i + 1] === 45 && src[i + 2] === 45;
    // Use GFM's strict inline comment grammar: malformed angle text stays
    // literal. Block comments have a different termination rule.
    if (comment) {
      i += 3;
      if (src[i] === 62 || (src[i] === 45 && src[i+1] === 62)) return -1;
      for (; i + 1 < e; i++) {
        if (src[i] !== 45 || src[i+1] !== 45) continue;
        return i + 2 < e && src[i+2] === 62 ? i + 3 : -1;
      }
      return -1;
    }
    if (src[i+1] === 91) {
      const opener = '[CDATA[';
      if (s + 2 + opener.length > e) return -1;
      for (let k = 0; k < opener.length; k++) if (src[s + 2 + k] !== opener.charCodeAt(k)) return -1;
      for (i = s + 2 + opener.length; i + 2 < e; i++) {
        if (src[i] === 93 && src[i+1] === 93 && src[i+2] === 62) return i + 3;
      }
      return -1;
    }
    if (!alpha(src[i+1])) return -1;
    for (i++; i < e; i++) {
      if (src[i] === 62) return i + 1;
    }
    return -1;
  }
  const closing = src[i] === 47;
  if (closing) i++;
  if (i >= e || !alpha(src[i])) return -1;
  i++;
  while (i < e && (alpha(src[i]) || digit(src[i]) || src[i] === 45)) i++;
  while (i < e) {
    const gap = i;
    while (i < e && white(src[i])) i++;
    if (i < e && src[i] === 62) return i + 1;
    if (closing) return -1;
    if (i + 1 < e && src[i] === 47 && src[i + 1] === 62) return i + 2;
    if (gap === i || !(alpha(src[i]) || src[i] === 95 || src[i] === 58)) return -1;
    i++;
    while (i < e && (alpha(src[i]) || digit(src[i]) || src[i] === 95 || src[i] === 58 || src[i] === 46 || src[i] === 45)) i++;
    let eq = i;
    while (eq < e && white(src[eq])) eq++;
    if (src[eq] !== 61) continue;
    i = eq + 1;
    while (i < e && white(src[i])) i++;
    const quote = src[i];
    if (quote === 34 || quote === 39) {
      i++; while (i < e && src[i] !== quote) i++;
      if (i === e) return -1;
      i++;
    } else {
      const start = i;
      while (i < e && !white(src[i]) && src[i] !== 34 && src[i] !== 39 && src[i] !== 61 &&
             src[i] !== 60 && src[i] !== 62 && src[i] !== 96) i++;
      if (start === i) return -1;
    }
  }
  return -1;
}
