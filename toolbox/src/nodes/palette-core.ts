// Pure palette extraction, WCAG 2.1 contrast calculation, and token formatting (CSS/JSON/hex/SVG).
import { extractPalette } from "../../../dither/src/engine/color.ts";
import type { RGB } from "../../../dither/src/engine/palettes.ts";

export type PaletteFormat = "css" | "json" | "hex" | "svg";
export type WcagGrade = "AAA" | "AA" | "AA Large" | "Fail";

export interface PaletteSwatch {
  rgb: RGB;
  hex: string;
  contrastWhite: number;
  contrastBlack: number;
  onWhite: WcagGrade;
  onBlack: WcagGrade;
}

const hexByte = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");

export function rgbToHex([r, g, b]: RGB): string {
  return `#${hexByte(r)}${hexByte(g)}${hexByte(b)}`;
}

/** WCAG 2.1 relative luminance (0 = black, 1 = white). */
export function relativeLuminance([r, g, b]: RGB): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

export function contrastRatio(a: RGB, b: RGB): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
}

export function wcagGrade(ratio: number): WcagGrade {
  if (ratio >= 7) return "AAA";
  if (ratio >= 4.5) return "AA";
  if (ratio >= 3) return "AA Large";
  return "Fail";
}

const WHITE: RGB = [255, 255, 255];
const BLACK: RGB = [0, 0, 0];

export function analyzePalette(data: Uint8ClampedArray, count: number): PaletteSwatch[] {
  const k = Math.max(2, Math.min(12, Math.round(count) || 6));
  return extractPalette(data, k).map((rgb) => {
    const contrastWhite = contrastRatio(rgb, WHITE);
    const contrastBlack = contrastRatio(rgb, BLACK);
    return {
      rgb,
      hex: rgbToHex(rgb),
      contrastWhite,
      contrastBlack,
      onWhite: wcagGrade(contrastWhite),
      onBlack: wcagGrade(contrastBlack),
    };
  });
}

export function formatPaletteText(swatches: PaletteSwatch[], format: PaletteFormat): string {
  if (format === "hex") return swatches.map((s) => s.hex).join("\n");
  if (format === "json") {
    return JSON.stringify(
      swatches.map((s, i) => ({
        name: `color-${i + 1}`,
        hex: s.hex,
        rgb: s.rgb,
        contrastWhite: s.contrastWhite,
        contrastBlack: s.contrastBlack,
        wcagOnWhite: s.onWhite,
        wcagOnBlack: s.onBlack,
      })),
      null,
      2,
    );
  }
  if (format === "svg") {
    const w = 140;
    const h = 120;
    const totalW = Math.max(1, swatches.length) * w;
    const rects = swatches
      .map((s, i) => {
        const x = i * w;
        const ink = s.contrastBlack >= s.contrastWhite ? "#111214" : "#ffffff";
        const best = s.contrastBlack >= s.contrastWhite ? `B ${s.onBlack}` : `W ${s.onWhite}`;
        return (
          `<rect x="${x}" y="0" width="${w}" height="${h}" fill="${s.hex}"/>` +
          `<text x="${x + 10}" y="${h - 28}" fill="${ink}" font-family="ui-monospace,monospace" font-size="13" font-weight="700">${s.hex}</text>` +
          `<text x="${x + 10}" y="${h - 10}" fill="${ink}" opacity="0.82" font-family="ui-monospace,monospace" font-size="11">${best}</text>`
        );
      })
      .join("");
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${totalW}" height="${h}" viewBox="0 0 ${totalW} ${h}">${rects}</svg>`;
  }
  // CSS custom properties
  const lines = swatches.map((s, i) => `  --color-${i + 1}: ${s.hex}; /* vs #fff ${s.contrastWhite}:1 (${s.onWhite}) · vs #000 ${s.contrastBlack}:1 (${s.onBlack}) */`);
  return `:root {\n${lines.join("\n")}\n}`;
}
