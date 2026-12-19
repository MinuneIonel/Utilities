import assert from "node:assert/strict";
import { test } from "node:test";
import { gifDelay, paced } from "../src/nodes/clips.ts";
import type { FrameItem } from "../src/runtime/types.ts";

async function* frames(times: number[]): AsyncGenerator<FrameItem> {
  for (let i = 0; i + 1 < times.length; i++) {
    yield { value: { kind: "text", text: String(i) }, timestamp: times[i], duration: times[i + 1] - times[i] };
  }
}

const cases = [
  { rate: 30, fps: 24, count: 300, ticks: 240 },
  { rate: 30000 / 1001, fps: 29.97, count: 300, ticks: 300 },
  { rate: 60000 / 1001, fps: 59.94, count: 600, ticks: 600 },
  { rate: 30, fps: 30, count: 300, ticks: 300, ms: true },
  { rate: 25, fps: 24, count: 250, ticks: 240 },
  { rate: 30, fps: 12, count: 300, ticks: 120 },
  { rate: 60, fps: 30, count: 600, ticks: 300 },
  { rate: 24, fps: 30, count: 240, ticks: 300 },
];

for (const { rate, fps, count, ticks, ms } of cases) {
  test(`output clock at ${rate} to ${fps} fps${ms ? " with rounded timestamps" : ""}`, async () => {
    const times = Array.from({ length: count + 1 }, (_, i) => ms ? Math.round(i * 1000 / rate) / 1000 : i / rate);
    const out = await Array.fromAsync(paced(frames(times), fps, true));
    assert.equal(out.length, ticks);
    for (const [i, f] of out.entries()) {
      assert.equal(f.timestamp, i / fps);
      assert.equal(f.duration, 1 / fps);
      assert.deepEqual(f.value, { kind: "text", text: String(Math.floor(i * rate / fps + 1e-8)) });
    }
    const last = out.at(-1)!;
    assert.ok(Math.abs(last.timestamp + last.duration - times[count]) < 0.001);
    assert.equal(out.reduce((sum, f) => sum + gifDelay(f), 0), Math.round(times[count] * 100) * 10);
    const stamped = await Array.fromAsync(paced(frames(times), fps));
    assert.equal(stamped.length, Math.min(ticks, count));
    assert.ok(Math.abs(stamped.at(-1)!.timestamp + stamped.at(-1)!.duration - times[count]) < 0.001);
  });
}

test("irregular live frames use the most recent image, including gaps and the final hold", async () => {
  const times = [80, 80.03, 80.08, 80.33, 80.35, 80.7];
  const constant = await Array.fromAsync(paced(frames(times), 10, true));
  assert.deepEqual(constant.map((f) => f.value.kind === "text" && Number(f.value.text)), [0, 2, 2, 2, 4, 4, 4]);
  const stamped = await Array.fromAsync(paced(frames(times), 10));
  assert.deepEqual(stamped.map((f) => [f.timestamp, f.duration]), [[0, 0.1], [0.1, 0.3], [0.4, 0.3]]);
  const keep = await Array.fromAsync(paced(frames(times), 0));
  assert.deepEqual(keep.map((f) => f.timestamp), times.slice(0, -1).map((t) => t - 80));
});
