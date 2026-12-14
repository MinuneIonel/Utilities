import assert from "node:assert/strict";
import { test } from "node:test";
import { analyzePalette, contrastRatio, formatPaletteText, rgbToHex, wcagGrade } from "../src/nodes/palette-core.ts";

test("rgbToHex, contrastRatio, and wcagGrade match WCAG 2.1", () => {
  assert.equal(rgbToHex([0, 0, 0]), "#000000");
  assert.equal(rgbToHex([255, 255, 255]), "#ffffff");
  assert.equal(rgbToHex([232, 255, 89]), "#e8ff59");

  assert.equal(contrastRatio([0, 0, 0], [255, 255, 255]), 21);
  assert.equal(contrastRatio([128, 128, 128], [128, 128, 128]), 1);
  assert.equal(wcagGrade(21), "AAA");
  assert.equal(wcagGrade(5.0), "AA");
  assert.equal(wcagGrade(3.2), "AA Large");
  assert.equal(wcagGrade(2.1), "Fail");
});

test("analyzePalette extracts distinct colors and formats CSS, JSON, hex, and SVG", () => {
  // Build a synthetic 4x4 RGBA image with 4 distinct solid quadrants: red, blue, green, white.
  const data = new Uint8ClampedArray(16 * 4);
  const colors: [number, number, number][] = [
    [220, 30, 30],
    [30, 60, 220],
    [30, 180, 70],
    [245, 245, 245],
  ];
  for (let i = 0; i < 16; i++) {
    const [r, g, b] = colors[i % 4];
    data.set([r, g, b, 255], i * 4);
  }
  const swatches = analyzePalette(data, 4);
  assert.equal(swatches.length, 4);
  for (const s of swatches) {
    assert.match(s.hex, /^#[0-9a-f]{6}$/);
    assert.ok(s.contrastWhite >= 1 && s.contrastBlack >= 1);
  }

  const css = formatPaletteText(swatches, "css");
  assert.match(css, /:root \{/);
  assert.match(css, /--color-1: #[0-9a-f]{6};/);

  const json = JSON.parse(formatPaletteText(swatches, "json"));
  assert.equal(json.length, 4);
  assert.equal(json[0].name, "color-1");

  const hex = formatPaletteText(swatches, "hex");
  assert.equal(hex.split("\n").length, 4);

  const svg = formatPaletteText(swatches, "svg");
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(svg, /<rect /);
});
