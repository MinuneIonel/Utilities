import assert from "node:assert/strict";
import { test } from "node:test";
// @ts-expect-error plain JS module from the main process
import { newer, newestRelease, pickAsset } from "../electron/releases.js";

const asset = (name: string, digest?: string) => ({ name, size: 10, digest, browser_download_url: `https://example.com/${name}` });
const release = (tag: string, extra = {}) => ({
  tag_name: tag,
  html_url: `https://github.com/r/${tag}`,
  draft: false,
  prerelease: false,
  assets: [
    asset("Toolbox-0.3.0-mac-arm64.dmg", "sha256:" + "AB".repeat(32)),
    asset("Toolbox-0.3.0-mac-x64.dmg"),
    asset("Toolbox-0.3.0-win-x64.exe"),
    asset("Toolbox-0.3.0-linux-x86_64.AppImage"),
  ],
  ...extra,
});

test("versions compare by number, not as text", () => {
  assert.equal(newer("0.10.0", "0.9.9"), true);
  assert.equal(newer("0.2.0", "0.2.0"), false);
  assert.equal(newer("0.2", "0.2.1"), false);
  assert.equal(newer("1.0.0", "0.99.0"), true);
});

test("each system gets its own installer", () => {
  const r = release("toolbox-v0.3.0");
  assert.equal(pickAsset(r, "darwin", "arm64")?.name, "Toolbox-0.3.0-mac-arm64.dmg");
  assert.equal(pickAsset(r, "darwin", "arm64")?.sha256, "ab".repeat(32));
  assert.equal(pickAsset(r, "win32", "x64")?.name, "Toolbox-0.3.0-win-x64.exe");
  assert.equal(pickAsset(r, "win32", "x64")?.sha256, null);
  assert.equal(pickAsset(r, "linux", "x64")?.name, "Toolbox-0.3.0-linux-x86_64.AppImage");
  assert.equal(pickAsset(r, "darwin", "x64")?.name, "Toolbox-0.3.0-mac-x64.dmg");
  assert.equal(pickAsset(r, "linux", "arm64"), null); // no build for it
});

test("the newest published Toolbox release, skipping drafts, prereleases and other apps", () => {
  const list = [
    release("toolbox-v0.4.0", { draft: true }),
    release("toolbox-v0.3.5", { prerelease: true }),
    release("other-v9.0.0"),
    release("toolbox-v0.3.0"),
    release("toolbox-v0.2.0"),
  ];
  const r = newestRelease(list, "0.2.0", "linux", "x64");
  assert.equal(r?.version, "0.3.0");
  assert.equal(r?.asset?.name, "Toolbox-0.3.0-linux-x86_64.AppImage");
  assert.equal(newestRelease(list, "0.3.0", "linux", "x64"), null);
  assert.equal(newestRelease(list, "0.2.0", "darwin", "x64")?.asset?.name, "Toolbox-0.3.0-mac-x64.dmg");
});

test("rejects traversal in tag_name and asset name, and picks highest semver regardless of order", () => {
  const evil = [
    release("toolbox-v1.0.0/../../evil"),
    release("toolbox-v0.2.5"),
    release("toolbox-v0.3.1"),
  ];
  assert.equal(newestRelease(evil, "0.2.0", "darwin", "arm64")?.version, "0.3.1");
  const badAsset = release("toolbox-v0.4.0", {
    assets: [
      { name: "../Toolbox-0.4.0-mac-arm64.dmg", size: 10, browser_download_url: "https://example.com/a.dmg" },
      { name: "Toolbox-0.4.0-linux-x86_64.AppImage", size: 10, browser_download_url: "http://example.com/a.AppImage" },
    ],
  });
  assert.equal(pickAsset(badAsset, "darwin", "arm64"), null);
  assert.equal(pickAsset(badAsset, "linux", "x64"), null);
});
