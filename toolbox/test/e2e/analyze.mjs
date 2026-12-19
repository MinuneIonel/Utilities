// Analyze audio check: drives the built desktop app (npm run build first) through Analyze audio
// graphs fed a made-up song (MP3) and a video with that kind of song, and reads the saved reports.
//   node test/e2e/analyze.mjs     (on Linux under xvfb-run)
import "../hidden.mjs";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
const { _electron } = require("playwright-core");
const ffmpeg = require("ffmpeg-static");
const appDir = path.resolve(import.meta.dirname, "../..");
const tmp = mkdtempSync(path.join(os.tmpdir(), "toolbox-analyze-"));

/** A WAV of Audio Lab's test song (audio/test/synth.ts) with this key and tempo. */
function songWav(file, spec) {
  const synth = path.resolve(appDir, "../audio/test/synth.ts");
  const code = `import { song, wav } from ${JSON.stringify(synth)}; import { writeFileSync } from "node:fs";
    const spec = ${JSON.stringify(spec)}; writeFileSync(${JSON.stringify(file)}, wav(song(spec), spec.rate ?? 44100));`;
  execFileSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "--input-type=module", "-e", code]);
}

songWav(path.join(tmp, "a.wav"), { tonic: "A", mode: "minor", bpm: 124, seconds: 30 });
const mp3 = path.join(tmp, "song.mp3");
execFileSync(ffmpeg, ["-v", "error", "-y", "-i", path.join(tmp, "a.wav"), "-c:a", "libmp3lame", "-b:a", "192k", mp3]);
songWav(path.join(tmp, "e.wav"), { tonic: "E", mode: "minor", bpm: 100, seconds: 25, rate: 48000 });
const video = path.join(tmp, "clip.mp4");
execFileSync(ffmpeg, ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=320x240:rate=30", "-i", path.join(tmp, "e.wav"), "-t", "25", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", video]);

const CASES = [
  {
    name: "MP3 to a text report",
    file: mp3,
    chain: [["input.audio", {}, null, "audio"], ["audio.analyze", {}, "audio", "report"]],
    expect: "song-analysis.txt",
    check: (t) => [/Key\s+A minor \(8A\)/, /BPM\s+124,/, /Loudness\s+-\d+\.\d LUFS/, /File\s+MP3, 19\d kbps/].filter((re) => !re.test(t)).map((re) => `no ${re}`),
  },
  {
    name: "A video's sound to JSON",
    file: video,
    chain: [["input.video", {}, null, "video"], ["audio.analyze", { format: "json", tempoRange: "medium" }, "video", "report"]],
    expect: "clip-analysis.json",
    check: (t) => {
      const j = JSON.parse(t);
      const p = [];
      if (j.key?.name !== "E minor") p.push(`key ${j.key?.name}`);
      if (j.key?.camelot !== "9A") p.push(`camelot ${j.key?.camelot}`);
      if (j.tempo?.bpm !== 100) p.push(`bpm ${j.tempo?.bpm}`);
      if (!(j.loudness?.integrated < -10 && j.loudness?.integrated > -30)) p.push(`loudness ${j.loudness?.integrated}`);
      if (j.codec !== "AAC") p.push(`codec ${j.codec}`);
      if (!(Math.abs(j.duration - 25) < 0.2)) p.push(`duration ${j.duration}`);
      return p;
    },
  },
];

/** A chain of nodes: [type, params, input handle, output handle], then Save. */
function graph(chain, folder) {
  const all = [...chain, ["output.save-file", { name: "", folder }, "file"]];
  const nodes = all.map(([type, params], i) => ({ id: `n${i}`, type, params, position: { x: 40 + 300 * i, y: 120 } }));
  const edges = all.slice(1).map((c, i) => ({ id: `e${i}`, source: `n${i}`, sourceHandle: all[i][3], target: `n${i + 1}`, targetHandle: c[2] }));
  return { version: 1, nodes, edges };
}

async function runCase(c) {
  const out = path.join(tmp, c.name.replace(/\W+/g, "-"));
  mkdirSync(out, { recursive: true });
  const file = path.join(out, "graph.toolbox");
  writeFileSync(file, JSON.stringify(graph(c.chain, out)));
  const app = await _electron.launch({ executablePath: require("electron"), args: [appDir, `--user-data-dir=${path.join(tmp, "profile")}`, ...(process.platform === "linux" ? ["--no-sandbox"] : [])] });
  const errors = [];
  try {
    const win = await app.firstWindow();
    win.on("console", (m) => m.type() === "error" && errors.push(m.text().slice(0, 300)));
    await win.waitForSelector(".canvas", { state: "attached" });
    // A new profile opens on Simple view: these checks drive the graph.
    if (await win.evaluate(() => localStorage.getItem("toolbox.mode") !== "graph")) {
      await win.evaluate(() => localStorage.setItem("toolbox.mode", "graph"));
      await win.reload();
      await win.waitForSelector(".canvas");
    }
    await app.evaluate(({ dialog, BrowserWindow }, f) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] });
      dialog.showMessageBox = async () => ({ response: 0 });
      BrowserWindow.getAllWindows()[0].webContents.send("menu", "open");
    }, file);
    await win.waitForTimeout(1000);
    await win.evaluate(async ([b64, name, type]) => {
      const bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
      const dt = new DataTransfer();
      dt.items.add(new File([bytes], name, { type }));
      const el = document.querySelector(".canvas");
      const r = el.getBoundingClientRect();
      for (const t of ["dragenter", "dragover", "drop"]) el.dispatchEvent(new DragEvent(t, { dataTransfer: dt, bubbles: true, cancelable: true, clientX: r.x + 100, clientY: r.y + 400 }));
    }, [readFileSync(c.file).toString("base64"), path.basename(c.file), c.file.endsWith(".mp3") ? "audio/mpeg" : "video/mp4"]);
    // The live preview runs the analysis; its report shows on the node card.
    let card = "";
    for (let i = 0; i < 120 && !card; i++) {
      await win.waitForTimeout(250);
      card = await win.evaluate(() => [...document.querySelectorAll(".tnode-text")].map((e) => e.textContent).find((t) => /Key|"key"/.test(t)) ?? "");
    }
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send("menu", "render"));
    const written = () => readdirSync(out).includes(c.expect);
    for (let i = 0; i < 120 && !written(); i++) await win.waitForTimeout(250);
    await win.waitForTimeout(300);
    const errText = await win.evaluate(() => [...document.querySelectorAll(".node-error, .error")].map((e) => e.textContent).join(" | "));
    const files = readdirSync(out).filter((f) => f !== "graph.toolbox").sort();
    const problems = [];
    if (!card) problems.push("no report on the node card");
    let text = "";
    if (!written()) problems.push(`missing ${c.expect}`);
    else problems.push(...c.check((text = readFileSync(path.join(out, c.expect), "utf8"))));
    return { ok: !problems.length, files, problems, text, errors: [errText, ...errors].filter(Boolean) };
  } finally {
    await app.close();
  }
}

let ok = true;
for (const c of CASES) {
  const r = await runCase(c);
  ok &&= r.ok;
  console.log(`${r.ok ? "ok  " : "FAIL"} ${c.name}: ${r.files.join(", ")}`);
  for (const p of r.problems) console.log(`     ${p}`);
  if (!r.ok) {
    for (const e of r.errors) console.log(`     ${e}`);
    if (r.text) console.log(r.text);
  }
  if (process.env.SHOW) console.log(r.text);
}
rmSync(tmp, { recursive: true, force: true });
process.exit(ok ? 0 : 1);
