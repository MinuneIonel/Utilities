import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import type { ImageValue } from "../src/runtime/types.ts";

// Exercise the node's GPU call without a device, then use its real CPU fallback.
const gpu = `data:text/javascript,${encodeURIComponent(`
  export const frames = [];
  export async function preferGpu(onGpu, onCpu) {
    await onGpu({ dither: {
      fits: () => true,
      render: (rgba, sw, sh, width, height, recipe, options) => {
        frames.push(options.frame);
        return { rgba, width, height };
      },
    } });
    return onCpu();
  }
`)}`;
const hooks = registerHooks({
  resolve(id, ctx, next) {
    if (id === "./gpu") return next(gpu, ctx);
    return next(id.startsWith(".") && !id.endsWith(".ts") ? id + ".ts" : id, ctx);
  },
});
const { ditherRecipe } = await import("../src/nodes/dither.ts");
hooks.deregister();
const { frames } = await import(gpu);

test("animated grain and white noise get the same repeatable frame number on both paths", async () => {
  const image: ImageValue = { kind: "image", width: 16, height: 16, data: new Uint8ClampedArray(16 * 16 * 4).fill(127) };
  for (const step of [
    { type: "grain", params: { amount: 0.3, animate: true, mono: true } },
    { type: "dither", params: { algorithm: "white-noise", palette: "bw" } },
  ]) {
    const recipe = { version: 1, name: step.type, pixelSize: 1, steps: [{ id: "s1", enabled: true, ...step }] };
    const run = async (frame?: number) => {
      const result = await ditherRecipe.run({ image }, { recipe }, { mode: "render", assets: new Map(), frame });
      assert.equal(frames.pop(), frame ?? 0);
      return (result.image as ImageValue).data;
    };
    assert.deepEqual(await run(), await run(0));
    assert.notDeepEqual(await run(0), await run(5));
    assert.deepEqual(await run(5), await run(5));
  }
});
