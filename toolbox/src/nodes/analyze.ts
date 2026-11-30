// Analyze audio: a song's key, tempo, loudness and more, as a text report. The listening
// happens in Audio Lab's analysis engine (audio/src/engine/analysis), fed by audio-codec.ts.
import { describe, formatReport, TEMPO_RANGES, type TempoRange } from "../../../audio/src/engine";
import type { AudioValue, NodeDef, TextValue, VideoValue } from "../runtime/types";
import { audioCodec } from "./audio";
import { soundOf } from "./video";

const CODEC_NAMES: Record<string, string> = { aac: "AAC", mp3: "MP3", opus: "Opus", vorbis: "Vorbis", flac: "FLAC", ac3: "AC-3", eac3: "E-AC-3", dts: "DTS" };
const codecName = (c: string | undefined) => (!c ? undefined : CODEC_NAMES[c] ?? (c.startsWith("pcm") ? "PCM (uncompressed)" : c.toUpperCase()));
const stem = (name: string) => name.replace(/\.[^./\\]+$/, "") || "sound";
const isRange = (v: unknown): v is TempoRange => typeof v === "string" && v in TEMPO_RANGES;

export const audioAnalyze: NodeDef = {
  type: "audio.analyze",
  title: "Analyze audio",
  category: "audio",
  description:
    "Listens to a song (or a video's sound) and reports its key with the DJ Camelot number, tempo in BPM, loudness in LUFS, true peak, loudness range, energy and tuning. If the BPM comes out half or double, pick a BPM range. Save writes the report as a .txt, or as .json.",
  inputs: [
    { key: "audio", label: "Audio", type: "audio", optional: true },
    { key: "video", label: "Video", type: "video", optional: true, sequence: true },
  ],
  outputs: [{ key: "report", label: "Report", type: "text" }],
  params: [
    {
      key: "tempoRange",
      label: "BPM range",
      kind: "select",
      options: (Object.keys(TEMPO_RANGES) as TempoRange[]).map((k) => ({ value: k, label: k === "auto" ? "Auto (leans to 120)" : TEMPO_RANGES[k].label })),
    },
    {
      key: "format",
      label: "Report as",
      kind: "select",
      options: [
        { value: "text", label: "Text (.txt)" },
        { value: "json", label: "JSON (.json), for other apps" },
      ],
    },
  ],
  defaults: () => ({ tempoRange: "auto", format: "text" }),
  kind: "frame",
  async run(inputs, params, ctx) {
    const v = inputs.video as VideoValue | undefined;
    let a = inputs.audio as AudioValue | undefined;
    if (v && a) throw new Error("Wire in a sound or a video, not both");
    if (!v && !a) throw new Error("Connect a sound or a video");
    if (v) {
      if (!v.audioSource) throw new Error("This video has no sound");
      a = await soundOf(v.audioSource, v.duration || undefined, v.range);
    }
    const sound = a!;
    const f = await (await audioCodec()).analyze(sound, ctx);
    const result = describe(f, { tempoRange: isRange(params.tempoRange) ? params.tempoRange : "auto" });
    const codec = codecName(f.codec);
    const name = sound.name || "sound";
    let report: TextValue;
    if (params.format === "json") {
      // -Infinity (silence) becomes null in JSON.
      const json = { file: name, ...(codec ? { codec } : {}), ...(f.kbps ? { kbps: f.kbps } : {}), ...result };
      report = { kind: "text", text: JSON.stringify(json, null, 2), format: "json" };
    } else {
      const lines = [formatReport(result, name)];
      if (codec) lines.push(`${"File".padEnd(10)}${codec}${f.kbps && !codec.startsWith("PCM") ? `, ${f.kbps} kbps` : ""}`);
      report = { kind: "text", text: lines.join("\n"), format: "plain" };
    }
    return { report: { ...report, name: `${stem(name)}-analysis` } };
  },
};
