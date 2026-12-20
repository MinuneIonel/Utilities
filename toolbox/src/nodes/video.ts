// Video nodes: a video file, a webcam, Encode video and Extract audio. Frames are
// decoded with Mediabunny (WebCodecs), which works in the graph worker; that code
// lives in video-codec.ts and loads on first use, so the window never parses it.
import { VIDEO_CONTAINERS, type VideoCodecChoice, type VideoContainer } from "../../../media/src/engine/types";
import type { AudioValue, EachValue, ImageValue, MediaFile, NodeDef, Value, VideoValue } from "../runtime/types";
import { asBytes } from "./bytes";
import { gridToImage } from "./ascii";
import { PRORES_LABEL, type ProresProfile } from "./ffmpeg-video";
import { PREVIEW_MAX } from "./file";
import { scaleImage } from "./image";
import { bytesOfDisk, isDisk, MediaCache, mediaName } from "./source";

/** Mediabunny, gifenc and Media Lab's video engine, loaded on first use. */
export const videoCodec = () => import("./video-codec");

export const videoInput: NodeDef = {
  type: "input.video",
  title: "Video file",
  category: "input",
  description:
    "A video dropped into Toolbox. Image nodes wired after it run on every frame; the preview shows the frame at the playhead. Start and End keep only part of it; at another Speed the sound is left out.",
  inputs: [],
  outputs: [{ key: "video", label: "Video", type: "video" }],
  params: [
    { key: "at", label: "Playhead", kind: "number", min: 0, max: 100, step: 0.5, time: true },
    { key: "start", label: "Start", kind: "time" },
    { key: "end", label: "End (0 = to the end)", kind: "time" },
    { key: "speed", label: "Speed ×", kind: "number", min: 0.25, max: 8, step: 0.25 },
  ],
  defaults: () => ({ assetId: "", name: "", at: 10, start: 0, end: 0, speed: 1 }),
  kind: "frame",
  cacheKey: (_p, ctx) => ctx.mode,
  previewParams: ["at"],
  timeline: { range: { start: "start", end: "end" } },
  async run(_inputs, params, ctx) {
    const blob = ctx.assets.get(String(params.assetId));
    if (!blob) throw new Error("Drop a video here");
    return { video: await (await videoCodec()).videoFromFile(blob, params, ctx) };
  },
};

export const VIDEOS_TYPE = "input.videos";

/**
 * Several videos chosen or dropped at once, for batch work: on Render everything after it runs once
 * per video (like a Folder of files set to Videos), and Save writes one file for each, named after it.
 * Works in the browser too, where there are no folders.
 */
export const videosInput: NodeDef = {
  type: VIDEOS_TYPE,
  title: "Several videos",
  category: "input",
  description:
    "Several videos at once, for batch work. The preview shows one of them; on Render everything after it runs once per video, and Save writes one file for each, named after it. Cancel keeps the ones already finished.",
  inputs: [],
  outputs: [{ key: "video", label: "Videos", type: "video" }],
  params: [{ key: "at", label: "Preview video", kind: "number", min: 1, max: 500, step: 1, pick: true }],
  defaults: () => ({ assetIds: [], names: [], at: 1 }),
  facts: (p) => (Array.isArray(p.names) && p.names.length ? { items: p.names.map((n, i) => String(n || `video-${i + 1}`)) } : undefined),
  kind: "frame",
  each: () => true,
  cacheKey: (_p, ctx) => ctx.mode,
  previewParams: ["at"],
  async run(_inputs, params, ctx) {
    const ids = Array.isArray(params.assetIds) ? params.assetIds.map(String) : [];
    const names = Array.isArray(params.names) ? params.names.map(String) : [];
    const found = ids.map((id, i) => ({ id, blob: ctx.assets.get(id), name: names[i] || `video-${i + 1}` })).filter((x): x is { id: string; blob: Blob; name: string } => !!x.blob);
    if (!found.length) throw new Error("Choose or drop videos");
    const about = `${found.length} video${found.length === 1 ? "" : "s"}`;
    const codec = await videoCodec();
    if (ctx.mode === "preview") {
      const i = Math.min(found.length, Math.max(1, Math.floor(Number(params.at) || 1))) - 1;
      return { video: { ...(await codec.videoFromFile(found[i].blob, videoInput.defaults(), ctx)), about } };
    }
    const each: EachValue = {
      kind: "each",
      of: "video",
      about,
      items: found.map((f) => ({ id: f.id, name: f.name, load: async () => codec.videoFromFile(f.blob, videoInput.defaults(), ctx) })),
    };
    return { video: each };
  },
};

export const webcam: NodeDef = {
  type: "input.webcam",
  title: "Webcam",
  category: "input",
  description: "A camera, live: the Mac's own, a USB one, or your iPhone. Render records until you press Stop, running every frame through the nodes after it. Encode video adds the microphone's sound.",
  inputs: [],
  outputs: [{ key: "video", label: "Video", type: "video" }],
  params: [
    { key: "camera", label: "Camera", kind: "camera" },
    {
      key: "resolution",
      label: "Resolution",
      kind: "select",
      options: [
        { value: "640x480", label: "640 × 480" },
        { value: "1280x720", label: "1280 × 720" },
        { value: "1920x1080", label: "1920 × 1080" },
      ],
    },
    { key: "mirror", label: "Mirror", kind: "toggle" },
    { key: "sound", label: "Record sound", kind: "toggle" },
    { key: "mic", label: "Microphone", kind: "microphone" },
  ],
  defaults: () => ({ camera: "", resolution: "1280x720", mirror: true, sound: true, mic: "" }),
  visible: (key, p) => key !== "mic" || p.sound !== false,
  kind: "frame",
  live: true,
  // Each new camera frame is a new input.
  cacheKey: (_p, ctx) => `${ctx.mode}:${ctx.cameras?.get(ctx.nodeId ?? "")?.version ?? 0}`,
  async run(_inputs, _params, ctx) {
    const feed = ctx.cameras?.get(ctx.nodeId ?? "");
    const latest = feed?.latest;
    if (!feed || !latest) throw new Error(feed?.problem ?? "Waiting for the camera…");
    const sound = ctx.mode === "render" ? feed.sound : undefined;
    const s = Math.min(1, PREVIEW_MAX / Math.max(latest.width, latest.height));
    const poster =
      ctx.mode === "preview" && s < 1 ? { ...scaleImage(latest, Math.round(latest.width * s), Math.round(latest.height * s), true), scale: s } : latest;
    const video: VideoValue = {
      kind: "video",
      of: "image",
      width: latest.width,
      height: latest.height,
      duration: 0,
      fps: 30,
      poster,
      frames: (signal, opts) => feed.record(signal, opts?.live),
      soundLater: sound && (() => sound),
    };
    return { video };
  },
};

/** A frame as an image, whatever the frames are. */
export function frameImage(v: Value): ImageValue {
  if (v.kind === "image") return v;
  if (v.kind === "grid") return gridToImage(v);
  throw new Error(`Can't encode ${v.kind} frames as video`);
}

export const CODEC_LABEL: Record<VideoCodecChoice, string> = {
  auto: "Auto (best for the format)",
  avc: "H.264",
  hevc: "H.265 / HEVC",
  vp9: "VP9",
  av1: "AV1",
  vp8: "VP8",
};

export const videoEncode: NodeDef = {
  type: "video.encode",
  title: "Encode video",
  category: "video",
  description: "Writes a video (MP4, WebM, MOV, MKV) or an animated GIF on Render, streaming frame by frame. Codec (ProRes, HEVC) and frame rate are under Advanced. Feed it to Save.",
  inputs: [{ key: "video", label: "Video", type: "video" }],
  outputs: [{ key: "file", label: "File", type: "file" }],
  params: [
    {
      key: "container",
      label: "Format",
      kind: "select",
      options: (Object.keys(VIDEO_CONTAINERS) as VideoContainer[]).map((c) => ({ value: c, label: VIDEO_CONTAINERS[c].label })),
    },
    {
      key: "codec",
      label: "Codec",
      kind: "select",
      advanced: true,
      options: [
        ...(Object.keys(CODEC_LABEL) as VideoCodecChoice[]).map((c) => ({ value: c, label: CODEC_LABEL[c] })),
        { value: "prores", label: "ProRes (MOV, desktop app)" },
      ],
    },
    {
      key: "prores",
      label: "ProRes flavour",
      kind: "select",
      advanced: true,
      options: (Object.keys(PRORES_LABEL) as ProresProfile[]).map((p) => ({ value: p, label: PRORES_LABEL[p] })),
    },
    {
      key: "quality",
      label: "Quality",
      kind: "select",
      options: [
        { value: "very-low", label: "Very low" },
        { value: "low", label: "Low" },
        { value: "medium", label: "Medium" },
        { value: "high", label: "High" },
        { value: "very-high", label: "Very high" },
      ],
    },
    { key: "fps", label: "Frame rate (0 = source)", kind: "number", min: 0, max: 60, step: 1, advanced: true },
    { key: "audio", label: "Keep sound", kind: "toggle" },
    { key: "name", label: "File name", kind: "text" },
  ],
  defaults: () => ({ container: "mp4", codec: "auto", prores: "hq", quality: "high", fps: 0, audio: true, name: "video" }),
  visible: (key, p) => {
    if (key === "prores") return p.codec === "prores" && p.container !== "gif";
    // ProRes flavours are fixed bitrates, so Quality doesn't apply.
    if (key === "quality") return p.container !== "gif" && p.codec !== "prores";
    return !(key === "audio" || key === "codec") || p.container !== "gif";
  },
  kind: "job",
  async run(inputs, params, ctx) {
    return (await videoCodec()).encodeVideo(inputs.video as VideoValue, params, ctx);
  },
};

export const extractAudio: NodeDef = {
  type: "video.extract-audio",
  title: "Extract audio",
  category: "audio",
  description: "The sound of a video, for the audio nodes. Still there after image nodes have changed the frames.",
  inputs: [{ key: "video", label: "Video", type: "video" }],
  outputs: [{ key: "audio", label: "Audio", type: "audio" }],
  params: [],
  defaults: () => ({}),
  kind: "frame",
  async run(inputs) {
    const v = inputs.video as VideoValue;
    if (!v.audioSource) throw new Error("This video has no sound");
    return { audio: await soundOf(v.audioSource, v.duration || undefined, v.range) };
  },
};

const sounds = new MediaCache<Map<string, Promise<AudioValue>>>();
/**
 * A file's sound (or the `range` of it) as an audio value, made once per file and range.
 * Moving a video's playhead re-runs everything after it; handing back the same bytes lets
 * the waveform (which decodes the whole track) come from its cache instead.
 */
export function soundOf(blob: MediaFile, duration?: number, range?: { start: number; end: number }): Promise<AudioValue> {
  let byRange = sounds.get(blob);
  if (!byRange) sounds.set(blob, (byRange = new Map()));
  const key = range ? `${range.start}-${range.end}` : "";
  let p = byRange.get(key);
  if (!p) {
    p = videoCodec()
      .then((c) => c.soundTrack(blob, range))
      .catch(async (e: Error) => {
        if (range || /no sound/.test(e.message)) throw e;
        // A sound the copier can't handle still reaches ffmpeg, in the whole file.
        // (A file on disk is read only when it fits in memory.)
        const bytes = isDisk(blob) ? await asBytes(bytesOfDisk(blob)) : new Uint8Array(await blob.arrayBuffer());
        return { kind: "audio" as const, name: mediaName(blob) || "video.mp4", mime: blob.type || "video/mp4", bytes, duration };
      });
    byRange.set(key, p);
    p.catch(() => byRange.delete(key));
  }
  return p;
}
