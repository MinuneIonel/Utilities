// Syphon In and Out through the built app (macOS; elsewhere it has nothing to check): a picture goes out
// through one Syphon Out, comes back through a Syphon In in the same graph, and must be the same picture.
// Run `npm run build:native` and `npm run build:desktop` first.
import "../hidden.mjs";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

if (process.platform !== "darwin") {
  console.log("skipped: Syphon is only on macOS");
  process.exit(0);
}
const require = createRequire(import.meta.url);
const { _electron } = require("playwright-core");
const ffmpeg = require("ffmpeg-static");
const appDir = path.resolve(import.meta.dirname, "../..");
if (!existsSync(path.join(appDir, "build/native/syphon.node"))) execFileSync(process.execPath, [path.join(appDir, "native/build.mjs")], { stdio: "inherit" });
const tmp = mkdtempSync(path.join(os.tmpdir(), "toolbox-syphon-"));

// Four corners of different colours, so a flip or a swapped channel shows.
const photo = path.join(tmp, "corners.png");
const px = Buffer.alloc(64 * 40 * 4);
for (let y = 0; y < 40; y++) for (let x = 0; x < 64; x++) px.set(y < 20 ? (x < 32 ? [255, 0, 0, 255] : [0, 255, 0, 255]) : x < 32 ? [0, 0, 255, 255] : [255, 255, 0, 255], (y * 64 + x) * 4);
execFileSync(ffmpeg, ["-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", "64x40", "-i", "-", photo], { input: px });

const name = `Check ${process.pid}`;
const graph = {
  version: 1,
  nodes: [
    { id: "p", type: "input.file", params: { path: photo, name: "corners.png" }, position: { x: 0, y: 0 } },
    { id: "o", type: "output.syphon", params: { on: true, name, max: "1920" }, position: { x: 340, y: 0 } },
    { id: "i", type: "input.syphon", params: { source: `Toolbox: ${name}` }, position: { x: 0, y: 340 } },
  ],
  edges: [{ id: "e", source: "p", sourceHandle: "image", target: "o", targetHandle: "image" }],
};
const file = path.join(tmp, "graph.toolbox");
writeFileSync(file, JSON.stringify(graph));

let failures = 0;
const check = (ok, what, detail = "") => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `\n     ${detail}` : ""}`);
  if (!ok) failures++;
};
const app = await _electron.launch({ executablePath: require("electron"), args: [appDir, `--user-data-dir=${path.join(tmp, "profile")}`] });
try {
  const win = await app.firstWindow();
  await win.waitForSelector(".canvas", { state: "attached" });
  await win.evaluate(() => {
    localStorage.setItem("toolbox.tutorial", "1");
    localStorage.setItem("toolbox.mode", "graph");
  });
  await win.reload();
  await win.waitForSelector(".canvas");
  check(await win.evaluate(() => window.toolbox.syphon), "the add-on is there");
  await app.evaluate(({ dialog, BrowserWindow }, f) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] });
    dialog.showMessageBox = async () => ({ response: 0 });
    BrowserWindow.getAllWindows()[0].webContents.send("menu", "open");
  }, file);
  const card = (id) => win.locator(`.react-flow__node[data-id="${id}"]`);
  const corners = () =>
    card("i").locator("canvas").first().evaluate((c) => {
      const g = c.getContext("2d");
      return [[0.2, 0.2], [0.8, 0.2], [0.2, 0.8], [0.8, 0.8]].map(([x, y]) => [...g.getImageData(Math.floor(c.width * x), Math.floor(c.height * y), 1, 1).data.slice(0, 3)].join());
    });
  const want = "255,0,0 0,255,0 0,0,255 255,255,0";
  let got = "";
  for (let i = 0; i < 60 && got !== want; i++) {
    await win.waitForTimeout(250);
    got = await corners().then((c) => c.join(" "), () => "");
  }
  check(got === want, "a still comes back the right way up, in its own colours", got);
  check(/Sending 64×40 · still/.test(await card("o").innerText()), "the card says what it sends", await card("o").innerText());

  await card("o").locator(".tnode-title").click();
  await win.locator('.inspector label:has-text("Send") input').uncheck();
  let off = false;
  for (let i = 0; i < 40 && !off; i++) {
    await win.waitForTimeout(250);
    off = /Waiting for Toolbox/.test(await card("i").innerText());
  }
  check(off, "switched off, the source is gone", await card("i").innerText());
} finally {
  await app.close();
  rmSync(tmp, { recursive: true, force: true });
}
process.exit(failures ? 1 : 0);
