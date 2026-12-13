import assert from "node:assert/strict";
import { test } from "node:test";
import { convert } from "../src/engine/convert.ts";
import { toAnsi, toHtml, toSvg, toText } from "../src/engine/export.ts";
import { defaultSettings, parseSettings } from "../src/engine/settings.ts";

test("transparent pixels remain blank regardless of invert or light-theme flip", () => {
  // 2x1: left pixel transparent, right pixel white opaque
  const rgba = new Uint8ClampedArray([255, 255, 255, 0, 255, 255, 255, 255]);
  const s = { ...defaultSettings(), invert: true };
  const g1 = convert(rgba, 2, 1, s, 10, false);
  assert.equal(g1.codes[0], 0);
  const g2 = convert(rgba, 2, 1, { ...defaultSettings(), invert: false }, 10, true);
  assert.equal(g2.codes[0], 0);
});

test("braille mode alpha-weights cell colors instead of darkening edges with transparent black", () => {
  // 2x4 braille cell: 1 opaque red pixel, 7 transparent black pixels
  const rgba = new Uint8ClampedArray(2 * 4 * 4);
  rgba[0] = 200; rgba[1] = 40; rgba[2] = 20; rgba[3] = 255;
  const g = convert(rgba, 1, 1, { ...defaultSettings(), mode: "braille", colorMode: "color" }, 2, false);
  assert.deepEqual([...g.colors], [200, 40, 20]);
});

test("parseSettings rejects transparent fg and strips control characters from custom ramp", () => {
  const s = parseSettings({ fg: "transparent", bg: "transparent", custom: " \x1b[31m@#\x07" });
  assert.equal(s.fg, defaultSettings().fg);
  assert.equal(s.bg, "transparent");
  assert.ok(!s.custom.includes("\x1b"));
  assert.ok(!s.custom.includes("\x07"));
});

test("toSvg preserves whitespace via CSS and sanitizes HTML/ANSI output", () => {
  const rgba = new Uint8ClampedArray([0, 0, 0, 255, 255, 255, 255, 255]);
  const s = { ...defaultSettings(), name: '<img src=x onerror=alert(1)>', fg: "#00ff00", bg: "#000000" };
  const glyphs = [" ", "#"];
  const g = convert(rgba, 2, 1, s, 2, false);
  assert.equal(toText(g, glyphs), " #\n");
  const svg = toSvg(g, glyphs, s, "monospace", 8, 16);
  assert.ok(svg.includes('style="white-space:pre"'));
  assert.ok(!svg.includes("<img"));
  const html = toHtml(g, glyphs, s, "monospace");
  assert.ok(!html.includes("<img src=x"));
  const ansi = toAnsi(g, [" ", "\x1b]0;pwn\x07#"], s);
  assert.ok(!ansi.includes("\x1b]"));
  assert.ok(!ansi.includes("\x07"));
});
