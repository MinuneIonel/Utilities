import assert from "node:assert/strict";
import { test } from "node:test";
// @ts-expect-error plain JS module from the main process
import { isBareFile, isPublicHttpUrl, validateToolArgs } from "../electron/tool-policy.js";

test("isBareFile accepts plain filenames and rejects paths or traversal", () => {
  assert.equal(isBareFile("in.mp4"), true);
  assert.equal(isBareFile("playlist.txt"), true);
  assert.equal(isBareFile(""), false);
  assert.equal(isBareFile("."), false);
  assert.equal(isBareFile(".."), false);
  assert.equal(isBareFile("../etc/passwd"), false);
  assert.equal(isBareFile("/etc/passwd"), false);
  assert.equal(isBareFile("sub/out.mp4"), false);
  assert.equal(isBareFile("sub\\out.mp4"), false);
  assert.equal(isBareFile("a\nb.mp4"), false);
});

test("isPublicHttpUrl blocks loopback, private, link-local, metadata and non-http URLs", () => {
  assert.equal(isPublicHttpUrl("https://www.youtube.com/watch?v=aqz-KE-bpKQ"), true);
  assert.equal(isPublicHttpUrl("http://example.com/video.mp4"), true);
  assert.equal(isPublicHttpUrl("file:///etc/passwd"), false);
  assert.equal(isPublicHttpUrl("http://localhost:8080/secret"), false);
  assert.equal(isPublicHttpUrl("http://foo.localhost/"), false);
  assert.equal(isPublicHttpUrl("http://127.0.0.1/"), false);
  assert.equal(isPublicHttpUrl("http://169.254.169.254/latest/meta-data/"), false);
  assert.equal(isPublicHttpUrl("http://metadata.google.internal/"), false);
  assert.equal(isPublicHttpUrl("http://10.0.0.1/"), false);
  assert.equal(isPublicHttpUrl("http://192.168.1.1/"), false);
  assert.equal(isPublicHttpUrl("http://172.16.0.1/"), false);
  assert.equal(isPublicHttpUrl("http://[::1]/"), false);
  assert.equal(isPublicHttpUrl("http://[::ffff:127.0.0.1]/"), false);
});

test("validateToolArgs accepts legitimate sips, yt-dlp and ffmpeg commands", () => {
  assert.doesNotThrow(() =>
    validateToolArgs("sips", ["-s", "format", "jpeg", "-s", "formatOptions", "92", "in.heic", "--out", "out.jpg"]),
  );
  assert.doesNotThrow(() =>
    validateToolArgs("yt-dlp", [
      "--cookies-from-browser",
      "chrome",
      "--no-playlist",
      "--newline",
      "--no-mtime",
      "-f",
      "bv*+ba/b",
      "--merge-output-format",
      "mp4",
      "-o",
      "%(title).80B [%(id)s].%(ext)s",
      "--",
      "https://www.youtube.com/watch?v=aqz-KE-bpKQ",
    ]),
  );
  assert.doesNotThrow(() =>
    validateToolArgs("yt-dlp", [
      "--yes-playlist",
      "--flat-playlist",
      "--skip-download",
      "--ignore-errors",
      "--print-to-file",
      "%(id)s",
      "playlist.txt",
      "--",
      "https://www.youtube.com/playlist?list=PL123",
    ]),
  );
  assert.doesNotThrow(() => validateToolArgs("ffmpeg", ["-i", "in.png", "-f", "null", "-"]));
  assert.doesNotThrow(() =>
    validateToolArgs("ffmpeg", [
      "-hide_banner",
      "-y",
      "-f",
      "rawvideo",
      "-pix_fmt",
      "rgba",
      "-s",
      "640x480",
      "-framerate",
      "30",
      "-i",
      "pipe:0",
      "-c:v",
      "libx264",
      "-crf",
      "19",
      "-movflags",
      "+faststart",
      "out.mp4",
    ]),
  );
});

test("validateToolArgs blocks command execution, arbitrary paths and SSRF payloads", () => {
  assert.throws(() => validateToolArgs("yt-dlp", ["--exec", "touch /tmp/pwn", "--", "https://example.com"]), /Disallowed/);
  assert.throws(() => validateToolArgs("yt-dlp", ["--config-locations", "/tmp/cfg", "--", "https://example.com"]), /Disallowed/);
  assert.throws(() => validateToolArgs("yt-dlp", ["-P", "/tmp", "--", "https://example.com"]), /Disallowed/);
  assert.throws(() => validateToolArgs("yt-dlp", ["-o", "/tmp/evil.mp4", "--", "https://example.com"]), /Disallowed/);
  assert.throws(() => validateToolArgs("yt-dlp", ["--", "http://169.254.169.254/latest/meta-data/"]), /public/);
  assert.throws(() => validateToolArgs("ffmpeg", ["-i", "/etc/passwd", "-f", "null", "-"]), /job folder/);
  assert.throws(() => validateToolArgs("ffmpeg", ["-i", "http://127.0.0.1:8080/x", "out.mp4"]), /job folder/);
  assert.throws(() => validateToolArgs("ffmpeg", ["-i", "in.mp4", "/tmp/escape.mp4"]), /job folder/);
  assert.throws(() => validateToolArgs("ffmpeg", ["-i", "in.mp4", "-vf", "movie=/etc/passwd", "out.mp4"]), /filter/);
  assert.throws(() => validateToolArgs("sips", ["-s", "format", "jpeg", "-s", "formatOptions", "92", "/etc/passwd", "--out", "out.jpg"]), /Disallowed/);
});
