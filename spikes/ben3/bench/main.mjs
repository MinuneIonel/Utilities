// Usage: npm run bench -- model1.onnx [model2.onnx ...] [--runs 3] [--no-wasm]
// Prints one line per model × runtime and writes results.json next to this file.
import { app, BrowserWindow } from "electron";
import { createServer } from "node:http";
import { readFileSync, writeFileSync, statSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const here = import.meta.dirname;
const argv = process.argv.slice(2).filter((a) => a !== "." && !a.endsWith("main.mjs"));
const runs = Number(argv[argv.indexOf("--runs") + 1]) || 3;
const wasm = !argv.includes("--no-wasm");
const models = argv.filter((a) => a.endsWith(".onnx")).map((m) => path.resolve(m));
if (!models.length) {
  console.error("Give one or more .onnx files.");
  process.exit(1);
}
// Same switch Toolbox sets so WASM can use threads.
app.commandLine.appendSwitch("enable-features", "SharedArrayBuffer");
app.commandLine.appendSwitch("enable-unsafe-webgpu");

const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const sizeOf = (file) => {
  const m = /(\d{3,4})/.exec(path.basename(file).replace("isnet-general-use", "isnet-1024"));
  return m ? Number(m[1]) : 1024;
};
const results = [];
const log = (r) => {
  results.push(r);
  console.log(`${path.basename(r.model).padEnd(28)} ${r.runtime.padEnd(14)} ${r.error ? "FAILED: " + r.error : `load ${r.loadS.toFixed(1)} s, first ${r.firstS.toFixed(2)} s, then ${r.medianS.toFixed(2)} s/frame`}`);
};

async function nodeBench() {
  const ort = require("onnxruntime-node");
  const eps = ["cpu", ...(process.platform === "darwin" ? ["coreml"] : []), ...(process.platform === "win32" ? ["dml"] : [])];
  for (const model of models) {
    const n = sizeOf(model);
    const x = new ort.Tensor("float32", Float32Array.from({ length: 3 * n * n }, () => Math.random() * 2 - 1), [1, 3, n, n]);
    for (const ep of eps) {
      const r = { model, runtime: `node-${ep}`, size: n };
      try {
        let t = performance.now();
        const s = await ort.InferenceSession.create(model, { executionProviders: [ep], graphOptimizationLevel: "all" });
        r.loadS = (performance.now() - t) / 1000;
        const feeds = { [s.inputNames[0]]: x };
        t = performance.now();
        await s.run(feeds);
        r.firstS = (performance.now() - t) / 1000;
        const times = [];
        for (let i = 0; i < runs; i++) {
          t = performance.now();
          await s.run(feeds);
          times.push((performance.now() - t) / 1000);
        }
        r.medianS = median(times);
        await s.release();
      } catch (e) {
        r.error = String(e.message ?? e).slice(0, 200);
      }
      log(r);
    }
  }
}

async function webBench() {
  const dist = path.dirname(require.resolve("onnxruntime-web/webgpu"));
  const server = createServer((req, res) => {
    const url = decodeURIComponent(req.url.split("?")[0]);
    let file;
    if (url === "/") file = path.join(here, "bench.html");
    else if (url.startsWith("/ort/")) file = path.join(dist, path.basename(url));
    else if (url.startsWith("/model/")) file = models[Number(url.slice(7))];
    if (!file) return res.writeHead(404).end();
    const type = file.endsWith(".mjs") || file.endsWith(".js") ? "text/javascript" : file.endsWith(".wasm") ? "application/wasm" : file.endsWith(".html") ? "text/html" : "application/octet-stream";
    try {
      res.writeHead(200, { "content-type": type, "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "require-corp" });
      res.end(readFileSync(file));
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const win = new BrowserWindow({ show: false, width: 400, height: 300 });
  await win.loadURL(`http://127.0.0.1:${server.address().port}/`);
  for (let i = 0; i < models.length; i++) {
    for (const ep of ["webgpu", ...(wasm ? ["wasm"] : [])]) {
      const r = await win.webContents.executeJavaScript(`bench(${i}, ${sizeOf(models[i])}, "${ep}", ${runs})`);
      log({ model: models[i], runtime: `web-${ep}`, size: sizeOf(models[i]), ...r });
    }
  }
  server.close();
}

app.whenReady().then(async () => {
  console.log(`${os.cpus()[0]?.model ?? "?"}, ${os.cpus().length} cores, ${Math.round(os.totalmem() / 1e9)} GB, ${process.platform}-${process.arch}`);
  for (const m of models) console.log(`${path.basename(m)}: ${Math.round(statSync(m).size / 1e6)} MB`);
  await webBench();
  await nodeBench();
  writeFileSync(path.join(here, "results.json"), JSON.stringify({ machine: os.cpus()[0]?.model, platform: `${process.platform}-${process.arch}`, results }, null, 2));
  app.quit();
});
