import assert from "node:assert/strict";
import { test } from "node:test";
import { toSvg } from "../src/engine/export.ts";
import { decodeRecipe, encodeRecipe, newStep, parseRecipe, render, type Recipe } from "../src/engine/recipe.ts";
import { resolvePalette } from "../src/engine/steps.ts";

test("parseRecipe clamps out-of-range params and drops invalid colors or steps", () => {
  const r = parseRecipe({
    name: "Untrusted",
    pixelSize: 999,
    steps: [
      { type: "unknown-step", params: {} },
      { type: "adjust", params: { brightness: 5000, gamma: 0, invert: "yes" } },
      { type: "dither", params: { algorithm: "bogus", palette: "custom", colors: ['" onload="alert(1)', "#ff0000", "#00ff00"] } },
    ],
  });
  assert.equal(r.pixelSize, 32);
  assert.equal(r.steps.length, 2);
  assert.equal(r.steps[0].params.brightness, 100);
  assert.equal(r.steps[0].params.gamma, 0.2);
  assert.equal(r.steps[0].params.invert, false);
  assert.deepEqual(r.steps[1].params.colors, ["#ff0000", "#00ff00"]);
});

test("encodeRecipe and decodeRecipe round-trip", () => {
  const r: Recipe = { version: 1, name: "Test", pixelSize: 3, steps: [newStep("adjust", { contrast: 20 }), newStep("dither")] };
  const back = decodeRecipe(encodeRecipe(r));
  assert.equal(back.name, "Test");
  assert.equal(back.pixelSize, 3);
  assert.equal(back.steps[0].params.contrast, 20);
});

test("render preserves fractional alpha when no dither step runs, and binarizes alpha when dither runs", () => {
  const src = new Uint8ClampedArray([100, 150, 200, 80, 100, 150, 200, 200]);
  const noDither: Recipe = { version: 1, name: "Adj", pixelSize: 1, steps: [newStep("adjust", { brightness: 0 })] };
  const res1 = render(src, 2, 1, noDither);
  assert.equal(res1.rgba[3], 80);
  assert.equal(res1.rgba[7], 200);

  const withDither: Recipe = { version: 1, name: "Dith", pixelSize: 1, steps: [newStep("dither")] };
  const res2 = render(src, 2, 1, withDither);
  assert.equal(res2.rgba[3], 0);
  assert.equal(res2.rgba[7], 255);
});

test("toSvg skips transparent pixels and sanitizes fill colors", () => {
  const indices = new Uint8Array([0, 1, 0, 1]);
  const rgba = new Uint8ClampedArray([
    0, 0, 0, 0,
    255, 255, 255, 255,
    0, 0, 0, 255,
    255, 255, 255, 0,
  ]);
  const svg = toSvg(indices, 2, 2, ['" onclick="evil()', "#ffffff"], 1, undefined, rgba);
  assert.ok(!svg.includes("onclick"));
  assert.ok(svg.includes('fill="#000000" d="M0 1h1v1h-1z"'));
  assert.ok(svg.includes('fill="#ffffff" d="M1 0h1v1h-1z"'));
});

test("resolvePalette extract cache distinguishes images that differ only in green/blue channels", () => {
  const a = new Uint8ClampedArray(64 * 4);
  const b = new Uint8ClampedArray(64 * 4);
  for (let i = 0; i < 64; i++) {
    a[i * 4] = 100; a[i * 4 + 1] = 250; a[i * 4 + 2] = 0; a[i * 4 + 3] = 255;
    b[i * 4] = 100; b[i * 4 + 1] = 0; b[i * 4 + 2] = 250; b[i * 4 + 3] = 255;
  }
  const pa = resolvePalette({ palette: "extract", extractCount: 2, colors: [] }, a);
  const pb = resolvePalette({ palette: "extract", extractCount: 2, colors: [] }, b);
  assert.notDeepEqual(pa, pb);
});
