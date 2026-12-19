import assert from "node:assert/strict";
import { test } from "node:test";
import {
  availableInputModes,
  copyResultText,
  trayDropAction,
  formProblems,
  inputProblem,
  previewNode,
  readPrefs,
  readSettings,
  recordRecent,
  settingsOf,
  settingsPatches,
  startMode,
  toggleHide,
  togglePin,
  validValue,
  type FormNodeDef,
  type WorkflowForm,
} from "../src/simple-form.ts";
import type { ParamDef } from "../src/runtime/types.ts";

// A few node types shaped like the real ones (see src/nodes): a file input, an encoder, Dither, Save.
const DEFS: Record<string, FormNodeDef> = {
  "input.file": { kind: "frame", params: [], defaults: () => ({ assetId: "", name: "", path: "" }) },
  "input.images": { kind: "frame", params: [{ key: "at", label: "Preview image", kind: "number", min: 1, max: 500, step: 1 }], defaults: () => ({ assetIds: [], at: 1 }) },
  "input.download": { kind: "frame", params: [{ key: "url", label: "Link", kind: "text" }], defaults: () => ({ url: "" }) },
  "input.webcam": { kind: "frame", params: [{ key: "sound", label: "Record sound", kind: "toggle" }], defaults: () => ({ sound: true }) },
  "media.encode": {
    kind: "job",
    params: [
      { key: "format", label: "Format", kind: "select", options: [{ value: "jpeg", label: "JPEG" }, { value: "png", label: "PNG" }] },
      { key: "quality", label: "Quality", kind: "number", min: 1, max: 100, step: 1 },
    ],
    defaults: () => ({ format: "jpeg", quality: 80 }),
  },
  "dither.recipe": { kind: "frame", params: [{ key: "recipe", label: "Effect stack", kind: "custom" }], defaults: () => ({ recipe: {} }) },
  "ascii.convert": { kind: "frame", params: [{ key: "settings", label: "Settings", kind: "custom" }], defaults: () => ({ settings: {} }) },
  "output.save-file": { kind: "job", saves: true, params: [{ key: "name", label: "File name", kind: "text" }], defaults: () => ({ name: "", folder: "" }) },
};
const defOf = (t: string) => DEFS[t];
const chain = ["input.file", "media.encode", "output.save-file"];
const compress: WorkflowForm = {
  input: { node: 0, kind: "file" },
  fields: [
    { node: 1, param: "format" },
    { node: 1, param: "quality", label: "Quality" },
  ],
  action: "Compress",
  topic: "image",
};

test("a form that fits its chain has no problems", () => {
  assert.deepEqual(formProblems(compress, chain, defOf), []);
  const look: WorkflowForm = { ...compress, fields: [{ node: 1, param: "recipe" }] };
  assert.deepEqual(formProblems(look, ["input.file", "dither.recipe", "output.save-file"], defOf), [], "Dither's look is the one custom setting a form shows");
});

test("node indexes and params that don't exist are reported", () => {
  const p = formProblems({ ...compress, input: { node: 5, kind: "file" }, fields: [{ node: 1, param: "speed" }, { node: 9, param: "x" }], preview: -1 }, chain, defOf);
  assert.equal(p.length, 4, p.join("\n"));
  assert.match(p.join(" "), /input points at node 5/);
  assert.match(p.join(" "), /media\.encode has no setting speed/);
  assert.match(p.join(" "), /field x points at node 9/);
  assert.match(p.join(" "), /preview points at node -1/);
});

test("the input kind has to match its node", () => {
  assert.match(formProblems({ ...compress, input: { node: 0, kind: "files" } }, chain, defOf).join(" "), /needs input\.file to have assetIds/);
  assert.match(formProblems({ ...compress, input: { node: 0, kind: "link" } }, chain, defOf).join(" "), /to have url/);
  assert.match(formProblems({ ...compress, input: { node: 0, kind: "camera" } }, chain, defOf).join(" "), /must be a Webcam/);
  assert.deepEqual(formProblems({ ...compress, input: { node: 0, kind: "camera" }, fields: [{ node: 0, param: "sound" }] }, ["input.webcam", "output.save-file"], defOf), []);
});

test("other rules: at most four fields, no repeats, no panels, one Save node, a button text", () => {
  const five = Array.from({ length: 5 }, () => ({ node: 1, param: "quality" }));
  const p = formProblems({ ...compress, fields: five, action: " " }, chain, defOf).join(" ");
  assert.match(p, /5 fields; a form shows at most 4/);
  assert.match(p, /there twice/);
  assert.match(p, /no text/);
  assert.match(formProblems({ ...compress, fields: [{ node: 1, param: "settings" }] }, ["input.file", "ascii.convert", "output.save-file"], defOf).join(" "), /own panel/);
  assert.match(formProblems(compress, ["input.file", "media.encode"], defOf).join(" "), /exactly one Save node; this chain has 0/);
  assert.match(formProblems(compress, ["input.file", "nope", "output.save-file"], defOf).join(" "), /nope, which isn't a node type/);
});

test("the preview is the form's pick, or the last node that runs live", () => {
  assert.equal(previewNode(compress, chain, defOf), 0);
  assert.equal(previewNode(compress, ["input.file", "dither.recipe", "media.encode", "output.save-file"], defOf), 1);
  assert.equal(previewNode({ ...compress, preview: 2 }, chain, defOf), 2);
  assert.equal(previewNode(compress, ["media.encode", "output.save-file"], defOf), undefined);
});

test("the button says what's missing in plain words", () => {
  assert.equal(inputProblem("file", { assetId: "" }), "Choose a file first.");
  assert.equal(inputProblem("file", { assetId: "a1" }), undefined);
  assert.equal(inputProblem("files", { assetIds: [] }), "Choose your files first.");
  assert.equal(inputProblem("files", { assetIds: ["a"] }), undefined);
  assert.equal(inputProblem("text", { text: "  " }), "Type or paste some text first.");
  assert.equal(inputProblem("text", { text: "salut" }), undefined);
  assert.equal(inputProblem("link", {}, ""), "Paste a link first.");
  assert.match(inputProblem("link", {}, "youtube video") ?? "", /doesn't look like a link/);
  assert.equal(inputProblem("link", {}, " https://youtu.be/x "), undefined);
  assert.equal(inputProblem("camera", undefined), undefined);
});

test("remembered settings: only the form's fields, only values their param can take", () => {
  const params = [{ assetId: "a1", name: "photo.png" }, { format: "png", quality: 60 }, { name: "", folder: "/x" }];
  const saved = settingsOf(compress, (i) => params[i], "/Users/me/Pictures");
  // Never the files.
  assert.deepEqual(saved, { fields: { "1.format": "png", "1.quality": 60 }, folder: "/Users/me/Pictures" });
  const back = readSettings(JSON.stringify(saved));
  assert.deepEqual(back, saved);
  const def = (node: number, key: string) => defOf(chain[node]).params.find((d) => d.key === key);
  assert.deepEqual([...settingsPatches(compress, back, def)], [[1, { format: "png", quality: 60 }]]);
  // A value out of range, an option that's gone and a field the form no longer has are dropped.
  const stale = { fields: { "1.format": "gif", "1.quality": 500, "0.assetId": "a9", "2.name": "x" } };
  assert.deepEqual([...settingsPatches(compress, stale, def)], []);
});

test("broken or missing settings read as none", () => {
  assert.deepEqual(readSettings(null), { fields: {} });
  assert.deepEqual(readSettings("{ nope"), { fields: {} });
  assert.deepEqual(readSettings('{"fields":[1],"folder":3}'), { fields: {} });
  assert.deepEqual(readSettings('{"fields":{"1.quality":5},"folder":""}'), { fields: { "1.quality": 5 } });
});

test("values are checked against their ParamDef", () => {
  const num: ParamDef = { key: "q", label: "Q", kind: "number", min: 0, max: 10, step: 1 };
  assert.equal(validValue(num, 5), true);
  assert.equal(validValue(num, 11), false);
  assert.equal(validValue(num, "5"), false);
  assert.equal(validValue(num, Number.NaN), false);
  assert.equal(validValue({ key: "t", label: "T", kind: "toggle" }, "yes"), false);
  assert.equal(validValue({ key: "t", label: "T", kind: "text" }, "hi"), true);
  // A time is seconds as a number, with no upper limit.
  assert.equal(validValue({ key: "s", label: "S", kind: "time" }, 90000), true);
  assert.equal(validValue({ key: "s", label: "S", kind: "time" }, -1), false);
  assert.equal(validValue({ key: "s", label: "S", kind: "time" }, "1:05"), false);
  assert.equal(validValue({ key: "c", label: "C", kind: "custom" }, { name: "Game Boy" }), true);
  assert.equal(validValue({ key: "c", label: "C", kind: "custom" }, null), false);
});

test("a folder workflow: the folder is its input, and it's remembered with the settings", () => {
  const folderDef: FormNodeDef = { kind: "frame", params: [{ key: "onlyNew", label: "Only new files", kind: "toggle" }], defaults: () => ({ folder: "", onlyNew: false }) };
  const defs = (t: string) => (t === "input.folder" ? folderDef : defOf(t));
  const form: WorkflowForm = { input: { node: 0, kind: "folder" }, fields: [{ node: 0, param: "onlyNew" }], action: "Compress", topic: "image" };
  assert.deepEqual(formProblems(form, ["input.folder", "media.encode", "output.save-file"], defs), []);
  assert.match(formProblems({ ...form, fields: [] }, chain, defs).join(" "), /to have folder/);
  assert.equal(inputProblem("folder", {}), "Choose a folder first.");
  assert.equal(inputProblem("folder", { folder: "/Users/me/Holiday" }), undefined);
  const params = [{ folder: "/Users/me/Holiday", onlyNew: true }, {}, {}];
  const saved = settingsOf(form, (i) => params[i], "/Users/me/Out");
  assert.deepEqual(saved, { fields: { "0.onlyNew": true }, folder: "/Users/me/Out", input: "/Users/me/Holiday" });
  assert.deepEqual(readSettings(JSON.stringify(saved)), saved);
  assert.deepEqual(readSettings('{"fields":{},"input":7}'), { fields: {} });
});

test("new people start in Simple view; people with a graph stay in Graph view; then the last view wins", () => {
  assert.equal(startMode(null, false), "simple");
  assert.equal(startMode(null, true), "graph");
  assert.equal(startMode("simple", true), "simple");
  assert.equal(startMode("graph", false), "graph");
  assert.equal(startMode("bogus", false), "simple");
});

test("mutually exclusive fields only count those visible at the same time", () => {
  const splitDef: FormNodeDef = {
    kind: "job",
    params: [
      { key: "mode", label: "Split", kind: "select", options: [{ value: "every", label: "Every" }, { value: "count", label: "Count" }, { value: "at", label: "At" }, { value: "parts", label: "Parts" }] },
      { key: "every", label: "Every", kind: "number", min: 1, max: 600, step: 1 },
      { key: "count", label: "Count", kind: "number", min: 2, max: 20, step: 1 },
      { key: "at", label: "At", kind: "text" },
      { key: "parts", label: "Parts", kind: "text" },
    ],
    defaults: () => ({ mode: "every", every: 30, count: 2, at: "", parts: "" }),
    visible: (k, p) => k === "mode" || k === p.mode,
  };
  const defs = (t: string) => (t === "media.split" ? splitDef : defOf(t));
  const form: WorkflowForm = {
    input: { node: 0, kind: "file" },
    fields: [
      { node: 1, param: "mode" },
      { node: 1, param: "every" },
      { node: 1, param: "count" },
      { node: 1, param: "at" },
      { node: 1, param: "parts" },
    ],
    action: "Split",
    topic: "video",
  };
  assert.deepEqual(formProblems(form, ["input.file", "media.split", "output.save-file"], defs), []);
});

test("unified input variants validate and respect desktop availability", () => {
  const folderDef: FormNodeDef = { kind: "frame", params: [], defaults: () => ({ folder: "", kind: "images" }) };
  const defs = (t: string) => (t === "input.folder" ? folderDef : defOf(t));
  const unified: WorkflowForm = {
    ...compress,
    input: {
      node: 0,
      kind: "file",
      variants: {
        files: { type: "input.images" },
        folder: { type: "input.folder", params: { kind: "images" } },
      },
    },
  };
  assert.deepEqual(formProblems(unified, chain, defs), []);
  assert.deepEqual(availableInputModes(unified, true), ["file", "files", "folder"]);
  assert.deepEqual(availableInputModes(unified, false), ["file", "files"]);

  const brokenVariant: WorkflowForm = {
    ...compress,
    input: { node: 0, kind: "file", variants: { files: { type: "input.file" }, folder: { type: "input.nope" } } },
  };
  const errs = formProblems(brokenVariant, chain, defs).join(" ");
  assert.match(errs, /files variant needs input\.file to have assetIds/);
  assert.match(errs, /folder variant points at input\.nope/);
});

test("SimpleHome preferences: pin, hide, and recent capped at 6", () => {
  let p = readPrefs(null);
  assert.deepEqual(p, { pinned: [], recent: [], hidden: [] });
  for (const id of ["a", "b", "c", "d", "e", "f", "g", "b"]) p = recordRecent(p, id);
  assert.deepEqual(p.recent, ["b", "g", "f", "e", "d", "c"]);
  p = togglePin(p, "a");
  assert.deepEqual(p.pinned, ["a"]);
  p = toggleHide(p, "a");
  assert.deepEqual(p.hidden, ["a"]);
  assert.deepEqual(p.pinned, []);
  assert.deepEqual(readPrefs(JSON.stringify(p)), p);
});

test("Simple settings neither remember nor restore passwords, including newly marked secret fields", () => {
  const form = { ...compress, fields: ["password", "owner", "passcode", "text", "label"].map((param) => ({ node: 1, param })) };
  const params = { password: "hidden", owner: "hidden", passcode: "hidden", text: "Password: see the door", label: "safe" };
  const def = (_i: number, key: string): ParamDef => ({ kind: "text", key, label: key, secret: key === "passcode" });
  const saved = settingsOf(form, () => params, undefined, undefined, def);
  assert.doesNotMatch(JSON.stringify(saved), /hidden/);
  const old = { fields: Object.fromEntries(Object.entries(params).map(([k, v]) => ["1." + k, v])) };
  assert.deepEqual([...settingsPatches(form, old, def)], [[1, { text: "Password: see the door", label: "safe" }]]);
  assert.equal(params.passcode, "hidden");
});

test("a tray drop waits for recording and rendering, then opens as soon as both finish", () => {
  assert.equal(trayDropAction(false, true, true), "none");
  assert.equal(trayDropAction(true, true, true), "wait");
  assert.equal(trayDropAction(true, false, true), "wait");
  assert.equal(trayDropAction(true, true, false), "wait");
  assert.equal(trayDropAction(true, false, false), "show");
});

test("copy reads the full result by node id and reports worker and clipboard failures", async () => {
  const full = "x".repeat(20000) + "last line";
  const client = { copyText: async (id: string) => {
    if (id !== "text-node") throw new Error("Missing");
    return full;
  } };
  let copied = "";
  assert.ok(await copyResultText(client, "text-node", async (s) => { copied = s; return true; }));
  assert.equal(copied, full);
  assert.equal(await copyResultText(client, "missing", async () => true), false);
  assert.equal(await copyResultText(client, "text-node", async () => false), false);
  assert.equal(await copyResultText(client, "text-node", async () => { throw new Error("Denied"); }), false);
});
