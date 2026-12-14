// Pure ffmpeg argument builders for Quick Video Actions, Mux Audio, and Metadata Stripping.
// Tested directly against electron/tool-policy.js in Node unit tests.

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

export function muteVideoArgs(inName: string, outName: string): string[] {
  return ["-hide_banner", "-y", "-i", inName, "-c:v", "copy", "-an", "-movflags", "+faststart", outName];
}

export function speedVideoArgs(inName: string, outName: string, speed: number, hasAudio: boolean): string[] {
  const s = Math.max(0.25, Math.min(4, Number.isFinite(speed) ? speed : 2));
  const pts = Number((1 / s).toFixed(6));
  const args = ["-hide_banner", "-y", "-i", inName, "-vf", `setpts=${pts}*PTS`];
  if (hasAudio) {
    args.push("-af", atempoChain(s), "-c:a", "aac", "-b:a", "160k");
  } else {
    args.push("-an");
  }
  args.push("-c:v", "libx264", "-crf", "20", "-pix_fmt", "yuv420p", "-movflags", "+faststart", outName);
  return args;
}

export function reverseVideoArgs(inName: string, outName: string, hasAudio: boolean): string[] {
  const args = ["-hide_banner", "-y", "-i", inName, "-vf", "reverse"];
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
): string[] {
  const args = ["-hide_banner", "-y", "-i", videoName];
  if (opts.fit === "loop-audio") args.push("-stream_loop", "-1");
  args.push("-i", audioName);

  if (opts.mix === "mix" && opts.videoHasAudio) {
    args.push("-filter_complex", "[0:a][1:a]amix=inputs=2:duration=first:dropout_transition=2[aout]", "-map", "0:v:0", "-map", "[aout]");
  } else {
    args.push("-map", "0:v:0", "-map", "1:a:0");
  }

  args.push("-c:v", "copy", "-c:a", "aac", "-b:a", "192k");
  if (opts.fit === "shortest" || opts.fit === "loop-audio") args.push("-shortest");
  args.push("-movflags", "+faststart", outName);
  return args;
}

export function stripMediaMetadataArgs(inName: string, outName: string): string[] {
  return ["-hide_banner", "-y", "-i", inName, "-map", "0", "-map_metadata", "-1", "-c", "copy", outName];
}
