import type { RgbColor, ThemeMode } from '../types/document';

export function isDistinctAccentColor(r: number, g: number, b: number): boolean {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const saturation = max - min;
  const luminance = 0.299 * r + 0.587 * g + 0.114 * b;

  // Ignore near-black, near-white, and neutral grays so theme colors apply to body text
  if (luminance > 230) return false;
  if (saturation < 22 && luminance < 75) return false;
  if (saturation < 16) return false;
  return true;
}

export function rgbToCss(color: RgbColor): string {
  return `rgb(${color.r}, ${color.g}, ${color.b})`;
}

export function adaptColorForTheme(color: RgbColor, theme: ThemeMode): string {
  if (theme !== 'dark') {
    return rgbToCss(color);
  }

  let { r, g, b } = color;
  const luminance = 0.299 * r + 0.587 * g + 0.114 * b;

  // Boost dark colored text (dark blue links, dark red headings) for dark mode legibility
  if (luminance < 135) {
    const boost = 145 - luminance;
    r = Math.min(255, Math.round(r + boost * 0.85));
    g = Math.min(255, Math.round(g + boost * 0.85));
    b = Math.min(255, Math.round(b + boost * 0.85));
  }

  return `rgb(${r}, ${g}, ${b})`;
}
