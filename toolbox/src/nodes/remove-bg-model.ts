// Runs a background-removal model with ONNX Runtime Web, in the graph worker: on the
// GPU through WebGPU when there is one, otherwise on the CPU (WebAssembly). Loaded
// with import() so the runtime only arrives once a Remove background node runs.
import type { InferenceSession } from "onnxruntime-web";
import { MODELS, maskFromOutput, toTensor, type ModelId, type Rgba } from "./remove-bg-core.ts";

type Ort = typeof import("onnxruntime-web/webgpu");

/** Where the models are published (rembg's GitHub release); the desktop app keeps its own copy. */
export const MODEL_BASE = "https://github.com/danielgatis/rembg/releases/download/v0.0.0/";

let ortP: Promise<Ort> | undefined;
function loadOrt() {
  ortP ??= import("onnxruntime-web/webgpu")
    .then((ort) => {
      // Threads need SharedArrayBuffer (the desktop app turns it on); without it, the CPU path runs on one thread.
      const threads = typeof SharedArrayBuffer !== "undefined" ? Math.min(8, navigator.hardwareConcurrency || 4) : 1;
      ort.env.wasm.numThreads = threads;
      ort.env.logLevel = "error";
      return ort;
    })
    .catch((e) => {
      ortP = undefined;
      throw e;
    });
  return ortP;
}

type Progress = (fraction: number, label?: string) => void;

async function modelBytes(id: ModelId, onProgress?: Progress, signal?: AbortSignal): Promise<Uint8Array> {
  const spec = MODELS[id];
  const { modelFetcher } = await import("./native");
  const fetcher: ((file: string, progress?: Progress, signal?: AbortSignal) => Promise<Uint8Array>) | undefined = modelFetcher();
  if (fetcher) return fetcher(spec.file, onProgress, signal);
  const r = await fetch((spec.base ?? MODEL_BASE) + spec.file, { signal });
  if (!r.ok) throw new Error(`Couldn't download the background model (${r.status})`);
  return new Uint8Array(await r.arrayBuffer());
}

/** Called serially. Release the old model before allocating the next one. */
export function modelSessions<T extends { release(): Promise<void> }>() {
  let current: { id: ModelId; gpu: boolean; session: T } | undefined;
  const retryAt = new Map<ModelId, number>();
  return {
    tryGpu: (id: ModelId, now = Date.now()) => now >= (retryAt.get(id) ?? 0),
    failed: (id: ModelId, now = Date.now()) => retryAt.set(id, now + 60_000),
    async get(id: ModelId, gpu: boolean, create: () => Promise<T>) {
      if (current?.id === id && current.gpu === gpu) return current.session;
      const previous = current;
      current = undefined;
      await previous?.session.release().catch(() => undefined);
      const session = await create();
      current = { id, gpu, session };
      return session;
    },
  };
}

const sessions = modelSessions<InferenceSession>();

/** One image at a time: a session can't run two at once, and two big models at once would only fight for memory. */
let chain: Promise<unknown> = Promise.resolve();

/** The subject mask (model size × model size, 0–1) for `img`. */
export function predictMask(img: Rgba, id: ModelId, onProgress?: Progress, signal?: AbortSignal): Promise<Float32Array> {
  const job = chain.then(async () => {
    signal?.throwIfAborted();
    const spec = MODELS[id];
    const ort = await loadOrt();
    const input = toTensor(img, spec);
    const tryGpu = sessions.tryGpu(id) && typeof navigator !== "undefined" && "gpu" in navigator;
    let bytes: Uint8Array | undefined;
    let loading = false;
    const infer = async (gpu: boolean) => {
      const s = await sessions.get(id, gpu, async () => {
        signal?.throwIfAborted();
        // A failed download has nothing to do with GPU support.
        loading = true;
        bytes ??= await modelBytes(id, onProgress, signal);
        loading = false;
        signal?.throwIfAborted();
        onProgress?.(-1, "Loading the model…");
        const session = await ort.InferenceSession.create(bytes, {
          executionProviders: gpu ? ["webgpu"] : ["wasm"],
          graphOptimizationLevel: "all",
        });
        bytes = undefined;
        return session;
      });
      signal?.throwIfAborted();
      onProgress?.(-1, gpu ? "Finding the subject (GPU)…" : "Finding the subject (CPU)…");
      const inputTensor = new ort.Tensor("float32", input, [1, 3, spec.size, spec.size]);
      let out: Record<string, { getData(): Promise<unknown>; dispose?: () => void }> | undefined;
      try {
        out = (await s.run({ [s.inputNames[0]]: inputTensor })) as unknown as Record<string, { getData(): Promise<unknown>; dispose?: () => void }>;
        const t = out[s.outputNames[0]];
        const data = (await t.getData()) as Float32Array;
        return maskFromOutput(data, spec);
      } finally {
        (inputTensor as unknown as { dispose?: () => void }).dispose?.();
        if (out) for (const v of Object.values(out)) v?.dispose?.();
      }
    };
    if (tryGpu) {
      try {
        return await infer(true);
      } catch (e) {
        signal?.throwIfAborted();
        if (loading) throw e;
        // No usable GPU (or a driver that rejects an operator): the CPU gives the same mask, only slower.
        console.warn("Remove background: WebGPU failed, using the CPU", e);
        sessions.failed(id);
      }
    }
    return infer(false);
  });
  chain = job.catch(() => undefined);
  return job;
}
