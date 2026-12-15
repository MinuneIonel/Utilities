import assert from "node:assert/strict";
import { test } from "node:test";
import {
  cloneCustomGraph,
  deleteCustomWorkflow,
  exportCustomWorkflow,
  importCustomWorkflow,
  inferFormDefaults,
  makeCustomId,
  readCustomWorkflows,
  renameCustomWorkflow,
  sanitizeCustomGraph,
  saveCustomWorkflow,
  validateCustomRecord,
  type CustomWorkflowRecord,
} from "../src/custom-workflows.ts";
import type { Graph } from "../src/runtime/types.ts";
import type { FormNodeDef } from "../src/simple-form.ts";

const DEFS: Record<string, FormNodeDef & { title: string }> = {
  "input.file": { title: "Image file", kind: "frame", params: [], defaults: () => ({ assetId: "", name: "", path: "" }) },
  "media.transform": {
    title: "Resize / crop",
    kind: "frame",
    params: [
      { key: "resize", label: "Resize", kind: "select", options: [{ value: "none", label: "None" }, { value: "long-edge", label: "Long edge" }] },
      { key: "size", label: "Long edge px", kind: "number", min: 16, max: 4096, step: 16 },
    ],
    defaults: () => ({ resize: "long-edge", size: 1280 }),
  },
  "media.encode": {
    title: "Encode image",
    kind: "job",
    params: [
      { key: "format", label: "Format", kind: "select", options: [{ value: "webp", label: "WebP" }, { value: "jpeg", label: "JPEG" }] },
      { key: "quality", label: "Quality", kind: "number", min: 1, max: 100, step: 1 },
    ],
    defaults: () => ({ format: "webp", quality: 85 }),
  },
  "output.save-file": { title: "Save", kind: "job", saves: true, params: [{ key: "name", label: "Name", kind: "text" }], defaults: () => ({ name: "", folder: "" }) },
};
const defOf = (t: string) => DEFS[t];

const sampleGraph: Graph = {
  version: 1,
  nodes: [
    { id: "n1", type: "input.file", params: { assetId: "secret-a1", name: "private.png", path: "/Users/me/private.png" }, position: { x: 0, y: 0 } },
    { id: "n2", type: "media.transform", params: { resize: "long-edge", size: 1280 }, position: { x: 300, y: 0 } },
    { id: "n3", type: "media.encode", params: { format: "webp", quality: 82 }, position: { x: 600, y: 0 } },
    { id: "n4", type: "output.save-file", params: { name: "thumb", folder: "/Users/me/Downloads", lastSaved: ["/Users/me/Downloads/thumb.webp"] }, position: { x: 900, y: 0 } },
  ],
  edges: [
    { id: "e1", source: "n1", sourceHandle: "image", target: "n2", targetHandle: "image" },
    { id: "e2", source: "n2", sourceHandle: "image", target: "n3", targetHandle: "image" },
    { id: "e3", source: "n3", sourceHandle: "file", target: "n4", targetHandle: "file" },
  ],
};

test("sanitizeCustomGraph strips asset ids, local paths, save folder, and lastSaved", () => {
  const clean = sanitizeCustomGraph(sampleGraph);
  assert.equal(clean.nodes[0].params.assetId, "");
  assert.equal(clean.nodes[0].params.path, "");
  assert.equal(clean.nodes[3].params.folder, "");
  assert.equal("lastSaved" in clean.nodes[3].params, false);
  // Processing params stay intact.
  assert.equal(clean.nodes[1].params.size, 1280);
  assert.equal(clean.nodes[2].params.format, "webp");
});

test("inferFormDefaults detects input, topic, action, and exposable params", () => {
  const inf = inferFormDefaults(sampleGraph, defOf);
  assert.deepEqual(inf.errors, []);
  assert.equal(inf.input?.node, 0);
  assert.equal(inf.input?.kind, "file");
  assert.equal(inf.topic, "image");
  assert.equal(inf.action, "Convert");
  assert.deepEqual(
    inf.candidates.map((c) => `${c.node}.${c.param}`),
    ["1.resize", "1.size", "2.format", "2.quality"],
  );

  // Missing Save node is reported.
  const noSave = inferFormDefaults({ ...sampleGraph, nodes: sampleGraph.nodes.slice(0, 3), edges: sampleGraph.edges.slice(0, 2) }, defOf);
  assert.match(noSave.errors.join(" "), /exactly one Save node/);
});

test("custom workflow round-trip: save, serialize, read, validate, clone, and delete", () => {
  const rec: CustomWorkflowRecord = {
    id: makeCustomId("WebP Thumbnailer", 123456),
    title: "WebP Thumbnailer",
    blurb: "Resize to 1280px and export WebP.",
    topic: "image",
    action: "Export",
    graph: sampleGraph,
    form: {
      input: { node: 0, kind: "file", accept: "image/*" },
      fields: [
        { node: 1, param: "size", label: "Max width" },
        { node: 2, param: "quality", label: "Quality" },
      ],
      action: "Export",
      topic: "image",
    },
    createdAt: 123456,
  };
  assert.match(rec.id, /^custom-webp-thumbnailer-/);
  assert.deepEqual(validateCustomRecord(rec, defOf), []);

  const saved = saveCustomWorkflow([], rec);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].graph.nodes[0].params.assetId, "");

  const reloaded = readCustomWorkflows(JSON.stringify(saved));
  assert.equal(reloaded.length, 1);
  assert.equal(reloaded[0].title, "WebP Thumbnailer");

  let seq = 0;
  const cloned = cloneCustomGraph(reloaded[0].graph, (p) => `${p}_${seq++}`);
  assert.notEqual(cloned.nodes[0].id, reloaded[0].graph.nodes[0].id);
  assert.equal(cloned.edges[0].source, cloned.nodes[0].id);
  assert.equal(cloned.edges[0].target, cloned.nodes[1].id);

  assert.deepEqual(deleteCustomWorkflow(reloaded, rec.id), []);
  assert.deepEqual(readCustomWorkflows("not json"), []);

  // Rename and JSON export/import round-trip.
  const renamed = renameCustomWorkflow(saved, rec.id, "Fast WebP");
  assert.equal(renamed[0].title, "Fast WebP");
  const exported = exportCustomWorkflow(renamed[0]);
  const imported = importCustomWorkflow(exported);
  assert.equal(imported?.title, "Fast WebP");
  assert.equal(imported?.graph.nodes[0].params.assetId, "");
  assert.equal(importCustomWorkflow('{"version":1,"nodes":[]}'), null);
});
