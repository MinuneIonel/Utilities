import assert from "node:assert/strict";
import { test } from "node:test";
import { appendPageRange, trimThumbnails, isAllPagesInOrder, moveItem, parsePageList, serializePageRanges } from "../src/pdf-pages-math.ts";

test("serializePageRanges collapses ascending runs and preserves custom orders", () => {
  assert.equal(serializePageRanges([]), "");
  assert.equal(serializePageRanges([1, 2, 3, 5, 7, 8]), "1-3, 5, 7-8");
  assert.equal(serializePageRanges([3, 1, 2]), "3, 1-2");
  assert.equal(serializePageRanges([5, 4, 3]), "5, 4, 3");
  assert.equal(serializePageRanges([2]), "2");
});

test("parsePageList handles empty, ranges, open-ended ranges, and reverse ranges", () => {
  assert.deepEqual(parsePageList("", 4), [1, 2, 3, 4]);
  assert.deepEqual(parsePageList("1-3, 5", 6), [1, 2, 3, 5]);
  assert.deepEqual(parsePageList("3-", 5), [3, 4, 5]);
  assert.deepEqual(parsePageList("3-1", 5), [3, 2, 1]);
  assert.deepEqual(parsePageList("99", 5), []);
});

test("moveItem and isAllPagesInOrder work cleanly", () => {
  assert.deepEqual(moveItem(["a", "b", "c", "d"], 3, 1), ["a", "d", "b", "c"]);
  assert.deepEqual(moveItem(["a", "b"], 0, 0), ["a", "b"]);
  assert.equal(isAllPagesInOrder([1, 2, 3], 3), true);
  assert.equal(isAllPagesInOrder([1, 3, 2], 3), false);
  assert.equal(isAllPagesInOrder([1, 2], 3), false);
});

test("shift selection appends only missing pages without sorting or deduplicating the existing order", () => {
  assert.deepEqual(appendPageRange([8, 3, 1, 3], 5, 2), [8, 3, 1, 3, 2, 4, 5]);
});

test("scroll past page 40, revisit an old page and release the least recently visible thumbnail", () => {
  const cache = new Map(Array.from({ length: 40 }, (_, i) => [i + 1, i + 1]));
  const released: number[] = [];
  trimThumbnails(cache, new Set([1]), 40, (v) => released.push(v));
  cache.set(41, 41);
  trimThumbnails(cache, new Set([41]), 40, (v) => released.push(v));
  assert.deepEqual(released, [2]);
  assert.ok(cache.has(1) && cache.has(41));
  cache.set(2, 2);
  trimThumbnails(cache, new Set([2]), 40, (v) => released.push(v));
  assert.deepEqual(released, [2, 3]);
  assert.equal(cache.size, 40);
});
