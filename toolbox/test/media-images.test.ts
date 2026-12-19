import assert from "node:assert/strict";
import { test } from "node:test";
import { listOfImages } from "../src/nodes/file.ts";
import { mediaStripMetadata } from "../src/nodes/metadata.ts";
import { formatMetadataReport, inspectImageBytes, stripImageMetadata } from "../src/nodes/metadata-core.ts";
import type { FileValue, ImageValue, RunContext } from "../src/runtime/types.ts";

// Big-endian TIFF with Orientation and an inline camera name, plus a comment.
function portrait(orientation: number) {
  return new Uint8Array([
    255, 216, 255, 225, 0, 46, 69, 120, 105, 102, 0, 0,
    77, 77, 0, 42, 0, 0, 0, 8, 0, 2,
    1, 18, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0,
    1, 15, 0, 2, 0, 0, 0, 4, 67, 97, 109, 0,
    0, 0, 0, 0, 255, 254, 0, 4, 65, 66,
    255, 218, 0, 4, 1, 0, 22, 33, 255, 217,
  ]);
}

test("lossless JPEG stripping retains only non-default display orientation", () => {
  for (const n of [1, 2, 3, 4, 5, 6, 7, 8, 9]) {
    const raw = portrait(n);
    assert.equal(inspectImageBytes(raw).camera, "Cam");
    const { bytes, lossless } = stripImageMetadata(raw);
    assert.ok(lossless);
    const kept = n >= 2 && n <= 8;
    assert.equal(bytes.length, kept ? 48 : 12);
    assert.deepEqual(bytes.slice(-10), raw.slice(-10));
    assert.deepEqual(stripImageMetadata(bytes).bytes, bytes);
    const report = inspectImageBytes(bytes);
    assert.equal(report.orientation, kept ? n : undefined);
    assert.equal(report.camera, undefined);
    assert.equal(report.hasExif, false);
    assert.match(formatMetadataReport(report), /clean/);
  }
});

test("dropped and folder images keep each original JPEG for lossless batch stripping", async (t) => {
  // Decoding just supplies a thumbnail. Lossless stripping must use the original bytes.
  Object.assign(globalThis, {
    createImageBitmap: async () => ({ width: 1, height: 1, close() {} }),
    OffscreenCanvas: class {
      getContext() {
        return { drawImage() {}, getImageData: () => ({ data: new Uint8ClampedArray(4) }) };
      }
    },
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "createImageBitmap");
    Reflect.deleteProperty(globalThis, "OffscreenCanvas");
  });
  const ctx: RunContext = { assets: new Map(), mode: "render" };
  const photos = [new Blob([portrait(6)]), new File([portrait(3)], "second.jpeg")];
  const items = ["first.jpg", "trip/second.jpeg"].map((name, i) => ({ name, read: async () => photos[i] }));
  const v = await listOfImages(items, 2, ctx);
  assert.equal((v.poster as ImageValue).origin, photos[1]);
  assert.equal((v.poster as ImageValue).name, items[1].name);
  let i = 0;
  for await (const f of v.frames()) {
    const img = f.value as ImageValue;
    assert.equal(img.origin, photos[i]);
    assert.equal(img.name, items[i].name);
    const file = (await mediaStripMetadata.run({ image: img }, {}, ctx)).file as FileValue;
    assert.equal(file.mime, "image/jpeg");
    assert.equal(file.name, ["first-clean.jpg", "trip-second-clean.jpeg"][i]);
    assert.equal(file.data.in, "memory");
    assert.equal(inspectImageBytes(file.data.bytes).orientation, [6, 3][i++]);
  }
  assert.equal(i, 2);
});
