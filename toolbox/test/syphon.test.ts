import assert from "node:assert/strict";
import { test } from "node:test";
import { outputKey, sendSize, sourceLabel, upstream } from "../src/syphon-core.ts";
import type { Graph } from "../src/runtime/types.ts";

const node = (id: string, x = 0) => ({ id, type: "t", params: { id }, position: { x, y: 0 } });
const edge = (source: string, target: string) => ({ id: source + target, source, sourceHandle: "o", target, targetHandle: "i" });
const graph: Graph = { version: 1, nodes: [node("a"), node("b"), node("out"), node("other")], edges: [edge("a", "b"), edge("b", "out"), edge("a", "other")] };

test("an output restarts only when something feeding it changes", () => {
  const sub = upstream(graph, "out");
  assert.deepEqual(sub.nodes.map((n) => n.id), ["a", "b", "out"]);
  const moved = { ...graph, nodes: graph.nodes.map((n) => ({ ...n, position: { x: 9, y: 9 } })) };
  const elsewhere = { ...graph, nodes: graph.nodes.map((n) => (n.id === "other" ? { ...n, params: { id: "new" } } : n)) };
  assert.equal(outputKey(upstream(moved, "out")), outputKey(sub));
  assert.equal(outputKey(upstream(elsewhere, "out")), outputKey(sub));
  const fed = { ...graph, nodes: graph.nodes.map((n) => (n.id === "a" ? { ...n, params: { id: "new" } } : n)) };
  assert.notEqual(outputKey(upstream(fed, "out")), outputKey(sub));
});

test("sizes and names", () => {
  assert.deepEqual(sendSize(3840, 2160, 1920), { width: 1920, height: 1080 });
  assert.deepEqual(sendSize(640, 480, 1920), { width: 640, height: 480 });
  assert.deepEqual(sendSize(3840, 2160, 0), { width: 3840, height: 2160 });
  assert.equal(sourceLabel({ app: "Arena", name: "Composition" }), "Arena: Composition");
  assert.equal(sourceLabel({ app: "Arena", name: "" }), "Arena");
});
