// Pure ffmpeg argument builders for Quick Video Actions, Mux Audio, and Metadata Stripping.
// Tested directly against electron/tool-policy.js in Node unit tests.
import type { Value, VideoValue } from "../runtime/types";
import type { TimeRange } from "./ffmpeg-video";

/** Input options apply only to the clip, never to a replacement soundtrack. */
function videoInput(name: string, range?: TimeRange): string[] {
  const cut = range ? ["-ss", range.start.toFixed(6), "-t", (range.end - range.start).toFixed(6)] : [];
  return ["-hide_banner", "-y", ...cut, "-i", name];
}

/** A copied stream can start at an earlier keyframe. Decode exact cuts. */
const pictureArgs = (range?: TimeRange) =>
  range ? ["-c:v", "libx264", "-crf", "16", "-pix_fmt", "yuv420p"] : ["-c:v", "copy"];

/** Time is in the trimmed, retimed clip. Shared readers may ignore the seek hint. */
export async function stillValue(v: VideoValue, at: number, signal?: AbortSignal): Promise<Value> {
  if (!(at > 0)) return v.poster;
  if (v.duration && at >= v.duration) throw new Error("Choose a time inside the clip");
  let value: Value | undefined;
  for await (const f of v.frames(signal, { from: at })) {
    if (f.timestamp > at) return value ?? f.value;
    value = f.value;
    if (f.timestamp + f.duration > at) break;
  }
  if (signal?.aborted) throw new Error("Cancelled");
  if (!value) throw new Error("No frame at this time");
  return value;
}

export function checkReverseDuration(duration: number, range?: TimeRange) {
  const seconds = range ? range.end - range.start : duration;
  if (!(seconds > 0 && seconds <= 120)) throw new Error("Reverse needs a clip up to 2 minutes long. Trim it first.");
}

/** Builds a chained ffmpeg `atempo` filter string for any speed factor in [0.25, 4]. */
export function atempoChain(speed: number): string {
  const s = Math.max(0.25, Math.min(4, Number.isFinite(speed) ? speed : 1));
  const parts: string[] = [];
  let rem = s;
  while (rem > 2.001) {
    parts.push("atempo=2");
    rem /= 2;
  }
  while (rem < 0.499) {
    parts.push("atempo=0.5");
    rem /= 0.5;
  }
  parts.push(`atempo=${Number(rem.toFixed(4))}`);
  return parts.join(",");
}

export function muteVideoArgs(inName: string, outName: string, range?: TimeRange): string[] {
  return [...videoInput(inName, range), ...pictureArgs(range), "-an", "-movflags", "+faststart", outName];
}

export function speedVideoArgs(inName: string, outName: string, speed: number, hasAudio: boolean, range?: TimeRange): string[] {
  const s = Math.max(0.25, Math.min(4, Number.isFinite(speed) ? speed : 2));
  const pts = Number((1 / s).toFixed(6));
  const args = [...videoInput(inName, range), "-vf", `setpts=${pts}*PTS`];
  if (hasAudio) {
    args.push("-af", atempoChain(s), "-c:a", "aac", "-b:a", "160k");
  } else {
    args.push("-an");
  }
  // ffmpeg may keep extra frames when several timestamps land on the same tick.
  if (range) args.push("-t", ((range.end - range.start) / s).toFixed(6));
  args.push("-c:v", "libx264", "-crf", "20", "-pix_fmt", "yuv420p", "-movflags", "+faststart", outName);
  return args;
}

export function reverseVideoArgs(inName: string, outName: string, hasAudio: boolean, range?: TimeRange): string[] {
  const args = [...videoInput(inName, range), "-vf", "reverse"];
  if (hasAudio) {
    args.push("-af", "areverse", "-c:a", "aac", "-b:a", "160k");
  } else {
    args.push("-an");
  }
  args.push("-c:v", "libx264", "-crf", "20", "-pix_fmt", "yuv420p", "-movflags", "+faststart", outName);
  return args;
}

export function stillFrameArgs(inName: string, outName: string, atSeconds: number): string[] {
  const t = Math.max(0, Number.isFinite(atSeconds) ? atSeconds : 0);
  const args = ["-hide_banner", "-y", "-ss", String(Number(t.toFixed(3))), "-i", inName, "-frames:v", "1"];
  if (/\.jpe?g$/i.test(outName)) args.push("-q:v", "2");
  args.push(outName);
  return args;
}

export function muxAudioArgs(
  videoName: string,
  audioName: string,
  outName: string,
  opts: { fit: "shortest" | "loop-audio" | "keep-video"; mix: "replace" | "mix"; videoHasAudio: boolean },
  range?: TimeRange,
): string[] {
  const args = videoInput(videoName, range);
  if (opts.fit === "loop-audio") args.push("-stream_loop", "-1");
  args.push("-i", audioName);

  if (opts.mix === "mix" && opts.videoHasAudio) {
    args.push("-filter_complex", "[0:a][1:a]amix=inputs=2:duration=first:dropout_transition=2[aout]", "-map", "0:v:0", "-map", "[aout]");
  } else {
    args.push("-map", "0:v:0", "-map", "1:a:0");
  }

  args.push(...pictureArgs(range), "-c:a", "aac", "-b:a", "192k");
  if (opts.fit === "shortest" || opts.fit === "loop-audio") args.push("-shortest");
  args.push("-movflags", "+faststart", outName);
  return args;
}

export function stripMediaMetadataArgs(inName: string, outName: string): string[] {
  return ["-hide_banner", "-y", "-i", inName, "-map", "0", "-map_metadata", "-1", "-c", "copy", outName];
}
