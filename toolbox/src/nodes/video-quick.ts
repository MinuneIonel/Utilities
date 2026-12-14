// Quick Video Actions (mute, speed, reverse, still frame) & Attach/Swap Audio.
// Uses native ffmpeg on desktop for instant lossless stream-copy mute/mux and crisp filters,
// with a poster/frame fallback for still-frame extraction in browser tabs.
import type { ToolResult } from "../platform";
import type { AudioValue, FileValue, NodeDef, VideoValue } from "../runtime/types";
import { fromBytes, fromDisk } from "./bytes";
import { encodeImage } from "./image";
import { lastError, nativeTools, toolFile } from "./native";
import { mediaName } from "./source";
import { frameImage } from "./video";
import { muteVideoArgs, muxAudioArgs, reverseVideoArgs, speedVideoArgs, stillFrameArgs } from "./video-quick-args";

const cleanStem = (raw: unknown, fallback: string) =>
  String(raw ?? "")
    .replace(/\.[^.]+$/, "")
    .replace(/[\\/:*?"<>|]+/g, "-")
    .trim() || fallback;

const safeExt = (name: string, fallback: string) => {
  const m = /\.([a-z0-9]{2,5})$/i.exec(name);
  return m ? m[1].toLowerCase() : fallback;
};

const mimeForExt = (ext: string): string => {
  if (ext === "png") return "image/png";
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "mov") return "video/quicktime";
  if (ext === "webm") return "video/webm";
  if (ext === "mkv") return "video/x-matroska";
  return "video/mp4";
};

function toFileValue(res: ToolResult["files"][string], name: string, mime: string): FileValue {
  if (res instanceof Uint8Array) return { kind: "file", name, mime, data: fromBytes(res) };
  return { kind: "file", name, mime, data: fromDisk(res.path, res.size) };
}

export const videoQuick: NodeDef = {
  type: "video.quick",
  title: "Quick video action",
  category: "video",
  description: "Instant stream-copy mute, speed change (0.25×–4×), clip reverse, or full-resolution frame grab. Runs on Render.",
  inputs: [{ key: "video", label: "Video", type: "video" }],
  outputs: [{ key: "file", label: "File", type: "file" }],
  params: [
    {
      key: "action",
      label: "Action",
      kind: "select",
      options: [
        { value: "mute", label: "Mute (remove sound, instant)" },
        { value: "speed", label: "Change speed (0.25×–4×)" },
        { value: "reverse", label: "Reverse short clip" },
        { value: "still", label: "Grab a still frame" },
      ],
    },
    { key: "speed", label: "Speed ×", kind: "number", min: 0.25, max: 4, step: 0.25 },
    { key: "at", label: "Time (seconds)", kind: "time" },
    {
      key: "stillFormat",
      label: "Image format",
      kind: "select",
      options: [
        { value: "png", label: "PNG (lossless)" },
        { value: "jpeg", label: "JPEG" },
      ],
    },
    { key: "name", label: "File name", kind: "text" },
  ],
  defaults: () => ({ action: "mute", speed: 2, at: 0, stillFormat: "png", name: "" }),
  visible: (key, p) => {
    if (key === "speed") return p.action === "speed";
    if (key === "at" || key === "stillFormat") return p.action === "still";
    return true;
  },
  kind: "job",
  async run(inputs, params, ctx) {
    const v = inputs.video as VideoValue;
    const action = String(params.action || "mute");
    const src = v.origin ?? v.audioSource;
    const srcName = src ? mediaName(src) : "video.mp4";
    const stem = cleanStem(params.name, cleanStem(srcName, "video"));

    // Still frame works even without native ffmpeg by encoding the decoded frame.
    if (action === "still") {
      const fmt = params.stillFormat === "jpeg" ? "jpeg" : "png";
      const ext = fmt === "jpeg" ? "jpg" : "png";
      const outName = `${stem}-frame.${ext}`;
      const tools = nativeTools();
      if (tools?.ffmpeg && src) {
        const inExt = safeExt(srcName, "mp4");
        const inFile = `in.${inExt}`;
        const outFile = `out.${ext}`;
        const at = Number(params.at) > 0 ? Number(params.at) : (v.range?.start ?? 0);
        const r = await tools.run("ffmpeg", stillFrameArgs(inFile, outFile, at), { [inFile]: await toolFile(src) }, {
          signal: ctx.signal,
          keep: true,
          onProgress: (f) => ctx.progress?.(f, "Grabbing frame"),
        });
        const out = r.files[outFile];
        if (r.code !== 0 || !out) throw new Error(`Couldn't grab frame: ${lastError(r.log)}`);
        return { file: toFileValue(out, outName, mimeForExt(ext)) };
      }
      // Browser fallback: encode the poster image directly.
      const img = frameImage(v.poster);
      const bytes = await encodeImage(img, fmt === "jpeg" ? "image/jpeg" : "image/png", 0.92);
      return { file: { kind: "file", name: outName, mime: mimeForExt(ext), data: fromBytes(bytes) } };
    }

    const tools = nativeTools();
    if (!tools?.ffmpeg) throw new Error("Quick video actions need the desktop app (native ffmpeg).");
    if (!src) throw new Error("Connect a video file directly for quick video actions.");

    const inExt = safeExt(srcName, "mp4");
    const inFile = `in.${inExt}`;
    const outExt = action === "mute" && ["mp4", "mov", "mkv", "webm"].includes(inExt) ? inExt : "mp4";
    const outFile = `out.${outExt}`;
    const hasAudio = !!v.audioSource;

    let args: string[];
    let suffix: string;
    let label: string;
    if (action === "mute") {
      args = muteVideoArgs(inFile, outFile);
      suffix = "muted";
      label = "Muting";
    } else if (action === "speed") {
      const sp = Math.max(0.25, Math.min(4, Number(params.speed) || 2));
      args = speedVideoArgs(inFile, outFile, sp, hasAudio);
      suffix = `${sp}x`;
      label = `Changing speed (${sp}×)`;
    } else if (action === "reverse") {
      if (v.duration > 120) throw new Error("Reverse buffers the whole clip in memory; trim it under 2 minutes first.");
      args = reverseVideoArgs(inFile, outFile, hasAudio);
      suffix = "reversed";
      label = "Reversing";
    } else {
      throw new Error(`Unknown action: ${action}`);
    }

    const r = await tools.run("ffmpeg", args, { [inFile]: await toolFile(src) }, {
      signal: ctx.signal,
      keep: true,
      onProgress: (f) => ctx.progress?.(f, label),
    });
    const out = r.files[outFile];
    if (r.code !== 0 || !out) throw new Error(`${label} failed: ${lastError(r.log)}`);
    return { file: toFileValue(out, `${stem}-${suffix}.${outExt}`, mimeForExt(outExt)) };
  },
};

export const videoMuxAudio: NodeDef = {
  type: "video.mux-audio",
  title: "Attach / swap audio",
  category: "video",
  description: "Replaces or mixes a video's audio track without re-encoding the video stream. Runs on Render.",
  inputs: [
    { key: "video", label: "Video", type: "video" },
    { key: "audio", label: "Audio", type: "audio" },
  ],
  outputs: [{ key: "file", label: "File", type: "file" }],
  params: [
    {
      key: "fit",
      label: "Length",
      kind: "select",
      options: [
        { value: "shortest", label: "Stop at the shorter one" },
        { value: "loop-audio", label: "Loop audio to match video" },
        { value: "keep-video", label: "Keep full length" },
      ],
    },
    {
      key: "mix",
      label: "Original sound",
      kind: "select",
      options: [
        { value: "replace", label: "Replace original sound" },
        { value: "mix", label: "Mix with original sound" },
      ],
    },
    { key: "name", label: "File name", kind: "text" },
  ],
  defaults: () => ({ fit: "shortest", mix: "replace", name: "" }),
  kind: "job",
  async run(inputs, params, ctx) {
    const v = inputs.video as VideoValue;
    const a = inputs.audio as AudioValue;
    const tools = nativeTools();
    if (!tools?.ffmpeg) throw new Error("Attach / swap audio needs the desktop app (native ffmpeg).");
    const src = v.origin;
    if (!src) throw new Error("Connect a video file directly to attach audio.");

    const vName = mediaName(src) || "video.mp4";
    const vExt = safeExt(vName, "mp4");
    const aExt = safeExt(a.name || "audio.mp3", "mp3");
    const inVideo = `video.${vExt}`;
    const inAudio = `audio.${aExt}`;
    const outFile = "out.mp4";
    const fit = (["shortest", "loop-audio", "keep-video"].includes(String(params.fit)) ? params.fit : "shortest") as
      | "shortest"
      | "loop-audio"
      | "keep-video";
    const mix = params.mix === "mix" ? "mix" : "replace";
    const args = muxAudioArgs(inVideo, inAudio, outFile, { fit, mix, videoHasAudio: !!v.audioSource });

    const r = await tools.run(
      "ffmpeg",
      args,
      { [inVideo]: await toolFile(src), [inAudio]: a.bytes },
      { signal: ctx.signal, keep: true, onProgress: (f) => ctx.progress?.(f, "Muxing audio") },
    );
    const out = r.files[outFile];
    if (r.code !== 0 || !out) throw new Error(`Couldn't attach audio: ${lastError(r.log)}`);
    const stem = cleanStem(params.name, cleanStem(vName, "video"));
    return { file: toFileValue(out, `${stem}-audio.mp4`, "video/mp4") };
  },
};
