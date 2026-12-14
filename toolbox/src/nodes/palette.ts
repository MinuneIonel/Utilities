// Color palette extractor node: median-cut palette via Dither Lab's color engine,
// outputting both a visual swatch card image (with hex + WCAG contrast) and copyable tokens.
import type { ImageValue, NodeDef, TextValue } from "../runtime/types";
import { analyzePalette, formatPaletteText, type PaletteFormat, type PaletteSwatch } from "./palette-core";

function drawSwatchCard(swatches: PaletteSwatch[]): ImageValue {
  const n = Math.max(1, swatches.length);
  const cols = Math.min(n, 6);
  const rows = Math.ceil(n / cols);
  const cellW = 168;
  const cellH = 144;
  const pad = 16;
  const gap = 10;
  const width = pad * 2 + cols * cellW + (cols - 1) * gap;
  const height = pad * 2 + rows * cellH + (rows - 1) * gap;

  const canvas = new OffscreenCanvas(width, height);
  const g = canvas.getContext("2d", { willReadFrequently: true })!;
  g.fillStyle = "#141518";
  g.fillRect(0, 0, width, height);

  swatches.forEach((s, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = pad + col * (cellW + gap);
    const y = pad + row * (cellH + gap);

    // Swatch fill
    g.fillStyle = s.hex;
    g.fillRect(x, y, cellW, cellH - 46);

    // Footer strip
    g.fillStyle = "#1f2024";
    g.fillRect(x, y + cellH - 46, cellW, 46);
    g.strokeStyle = "#2c2e33";
    g.strokeRect(x + 0.5, y + 0.5, cellW - 1, cellH - 1);

    // Hex label
    g.fillStyle = "#e6e6e3";
    g.font = "600 14px ui-monospace, Menlo, Consolas, monospace";
    g.fillText(s.hex.toUpperCase(), x + 10, y + cellH - 26);

    // WCAG contrast badges
    g.fillStyle = "#9a9da5";
    g.font = "11px ui-monospace, Menlo, Consolas, monospace";
    g.fillText(`W:${s.onWhite} · B:${s.onBlack}`, x + 10, y + cellH - 9);
  });

  const imgData = g.getImageData(0, 0, width, height);
  return { kind: "image", width, height, data: imgData.data };
}

export const imagePalette: NodeDef = {
  type: "image.palette",
  title: "Extract palette",
  category: "image",
  description: "Extracts dominant colors with WCAG contrast ratings, outputting a visual swatch card and ready-to-copy CSS, JSON, hex, or SVG tokens.",
  inputs: [{ key: "image", label: "Image", type: "image" }],
  outputs: [
    { key: "image", label: "Swatches", type: "image" },
    { key: "text", label: "Tokens", type: "text" },
  ],
  params: [
    { key: "count", label: "Colors", kind: "number", min: 2, max: 12, step: 1 },
    {
      key: "format",
      label: "Token format",
      kind: "select",
      options: [
        { value: "css", label: "CSS variables" },
        { value: "json", label: "JSON tokens" },
        { value: "hex", label: "Plain hex list" },
        { value: "svg", label: "SVG swatch bar" },
      ],
    },
  ],
  defaults: () => ({ count: 6, format: "css" }),
  kind: "frame",
  async run(inputs, params) {
    const img = inputs.image as ImageValue;
    const count = Math.max(2, Math.min(12, Math.round(Number(params.count) || 6)));
    const format = (["css", "json", "hex", "svg"].includes(String(params.format)) ? params.format : "css") as PaletteFormat;
    const swatches = analyzePalette(img.data, count);
    const textVal: TextValue = {
      kind: "text",
      text: formatPaletteText(swatches, format),
      format: format === "hex" ? "plain" : format,
      name: "palette",
    };
    return { image: drawSwatchCard(swatches), text: textVal };
  },
};
