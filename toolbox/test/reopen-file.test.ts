import assert from "node:assert/strict";
import { test } from "node:test";

test("reopening a multi-GB video uses a one-byte probe and preserves native paths", async (t) => {
  Object.assign(globalThis, { toolbox: { pathForFile: () => "/real/drop" } });
  t.after(() => Reflect.deleteProperty(globalThis, "toolbox"));
  const { reopenFile, bridge } = await import("../src/platform.ts");
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(new Uint8Array([0]), {
    status: 206, headers: { "Content-Type": "video/mp4", "Content-Range": "bytes 0-0/4294967296" },
  }));
  const video = await reopenFile("/a b/v.mp4", "");
  assert.deepEqual(fetch.mock.calls[0].arguments, ["app://toolbox/@local/%2Fa%20b%2Fv.mp4", { headers: { Range: "bytes=0-0" } }]);
  assert.deepEqual(structuredClone(video), { kind: "disk", path: "/a b/v.mp4", name: "v.mp4", size: 4294967296, url: "app://toolbox/@local/%2Fa%20b%2Fv.mp4", type: "video/mp4" });
  assert.equal(bridge?.pathForFile(video!), "/a b/v.mp4");
  fetch.mock.mockImplementation(async (_url, init) => new Response(init.headers.Range === "bytes=0-0" ? "a" : "abc", {
    status: 206, headers: { "Content-Type": "video/mp4", "Content-Range": "bytes 0-0/3" },
  }));
  const clip = await reopenFile("/small.mp4", "");
  assert.ok(clip instanceof File);
  assert.equal(await clip.text(), "abc");
  assert.equal(bridge?.pathForFile(clip), "/small.mp4");
  fetch.mock.mockImplementation(async () => new Response("abc", { headers: { "Content-Type": "text/plain" } }));
  const text = await reopenFile("/notes.txt", "notes");
  assert.ok(text instanceof File);
  assert.equal(await text.text(), "abc");
  assert.equal(bridge?.pathForFile(text), "/notes.txt");
  assert.equal(bridge?.pathForFile(new File([], "drop")), "/real/drop");
  fetch.mock.mockImplementation(async () => new Response(null, { status: 403 }));
  assert.equal(await reopenFile("/secret.mov", ""), null);
});
