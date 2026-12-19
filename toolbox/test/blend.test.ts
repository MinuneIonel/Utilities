import assert from "node:assert/strict";
import { test } from "node:test";
import { blendPixels, fitRect, isBlendMode } from "../src/nodes/blend-core.ts";

const px = (...v: number[]) => new Uint8ClampedArray(v);
const on = { mode: "normal", opacity: 1, invertMask: false } as const;

test("without a mask the layer covers the base, by its opacity", () => {
  assert.deepEqual([...blendPixels(px(0, 0, 0, 255), px(200, 100, 50, 255), undefined, on)], [200, 100, 50, 255]);
  assert.deepEqual([...blendPixels(px(0, 0, 0, 255), px(200, 100, 50, 255), undefined, { ...on, opacity: 0.5 })], [100, 50, 25, 255]);
});

test("the mask says where the layer shows, and can be swapped", () => {
  const base = px(10, 10, 10, 255, 10, 10, 10, 255);
  const top = px(90, 90, 90, 255, 90, 90, 90, 255);
  const mask = px(255, 255, 255, 255, 0, 0, 0, 255);
  assert.deepEqual([...blendPixels(base, top, mask, on)], [90, 90, 90, 255, 10, 10, 10, 255]);
  assert.deepEqual([...blendPixels(base, top, mask, { ...on, invertMask: true })], [10, 10, 10, 255, 90, 90, 90, 255]);
});

test("a transparent base shows the layer's own colour, whatever the mode", () => {
  assert.deepEqual([...blendPixels(px(0, 0, 0, 0), px(200, 100, 50, 255), undefined, { ...on, mode: "multiply" })], [200, 100, 50, 255]);
  assert.deepEqual([...blendPixels(px(0, 0, 0, 0), px(200, 100, 50, 0), undefined, on)], [0, 0, 0, 0]);
});

test("modes", () => {
  const run = (mode: "screen" | "add" | "multiply" | "difference") => blendPixels(px(100, 200, 0, 255), px(100, 100, 100, 255), undefined, { ...on, mode });
  assert.deepEqual([...run("add")], [200, 255, 100, 255]);
  assert.deepEqual([...run("difference")], [0, 100, 100, 255]);
  assert.deepEqual([...run("multiply")], [39, 78, 0, 255]);
  assert.deepEqual([...run("screen")], [161, 222, 100, 255]);
  assert.equal(isBlendMode("toString"), false);
});

test("fitting a layer", () => {
  assert.deepEqual(fitRect(100, 100, 200, 100, "cover"), { x: 0, y: -50, w: 200, h: 200 });
  assert.deepEqual(fitRect(100, 100, 200, 100, "contain"), { x: 50, y: 0, w: 100, h: 100 });
  assert.deepEqual(fitRect(100, 100, 200, 100, "stretch"), { x: 0, y: 0, w: 200, h: 100 });
});
