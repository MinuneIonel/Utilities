// Model files for nodes that need one (Remove background). Each is downloaded the
// first time it's used, checked against a pinned checksum, and kept in Toolbox's
// folder, so after that it works offline.
import { createRequire } from "node:module";
import { createHash, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { mkdir, readFile, rename, rm, stat } from "node:fs/promises";
import path from "node:path";

const BASE = "https://github.com/danielgatis/rembg/releases/download/v0.0.0/";
/** BEN3 ("Finest"), converted to ONNX for Toolbox and published on this repo; see toolbox/licenses/BEN3.md. */
const BEN3 = "https://github.com/MinuneIonel/Utilities/releases/download/models-ben3-v1/";

/** Every model Toolbox may download, with its size and SHA-256. Nothing else is fetched. */
export const MODELS = {
  "isnet-general-use.onnx": { bytes: 178648008, sha256: "60920e99c45464f2ba57bee2ad08c919a52bbf852739e96947fbb4358c0d964a" },
  "u2netp.onnx": { bytes: 4574861, sha256: "309c8469258dda742793dce0ebea8e6dd393174f89934733ecc8b14c76f4ddd8" },
  "ben3-512-fp16.onnx": { bytes: 216193295, sha256: "f97013a003148c7660ee95680c695800bd5438445d3bbd094b066c0fdaa86173", base: BEN3 },
  "ben3-1024-fp16.onnx": { bytes: 216193551, sha256: "d7b0a2f8a95d12931a1838dd6a924003486cf59bbf73fb322f93260b1a338a87", base: BEN3 },
};

/** Stream to a private file. Only a complete, verified model becomes visible to readers. */
export async function download(file, spec, to, fetchModel, report, signal) {
  const mb = Math.round(spec.bytes / 1e6);
  const label = `Downloading the model (${mb} MB, once)…`;
  report(0, label);
  await mkdir(path.dirname(to), { recursive: true });
  signal.throwIfAborted();
  const res = await fetchModel((spec.base ?? BASE) + file, { signal });
  if (!res.ok || !res.body) throw new Error(`Couldn't download the background model (${res.status}). Check the internet connection.`);
  const hash = createHash("sha256");
  let got = 0;
  let last = 0;
  const part = `${to}.${randomUUID()}.part`;
  const output = createWriteStream(part, { flags: "wx" });
  const closed = new Promise((resolve) => output.once("close", resolve));
  try {
    await pipeline(res.body, async function* (chunks) {
      for await (const chunk of chunks) {
        got += chunk.length;
        if (got > spec.bytes) throw new Error("The downloaded model is too large. Try again.");
        hash.update(chunk);
        if (got - last > 2e6) {
          last = got;
          report(Math.min(0.99, got / spec.bytes), label);
        }
        yield chunk;
      }
    }, output, { signal });
    if (got !== spec.bytes || hash.digest("hex") !== spec.sha256) throw new Error("The downloaded model didn't match its checksum. Try again.");
    signal.throwIfAborted();
    await rename(part, to);
  } catch (e) {
    // An early abort can beat the asynchronous open. Wait before removing the file.
    output.destroy();
    await closed;
    await rm(part, { force: true }).catch(() => undefined);
    throw e;
  }
}

/** Two workers may ask for the same model. Only the last cancellation
 * stops the shared transfer, and a retry needn't wait for its cleanup. */
export function modelRequests(load) {
  const pending = new Map();
  const calls = new Map();
  return {
    get(id, file, report) {
      let job = pending.get(file);
      if (!job) {
        const controller = new AbortController();
        const listeners = new Map();
        const progress = (...args) => {
          for (const listener of listeners.values()) listener(...args);
        };
        const result = Promise.resolve().then(() => load(file, progress, controller.signal)).finally(() => {
          if (pending.get(file) === job) pending.delete(file);
        });
        job = { result, controller, listeners };
        pending.set(file, job);
      }
      job.listeners.set(id, report);
      return new Promise((resolve, reject) => {
        calls.set(id, () => {
          job.listeners.delete(id);
          if (!job.listeners.size) {
            pending.delete(file);
            job.controller.abort();
          }
          reject(new Error("Render cancelled"));
        });
        job.result.then(resolve, reject);
      }).finally(() => {
        calls.delete(id);
        job.listeners.delete(id);
      });
    },
    cancel(id) {
      calls.get(id)?.();
    },
  };
}

let requests;

/** For the main process's tool-cancel handler, keyed by the worker's call id. */
export function cancelModel(id) {
  requests?.cancel(id);
}

export function registerModels() {
  const { app, ipcMain, net } = createRequire(import.meta.url)("electron");
  requests = modelRequests(async (file, report, signal) => {
    if (typeof file !== "string" || !Object.hasOwn(MODELS, file)) throw new Error("Unknown model");
    const spec = MODELS[file];
    const to = path.join(app.getPath("userData"), "models", file);
    const cached = await stat(to).catch(() => null);
    if (cached?.size !== spec.bytes) await download(file, spec, to, (url, opts) => net.fetch(url, opts), report, signal);
    // ONNX still needs one buffer, shared by callers and read only after verification.
    return readFile(to, { signal });
  });
  ipcMain.handle("model-get", (e, id, file) =>
    requests.get(id, file, (fraction, label) => {
      if (!e.sender.isDestroyed()) e.sender.send("tool-progress", id, fraction, label);
    }),
  );
}
