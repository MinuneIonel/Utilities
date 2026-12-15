import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
// @ts-expect-error plain JS module from the main process
import {
  copyKindForPath,
  isAllowedWrittenPath,
  isSafeSaveFolder,
  isSafeSaveName,
  isSafeToOpenPath,
  numberedOwn,
  saveAction,
  saveFoldersInGraph,
  stripUntrustedSignIn,
  subFolder,
} from "../electron/save-policy.js";

test("a new file is just written, whatever the policy", () => {
  for (const p of ["replace-own", "number", "skip"]) assert.equal(saveAction(false, p, false), "write");
});

test("replace-own replaces only what this Save node wrote", () => {
  assert.equal(saveAction(true, "replace-own", true), "replace");
  assert.equal(saveAction(true, "replace-own", false), "number");
});

test("an unknown or missing policy acts like replace-own", () => {
  assert.equal(saveAction(true, undefined, true), "replace");
  assert.equal(saveAction(true, "nonsense", false), "number");
});

test("number keeps both, skip keeps the old one", () => {
  assert.equal(saveAction(true, "number", true), "number");
  assert.equal(saveAction(true, "skip", true), "skip");
  assert.equal(saveAction(true, "skip", false), "skip");
});

test("finds the numbered file a Save node wrote when its name was taken", () => {
  const dir = path.resolve("/", "out");
  const own = [path.join(dir, "other.png"), path.join(dir, "qr (2).png")];
  assert.equal(numberedOwn(own, dir, "qr.png"), path.join(dir, "qr (2).png"));
  assert.equal(numberedOwn(own, dir, "qr.jpg"), undefined, "another extension");
  assert.equal(numberedOwn(own, path.resolve("/", "elsewhere"), "qr.png"), undefined, "another folder");
  assert.equal(numberedOwn([path.join(dir, "qr (x).png")], dir, "qr.png"), undefined);
  assert.equal(numberedOwn([path.join(dir, "a+b (3).png")], dir, "a+b.png"), path.join(dir, "a+b (3).png"), "names with regex characters");
});

test("save names, folders, sub-folders, signIn stripping and open-path checks", () => {
  assert.equal(isSafeSaveName("photo.png"), true);
  assert.equal(isSafeSaveName(".."), false);
  assert.equal(isSafeSaveName("."), false);
  assert.equal(isSafeSaveName(".zshrc"), false);
  assert.equal(isSafeSaveName("a/b.png"), false);
  assert.throws(() => subFolder(path.resolve("/", "out"), ".ssh"), /stay inside/);

  assert.equal(isSafeSaveFolder(path.resolve("/", "tmp", "out")), true);
  assert.equal(isSafeSaveFolder(path.resolve("/", "Users", "me", ".ssh")), false);
  assert.equal(isSafeSaveFolder("/etc"), false);
  assert.equal(isSafeSaveFolder("/Users/me/Library/LaunchAgents"), false);

  const g = JSON.stringify({
    nodes: [
      { type: "output.save-file", params: { folder: path.resolve("/", "tmp", "exports") } },
      { type: "output.save-file", params: { folder: path.resolve("/", "Users", "me", ".ssh") } },
      { type: "input.download", params: { url: "https://example.com", signIn: "chrome" } },
    ],
  });
  assert.deepEqual(saveFoldersInGraph(g), [path.resolve("/", "tmp", "exports")]);
  const cleaned = JSON.parse(stripUntrustedSignIn(g));
  assert.equal(cleaned.nodes[2].params.signIn, "");

  assert.equal(isSafeToOpenPath("/tmp/out/photo.png"), true);
  assert.equal(isSafeToOpenPath("/tmp/out/run.sh"), false);
  assert.equal(isSafeToOpenPath("/tmp/out/evil.command"), false);
  assert.equal(isSafeToOpenPath("/tmp/out/setup.exe"), false);
});

test("copy-output and drag-out path allow-list and copy kind checks", () => {
  assert.equal(copyKindForPath("/out/photo.png"), "image");
  assert.equal(copyKindForPath("/out/photo.JPEG"), "image");
  assert.equal(copyKindForPath("/out/photo.webp"), "image");
  assert.equal(copyKindForPath("/out/palette.css"), "text");
  assert.equal(copyKindForPath("/out/report.json"), "text");
  assert.equal(copyKindForPath("/out/icon.svg"), "text");
  assert.equal(copyKindForPath("/out/clip.mp4"), null);
  assert.equal(copyKindForPath("/out/doc.pdf"), null);

  const allowed = new Set([path.resolve("/", "out", "photo.png")]);
  const has = (p: string) => allowed.has(p);
  assert.equal(isAllowedWrittenPath(path.resolve("/", "out", "photo.png"), has), true);
  assert.equal(isAllowedWrittenPath(path.resolve("/", "out", "other.png"), has), false);
  assert.equal(isAllowedWrittenPath(path.resolve("/", "etc", "passwd"), has), false);
  assert.equal(isAllowedWrittenPath("relative.png", has), false);
  assert.equal(isAllowedWrittenPath("", has), false);
  assert.equal(isAllowedWrittenPath(path.resolve("/", "out", "sub", "..", "photo.png"), has), true);
});
