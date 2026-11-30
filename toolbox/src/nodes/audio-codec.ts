// The heavy half of the audio nodes: ffmpeg.wasm for Convert audio, Cut audio and
// Split into clips, and Mediabunny for durations and waveforms. Loaded on first
// use, so only the graph worker pulls these libraries in.
import { FFmpeg } from "@ffmpeg/ffmpeg";
import coreURL from "@ffmpeg/core?url";
import wasmURL from "@ffmpeg/core/wasm?url";
import { ALL_FORMATS, AudioSampleSink, BufferSource, Input } from "mediabunny";
import {
  AudioAnalyzer,
  convertAudio,
  defaultSettings,
  FORMATS,
  isAudioFormat,
  readWav,
  type AudioFeatures,
  type AudioFormat,
  type AudioSettings,
} from "../../../audio/src/engine";
import type { AudioValue, FileValue, ImageValue, Params, RunContext, Value } from "../runtime/types";
import { fromBytes } from "./bytes";
import { audioFormatOf, clipNames } from "./clips";
import type { TimeRange } from "./ffmpeg-video";
import { NativeFfmpeg, nativeTools } from "./native";

const num = (v: unknown, d: number) => (Number.isFinite(Number(v)) ? Number(v) : d);

let ffmpeg: Promise<FFmpeg> | null = null;
/** ffmpeg.wasm (about 31 MB), loaded the first time an audio job runs. */
function getFfmpeg(): Promise<FFmpeg> {
  ffmpeg ??= (async () => {
    const ff = new FFmpeg();
    await ff.load({ coreURL, wasmURL });
    return ff;
  })().catch((err) => {
    ffmpeg = null;
    throw err;
  });
  return ffmpeg;
}

/** Stops a running job. The next one loads a fresh ffmpeg. */
function killFfmpeg() {
  ffmpeg?.then((ff) => ff.terminate()).catch(() => undefined);
  ffmpeg = null;
}

export async function duration(bytes: Uint8Array): Promise<number | undefined> {
  const input = new Input({ source: new BufferSource(bytes), formats: ALL_FORMATS });
  try {
    return (await input.computeDuration()) || undefined;
  } catch {
    return undefined;
  } finally {
    input.dispose?.();
  }
}

/** The bitrate offered for `format` that is closest to `kbps`. */
export function nearestBitrate(format: AudioFormat, kbps: number): number {
  const offered = FORMATS[format].bitrates;
  if (!offered.length || !(kbps > 0)) return 0;
  return offered.reduce((best, b) => (Math.abs(b - kbps) < Math.abs(best - kbps) ? b : best), offered[0]);
}

/**
 * The bitrate to cut a sound at when it stays in its own format, so a cut file isn't larger
 * than its source. 0 (the format's default) when the format changes or is lossless.
 */
async function sourceBitrate(a: AudioValue, format: AudioFormat, total: number | undefined): Promise<number> {
  if (!FORMATS[format].lossy || audioFormatOf(a.name) !== format) return 0;
  let bps = 0;
  const input = new Input({ source: new BufferSource(a.bytes), formats: ALL_FORMATS });
  try {
    bps = (await (await input.getPrimaryAudioTrack())?.computePacketStats(500))?.averageBitrate ?? 0;
  } catch {
    /* fall back to the file's size over its length */
  } finally {
    input.dispose?.();
  }
  if (!(bps > 0) && total) bps = (a.bytes.byteLength * 8) / total;
  return nearestBitrate(format, bps / 1000);
}

const clean = (s: unknown) => String(s).replace(/[\\/:*?"<>|]+/g, "-");
const stem = (name: string) => name.replace(/\.[^./\\]+$/, "") || "audio";

/** Convert audio's Render: native ffmpeg in the desktop app, ffmpeg.wasm otherwise. */
export async function convert(a: AudioValue, params: Params, ctx: RunContext): Promise<Record<string, Value>> {
  const format = isAudioFormat(String(params.format)) ? (params.format as AudioSettings["format"]) : "mp3";
  const start = num(params.trimStart, 0);
  const end = num(params.trimEnd, 0);
  const settings: AudioSettings = {
    ...defaultSettings(),
    format,
    bitrate: num(params.bitrate, 0),
    sampleRate: params.sampleRate ? num(params.sampleRate, 44100) : null,
    channels: params.channels === "1" ? 1 : params.channels === "2" ? 2 : null,
    trim: start > 0 || end > 0 ? { start, end: end > 0 ? end : (a.duration ?? 1e6) } : null,
    fadeIn: num(params.fadeIn, 0),
    fadeOut: num(params.fadeOut, 0),
    normalize: params.normalize === true,
    gainDb: num(params.gainDb, 0),
  };
  return { audio: await encode(a, settings, params.name ? `${clean(params.name)}.${FORMATS[format].ext}` : undefined, ctx, "Converting") };
}

/** Cut audio's Render: keep one part of the sound, or take one out and join the rest. */
export async function cut(a: AudioValue, params: Params, ctx: RunContext): Promise<Record<string, Value>> {
  const format = isAudioFormat(String(params.format)) ? (params.format as AudioFormat) : audioFormatOf(a.name);
  const total = a.duration ?? (await duration(a.bytes));
  const start = Math.max(0, num(params.start, 0));
  const endAt = num(params.end, 0);
  const end = endAt > 0 ? (total ? Math.min(endAt, total) : endAt) : (total ?? 1e6);
  if (!(end > start)) throw new Error("End has to come after Start");
  const range = { start, end };
  const remove = params.mode === "remove";
  const bitrate = await sourceBitrate(a, format, total);
  const settings: AudioSettings = { ...defaultSettings(), format, bitrate, trim: remove ? null : range, cut: remove ? range : null };
  const name = params.name ? `${clean(params.name)}.${FORMATS[format].ext}` : `${stem(a.name)}-${remove ? "cut" : "part"}.${FORMATS[format].ext}`;
  return { audio: await encode({ ...a, duration: total }, settings, name, ctx, "Cutting") };
}

/** Split into clips for a sound: one file per part. */
export async function split(a: AudioValue, ranges: (duration: number) => TimeRange[], format: string, base: string, ctx: RunContext): Promise<FileValue[]> {
  const total = a.duration ?? (await duration(a.bytes));
  if (!total) throw new Error("This sound's length isn't known, so it can't be split");
  const fmt = isAudioFormat(format) ? format : audioFormatOf(a.name);
  const rs = ranges(total);
  const names = clipNames(base || stem(a.name), rs.length, FORMATS[fmt].ext);
  const bitrate = await sourceBitrate(a, fmt, total);
  const clips: FileValue[] = [];
  for (let i = 0; i < rs.length; i++) {
    if (ctx.signal?.aborted) throw new Error("Cancelled");
    const step = { ...ctx, progress: (f: number) => ctx.progress?.((i + Math.max(0, f)) / rs.length, `Clip ${i + 1} of ${rs.length}`) };
    const settings: AudioSettings = { ...defaultSettings(), format: fmt, bitrate, trim: rs[i] };
    const out = await encode({ ...a, duration: total }, settings, names[i], step, "Cutting");
    clips.push({ kind: "file", name: out.name, mime: out.mime, data: fromBytes(out.bytes) });
  }
  return clips;
}

/** Runs one Audio Lab job: native ffmpeg in the desktop app, ffmpeg.wasm otherwise. */
async function encode(a: AudioValue, settings: AudioSettings, name: string | undefined, ctx: RunContext, verb: string): Promise<AudioValue> {
  const finish = async (out: { name: string; bytes: Uint8Array; mime: string }): Promise<AudioValue> =>
    ({ kind: "audio", name: name ?? out.name, mime: out.mime, bytes: out.bytes, duration: await duration(out.bytes) });
  const input = { name: a.name, bytes: a.bytes, duration: a.duration };

  // The desktop app's native ffmpeg is several times faster and needs no 31 MB download.
  const tools = nativeTools();
  if (tools?.ffmpeg) {
    const ff = new NativeFfmpeg(tools, { onProgress: (f) => ctx.progress?.(f, `${verb} (ffmpeg)`), signal: ctx.signal });
    try {
      return await finish(await convertAudio(ff, input, settings));
    } catch (e) {
      if (ctx.signal?.aborted) throw new Error("Cancelled");
      throw e;
    }
  }

  ctx.progress?.(-1, "Loading ffmpeg…");
  const ff = await getFfmpeg();
  const onProgress = ({ progress }: { progress: number }) => ctx.progress?.(Math.min(0.99, Math.max(0, progress)), verb);
  const onAbort = () => killFfmpeg();
  ff.on("progress", onProgress);
  ctx.signal?.addEventListener("abort", onAbort);
  try {
    return await finish(await convertAudio(ff, input, settings));
  } catch (e) {
    if (ctx.signal?.aborted) throw new Error("Cancelled");
    throw e;
  } finally {
    ff.off("progress", onProgress);
    ctx.signal?.removeEventListener("abort", onAbort);
  }
}

const waveforms = new WeakMap<Uint8Array, Map<string, Promise<ImageValue | undefined>>>();

/**
 * A waveform picture of the sound, for node cards and the backdrop (640 × 160), or the timeline
 * (wider). Drawn once per audio and size.
 */
export function waveform(a: AudioValue, width = 640, height = 160): Promise<ImageValue | undefined> {
  let bySize = waveforms.get(a.bytes);
  if (!bySize) waveforms.set(a.bytes, (bySize = new Map()));
  const key = `${width}x${height}`;
  let p = bySize.get(key);
  if (!p) {
    p = drawWaveform(a, width, height);
    bySize.set(key, p);
  }
  return p;
}

async function drawWaveform(a: AudioValue, width = 640, height = 160): Promise<ImageValue | undefined> {
  const input = new Input({ source: new BufferSource(a.bytes), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track || !(await track.canDecode())) return undefined;
    const total = (await input.computeDuration()) || 1;
    const peaks = new Float32Array(width);
    let buf = new Float32Array(0);
    for await (const s of new AudioSampleSink(track).samples()) {
      try {
        if (buf.length < s.numberOfFrames) buf = new Float32Array(s.numberOfFrames);
        s.copyTo(buf, { planeIndex: 0, format: "f32-planar" });
        const start = s.timestamp / total;
        const per = s.duration / total / s.numberOfFrames;
        for (let i = 0; i < s.numberOfFrames; i++) {
          const x = Math.floor((start + i * per) * width);
          if (x >= 0 && x < width) peaks[x] = Math.max(peaks[x], Math.abs(buf[i]));
        }
      } finally {
        s.close();
      }
    }
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < data.length; i += 4) {
      data[i] = 22;
      data[i + 1] = 24;
      data[i + 2] = 30;
      data[i + 3] = 255;
    }
    const mid = height / 2;
    // Scaled to the loudest peak, so quiet recordings still show their shape.
    let top = 0.05;
    for (const p of peaks) top = Math.max(top, p);
    for (let x = 0; x < width; x++) {
      const h = Math.max(1, Math.round(Math.min(1, peaks[x] / top) * (mid - 2)));
      for (let y = Math.floor(mid - h); y < Math.ceil(mid + h); y++) {
        const o = (y * width + x) * 4;
        data[o] = 120;
        data[o + 1] = 200;
        data[o + 2] = 160;
      }
    }
    return { kind: "image", width, height, data };
  } catch {
    return undefined;
  } finally {
    input.dispose?.();
  }
}

/** What Analyze audio found in a sound, plus what the file itself says (its codec and bitrate). */
export interface SoundFeatures extends AudioFeatures {
  codec?: string;
  /** kbps, for compressed sound. */
  kbps?: number;
}

const analyses = new WeakMap<Uint8Array, Promise<SoundFeatures>>();

/**
 * Decodes the whole sound and gathers its key, tempo and loudness features (Audio Lab's analysis
 * engine). Done once per sound: changing the node's settings only re-reads the features.
 */
export function analyze(a: AudioValue, ctx: RunContext): Promise<SoundFeatures> {
  let p = analyses.get(a.bytes);
  if (!p) {
    p = analyzeNow(a, ctx);
    analyses.set(a.bytes, p);
    p.catch(() => analyses.delete(a.bytes));
  }
  return p;
}

async function analyzeNow(a: AudioValue, ctx: RunContext): Promise<SoundFeatures> {
  ctx.progress?.(-1, "Listening…");
  const input = new Input({ source: new BufferSource(a.bytes), formats: ALL_FORMATS });
  let info: { codec?: string; kbps?: number } = {};
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track) throw new Error("This file has no sound");
    const bps = await track.computePacketStats(200).then((s) => s.averageBitrate).catch(() => 0);
    info = { codec: track.codec ?? undefined, kbps: bps > 0 ? Math.round(bps / 1000) : undefined };
    if (await track.canDecode()) {
      const total = (await input.computeDuration()) || a.duration || 0;
      let analyzer: AudioAnalyzer | undefined;
      let planes: Float32Array[] = [];
      for await (const s of new AudioSampleSink(track).samples()) {
        try {
          if (ctx.signal?.aborted) throw new Error("Cancelled");
          analyzer ??= new AudioAnalyzer(s.sampleRate, s.numberOfChannels);
          if (planes.length !== s.numberOfChannels || planes[0].length !== s.numberOfFrames)
            planes = Array.from({ length: s.numberOfChannels }, () => new Float32Array(s.numberOfFrames));
          for (let c = 0; c < planes.length; c++) s.copyTo(planes[c], { planeIndex: c, format: "f32-planar" });
          analyzer.push(planes);
          if (total) ctx.progress?.(Math.min(0.99, (s.timestamp + s.duration) / total), "Listening…");
        } finally {
          s.close();
        }
      }
      if (analyzer) return { ...analyzer.features(), ...info };
    }
  } catch (e) {
    if (ctx.signal?.aborted || /no sound/.test((e as Error).message)) throw e;
    // Fall through to ffmpeg, which reads more kinds of sound than the browser.
  } finally {
    input.dispose?.();
  }
  // A sound the browser can't decode: ffmpeg turns it into WAV, which is read here.
  const out = await encode(a, { ...defaultSettings(), format: "wav" }, "analysis.wav", ctx, "Decoding");
  const { sampleRate, planes } = readWav(out.bytes);
  const analyzer = new AudioAnalyzer(sampleRate, planes.length);
  const block = 65536;
  for (let i = 0; i < (planes[0]?.length ?? 0); i += block) analyzer.push(planes.map((p) => p.subarray(i, i + block)));
  return { ...analyzer.features(), ...info };
}
