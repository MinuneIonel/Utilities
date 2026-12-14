import assert from "node:assert/strict";
import { test } from "node:test";
import { clampCropPercent, dragCropPercent, fitAspectPercent, FULL_CROP, isFullCrop } from "../src/crop-math.ts";

test("clampCropPercent keeps crop coordinates within 0..100 bounds", () => {
  assert.deepEqual(clampCropPercent({ cropX: -5, cropY: -10, cropW: 120, cropH: 150 }), FULL_CROP);
  assert.deepEqual(clampCropPercent({ cropX: 90, cropY: 85, cropW: 30, cropH: 30 }), { cropX: 70, cropY: 70, cropW: 30, cropH: 30 });
  assert.deepEqual(clampCropPercent({ cropX: 50, cropY: 50, cropW: 0, cropH: -2 }), { cropX: 50, cropY: 50, cropW: 1, cropH: 1 });
  assert.equal(isFullCrop(FULL_CROP), true);
  assert.equal(isFullCrop({ cropX: 10, cropY: 0, cropW: 90, cropH: 100 }), false);
});

test("fitAspectPercent produces true pixel-square 1:1 on a 16:9 image", () => {
  // 1600x900 image → 1:1 square should be 900x900 → width = 56.25% (~56%), height = 100%, centered
  const sq = fitAspectPercent(1600, 900, FULL_CROP, 1);
  assert.equal(sq.cropH, 100);
  assert.equal(sq.cropW, 56);
  assert.equal(sq.cropX, 22);
  assert.equal(sq.cropY, 0);

  // 9:16 vertical crop on 1600x900 → 506.25 x 900 → width ~32%, height 100%
  const vert = fitAspectPercent(1600, 900, FULL_CROP, 9 / 16);
  assert.equal(vert.cropH, 100);
  assert.equal(vert.cropW, 32);
  assert.equal(vert.cropX, 34);
});

test("dragCropPercent moves and resizes handles cleanly with and without aspect lock", () => {
  const start = { cropX: 20, cropY: 20, cropW: 40, cropH: 40 };
  // Move right by 10%, down by 15%
  assert.deepEqual(dragCropPercent(1000, 1000, start, "move", 0.1, 0.15, null), { cropX: 30, cropY: 35, cropW: 40, cropH: 40 });
  // Move past right edge clamps at 60
  assert.deepEqual(dragCropPercent(1000, 1000, start, "move", 0.9, 0, null), { cropX: 60, cropY: 20, cropW: 40, cropH: 40 });
  // Resize SE freeform
  assert.deepEqual(dragCropPercent(1000, 1000, start, "se", 0.1, -0.1, null), { cropX: 20, cropY: 20, cropW: 50, cropH: 30 });
  // Resize E with 1:1 lock keeps square
  const locked = dragCropPercent(1000, 1000, start, "e", 0.2, 0, 1);
  assert.equal(locked.cropW, 60);
  assert.equal(locked.cropH, 60);
});
