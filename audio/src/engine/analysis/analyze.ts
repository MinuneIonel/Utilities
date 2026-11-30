// Audio analysis: musical key, tempo (BPM), loudness (LUFS, true peak, loudness range),
// tuning and a rough energy score, from decoded samples. Feed an AudioAnalyzer blocks of
// planar float samples as they are decoded, then call describe() on its features; or call
// analyzeAudio() with the whole sound at once. No DOM and no dependencies, so it runs in a
// worker, in Node, or anywhere else a pipeline needs it.
import { Decimator } from "./dsp.ts";
import { LoudnessMeter, type LoudnessResult } from "./loudness.ts";
import { CHROMA_BINS, MusicAccumulator, type MusicFeatures } from "./music.ts";

export type { LoudnessResult, MusicFeatures };

/** Everything gathered from the samples; describe() turns it into answers. Structured-cloneable. */
export interface AudioFeatures {
  sampleRate: number;
  channels: number;
  /** Seconds. */
  duration: number;
  loudness: LoudnessResult;
  /** Short-term loudness every second, LUFS. */
  loudnessCurve: number[];
  music: MusicFeatures;
}

export type TempoRange = "auto" | "slow" | "medium" | "fast";

/** Where the BPM may land. Auto leans towards 120 but takes anything from 50 to 220. */
export const TEMPO_RANGES: Record<TempoRange, { label: string; min: number; max: number }> = {
  auto: { label: "Auto", min: 50, max: 220 },
  slow: { label: "60–120 BPM", min: 60, max: 120 },
  medium: { label: "85–170 BPM", min: 85, max: 170 },
  fast: { label: "110–220 BPM", min: 110, max: 220 },
};

export interface AnalysisOptions {
  tempoRange?: TempoRange;
}

export type KeyMode = "major" | "minor";

export interface KeyGuess {
  /** "A", "F#", "Bb"… */
  tonic: string;
  mode: KeyMode;
  /** "A minor". */
  name: string;
  /** DJ notation: 8A is A minor, 8B is C major; neighbours mix well. */
  camelot: string;
  /** How well the notes fit this key, −1 to 1. */
  score: number;
}

export interface AudioAnalysis {
  duration: number;
  sampleRate: number;
  channels: number;
  /** Undefined when there isn't enough pitched sound to tell (speech, drums, silence). */
  key?: KeyGuess & {
    /** 0–1: how far ahead of the runner-up it is. */
    confidence: number;
    /** The next best keys. */
    alternatives: KeyGuess[];
  };
  /** How far the recording sits from A = 440 Hz. */
  tuning?: { cents: number; a4: number };
  /** Undefined when there's no steady beat. */
  tempo?: {
    bpm: number;
    /** 0–1. */
    confidence: number;
    /** True when the beat stays put all the way through. */
    steady: boolean;
    /** The lowest and highest BPM seen along the way. */
    low: number;
    high: number;
  };
  loudness: LoudnessResult;
  /** 1 (calm) to 10 (intense), from loudness and how busy the sound is. */
  energy: number;
  /** Onsets (notes, hits) per second. */
  onsetRate: number;
}

/** About 11 kHz is plenty for notes and beats, and keeps the work small. */
const MUSIC_RATE = 11025;

export class AudioAnalyzer {
  private meter: LoudnessMeter;
  private decimator: Decimator;
  private music: MusicAccumulator;
  private frames = 0;

  readonly sampleRate: number;
  readonly channels: number;

  constructor(sampleRate: number, channels: number) {
    this.sampleRate = sampleRate;
    this.channels = channels;
    if (!(sampleRate > 0) || !(channels > 0)) throw new Error("The sound has no samples to analyze");
    this.meter = new LoudnessMeter(sampleRate, channels);
    const factor = Math.max(1, Math.round(sampleRate / MUSIC_RATE));
    this.decimator = new Decimator(factor);
    this.music = new MusicAccumulator(sampleRate / factor);
  }

  /** One block of decoded sound: an array per channel, all the same length. */
  push(planes: Float32Array[]): void {
    const n = planes[0]?.length ?? 0;
    if (!n) return;
    this.frames += n;
    this.meter.push(planes);
    let mono: Float32Array;
    if (planes.length === 1) mono = planes[0];
    else {
      mono = new Float32Array(n);
      for (const p of planes) for (let i = 0; i < n; i++) mono[i] += p[i];
      for (let i = 0; i < n; i++) mono[i] /= planes.length;
    }
    this.music.push(this.decimator.push(mono));
  }

  features(): AudioFeatures {
    return {
      sampleRate: this.sampleRate,
      channels: this.channels,
      duration: this.frames / this.sampleRate,
      loudness: this.meter.result(),
      loudnessCurve: this.meter.curve(),
      music: this.music.features(),
    };
  }
}

/** The whole analysis of a sound that's already decoded. */
export function analyzeAudio(planes: Float32Array[], sampleRate: number, options: AnalysisOptions = {}): AudioAnalysis {
  const a = new AudioAnalyzer(sampleRate, planes.length);
  const block = 65536;
  const n = planes[0]?.length ?? 0;
  for (let i = 0; i < n; i += block) a.push(planes.map((p) => p.subarray(i, Math.min(n, i + block))));
  return describe(a.features(), options);
}

export function describe(f: AudioFeatures, options: AnalysisOptions = {}): AudioAnalysis {
  const tonal = keyOf(f.music);
  const tempo = tempoOf(f.music, TEMPO_RANGES[options.tempoRange ?? "auto"] ?? TEMPO_RANGES.auto, options.tempoRange === undefined || options.tempoRange === "auto");
  const loud = f.loudness.integrated;
  const loudPart = Number.isFinite(loud) ? clamp01((loud + 30) / 24) : 0;
  const busyPart = clamp01(f.music.onsetRate / 6);
  const energy = Number.isFinite(loud) ? Math.max(1, Math.min(10, Math.round(1 + 9 * (0.6 * loudPart + 0.4 * busyPart)))) : 1;
  return {
    duration: f.duration,
    sampleRate: f.sampleRate,
    channels: f.channels,
    ...tonal,
    ...(tempo ? { tempo } : {}),
    loudness: f.loudness,
    energy,
    onsetRate: f.music.onsetRate,
  };
}

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

// ------------------------------------------------------------------ key

/** Krumhansl & Kessler's key profiles: how well each scale step fits a major or minor key. */
const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
/** Note names as each key spells them, from C. */
const MAJOR_NAMES = ["C", "Db", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
const MINOR_NAMES = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "G#", "A", "Bb", "B"];

/** Camelot wheel number and letter for a key (tonic counted from C). */
export function camelot(tonic: number, mode: KeyMode): string {
  const major = mode === "major" ? tonic : (tonic + 3) % 12;
  return `${((((major * 7) % 12) + 7) % 12) + 1}${mode === "major" ? "B" : "A"}`;
}

function correlate(a: number[], b: number[]): number {
  const n = a.length;
  const ma = a.reduce((s, v) => s + v, 0) / n;
  const mb = b.reduce((s, v) => s + v, 0) / n;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < n; i++) {
    num += (a[i] - ma) * (b[i] - mb);
    da += (a[i] - ma) ** 2;
    db += (b[i] - mb) ** 2;
  }
  return da > 0 && db > 0 ? num / Math.sqrt(da * db) : 0;
}

/** The 120-bin profile folded to 12 pitch classes from C, after moving it by `shift` bins of tuning. */
function fold(chroma: Float32Array, shift: number): number[] {
  const out = new Array<number>(12).fill(0);
  for (let k = 0; k < 12; k++) {
    let s = 0;
    for (let d = -4; d <= 4; d++) {
      const c = Math.cos((Math.PI * d) / 10);
      s += chroma[(((k * 10 + shift + d) % CHROMA_BINS) + CHROMA_BINS) % CHROMA_BINS] * c * c;
    }
    out[(k + 9) % 12] = s; // bin 0 is A
  }
  return out;
}

function keyOf(m: MusicFeatures): Pick<AudioAnalysis, "key" | "tuning"> {
  // A few seconds of pitched sound at least.
  const total = m.chroma.reduce((s, v) => s + v, 0);
  if (m.tonalFrames < 4 || total <= 0) return {};

  // Tuning: the shift (in tenths of a semitone) that lines the energy up with the 12 notes best.
  let shift = 0;
  let best = -Infinity;
  for (let t = -5; t < 5; t++) {
    let s = 0;
    for (let k = 0; k < 12; k++)
      for (let d = -1; d <= 1; d++) s += m.chroma[(((k * 10 + t + d) % CHROMA_BINS) + CHROMA_BINS) % CHROMA_BINS] * (d === 0 ? 1 : 0.5);
    if (s > best) {
      best = s;
      shift = t;
    }
  }
  // Refine to a few cents with a parabola through the neighbouring shifts.
  const score = (t: number) => {
    let s = 0;
    for (let k = 0; k < 12; k++) s += m.chroma[(((k * 10 + t) % CHROMA_BINS) + CHROMA_BINS) % CHROMA_BINS];
    return s;
  };
  const [a, b, c] = [score(shift - 1), score(shift), score(shift + 1)];
  const off = a - 2 * b + c < 0 ? (0.5 * (a - c)) / (a - 2 * b + c) : 0;
  const cents = Math.round((shift + Math.max(-0.5, Math.min(0.5, off))) * 10);

  const notes = fold(m.chroma, shift);
  const bass = fold(m.bassChroma, shift);
  const nMax = Math.max(...notes) || 1;
  const bMax = Math.max(...bass) || 1;
  const profile = notes.map((v, i) => v / nMax + (0.3 * bass[i]) / bMax);

  const guesses: KeyGuess[] = [];
  for (const mode of ["major", "minor"] as KeyMode[]) {
    const p = mode === "major" ? MAJOR : MINOR;
    for (let tonic = 0; tonic < 12; tonic++) {
      const rotated = profile.map((_, i) => profile[(i + tonic) % 12]);
      const name = (mode === "major" ? MAJOR_NAMES : MINOR_NAMES)[tonic];
      guesses.push({ tonic: name, mode, name: `${name} ${mode}`, camelot: camelot(tonic, mode), score: correlate(rotated, p) });
    }
  }
  guesses.sort((x, y) => y.score - x.score);
  const [top, next] = guesses;
  // Ahead of the runner-up by 0.15 or more in correlation counts as sure.
  const confidence = clamp01((top.score - next.score) / 0.15) * clamp01((top.score - 0.3) / 0.4);
  return {
    key: { ...top, confidence: Math.round(confidence * 100) / 100, alternatives: guesses.slice(1, 3) },
    tuning: { cents, a4: Math.round(440 * Math.pow(2, cents / 1200) * 10) / 10 },
  };
}

// ------------------------------------------------------------------ tempo

/** The autocorrelation at a fractional lag (Catmull-Rom between the whole lags). */
function at(acf: Float32Array, lag: number): number {
  const i = Math.floor(lag);
  if (i < 1 || i + 2 >= acf.length) return 0;
  const t = lag - i;
  const [p0, p1, p2, p3] = [acf[i - 1], acf[i], acf[i + 1], acf[i + 2]];
  return p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0)));
}

/** How strongly a beat `lag` frames long shows: the lag itself plus its multiples. */
function beatScore(acf: Float32Array, lag: number): number {
  return Math.max(0, at(acf, lag)) + 0.5 * Math.max(0, at(acf, 2 * lag)) + 0.25 * Math.max(0, at(acf, 4 * lag));
}

function bestBpm(acf: Float32Array, fps: number, min: number, max: number, prior: boolean): { bpm: number; score: number; mean: number } {
  let bpm = 0;
  let score = -Infinity;
  let sum = 0;
  let count = 0;
  for (let b = min; b <= max; b += 0.05) {
    const s = beatScore(acf, (60 * fps) / b);
    sum += s;
    count++;
    // Auto leans towards 120 BPM, about one octave either way (as librosa does).
    const w = prior ? Math.exp(-0.5 * Math.log2(b / 120) ** 2) : 1;
    if (s * w > score) {
      score = s * w;
      bpm = b;
    }
  }
  return { bpm, score, mean: count ? sum / count : 0 };
}

function tempoOf(m: MusicFeatures, range: { min: number; max: number }, prior: boolean): AudioAnalysis["tempo"] {
  if (!m.windows.length) return undefined;
  const len = Math.min(...m.windows.map((w) => w.length));
  const mean = new Float32Array(len);
  for (const w of m.windows) for (let i = 0; i < len; i++) mean[i] += w[i] / m.windows.length;
  const found = bestBpm(mean, m.fps, range.min, range.max, prior);
  if (!found.bpm) return undefined;
  // Polish: the best BPM within ±2 % without the prior, on a finer grid.
  let bpm = found.bpm;
  let top = -Infinity;
  for (let b = found.bpm * 0.98; b <= found.bpm * 1.02; b += 0.01) {
    const s = beatScore(mean, (60 * m.fps) / b);
    if (s > top) {
      top = s;
      bpm = b;
    }
  }
  const peak = beatScore(mean, (60 * m.fps) / bpm);
  if (peak < 0.05) return undefined;

  // Each window's own beat near the overall one, to see whether it holds steady.
  const local = m.windows.map((w) => {
    let lb = bpm;
    let ls = -Infinity;
    for (let b = bpm * 0.92; b <= bpm * 1.08; b += 0.05) {
      const s = beatScore(w, (60 * m.fps) / b);
      if (s > ls) {
        ls = s;
        lb = b;
      }
    }
    return lb;
  });
  const near = local.filter((b) => Math.abs(b - bpm) / bpm < 0.02).length / local.length;
  const sorted = [...local].sort((x, y) => x - y);
  const q = (p: number) => sorted[Math.min(sorted.length - 1, Math.round(p * (sorted.length - 1)))];

  // A whole number when it's within a quarter: most music is made at whole BPMs.
  const rounded = Math.abs(bpm - Math.round(bpm)) < 0.25 ? Math.round(bpm) : Math.round(bpm * 10) / 10;
  const contrast = found.mean > 0 ? peak / found.mean : 0;
  return {
    bpm: rounded,
    confidence: Math.round(clamp01((contrast - 1) / 2) * clamp01(near * 1.25) * 100) / 100,
    steady: near >= 0.75,
    low: Math.round(q(0.1) * 10) / 10,
    high: Math.round(q(0.9) * 10) / 10,
  };
}

// ------------------------------------------------------------------ report

const fmtTime = (s: number) => {
  const m = Math.floor(s / 60);
  const r = s - m * 60;
  return `${m}:${r.toFixed(1).padStart(4, "0")}`;
};
const db = (v: number, unit: string) => (Number.isFinite(v) ? `${v.toFixed(1)} ${unit}` : `silent`);
// On 60 test chorales, keys at 0.3 or more were right 44 times in 47; under that, 8 in 13.
const sure = (c: number) => (c >= 0.3 ? "clear" : c >= 0.1 ? "likely" : "unsure");

/** The analysis as a few lines of plain text, for a node card or a .txt file. */
export function formatReport(a: AudioAnalysis, title?: string): string {
  const lines: string[] = [];
  if (title) lines.push(title, "");
  const row = (label: string, value: string) => lines.push(`${label.padEnd(10)}${value}`);
  if (a.key) {
    const alt = a.key.alternatives[0];
    row("Key", `${a.key.name} (${a.key.camelot}), ${sure(a.key.confidence)}${a.key.confidence < 0.3 && alt ? `; maybe ${alt.name} (${alt.camelot})` : ""}`);
  } else row("Key", "no clear key (not enough notes)");
  if (a.tempo) {
    const t = a.tempo;
    const bpm = Number.isInteger(t.bpm) ? String(t.bpm) : t.bpm.toFixed(1);
    row("BPM", `${bpm}, ${sure(t.confidence)}, ${t.steady ? "steady" : `varies (${t.low}–${t.high})`}`);
    // Beat trackers often land on half or double the tempo a person would tap: name the others.
    const others = [
      ...(t.bpm / 2 >= 50 ? [`half time ${Math.round(t.bpm / 2)}`] : []),
      ...(t.bpm * 2 <= 220 ? [`double time ${Math.round(t.bpm * 2)}`] : []),
    ];
    if (others.length) row("", others.join(", "));
  } else row("BPM", "no steady beat");
  row("Loudness", `${db(a.loudness.integrated, "LUFS")} integrated, range ${a.loudness.range.toFixed(1)} LU`);
  row("Peak", `${db(a.loudness.truePeak, "dBTP")} true peak, ${db(a.loudness.samplePeak, "dBFS")} sample peak`);
  row("Energy", `${a.energy}/10`);
  if (a.tuning) row("Tuning", `A = ${a.tuning.a4} Hz (${a.tuning.cents >= 0 ? "+" : ""}${a.tuning.cents} cents)`);
  const ch = a.channels === 1 ? "mono" : a.channels === 2 ? "stereo" : `${a.channels} channels`;
  row("Length", `${fmtTime(a.duration)}, ${(a.sampleRate / 1000).toFixed(1).replace(/\.0$/, "")} kHz ${ch}`);
  return lines.join("\n");
}
