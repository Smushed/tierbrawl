function channelLuminance(c: number): number {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(r: number, g: number, b: number): number {
  return 0.2126 * channelLuminance(r) + 0.7152 * channelLuminance(g) + 0.0722 * channelLuminance(b);
}

const DARK_INK_LUM = relativeLuminance(0x0a, 0x0a, 0x0c);
const LIGHT_INK_LUM = 1;

function contrastRatio(lumA: number, lumB: number): number {
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Picks Obsidian Ink (#0A0A0C) or Pure White (#FFFFFF) with higher WCAG 2.2 contrast on a hex swatch.
 */
export function pickContrastInk(hex: string): '#0A0A0C' | '#FFFFFF' {
  const clean = hex.replace('#', '');
  if (!/^[0-9a-f]{6}$/i.test(clean)) return '#FFFFFF';
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  const lum = relativeLuminance(r, g, b);
  return contrastRatio(lum, DARK_INK_LUM) >= contrastRatio(lum, LIGHT_INK_LUM)
    ? '#0A0A0C'
    : '#FFFFFF';
}
