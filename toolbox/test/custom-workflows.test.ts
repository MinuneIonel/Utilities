import assert from "node:assert/strict";
import { test } from "node:test";
import {
  attachFixedFiles,
  embedFiles,
  fixedInputs,
  MAX_FIXED_BYTES,
  MAX_TOOL_BYTES,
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
  const imported = importCustomWorkflow(exported, defOf);
  assert.equal(imported?.title, "Fast WebP");
  assert.equal(imported?.graph.nodes[0].params.assetId, "");
  assert.equal(importCustomWorkflow('{"version":1,"nodes":[]}', defOf), null);
});

const example: CustomWorkflowRecord = {
  id: "custom-original", title: "Thumbnails", blurb: "For my site", topic: "image", action: "Make", createdAt: 12,
  graph: sampleGraph,
  form: { input: { node: 0, kind: "file" }, topic: "image", action: "Make", fields: [{ node: 2, param: "quality", label: "JPEG quality" }] },
};

test("a shared tool keeps defaults, labels and fixed bytes, without local identifiers or the main input", async () => {
  const graph = structuredClone(sampleGraph);
  graph.nodes.push({ ...graph.nodes[0], id: "logo", params: { assetId: "asset-logo", name: "logo.png", path: "/Users/me/logo.png" } });
  const assets = new Map([["asset-logo", new Blob([new Uint8Array([0, 128, 255])], { type: "image/png" })]]);
  const { files, omitted } = fixedInputs(graph, 0, assets);
  assert.deepEqual(omitted, []);
  assert.equal(files.length, 1);
  const text = exportCustomWorkflow({ ...example, graph, fileKey: "local-key" }, await embedFiles(files), defOf);
  assert.doesNotMatch(text, /Users|secret-a1|private.png|asset-logo|local-key|custom-original/);
  const imported = importCustomWorkflow(text, defOf)!;
  assert.equal(imported.blurb, example.blurb);
  assert.deepEqual(imported.form.fields, example.form.fields);
  assert.equal(imported.graph.nodes[2].params.quality, 82);
  assert.equal(imported.files[0].file.name, "logo.png");
  assert.deepEqual([...new Uint8Array(await imported.files[0].file.arrayBuffer())], [0, 128, 255]);
  const fresh = structuredClone(imported.graph);
  attachFixedFiles(fresh, imported.files, () => "fresh-asset");
  assert.equal(fresh.nodes[0].params.assetId, "");
  assert.equal(fresh.nodes[4].params.assetId, "fresh-asset");
  assert.equal(fresh.nodes[4].params.name, "logo.png");
  assert.equal(imported.graph.nodes[4].params.assetId, "");
});

test("secondary lists preserve order and report which file would exceed the total budget", () => {
  const graph = structuredClone(sampleGraph);
  graph.nodes.unshift({ ...graph.nodes[0], id: "logos", type: "input.images", params: {
    assetIds: ["a", "b", "c"], names: ["a.png", "b.png", "c.png"],
  } });
  const { files, omitted } = fixedInputs(graph, 1, new Map([
    ["a", new Blob(["a"])], ["b", new Blob([new Uint8Array(MAX_FIXED_BYTES)])], ["c", new Blob(["c"])],
  ]));
  assert.deepEqual(omitted, ["b.png"]);
  const fresh = sanitizeCustomGraph(graph, 1);
  attachFixedFiles(fresh, files, (file) => "id-" + file.name);
  assert.deepEqual(fresh.nodes[0].params.names, ["a.png", "c.png"]);
  assert.deepEqual(fresh.nodes[0].params.assetIds, ["id-a.png", "id-c.png"]);
  assert.equal(fresh.nodes[1].params.assetId, "");
});

test("sharing rejects malformed, unsafe or newer tools without repairing them", () => {
  const raw = JSON.parse(exportCustomWorkflow(example));
  const read = (v: unknown) => importCustomWorkflow(JSON.stringify(v), defOf);
  assert.equal(raw.kind, "toolbox-tool");
  assert.equal(read({ ...raw, kind: "graph" }), null);
  assert.throws(() => read({ ...raw, version: 2 }), /newer version/);
  assert.throws(() => read({ ...raw, graph: { ...raw.graph, nodes: [{ ...raw.graph.nodes[0], type: "new.node" }] } }), /newer version/);
  assert.equal(importCustomWorkflow(" ".repeat(MAX_TOOL_BYTES) + JSON.stringify(raw), defOf), null);
  for (const patch of [
    { path: "/Users/me" }, { paths: ["file:///tmp/x"] }, { folder: "C:\\Users" }, { lastSaved: ["x"] },
    { signIn: "safari" }, { password: "pass" }, { owner: "pass" }, { assetId: "local" }, { name: "../a" },
    { cookies: true }, { unrelated: 1 }, { name: "WIFI:T:WPA;P:pass;;" },
  ]) {
    const bad = structuredClone(raw);
    Object.assign(bad.graph.nodes[0].params, patch);
    assert.equal(read(bad), null, JSON.stringify(patch));
  }
  for (const change of [
    (v) => v.graph.edges.push(v.graph.edges[0]),
    (v) => v.graph.edges[0].target = "missing",
    (v) => v.graph.nodes[2].params.quality = 5000,
    (v) => v.form.fields[0].param = "nonexistent",
    (v) => v.form.input.variants = { folder: { params: { folder: "/tmp" } } },
    (v) => v.files.push({ node: 0, name: "main.png", data: "YQ==", type: "image/png" }),
    (v) => v.files.push({ node: 1, name: "../logo.png", data: "!", type: "" }),
  ]) {
    const bad = structuredClone(raw);
    change(bad);
    assert.equal(read(bad), null);
  }
});

test("updates replace a pin, copies are separate, and old pin secrets do not survive a rewrite", () => {
  const graph = structuredClone(sampleGraph);
  Object.assign(graph.nodes[1].params, { signIn: "safari", password: "hidden", owner: "hidden" });
  const list = readCustomWorkflows(JSON.stringify([{ ...example, graph }]));
  assert.doesNotMatch(JSON.stringify(list), /hidden|safari|private.png/);
  assert.doesNotMatch(exportCustomWorkflow({ ...example, graph }), /hidden|safari/);
  // Typed text that holds a password stays in the person's own tool, but isn't shared.
  Object.assign(graph.nodes[1].params, { nested: [{ text: "WIFI:T:WPA;P:hidden;;" }] });
  assert.match(JSON.stringify(readCustomWorkflows(JSON.stringify([{ ...example, graph }]))), /WIFI/);
  assert.throws(() => exportCustomWorkflow({ ...example, graph }), /private text/);
  const updated = saveCustomWorkflow(list, { ...example, title: "Revised" });
  assert.equal(updated.length, 1);
  assert.equal(updated[0].title, "Revised");
  assert.equal(saveCustomWorkflow(updated, { ...example, id: "custom-new" }).length, 2);
});

test("pin defaults skip preview, start, end, hidden and advanced controls", () => {
  const graph = structuredClone(sampleGraph);
  graph.nodes[0].type = "input.video";
  const video: FormNodeDef = {
    kind: "frame", defaults: () => ({}), previewParams: ["at"], visible: (k) => k !== "hidden",
    params: ["at", "start", "end", "speed", "hidden", "extra"].map((key) => ({ key, label: key, kind: "time", advanced: key === "extra" })),
  };
  const inferred = inferFormDefaults(graph, (t) => t === "input.video" ? video : defOf(t));
  assert.deepEqual(inferred.candidates.filter((c) => c.suggested).slice(0, 3).map((c) => c.param), ["speed", "resize", "size"]);
});

test("shared passwords may have labels but never values, even inside custom settings", () => {
  const graph = structuredClone(sampleGraph);
  graph.nodes[1].type = "pdf.protect";
  graph.nodes[1].params = { password: "example-secret", owner: "example-owner", settings: { color: "red" } };
  const lookup = (t: string): FormNodeDef | undefined => t === "pdf.protect" ? {
    kind: "job", defaults: () => ({ password: "", owner: "", settings: {} }),
    params: [
      { kind: "text", secret: true, key: "password", label: "Password" },
      { kind: "text", secret: true, key: "owner", label: "Owner password" },
      { kind: "custom", key: "settings", label: "Settings" },
    ],
  } : defOf(t);
  const form = { ...example.form, fields: [{ node: 1, param: "password", label: "Enter password" }] };
  const text = exportCustomWorkflow({ ...example, form, graph }, [], lookup);
  assert.doesNotMatch(text, /example-secret|example-owner/);
  const imported = importCustomWorkflow(text, lookup)!;
  assert.equal(imported.form.fields[0].label, "Enter password");
  assert.equal(imported.graph.nodes[1].params.password, undefined);
  for (const patch of [{ password: "pw" }, { signIn: "chrome" }, { path: "relative" }, { text: "/Users/me/logo.png" }, { text: "WIFI:T:WPA;P:pw;;" }]) {
    const raw = JSON.parse(text);
    raw.graph.nodes[1].params.settings = { steps: [patch] };
    assert.equal(importCustomWorkflow(JSON.stringify(raw), lookup), null);
  }
});
