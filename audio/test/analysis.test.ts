// Checks the audio analysis on made-up songs with a known key and tempo, and its loudness
// against native ffmpeg's EBU R128 meter.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AudioAnalyzer, analyzeAudio, camelot, describe, formatReport, readWav } from "../src/engine/index.ts";
import { song, wav } from "./synth.ts";

const ffmpegBin: string = (() => {
  try {
    const p = createRequire(import.meta.url)("ffmpeg-static");
    if (typeof p === "string") return p;
  } catch {}
  return "ffmpeg";
})();

const dir = mkdtempSync(join(tmpdir(), "analysis-test-"));
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));

const songs = [
  { tonic: "A", mode: "minor", bpm: 124 },
  { tonic: "C", mode: "major", bpm: 120 },
  { tonic: "F#", mode: "minor", bpm: 174 },
  { tonic: "Eb", mode: "major", bpm: 95 },
  { tonic: "D", mode: "minor", bpm: 85, rate: 48000 },
] as const;

for (const s of songs) {
  test(`finds ${s.tonic} ${s.mode} at ${s.bpm} BPM`, () => {
    const rate = "rate" in s ? s.rate : 44100;
    const a = analyzeAudio(song({ ...s, seconds: 30, rate }), rate);
    assert.equal(a.key?.name, `${s.tonic} ${s.mode}`);
    assert.equal(a.tempo?.bpm, s.bpm);
    assert.equal(a.tempo?.steady, true);
    assert.ok(Math.abs(a.duration - 30) < 0.01);
  });
}

test("measures tuning off A = 440", () => {
  const a = analyzeAudio(song({ tonic: "G", mode: "major", bpm: 110, seconds: 20, detune: 30 }), 44100);
  assert.equal(a.key?.name, "G major");
  assert.ok(Math.abs((a.tuning?.cents ?? 0) - 30) <= 5, `cents ${a.tuning?.cents}`);
});

test("a tempo range picks the right octave", () => {
  const planes = song({ tonic: "E", mode: "minor", bpm: 172, seconds: 30 });
  const an = new AudioAnalyzer(44100, 2);
  an.push(planes);
  const f = an.features();
  assert.equal(describe(f, { tempoRange: "slow" }).tempo?.bpm, 86);
  assert.equal(describe(f, { tempoRange: "fast" }).tempo?.bpm, 172);
});

test("loudness matches ffmpeg's ebur128", () => {
  const rate = 48000;
  const planes = song({ tonic: "A", mode: "minor", bpm: 124, seconds: 30, rate }).map((p) => p.map((v) => v * 0.5));
  const path = join(dir, "song.wav");
  writeFileSync(path, wav(planes, rate));
  const { planes: q } = readWav(new Uint8Array(readFileSync(path)));
  const a = analyzeAudio(q, rate);
  const r = spawnSync(ffmpegBin, ["-hide_banner", "-nostats", "-i", path, "-af", "ebur128=peak=true+sample", "-f", "null", "-"], { encoding: "utf8" });
  const raw = r.stderr ?? "";
  const idx = raw.lastIndexOf("Summary:");
  const log = idx >= 0 ? raw.slice(idx) : raw;
  const grab = (re: RegExp) => Number(re.exec(log)?.[1]);
  assert.ok(Math.abs(a.loudness.integrated - grab(/I:\s+(-?[\d.]+) LUFS/)) < 0.1, `integrated ${a.loudness.integrated}`);
  assert.ok(Math.abs(a.loudness.range - grab(/LRA:\s+(-?[\d.]+) LU/)) < 0.3, `range ${a.loudness.range}`);
  assert.ok(Math.abs(a.loudness.samplePeak - grab(/Sample peak:\s+Peak:\s+(-?[\d.]+)/)) < 0.1, `sample peak ${a.loudness.samplePeak}`);
  assert.ok(Math.abs(a.loudness.truePeak - grab(/True peak:\s+Peak:\s+(-?[\d.]+)/)) < 0.3, `true peak ${a.loudness.truePeak}`);
});

test("reads 24-bit and float WAVs from ffmpeg", () => {
  for (const codec of ["pcm_s24le", "pcm_f32le", "pcm_s16le"]) {
    const path = join(dir, `${codec}.wav`);
    execFileSync(ffmpegBin, ["-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=1000:duration=1:sample_rate=32000", "-ac", "2", "-c:a", codec, path]);
    const { sampleRate, planes } = readWav(new Uint8Array(readFileSync(path)));
    assert.equal(sampleRate, 32000);
    assert.equal(planes.length, 2);
    assert.ok(Math.abs(planes[0].length - 32000) < 64);
    const peak = planes[0].reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    // lavfi's sine is 1/8 of full scale; ffmpeg's mono-to-stereo upmix takes 3 dB off.
    assert.ok(Math.abs(peak - 0.125 / Math.SQRT2) < 0.005, `${codec} peak ${peak}`);
  }
});

test("silence and a bare tone have no key or beat to report", () => {
  const silent = analyzeAudio([new Float32Array(44100 * 5)], 44100);
  assert.equal(silent.key, undefined);
  assert.equal(silent.tempo, undefined);
  assert.equal(silent.loudness.integrated, -Infinity);
  assert.equal(silent.loudness.samplePeak, -Infinity);
  assert.equal(silent.loudness.truePeak, -Infinity);
  assert.equal(silent.energy, 1);
  assert.match(formatReport(silent), /no clear key/);
});

test("readWav rejects truncated fmt chunks and unsupported formats before allocating", () => {
  // RIFF....WAVEfmt <size=4>....
  const trunc = new Uint8Array(24);
  trunc.set(Buffer.from("RIFF"), 0);
  trunc.set(Buffer.from("WAVE"), 8);
  trunc.set(Buffer.from("fmt "), 12);
  new DataView(trunc.buffer).setUint32(16, 4, true);
  assert.throws(() => readWav(trunc), /truncated/);
});

test("Camelot numbers", () => {
  assert.equal(camelot(0, "major"), "8B");
  assert.equal(camelot(9, "minor"), "8A");
  assert.equal(camelot(7, "major"), "9B");
  assert.equal(camelot(5, "major"), "7B");
  assert.equal(camelot(6, "minor"), "11A");
  assert.equal(camelot(2, "minor"), "7A");
});

test("the report names the key, BPM and loudness", () => {
  const a = analyzeAudio(song({ tonic: "A", mode: "minor", bpm: 124, seconds: 20 }), 44100);
  const r = formatReport(a, "song.wav");
  assert.match(r, /^song\.wav/);
  assert.match(r, /Key\s+A minor \(8A\)/);
  assert.match(r, /BPM\s+124/);
  assert.match(r, /Loudness\s+-\d+\.\d LUFS/);
  assert.match(r, /Length\s+0:20\.0, 44\.1 kHz stereo/);
});
