// The Webcam node's camera picker, with Chromium's made-up cameras (no real one is opened), and the Add node
// list: scrolling it must not be undone by the description below. Run `npm run build:desktop` first.
//   APP=<executable>  checks a packaged app instead.  SHOTS=<folder>  keeps screenshots.
import "../hidden.mjs";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
const { _electron } = require("playwright-core");
const appDir = path.resolve(import.meta.dirname, "../..");
const tmp = mkdtempSync(path.join(os.tmpdir(), "toolbox-camera-"));
const file = path.join(tmp, "graph.toolbox");
writeFileSync(file, JSON.stringify({ version: 1, nodes: [{ id: "w", type: "input.webcam", params: { resolution: "640x480", mirror: false, sound: false }, position: { x: 40, y: 40 } }], edges: [] }));

let failures = 0;
const check = (ok, what, detail = "") => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `\n     ${detail}` : ""}`);
  if (!ok) failures++;
};
const { APP, SHOTS } = process.env;
const app = await _electron.launch({
  executablePath: APP || require("electron"),
  args: [...(APP ? [] : [appDir]), "--use-fake-device-for-media-stream=device-count=2", `--user-data-dir=${path.join(tmp, "profile")}`, ...(process.platform === "linux" ? ["--no-sandbox"] : [])],
});
try {
  const win = await app.firstWindow();
  const shot = (name) => SHOTS && win.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  // The made-up cameras need no permission from the system.
  await app.evaluate(({ systemPreferences }) => {
    if (systemPreferences.askForMediaAccess) systemPreferences.askForMediaAccess = async () => true;
  });
  await win.waitForSelector(".canvas", { state: "attached" });
  await win.evaluate(() => {
    localStorage.setItem("toolbox.tutorial", "1");
    localStorage.setItem("toolbox.mode", "graph");
  });
  await win.reload();
  await win.waitForSelector(".canvas");
  win.setDefaultTimeout(5000);

  // The Add node list, scrolled with the wheel while the pointer rests near its lower edge, where a growing description got in the way.
  await win.mouse.move(500, 300);
  await win.click(".react-flow__pane", { position: { x: 500, y: 300 } });
  await win.keyboard.press("Tab");
  await win.click('.node-menu-tabs button:has-text("Image")');
  const box = await win.locator(".node-menu-list").boundingBox();
  await win.mouse.move(box.x + 80, box.y + box.height - 12);
  const top = () => win.$eval(".node-menu-list", (el) => ({ top: el.scrollTop, end: el.scrollHeight - el.clientHeight, height: el.clientHeight }));
  const heights = new Set();
  let back = 0;
  let last = 0;
  for (let i = 0; i < 40; i++) {
    await win.mouse.wheel(0, 20);
    // The pointer is never quite still on a trackpad.
    await win.mouse.move(box.x + 80 + (i % 2), box.y + box.height - 12 + (i % 3));
    await win.waitForTimeout(40);
    const t = await top();
    heights.add(t.height);
    if (t.top < last - 1) back++;
    last = t.top;
  }
  const end = await top();
  check(end.end > 0 && end.top >= end.end - 1, "the Add node list scrolls to its end", JSON.stringify(end));
  check(back === 0, "…without jumping back", `${back} times`);
  check(heights.size === 1, "…and keeps its size while descriptions change", [...heights].join(", "));
  await shot("menu");
  for (let i = 0; i < 4; i++) await win.keyboard.press("ArrowUp");
  const seen = () => win.$eval(".node-menu-list", (el) => { const a = el.querySelector("button.active").getBoundingClientRect(), b = el.getBoundingClientRect(); return a.top >= b.top - 1 && a.bottom <= b.bottom + 1; });
  await win.waitForTimeout(100);
  check(await seen(), "the arrow keys keep their choice in view");
  await win.keyboard.press("Escape");

  // The camera picker.
  await app.evaluate(({ dialog, BrowserWindow }, f) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] });
    dialog.showMessageBox = async () => ({ response: 0 });
    BrowserWindow.getAllWindows()[0].webContents.send("menu", "open");
  }, file);
  // Which camera each stream came from.
  await win.evaluate(() => {
    const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    window.opened = [];
    navigator.mediaDevices.getUserMedia = async (c) => {
      const s = await real(c);
      window.opened.push(s);
      return s;
    };
  });
  const card = () => win.innerText('.react-flow__node[data-id="w"]');
  const waitFor = async (fn) => {
    for (let i = 0; i < 40; i++) {
      if (await fn().catch(() => false)) return true;
      await win.waitForTimeout(150);
    }
    return false;
  };
  check(await waitFor(async () => /live/.test(await card())), "a graph saved before there was a choice still shows a camera", await card());
  await win.click('.react-flow__node[data-id="w"] .tnode-title');
  const pick = win.locator('.inspector select[aria-label="Camera"]');
  await waitFor(async () => (await pick.locator("option").count()) === 3);
  const names = await pick.locator("option").allTextContents();
  check(names.length === 3 && names[0] === "Automatic", "the picker lists both cameras", names.join(", "));
  await shot("picker");
  const now = () => win.evaluate(() => window.opened.filter((s) => s.active).map((s) => s.getVideoTracks()[0].label));
  for (const name of names.slice(1)) {
    await pick.selectOption(name);
    check(await waitFor(async () => { const l = await now(); return l.length === 1 && l[0].startsWith(name); }), `choosing ${name} opens it, and only it`, (await now()).join(", "));
    check(await waitFor(async () => /live/.test(await card())), "…and its picture shows");
  }

  // Unplugged, then back.
  await win.evaluate((gone) => {
    const md = navigator.mediaDevices;
    const real = md.enumerateDevices.bind(md);
    window.plugged = false;
    md.enumerateDevices = async () => (await real()).filter((d) => window.plugged || !d.label.startsWith(gone));
    const track = window.opened.find((s) => s.active).getVideoTracks()[0];
    track.stop();
    track.dispatchEvent(new Event("ended"));
    md.dispatchEvent(new Event("devicechange"));
  }, names[2]);
  check(await waitFor(async () => /disconnected|isn't connected/.test(await card())), "unplugging it says so on the card", await card());
  check(await waitFor(async () => (await pick.locator("option:checked").textContent()) === `${names[2]} (not connected)`), "…and in the picker");
  check((await now()).length === 0, "…and no other camera is opened instead");
  await shot("unplugged");
  await win.evaluate(() => {
    window.plugged = true;
    navigator.mediaDevices.dispatchEvent(new Event("devicechange"));
  });
  check(await waitFor(async () => /live/.test(await card()) && (await now()).length === 1), "plugged in again, it carries on by itself", await card());

  // The microphone, shown only while sound is recorded.
  const mic = win.locator('.inspector select[aria-label="Microphone"]');
  check((await mic.count()) === 0, "no microphone to pick while sound is off");
  await win.locator('.inspector .field:has-text("Record sound") input, .inspector label:has-text("Record sound") input').first().click({ force: true });
  await waitFor(async () => (await mic.locator("option").count()) > 2);
  const mics = await mic.locator("option").allTextContents();
  check(mics.length > 2 && mics[0] === "System default" && !mics.some((m) => m.startsWith("Default -")), "the picker lists the microphones", mics.join(", "));
  const heard = () => win.evaluate(() => window.opened.filter((s) => s.active).map((s) => s.getAudioTracks()[0]?.label ?? "none"));
  for (const name of mics.slice(-2)) {
    await mic.selectOption(name);
    check(await waitFor(async () => { const l = await heard(); return l.length === 1 && l[0].startsWith(name); }), `choosing ${name} listens to it, and only it`, (await heard()).join(", "));
  }
  await shot("microphone");
  await win.evaluate((gone) => {
    const md = navigator.mediaDevices;
    const all = md.enumerateDevices.bind(md);
    window.micPlugged = false;
    md.enumerateDevices = async () => (await all()).filter((d) => window.micPlugged || !d.label.startsWith(gone));
    const track = window.opened.find((s) => s.active).getAudioTracks()[0];
    track.stop();
    track.dispatchEvent(new Event("ended"));
    md.dispatchEvent(new Event("devicechange"));
  }, mics.at(-1));
  check(await waitFor(async () => /disconnected|isn't connected/.test(await card())), "unplugging the microphone says so on the card", await card());
  await win.evaluate(() => {
    window.micPlugged = true;
    navigator.mediaDevices.dispatchEvent(new Event("devicechange"));
  });
  check(await waitFor(async () => /live/.test(await card()) && (await heard())[0]?.startsWith(mics.at(-1))), "plugged in again, it's back with its sound", await card());

  // Simple view's webcam form has the picker too.
  await win.click('.mode-switch button:has-text("Simple")');
  await win.click('.simple-tile[data-workflow="webcam"]');
  check(await waitFor(async () => (await win.locator('.simple-form select[aria-label="Camera"] option').count()) === 3), "Simple view has the camera picker too");
  check((await win.locator('.simple-form select[aria-label="Microphone"] option').count()) === mics.length, "…and the microphone picker");
  await shot("simple");
} catch (e) {
  check(false, "the check ran to its end", String(e).slice(0, 400));
} finally {
  await app.close();
  rmSync(tmp, { recursive: true, force: true });
}
process.exit(failures ? 1 : 0);
