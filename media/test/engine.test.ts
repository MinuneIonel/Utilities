import assert from "node:assert/strict";
import { test } from "node:test";
import { ffmpegArgs, parseProbe } from "../src/engine/ffmpeg-args.ts";
import { cropInTransformedSpace, kindOf, planGeometry, swapExt, type VideoJob } from "../src/engine/types.ts";

const baseJob: VideoJob = {
  rotate: 0,
  flipH: false,
  flipV: false,
  resize: { mode: "none" },
  container: "mp4",
  codec: "auto",
  rate: { mode: "quality", level: "medium" },
  fps: 0,
  audio: "keep",
  audioKbps: 128,
};

test("kindOf classifies images, videos, GIFs as video, and rejects SVG", () => {
  assert.equal(kindOf({ type: "image/png", name: "a.png" }), "image");
  assert.equal(kindOf({ type: "image/gif", name: "a.gif" }), "video");
  assert.equal(kindOf({ type: "video/mp4", name: "a.mp4" }), "video");
  assert.equal(kindOf({ type: "image/svg+xml", name: "a.svg" }), null);
  assert.equal(kindOf({ type: "", name: "icon.svg" }), null);
});

test("planGeometry keeps even crops inside odd or edge-aligned source bounds", () => {
  const g = planGeometry(101, 71, { crop: { x: 100, y: 70, width: 1, height: 1 }, rotate: 0, flipH: false, flipV: false, resize: { mode: "none" } }, true);
  assert.ok(g.crop.x + g.crop.width <= 101, `x=${g.crop.x} w=${g.crop.width}`);
  assert.ok(g.crop.y + g.crop.height <= 71, `y=${g.crop.y} h=${g.crop.height}`);
  assert.equal(g.crop.width % 2, 0);
  assert.equal(g.crop.height % 2, 0);
});

test("cropInTransformedSpace maps 90-degree rotated crops", () => {
  const g = planGeometry(200, 100, { crop: { x: 10, y: 20, width: 40, height: 30 }, rotate: 90, flipH: false, flipV: false, resize: { mode: "none" } });
  assert.deepEqual(cropInTransformedSpace(g, 200, 100), { x: 50, y: 10, width: 30, height: 40 });
});

test("parseProbe extracts upright dimensions, duration, audio and codec", () => {
  const log = [
    "  Duration: 00:01:02.50, start: 0.000000",
    "    Stream #0:0: Video: h264 (High), yuv420p, 1920x1080, 30 fps",
    "      displaymatrix: rotation of -90.00 degrees",
    "    Stream #0:1: Audio: aac, 48000 Hz, stereo",
  ].join("\n");
  assert.deepEqual(parseProbe(log), { width: 1080, height: 1920, duration: 62.5, hasAudio: true, codec: "h264" });
});

test("ffmpegArgs adds hvc1 tag for HEVC in MP4/MOV and avoids libvpx in MP4", () => {
  const info = { width: 1280, height: 720, duration: 10, hasAudio: true, codec: "h264" };
  const hevc = ffmpegArgs("in.mp4", "out.mp4", info, { ...baseJob, codec: "hevc" });
  assert.ok(hevc.includes("libx265"));
  assert.ok(hevc.includes("hvc1"));

  const mp4Vp9 = ffmpegArgs("in.mp4", "out.mp4", info, { ...baseJob, container: "mp4", codec: "vp9" });
  assert.ok(!mp4Vp9.includes("libvpx"), "MP4 must not emit libvpx/libopus");
  assert.ok(mp4Vp9.includes("libx264"));

  const webm = ffmpegArgs("in.mp4", "out.webm", info, { ...baseJob, container: "webm", codec: "vp9" });
  assert.ok(webm.includes("libvpx"));
  assert.ok(webm.includes("libopus"));
});

test("ffmpegArgs refuses stream copy into an incompatible container", () => {
  const h264 = { width: 640, height: 360, duration: 5, hasAudio: true, codec: "h264" };
  const toWebm = ffmpegArgs("in.mp4", "out.webm", h264, { ...baseJob, container: "webm", rate: { mode: "copy" } });
  assert.ok(!toWebm.includes("copy"));

  const toMp4 = ffmpegArgs("in.mp4", "out.mp4", h264, { ...baseJob, container: "mp4", rate: { mode: "copy" } });
  assert.ok(toMp4.includes("copy"));
});

test("ffmpegArgs does not subtract audio bitrate on silent video in target-size mode", () => {
  const silent = { width: 1280, height: 720, duration: 10, hasAudio: false, codec: "h264" };
  const loud = { ...silent, hasAudio: true };
  const job: VideoJob = { ...baseJob, rate: { mode: "size", megabytes: 5 }, audio: "keep", audioKbps: 256 };
  const bSilent = ffmpegArgs("in.mp4", "out.mp4", silent, job);
  const bLoud = ffmpegArgs("in.mp4", "out.mp4", loud, job);
  const rateOf = (a: string[]) => parseInt(a[a.indexOf("-b:v") + 1], 10);
  assert.ok(rateOf(bSilent) > rateOf(bLoud), `silent ${rateOf(bSilent)} should exceed loud ${rateOf(bLoud)}`);
});

test("swapExt replaces extension cleanly", () => {
  assert.equal(swapExt("clip.mov", "mp4"), "clip.mp4");
  assert.equal(swapExt("noext", "webp"), "noext.webp");
});
