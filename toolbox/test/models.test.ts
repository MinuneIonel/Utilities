import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
// @ts-expect-error plain JS module from the main process
import { download, modelRequests } from "../electron/models.js";
import { modelSessions } from "../src/nodes/remove-bg-model.ts";

const spec = { bytes: 6, sha256: createHash("sha256").update("abcdef").digest("hex") };
const noop = () => {};

test("a streamed model is published only after both size and checksum match", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "toolbox-model-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const target = path.join(dir, "model");
  const save = (end: string) => download("model", spec, target, async () => new Response(new ReadableStream({
    start(c) {
      c.enqueue(Buffer.from("abc"));
      c.enqueue(Buffer.from(end));
      c.close();
    },
  })), noop, new AbortController().signal);
  await save("def");
  await assert.rejects(save("deg"), /checksum/);
  await assert.rejects(save("d"), /checksum/);
  await assert.rejects(save("defg"), /too large/);
  assert.equal(await readFile(target, "utf8"), "abcdef");
  assert.deepEqual(await readdir(dir), ["model"]);
});

test("aborting a running transfer closes the stream and removes the partial file", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "toolbox-model-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const controller = new AbortController();
  const body = new ReadableStream({ start(c) { c.enqueue(new Uint8Array(2_000_001)); } });
  const result = download("model", { ...spec, bytes: 3_000_000 }, path.join(dir, "model"), async () => new Response(body),
    (fraction: number) => { if (fraction) controller.abort(); }, controller.signal);
  await assert.rejects(result, { name: "AbortError" });
  assert.deepEqual(await readdir(dir), []);
});

test("one caller can cancel independently, the last aborts, and retry starts fresh", async () => {
  const signals: AbortSignal[] = [];
  const jobs = modelRequests((_file: string, _report: unknown, signal: AbortSignal) => {
    signals.push(signal);
    if (signals.length === 2) return "fresh";
    return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
  });
  const first = jobs.get("a", "m", noop);
  const second = jobs.get("b", "m", noop);
  await Promise.resolve();
  jobs.cancel("a");
  await assert.rejects(first, /cancelled/);
  assert.equal(signals.length, 1);
  assert.equal(signals[0].aborted, false);
  jobs.cancel("b");
  assert.equal(signals[0].aborted, true);
  assert.equal(await jobs.get("c", "m", noop), "fresh");
  await assert.rejects(second, /cancelled/);
});

test("GPU failures expire per model and switching releases the previous session first", async () => {
  const sessions = modelSessions();
  sessions.failed("best", 1000);
  assert.equal(sessions.tryGpu("best", 1010), false);
  assert.equal(sessions.tryGpu("fast", 1010), true);
  assert.equal(sessions.tryGpu("best", 61000), true);
  const calls: string[] = [];
  const create = async () => {
    calls.push("create");
    return { async release() { calls.push("release"); } };
  };
  const old = await sessions.get("fast", true, create);
  assert.equal(await sessions.get("fast", true, create), old);
  await sessions.get("best", false, create);
  await sessions.get("best", true, create);
  assert.deepEqual(calls, ["create", "release", "create", "release", "create"]);
});
