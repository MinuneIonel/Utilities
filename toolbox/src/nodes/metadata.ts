// Media Info / EXIF Inspector and Lossless Metadata Stripper nodes.
import type { AudioValue, FileValue, ImageValue, NodeDef, TextValue, VideoValue } from "../runtime/types";
import { fromBytes, fromDisk } from "./bytes.ts";
import { encodeImage } from "./image.ts";
import { formatMetadataReport, inspectImageBytes, stripImageMetadata } from "./metadata-core.ts";
import { mediaName } from "./source.ts";
import { stripMediaMetadataArgs } from "./video-quick-args.ts";

const cleanStem = (name: string, fallback: string) =>
  name
    .replace(/\.[^.]+$/, "")
    .replace(/[\\/:*?"<>|]+/g, "-")
    .trim() || fallback;

const extOf = (name: string, fallback: string) => /\.([a-z0-9]{2,5})$/i.exec(name)?.[1]?.toLowerCase() ?? fallback;

export const mediaInspect: NodeDef = {
  type: "media.inspect",
  title: "Inspect metadata",
  category: "image",
  description: "Reads EXIF, camera, GPS warnings, color profile, and stream details from an image, video, or audio file.",
  inputs: [
    { key: "image", label: "Image", type: "image", optional: true },
    { key: "video", label: "Video", type: "video", optional: true },
    { key: "audio", label: "Audio", type: "audio", optional: true },
  ],
  outputs: [{ key: "report", label: "Report", type: "text" }],
  params: [
    {
      key: "format",
      label: "Report format",
      kind: "select",
      options: [
        { value: "text", label: "Readable summary" },
        { value: "json", label: "JSON" },
      ],
    },
  ],
  defaults: () => ({ format: "text" }),
  kind: "frame",
  async run(inputs, params) {
    const fmt = params.format === "json" ? "json" : "text";
    const img = inputs.image as ImageValue | undefined;
    const vid = inputs.video as VideoValue | undefined;
    const aud = inputs.audio as AudioValue | undefined;

    if (img) {
      if (img.origin) {
        const bytes = new Uint8Array(await img.origin.arrayBuffer());
        const report = inspectImageBytes(bytes, img.name || (img.origin as File).name);
        if (!report.width) report.width = Math.round(img.width / (img.scale ?? 1));
        if (!report.height) report.height = Math.round(img.height / (img.scale ?? 1));
        const text: TextValue = {
          kind: "text",
          text: formatMetadataReport(report, fmt),
          format: fmt === "json" ? "json" : "plain",
          name: "metadata-report",
        };
        return { report: text };
      }
      const summary = {
        format: "image",
        width: Math.round(img.width / (img.scale ?? 1)),
        height: Math.round(img.height / (img.scale ?? 1)),
        note: "Processed image (no raw EXIF header attached)",
      };
      return {
        report: {
          kind: "text",
          text: fmt === "json" ? JSON.stringify(summary, null, 2) : `Image: ${summary.width} × ${summary.height}\n${summary.note}`,
          format: fmt === "json" ? "json" : "plain",
          name: "metadata-report",
        },
      };
    }

    if (vid) {
      const name = vid.origin ? mediaName(vid.origin) : "video";
      const size = vid.origin ? ("size" in vid.origin ? vid.origin.size : 0) : 0;
      const info = {
        kind: "video",
        name,
        bytes: size,
        width: vid.width,
        height: vid.height,
        duration: Number(vid.duration.toFixed(2)),
        fps: Number(vid.fps.toFixed(2)),
        hasAudio: !!vid.audioSource,
      };
      const text =
        fmt === "json"
          ? JSON.stringify(info, null, 2)
          : [
              `File: ${name}`,
              `Type: VIDEO · ${size ? `${(size / 1048576).toFixed(2)} MB` : ""}`,
              `Dimensions: ${vid.width} × ${vid.height} · ${info.fps} fps`,
              `Duration: ${info.duration}s`,
              `Audio track: ${info.hasAudio ? "Present" : "None"}`,
            ].join("\n");
      return { report: { kind: "text", text, format: fmt === "json" ? "json" : "plain", name: "metadata-report" } };
    }

    if (aud) {
      const info = {
        kind: "audio",
        name: aud.name,
        mime: aud.mime,
        bytes: aud.bytes.byteLength,
        duration: aud.duration ? Number(aud.duration.toFixed(2)) : undefined,
      };
      const text =
        fmt === "json"
          ? JSON.stringify(info, null, 2)
          : [
              `File: ${aud.name}`,
              `Type: AUDIO (${aud.mime || "unknown"}) · ${(aud.bytes.byteLength / 1024).toFixed(1)} KB`,
              aud.duration ? `Duration: ${aud.duration.toFixed(2)}s` : "",
            ]
              .filter(Boolean)
              .join("\n");
      return { report: { kind: "text", text, format: fmt === "json" ? "json" : "plain", name: "metadata-report" } };
    }

    throw new Error("Connect an image, video, or audio file to inspect metadata");
  },
};

export const mediaStripMetadata: NodeDef = {
  type: "media.strip-metadata",
  title: "Strip metadata",
  category: "image",
  description: "Removes private metadata without recompressing JPEG, PNG, video or audio. Keeps JPEG orientation. Runs on Render.",
  inputs: [
    { key: "image", label: "Image", type: "image", optional: true },
    { key: "video", label: "Video", type: "video", optional: true },
    { key: "audio", label: "Audio", type: "audio", optional: true },
  ],
  outputs: [{ key: "file", label: "Clean file", type: "file" }],
  params: [{ key: "name", label: "File name", kind: "text" }],
  defaults: () => ({ name: "" }),
  kind: "job",
  perItem: true,
  async run(inputs, params, ctx) {
    const img = inputs.image as ImageValue | undefined;
    const vid = inputs.video as VideoValue | undefined;
    const aud = inputs.audio as AudioValue | undefined;

    if (img) {
      const origName = img.name || (img.origin as File | undefined)?.name || "image.png";
      const stem = String(params.name || "").trim() || `${cleanStem(origName, "image")}-clean`;
      if (img.origin) {
        const raw = new Uint8Array(await img.origin.arrayBuffer());
        const res = stripImageMetadata(raw);
        if (res.lossless) {
          const ext = raw[0] === 0xff ? (/\.jpeg$/i.test(origName) ? "jpeg" : "jpg") : "png";
          const mime = ext === "png" ? "image/png" : "image/jpeg";
          return { file: { kind: "file", name: `${stem}.${ext}`, mime, data: fromBytes(res.bytes) } };
        }
      }
      // Fallback for WebP/HEIC/processed images: re-encode clean PNG (no EXIF headers).
      const png = await encodeImage(img, "image/png", 1);
      return { file: { kind: "file", name: `${stem}.png`, mime: "image/png", data: fromBytes(png) } };
    }

    const { lastError, nativeTools, toolFile } = await import("./native");
    const tools = nativeTools();
    if (!tools?.ffmpeg) throw new Error("Stripping video or audio metadata needs the desktop app (native ffmpeg).");

    if (vid) {
      const src = vid.origin;
      if (!src) throw new Error("Connect a video file directly to strip metadata.");
      const origName = mediaName(src) || "video.mp4";
      const ext = extOf(origName, "mp4");
      const inFile = `in.${ext}`;
      const outFile = `out.${ext}`;
      const r = await tools.run("ffmpeg", stripMediaMetadataArgs(inFile, outFile), { [inFile]: await toolFile(src) }, {
        signal: ctx.signal,
        keep: true,
        onProgress: (f) => ctx.progress?.(f, "Stripping metadata"),
      });
      const out = r.files[outFile];
      if (r.code !== 0 || !out) throw new Error(`Couldn't strip metadata: ${lastError(r.log)}`);
      const stem = String(params.name || "").trim() || `${cleanStem(origName, "video")}-clean`;
      const data = out instanceof Uint8Array ? fromBytes(out) : fromDisk(out.path, out.size);
      const file: FileValue = { kind: "file", name: `${stem}.${ext}`, mime: `video/${ext === "mov" ? "quicktime" : ext}`, data };
      return { file };
    }

    if (aud) {
      const origName = aud.name || "audio.mp3";
      const ext = extOf(origName, "mp3");
      const inFile = `in.${ext}`;
      const outFile = `out.${ext}`;
      const r = await tools.run("ffmpeg", stripMediaMetadataArgs(inFile, outFile), { [inFile]: aud.bytes }, {
        signal: ctx.signal,
        keep: true,
        onProgress: (f) => ctx.progress?.(f, "Stripping metadata"),
      });
      const out = r.files[outFile];
      if (r.code !== 0 || !out) throw new Error(`Couldn't strip metadata: ${lastError(r.log)}`);
      const stem = String(params.name || "").trim() || `${cleanStem(origName, "audio")}-clean`;
      const data = out instanceof Uint8Array ? fromBytes(out) : fromDisk(out.path, out.size);
      return { file: { kind: "file", name: `${stem}.${ext}`, mime: aud.mime || "audio/mpeg", data } };
    }

    throw new Error("Connect an image, video, or audio file to strip metadata");
  },
};
