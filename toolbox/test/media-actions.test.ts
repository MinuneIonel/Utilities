import assert from "node:assert/strict";
import { test } from "node:test";
import { FORMAT_LIST } from "../../audio/src/engine/formats.ts";
import { validateToolArgs } from "../electron/tool-policy.js";
import { MediaCache, diskMedia } from "../src/nodes/source.ts";
import { checkReverseDuration, muteVideoArgs, muxAudioArgs, reverseVideoArgs, speedVideoArgs, stillValue } from "../src/nodes/video-quick-args.ts";
import type { VideoValue } from "../src/runtime/types.ts";

test("the native policy accepts every Audio Lab codec and bitrate", () => {
  for (const format of FORMAT_LIST) {
    for (const bitrate of [format.defaultBitrate, ...format.bitrates]) {
      validateToolArgs("ffmpeg", ["-i", "in.wav", ...format.codecArgs(bitrate), "out." + format.ext]);
    }
  }
  for (const level of ["-1", "13", "999", "8.0", "8x", "", "-i"]) {
    assert.throws(() => validateToolArgs("ffmpeg", ["-i", "in.wav", "-compression_level", level, "out.flac"]), /compression_level/);
  }
});

test("trimmed quick actions seek and limit only the first input and decode the cut", () => {
  const range = { start: 2.125, end: 5.125 };
  const mix = { fit: "shortest", mix: "mix", videoHasAudio: true } as const;
  for (const args of [
    muteVideoArgs("in.mp4", "out.mp4", range),
    reverseVideoArgs("in.mp4", "out.mp4", true, range),
    speedVideoArgs("in.mp4", "out.mp4", 2, true, range),
    muxAudioArgs("in.mp4", "audio.wav", "out.mp4", mix, range),
  ]) {
    validateToolArgs("ffmpeg", args);
    assert.deepEqual(args.slice(2, 8), ["-ss", "2.125000", "-t", "3.000000", "-i", "in.mp4"]);
    assert.equal(args[args.indexOf("-c:v") + 1], "libx264");
    assert.ok(!args.slice(8).includes("-ss"));
    if (args.includes("setpts=0.5*PTS")) assert.equal(args[args.lastIndexOf("-t") + 1], "1.500000");
    else assert.ok(!args.slice(8).includes("-t"));
  }
  assert.ok(muteVideoArgs("in.mp4", "out.mp4").includes("copy"));
  assert.ok(muxAudioArgs("in.mp4", "audio.wav", "out.mp4", mix).includes("copy"));
  checkReverseDuration(300, range);
  assert.throws(() => checkReverseDuration(3, { start: 1, end: 122 }), /2 minutes/);
  assert.throws(() => checkReverseDuration(121), /2 minutes/);
});

test("zero uses the poster and a typed time uses the processed clip even without seeking", async () => {
  let from: number | undefined;
  const video: VideoValue = {
    kind: "video", of: "text", width: 1, height: 1, duration: 3, fps: 1,
    range: { start: 2, end: 5 }, audioSource: new Blob(), poster: { kind: "text", text: "poster" },
    async *frames(_signal, opts) {
      from = opts?.from;
      for (let i = 0; i < 3; i++) yield { timestamp: i, duration: 1, value: { kind: "text", text: String(i) } };
    },
  };
  assert.equal(await stillValue(video, 0), video.poster);
  assert.equal(from, undefined);
  assert.deepEqual(await stillValue(video, 1.2), { kind: "text", text: "1" });
  assert.equal(from, 1.2);
  await assert.rejects(stillValue(video, 3), /inside/);
});

test("disk cache distinguishes replacements and ignores late deletion of old results", () => {
  const cache = new MediaCache<string>();
  const file = { ...diskMedia("/clips/a.mov", 100, "a.mov", "video/quicktime"), mtimeMs: 1 };
  const next = { ...file, mtimeMs: 2 };
  cache.set(file, "old");
  assert.equal(cache.get({ ...file }), "old");
  assert.equal(cache.get({ ...file, size: 101 }), undefined);
  assert.equal(cache.get(next), undefined);
  cache.set(next, "new");
  assert.equal(cache.get(file), undefined);
  cache.delete(file);
  assert.equal(cache.get(next), "new");
});
