// ffmpeg.wasm fallback: slower (software, single thread) but reads almost anything
// (AVI, WMV, FLV, GIF, old codecs) and writes animated GIFs. Loaded only when needed (~32 MB).

import { FFmpeg } from "@ffmpeg/ffmpeg";
import coreURL from "@ffmpeg/core?url";
import wasmURL from "@ffmpeg/core/wasm?url";
import type { RunOptions, VideoInfo } from "./video";
import { ffmpegArgs, parseProbe } from "./ffmpeg-args";
import { planGeometry, type EncodedFile, type VideoJob } from "./types";

export { ffmpegArgs, parseProbe };

let instance: Promise<FFmpeg> | null = null;
let queue: Promise<unknown> = Promise.resolve();

function load(): Promise<FFmpeg> {
  if (!instance) {
    instance = (async () => {
      const ff = new FFmpeg();
      await ff.load({ coreURL, wasmURL });
      return ff;
    })();
    instance.catch(() => (instance = null));
  }
  return instance;
}

/** ffmpeg.wasm runs one command at a time, so calls are queued. */
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => undefined);
  return run;
}

function kill() {
  instance?.then((ff) => ff.terminate()).catch(() => undefined);
  instance = null;
}

function inputName(file: Blob): string {
  const name = (file as File).name ?? "";
  const ext = name.includes(".") ? name.split(".").pop()!.toLowerCase().replace(/[^a-z0-9]/g, "") : "bin";
  return `in.${ext || "bin"}`;
}

async function writeInput(ff: FFmpeg, file: Blob): Promise<string> {
  const name = inputName(file);
  await ff.writeFile(name, new Uint8Array(await file.arrayBuffer()));
  return name;
}

export function ffmpegProbe(file: Blob): Promise<Omit<VideoInfo, "reader"> | null> {
  return exclusive(async () => {
    const ff = await load();
    const name = await writeInput(ff, file);
    const lines: string[] = [];
    const onLog = ({ message }: { message: string }) => lines.push(message);
    ff.on("log", onLog);
    try {
      await ff.exec(["-hide_banner", "-i", name]);
    } finally {
      ff.off("log", onLog);
      await ff.deleteFile(name).catch(() => undefined);
    }
    return parseProbe(lines.join("\n"));
  });
}

export function ffmpegVideo(file: Blob, info: VideoInfo, job: VideoJob, opts: RunOptions = {}): Promise<EncodedFile> {
  return exclusive(async () => {
    if (opts.signal?.aborted) throw new DOMException("Canceled", "AbortError");
    opts.onProgress?.({ fraction: -1, label: "Loading ffmpeg.wasm…" });
    const ff = await load();
    if (opts.signal?.aborted) throw new DOMException("Canceled", "AbortError");
    const inName = await writeInput(ff, file);
    const ext = job.container === "mkv" ? "mkv" : job.container;
    const outName = `out.${ext}`;
    const onProgress = ({ progress }: { progress: number }) =>
      opts.onProgress?.({ fraction: progress >= 0 && progress <= 1 ? progress : -1, label: "Encoding (ffmpeg.wasm)" });
    const onAbort = () => kill();
    ff.on("progress", onProgress);
    opts.signal?.addEventListener("abort", onAbort);
    try {
      if (opts.signal?.aborted) throw new DOMException("Canceled", "AbortError");
      let code: number;
      try {
        code = await ff.exec(ffmpegArgs(inName, outName, info, job));
      } catch (e) {
        // A crash leaves the wasm instance unusable; start fresh next time.
        kill();
        if (opts.signal?.aborted) throw new DOMException("Canceled", "AbortError");
        throw e instanceof Error ? e : new Error(String(e));
      }
      if (opts.signal?.aborted) throw new DOMException("Canceled", "AbortError");
      if (code !== 0) throw new Error(`ffmpeg exited with code ${code}.`);
      const data = (await ff.readFile(outName)) as Uint8Array;
      const g = planGeometry(info.width, info.height, job, job.container !== "gif");
      const mime = { mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime", mkv: "video/x-matroska", gif: "image/gif" }[job.container];
      return { bytes: data, mime, ext, width: g.width, height: g.height, via: "ffmpeg.wasm" };
    } finally {
      opts.signal?.removeEventListener("abort", onAbort);
      if (!opts.signal?.aborted) {
        ff.off("progress", onProgress);
        await ff.deleteFile(inName).catch(() => undefined);
        await ff.deleteFile(outName).catch(() => undefined);
      }
    }
  });
}
