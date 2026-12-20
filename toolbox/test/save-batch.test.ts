import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
// @ts-expect-error plain JS module from the main process
import { createPathSet } from "../electron/path-set.js";
// @ts-expect-error plain JS module from the main process
import { saveTarget } from "../electron/save-policy.js";
import { completedFolders, emptyRun, saveBatch } from "../src/headless-plan.ts";
import type { Graph } from "../src/runtime/types";

test("colliding names keep separate slots, even after an outside edit and a restart", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "toolbox-save-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const db = path.join(dir, "written-files.json");
  const cover = (n: number) => path.join(dir, n === 1 ? "cover.png" : `cover (${n}).png`);
  let previous: string[] = [];
  const render = async (version: string) => {
    const written = createPathSet(db);
    const used = new Set<string>();
    const next = saveBatch(dir, previous, used);
    const edited: boolean[] = [];
    for (const source of ["jpg", "png"]) {
      const plan = await saveTarget(dir, "cover.png", next("cover.png"), written, existsSync, () => {
        let n = 1;
        while (existsSync(cover(n))) n++;
        return cover(n);
      });
      assert.ok(!used.has(plan.path));
      await writeFile(plan.path, version + source);
      await written.rememberWrite(plan.path);
      used.add(plan.path.replace(/\\/g, "/"));
      edited.push(!!plan.edited);
    }
    written.flush();
    previous = [...used].map((p) => path.resolve(p));
    return edited;
  };
  await render("1");
  await render("2");
  assert.deepEqual(previous, [cover(1), cover(2)]);
  assert.equal(await readFile(cover(1), "utf8"), "2jpg");
  assert.equal(await readFile(cover(2), "utf8"), "2png");
  await writeFile(cover(1), "edit");
  assert.deepEqual(await render("3"), [true, false]);
  assert.deepEqual(previous, [cover(3), cover(2)]);
  assert.deepEqual(await render("4"), [false, false]);
  assert.equal(await readFile(cover(1), "utf8"), "edit");
  assert.equal(await readFile(cover(2), "utf8"), "4png");
  assert.equal(await readFile(cover(3), "utf8"), "4jpg");
});

test("old path-only entries upgrade and detect same-size edits with identical mtime", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "toolbox-save-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const db = path.join(dir, "paths.json");
  const out = path.join(dir, "a.txt");
  await writeFile(db, JSON.stringify([out]));
  await writeFile(out, "old");
  const written = createPathSet(db);
  assert.equal(await written.unchanged(out), true);
  await writeFile(out, "new");
  assert.equal(await written.unchanged(out), false);
  await utimes(out, 100000, 100000);
  await written.rememberWrite(out);
  written.flush();
  const after = createPathSet(db);
  assert.equal(await after.unchanged(out), true);
  await writeFile(out, "NEW");
  await utimes(out, 100000, 100000);
  assert.equal(await after.unchanged(out), false);
  assert.equal(await after.unchanged(db), false);
});

test("a previous path is consumed only once across nodes and only in its subfolder", () => {
  const used = new Set(["/out/one/a.png"]);
  const next = saveBatch("/out/", ["/out/one/a.png", "/out/two/a.png", "/out/one/a (2).png", "/out/one/a (2).png"], used);
  assert.deepEqual(next("one/a.png"), { own: ["/out/one/a (2).png"], usedBase: true });
  assert.deepEqual(next("one/a.png").own, []);
  assert.deepEqual(next("two/a.png").own, ["/out/two/a.png"]);
});

function graph(kind: string, saves: string[]): Graph {
  const node = (id: string, type: string, params = {}) => ({ id, type, params, position: { x: 0, y: 0 } });
  return {
    version: 1,
    nodes: [node("f", "input.folder", { folder: "/in", kind, onlyNew: true }), ...saves.map((id) => node(id, "save"))],
    edges: saves.map((id) => ({ id, source: "f", sourceHandle: "images", target: id, targetHandle: "file" })),
  };
}

const save = (type: string) => type === "save";
const files = (nodeId: string, ...names: string[]) => names.map((name) => ({ nodeId, name }));

test("Only new files retries a failed image even with renamed outputs and several Save nodes", () => {
  const folders = [{ nodeId: "f", done: { "/in/a.jpg": 1, "/in/b.png": 2 } }];
  const g = graph("images", ["s", "t"]);
  const one = files("s", "a.png", "b.png");
  const result = { folders, files: [...one, ...files("t", "export-1.jpg", "export-2.jpg")] };
  assert.deepEqual(completedFolders(g, result, new Set(result.files.slice(0, 3)), save), [{ nodeId: "f", done: { "/in/a.jpg": 1 } }]);
  assert.deepEqual(completedFolders(g, result, new Set(result.files), save), folders);
  assert.deepEqual(completedFolders(g, { folders, files: one }, new Set(one), save), []);
});

test("a failed clip leaves its source pending and does not affect a different subfolder", () => {
  const folders = [{ nodeId: "f", done: { "/in/a.mp4": 1, "/in/sub/a.mov": 2 } }];
  const g = graph("videos", ["s"]);
  const result = { folders, files: files("s", "a-1.mp4", "a-2.mp4", "sub/a-1.mp4") };
  assert.deepEqual(completedFolders(g, result, new Set([result.files[0], result.files[2]]), save), [{ nodeId: "f", done: { "/in/sub/a.mov": 2 } }]);
  assert.deepEqual(completedFolders(g, result, new Set(), save), []);
});

test("headless reports an idle folder separately from a missing Save or failed input", () => {
  const g = graph("images", ["s"]);
  const waiting = new Map([["other", "Not connected"], ["f", "Nothing new in photos. 2 files done before"], ["s", "Waiting for input"]]);
  assert.deepEqual(emptyRun(g, waiting, save), { notice: waiting.get("f") });
  waiting.set("f", "Can't find photos");
  assert.deepEqual(emptyRun(g, waiting, save), { error: "Can't find photos" });
  assert.match(emptyRun({ ...g, edges: [] }, waiting, save).error!, /Connect/);
});

test("Skip keeps an existing file but never counts a file just written as a second output", async () => {
  const dir = path.resolve("/out");
  const base = path.join(dir, "a.png");
  const numbered = path.join(dir, "a (2).png");
  const plan = (usedBase: boolean) => saveTarget(dir, "a.png", { exists: "skip", usedBase }, createPathSet(null), () => true, () => numbered);
  assert.deepEqual(await plan(false), { path: base, kept: true });
  assert.deepEqual(await plan(true), { path: numbered });
});
