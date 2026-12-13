// Pure ffmpeg argument builder and probe log parser. Kept separate from ffmpeg.wasm
// loading (which uses Vite ?url imports) so Node unit tests can import it directly.

import { planGeometry, type VideoContainer, type VideoJob } from "./types.ts";

export interface ProbeResult {
  width: number;
  height: number;
  duration: number;
  hasAudio: boolean;
  codec?: string;
}

export function parseProbe(log: string): ProbeResult | null {
  const v = log.match(/Stream #\d+:\d+.*?: Video: ([a-z0-9_]+).*?, (\d{2,5})x(\d{2,5})/);
  if (!v) return null;
  let width = +v[2];
  let height = +v[3];
  // ffmpeg rotates phone videos upright on decode, so report the upright size.
  const rot = log.match(/rotation of (-?[\d.]+) degrees/) ?? log.match(/rotate\s*:\s*(-?\d+)/);
  if (rot && Math.abs(Math.round(+rot[1])) % 180 === 90) [width, height] = [height, width];
  const d = log.match(/Duration: (\d+):(\d+):([\d.]+)/);
  const duration = d ? +d[1] * 3600 + +d[2] * 60 + +d[3] : 0;
  return { width, height, duration, hasAudio: /Stream #\d+:\d+.*?: Audio:/.test(log), codec: v[1] };
}

const CRF_X264 = { "very-high": 18, high: 21, medium: 24, low: 28, "very-low": 33 } as const;
// libvpx-vp9 crashes in the single-thread ffmpeg.wasm build, so WebM falls back to VP8.
const CRF_VP8 = { "very-high": 8, high: 14, medium: 22, low: 30, "very-low": 40 } as const;

const COPY_COMPAT: Record<Exclude<VideoContainer, "gif">, Set<string>> = {
  mp4: new Set(["h264", "avc", "avc1", "hevc", "h265", "hvc1", "av1", "av01", "vp9", "mpeg4"]),
  mov: new Set(["h264", "avc", "avc1", "hevc", "h265", "hvc1", "prores", "mpeg4"]),
  webm: new Set(["vp8", "vp9", "av1", "av01"]),
  mkv: new Set(["h264", "avc", "avc1", "hevc", "h265", "hvc1", "vp8", "vp9", "av1", "av01", "mpeg4", "prores"]),
};

function canCopyCodec(codec: string | undefined, container: Exclude<VideoContainer, "gif">): boolean {
  if (!codec) return container === "mkv";
  return COPY_COMPAT[container].has(codec.toLowerCase());
}

/** Builds the ffmpeg arguments for a job. Exported for testing. */
export function ffmpegArgs(inName: string, outName: string, info: ProbeResult, job: VideoJob): string[] {
  const gif = job.container === "gif";
  const g = planGeometry(info.width, info.height, job, !gif);
  const filters: string[] = [];
  if (g.crop.x || g.crop.y || g.crop.width !== info.width || g.crop.height !== info.height) {
    filters.push(`crop=${g.crop.width}:${g.crop.height}:${g.crop.x}:${g.crop.y}`);
  }
  if (g.rotate === 90) filters.push("transpose=1");
  if (g.rotate === 180) filters.push("hflip,vflip");
  if (g.rotate === 270) filters.push("transpose=2");
  if (g.flipH) filters.push("hflip");
  if (g.flipV) filters.push("vflip");
  const sideways = g.rotate === 90 || g.rotate === 270;
  const rw = sideways ? g.crop.height : g.crop.width;
  const rh = sideways ? g.crop.width : g.crop.height;
  if (g.width !== rw || g.height !== rh) filters.push(`scale=${g.width}:${g.height}:flags=lanczos`);
  const fps = job.fps > 0 ? job.fps : gif ? 15 : 0;
  if (fps) filters.push(`fps=${fps}`);

  const args = ["-hide_banner", "-y"];
  if (job.trim) args.push("-ss", job.trim.start.toFixed(3));
  args.push("-i", inName);
  if (job.trim) args.push("-t", (job.trim.end - job.trim.start).toFixed(3));

  if (gif) {
    const chain = filters.length ? filters.join(",") + "," : "";
    args.push("-filter_complex", `[0:v]${chain}split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=sierra2_4a`, "-loop", "0", "-an", outName);
    return args;
  }

  const container = job.container as Exclude<VideoContainer, "gif">;
  const copy = job.rate.mode === "copy" && filters.length === 0 && canCopyCodec(info.codec, container);
  if (filters.length) args.push("-vf", filters.join(","));
  const vp = job.container === "webm" || (job.container === "mkv" && (job.codec === "vp9" || job.codec === "vp8"));
  const seconds = job.trim ? job.trim.end - job.trim.start : info.duration;
  const audioBits = info.hasAudio && job.audio === "keep" ? job.audioKbps * 1000 : 0;
  const bitrate =
    job.rate.mode === "bitrate" ? job.rate.kbps * 1000
    : job.rate.mode === "size" && seconds > 0 ? Math.max(50_000, Math.floor((job.rate.megabytes * 8_000_000 * 0.93) / seconds - audioBits))
    : 0;
  const level = job.rate.mode === "quality" ? job.rate.level : "medium";

  if (copy) args.push("-c:v", "copy");
  else if (vp) {
    args.push("-c:v", "libvpx", "-deadline", "realtime", "-cpu-used", "8", "-auto-alt-ref", "0");
    if (bitrate) args.push("-b:v", `${Math.round(bitrate / 1000)}k`);
    else args.push("-crf", String(CRF_VP8[level]), "-b:v", "8M");
  } else {
    const hevc = job.codec === "hevc";
    args.push("-c:v", hevc ? "libx265" : "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p");
    if (hevc && (job.container === "mp4" || job.container === "mov")) args.push("-tag:v", "hvc1");
    if (bitrate) args.push("-b:v", `${Math.round(bitrate / 1000)}k`, "-maxrate", `${Math.round((bitrate * 1.5) / 1000)}k`, "-bufsize", `${Math.round((bitrate * 2) / 1000)}k`);
    else args.push("-crf", String(CRF_X264[level]));
    if (job.container === "mp4" || job.container === "mov") args.push("-movflags", "+faststart");
  }

  if (job.audio === "remove" || !info.hasAudio) args.push("-an");
  else if (copy) args.push("-c:a", "copy");
  else args.push("-c:a", vp ? "libopus" : "aac", "-b:a", `${job.audioKbps}k`);
  args.push(outName);
  return args;
}
