// Audio nodes: an audio file and Audio Lab's converter (ffmpeg.wasm), plus the
// waveform drawn on audio node cards. The work happens in audio-codec.ts, loaded
// on first use.
import { FORMAT_LIST, FORMATS, isAudioFormat } from "../../../audio/src/engine";
import type { AudioValue, Converter, EachValue, FileValue, NodeDef, NodeFacts } from "../runtime/types";
import { fromBytes } from "./bytes";

/** ffmpeg.wasm, Mediabunny and Audio Lab's job builder, loaded on first use. */
export const audioCodec = () => import("./audio-codec");

export const audioInput: NodeDef = {
  type: "input.audio",
  title: "Audio file",
  category: "input",
  description: "A sound file dropped into Toolbox (MP3, WAV, FLAC, M4A, Ogg…).",
  inputs: [],
  outputs: [{ key: "audio", label: "Audio", type: "audio" }],
  params: [],
  defaults: () => ({ assetId: "", name: "" }),
  kind: "frame",
  async run(_inputs, params, ctx) {
    const blob = ctx.assets.get(String(params.assetId));
    if (!blob) throw new Error("Drop an audio file here");
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const audio: AudioValue = { kind: "audio", name: String(params.name || "audio"), mime: blob.type, bytes, duration: await (await audioCodec()).duration(bytes) };
    return { audio };
  },
};

export const audiosInput: NodeDef = {
  type: "input.audios",
  title: "Several sounds",
  category: "input",
  description: "Several sound files at once, for batch work. On Render everything after it runs once per file.",
  inputs: [],
  outputs: [{ key: "audio", label: "Audio", type: "audio" }],
  params: [{ key: "at", label: "Preview sound", kind: "number", min: 1, max: 500, step: 1, pick: true }],
  defaults: () => ({ assetIds: [], names: [], at: 1 }),
  facts: (p) => (Array.isArray(p.names) && p.names.length ? { items: p.names.map((n, i) => String(n || `sound-${i + 1}`)) } : undefined),
  kind: "frame",
  each: () => true,
  cacheKey: (_p, ctx) => ctx.mode,
  previewParams: ["at"],
  async run(_inputs, params, ctx) {
    const ids = Array.isArray(params.assetIds) ? params.assetIds.map(String) : [];
    const names = Array.isArray(params.names) ? params.names.map(String) : [];
    const found = ids.map((id, i) => ({ id, blob: ctx.assets.get(id), name: names[i] || `sound-${i + 1}` })).filter((x): x is { id: string; blob: Blob; name: string } => !!x.blob);
    if (!found.length) throw new Error("Choose or drop audio files");
    const about = `${found.length} sound${found.length === 1 ? "" : "s"}`;
    const loadOne = async (f: { blob: Blob; name: string }): Promise<AudioValue> => {
      const bytes = new Uint8Array(await f.blob.arrayBuffer());
      return { kind: "audio", name: f.name, mime: f.blob.type, bytes, duration: await (await audioCodec()).duration(bytes) };
    };
    if (ctx.mode === "preview") {
      const i = Math.min(found.length, Math.max(1, Math.floor(Number(params.at) || 1))) - 1;
      return { audio: { ...(await loadOne(found[i])), about } };
    }
    const each: EachValue = {
      kind: "each",
      of: "audio",
      about,
      items: found.map((f) => ({ id: f.id, name: f.name, load: () => loadOne(f) })),
    };
    return { audio: each };
  },
};

/** A fade takes at most half the sound: a short clip gets a short slider. */
const fadeFit = (f: NodeFacts) => (f.duration && f.duration < 60 ? { max: Math.max(0.1, Math.floor(f.duration * 5) / 10) } : undefined);

export const audioConvert: NodeDef = {
  type: "audio.convert",
  title: "Convert audio",
  category: "audio",
  description: "Audio Lab: change format, bitrate, sample rate and channels, trim, fade, normalize loudness. Runs on Render.",
  inputs: [{ key: "audio", label: "Audio", type: "audio" }],
  outputs: [{ key: "audio", label: "Audio", type: "audio" }],
  params: [
    { key: "format", label: "Format", kind: "select", options: FORMAT_LIST.map((f) => ({ value: f.id, label: f.label })) },
    { key: "bitrate", label: "Bitrate kbps (0 = default)", kind: "number", min: 0, max: 320, step: 8, log: true },
    {
      key: "sampleRate",
      label: "Sample rate",
      kind: "select",
      options: [
        { value: "", label: "Keep" },
        ...[22050, 32000, 44100, 48000].map((r) => ({ value: String(r), label: `${r / 1000} kHz` })),
      ],
    },
    {
      key: "channels",
      label: "Channels",
      kind: "select",
      options: [
        { value: "", label: "Keep" },
        { value: "1", label: "Mono" },
        { value: "2", label: "Stereo" },
      ],
    },
    { key: "trimStart", label: "Start", kind: "time" },
    { key: "trimEnd", label: "End (0 = to the end)", kind: "time" },
    { key: "fadeIn", label: "Fade in s", kind: "number", min: 0, max: 30, step: 0.1, fit: fadeFit },
    { key: "fadeOut", label: "Fade out s", kind: "number", min: 0, max: 30, step: 0.1, fit: fadeFit },
    { key: "normalize", label: "Normalize loudness", kind: "toggle" },
    { key: "gainDb", label: "Gain dB", kind: "number", min: -24, max: 24, step: 0.5 },
    { key: "name", label: "File name", kind: "text" },
  ],
  defaults: () => ({
    format: "mp3", bitrate: 0, sampleRate: "", channels: "", trimStart: 0, trimEnd: 0,
    fadeIn: 0, fadeOut: 0, normalize: false, gainDb: 0, name: "",
  }),
  visible: (key, p) => key !== "bitrate" || FORMATS[isAudioFormat(String(p.format)) ? (p.format as "mp3") : "mp3"].lossy,
  timeline: { range: { start: "trimStart", end: "trimEnd" } },
  kind: "job",
  async run(inputs, params, ctx) {
    return (await audioCodec()).convert(inputs.audio as AudioValue, params, ctx);
  },
};

export const audioCut: NodeDef = {
  type: "audio.cut",
  title: "Cut audio",
  category: "audio",
  description:
    "Keep just one part of a sound, or take a part out and join what's before and after it. Times are in seconds or minutes:seconds. Runs on Render.",
  inputs: [{ key: "audio", label: "Audio", type: "audio" }],
  outputs: [{ key: "audio", label: "Audio", type: "audio" }],
  params: [
    {
      key: "mode",
      label: "Mode",
      kind: "select",
      options: [
        { value: "keep", label: "Keep this part" },
        { value: "remove", label: "Take this part out" },
      ],
    },
    { key: "start", label: "Start", kind: "time" },
    { key: "end", label: "End (0 = to the end)", kind: "time" },
    {
      key: "format",
      label: "Format",
      kind: "select",
      options: [{ value: "same", label: "Same as the source" }, ...FORMAT_LIST.map((f) => ({ value: f.id, label: f.label }))],
    },
    { key: "name", label: "File name", kind: "text" },
  ],
  defaults: () => ({ mode: "keep", start: 0, end: 0, format: "same", name: "" }),
  timeline: { range: { start: "start", end: "end" }, remove: (p) => p.mode === "remove" },
  kind: "job",
  async run(inputs, params, ctx) {
    return (await audioCodec()).cut(inputs.audio as AudioValue, params, ctx);
  },
};

export const AUDIO_CONVERTERS: Converter[] = [
  {
    from: "audio",
    to: "file",
    label: "file",
    async convert(v) {
      const a = v as AudioValue;
      const f: FileValue = { kind: "file", name: a.name, mime: a.mime || "application/octet-stream", data: fromBytes(a.bytes) };
      return f;
    },
  },
];
