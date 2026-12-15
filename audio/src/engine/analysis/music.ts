// The musical half of the analysis: a pitch-class profile for the key, and an onset
// envelope's autocorrelation for the tempo. Both are gathered from a mono stream at a
// low sample rate (about 11 kHz) and kept small, so a two-hour mix fits in memory.
import { Framer, magnitudes } from "./dsp.ts";

/** Pitch-class bins: 10 per semitone, so the tuning can be found before folding to 12. */
export const CHROMA_BINS = 120;
/** Longest lag kept in the tempo autocorrelation, in onset frames (about 7 s). */
const MAX_LAG = 600;

/** What the stream left behind: everything the key and tempo are worked out from. */
export interface MusicFeatures {
  /** Sample rate of the mono stream. */
  rate: number;
  /** Onset envelope frames per second. */
  fps: number;
  /** Pitch-class energy, CHROMA_BINS bins from A, summed over frames with sound. */
  chroma: Float32Array;
  /** Bass pitch classes (below 260 Hz), the same layout. */
  bassChroma: Float32Array;
  /** Frames that went into `chroma`. */
  tonalFrames: number;
  /** Tempo autocorrelation of each ~12 s window, normalised to lag 0 = 1. */
  windows: Float32Array[];
  /** Onsets (sharp rises in the envelope) per second of sound. */
  onsetRate: number;
  /** Seconds the stream covered. */
  seconds: number;
}

export class MusicAccumulator {
  private keyFramer: Framer;
  private onsetFramer: Framer;
  private chroma = new Float32Array(CHROMA_BINS);
  private bass = new Float32Array(CHROMA_BINS);
  private tonalFrames = 0;
  private samples = 0;
  // Scratch for the FFTs.
  private reK: Float64Array;
  private imK: Float64Array;
  private magK: Float32Array;
  private reO: Float64Array;
  private imO: Float64Array;
  private magO: Float32Array;
  // Onset envelope.
  private bands: Int32Array;
  private prevBands: Float32Array;
  private curBands: Float32Array;
  private env: number[] = [];
  private envDone = 0;
  private windows: Float32Array[] = [];
  private hasWindow = false;
  private onsets = 0;
  private loudFrames = 0;
  readonly fps: number;
  private winLen: number;
  private winHop: number;

  readonly rate: number;

  constructor(rate: number) {
    this.rate = rate;
    const keySize = rate > 16000 ? 16384 : 8192;
    this.keyFramer = new Framer(keySize, keySize / 2, (f) => this.keyFrame(f));
    this.reK = new Float64Array(keySize);
    this.imK = new Float64Array(keySize);
    this.magK = new Float32Array(keySize / 2 + 1);

    const onsetSize = rate > 16000 ? 2048 : 1024;
    const onsetHop = onsetSize / 8;
    this.fps = rate / onsetHop;
    this.onsetFramer = new Framer(onsetSize, onsetHop, (f) => this.onsetFrame(f));
    this.reO = new Float64Array(onsetSize);
    this.imO = new Float64Array(onsetSize);
    this.magO = new Float32Array(onsetSize / 2 + 1);
    // About 36 log-spaced bands from 30 Hz up to 8 kHz (or Nyquist), each at least one bin wide.
    const edges: number[] = [];
    const binHz = rate / onsetSize;
    const top = Math.min(8000, rate / 2 - binHz);
    for (let i = 0; i <= 36; i++) {
      const bin = Math.round((30 * Math.pow(top / 30, i / 36)) / binHz);
      if (!edges.length || bin > edges[edges.length - 1]) edges.push(bin);
    }
    this.bands = Int32Array.from(edges);
    this.prevBands = new Float32Array(edges.length - 1);
    this.curBands = new Float32Array(edges.length - 1);
    this.winLen = Math.round(this.fps * 12);
    this.winHop = Math.round(this.fps * 3);
  }

  push(mono: Float32Array): void {
    this.samples += mono.length;
    this.keyFramer.push(mono);
    this.onsetFramer.push(mono);
  }

  private keyFrame(frame: Float32Array) {
    let energy = 0;
    for (let i = 0; i < frame.length; i++) energy += frame[i] * frame[i];
    // Skip near-silence (about −60 dBFS).
    if (energy / frame.length < 1e-6 * 0.375) return;
    magnitudes(frame, this.reK, this.imK, this.magK);
    const mag = this.magK;
    const binHz = this.rate / frame.length;
    // Notes from about G1 to F#7; above that it's mostly overtones and noise.
    const lo = Math.max(2, Math.floor(50 / binHz));
    const hi = Math.min(mag.length - 2, Math.ceil(3000 / binHz));
    let max = 0;
    for (let k = lo; k <= hi; k++) if (mag[k] > max) max = mag[k];
    if (max <= 0) return;
    const floor = max * 0.02;
    const local = new Float32Array(CHROMA_BINS);
    const bass = new Float32Array(CHROMA_BINS);
    const freqs: number[] = [];
    const amps: number[] = [];
    for (let k = lo; k <= hi; k++) {
      const m = mag[k];
      if (m < floor || m <= mag[k - 1] || m < mag[k + 1]) continue;
      // The peak's true frequency and height, from the bins either side.
      const a = mag[k - 1];
      const c = mag[k + 1];
      const d = (0.5 * (a - c)) / (a - 2 * m + c || 1e-12);
      freqs.push((k + d) * binHz);
      amps.push(m - 0.25 * (a - c) * d);
    }
    for (let i = 0; i < freqs.length; i++) {
      const f = freqs[i];
      const amp = Math.sqrt(amps[i]);
      // A peak may be a note's own pitch or one of its overtones: credit the notes it could be an
      // overtone of too, a little less each time (the 3rd overtone of C is a G; this hands some of
      // it back to C). Tuned on 60 Bach chorales rendered in two timbres: 52 keys right.
      for (let h = 1; h <= 6; h++) {
        const fh = f / h;
        if (fh < 50) break;
        const w = amp * Math.pow(0.9, h - 1);
        spread(local, fh, w);
        if (fh < 260) spread(bass, fh, w);
      }
    }
    let lmax = 0;
    for (let i = 0; i < CHROMA_BINS; i++) lmax = Math.max(lmax, local[i]);
    if (lmax <= 0) return;
    let bmax = 0;
    for (let i = 0; i < CHROMA_BINS; i++) bmax = Math.max(bmax, bass[i]);
    for (let i = 0; i < CHROMA_BINS; i++) {
      this.chroma[i] += local[i] / lmax;
      if (bmax > 0) this.bass[i] += bass[i] / bmax;
    }
    this.tonalFrames++;
  }

  private onsetFrame(frame: Float32Array) {
    magnitudes(frame, this.reO, this.imO, this.magO);
    const mag = this.magO;
    const nb = this.curBands.length;
    let flux = 0;
    let level = 0;
    for (let b = 0; b < nb; b++) {
      let s = 0;
      for (let k = this.bands[b]; k < this.bands[b + 1]; k++) s += mag[k];
      level += s;
      const v = Math.log1p(100 * s);
      this.curBands[b] = v;
      const rise = v - this.prevBands[b];
      if (rise > 0) flux += rise;
    }
    this.prevBands.set(this.curBands);
    if (level / frame.length > 1e-3) this.loudFrames++;
    this.env.push(flux);
    while (this.env.length - this.envDone >= this.winLen) {
      this.windowAcf(this.envDone);
      this.envDone += this.winHop;
    }
    // Keep only what the next window needs.
    if (this.envDone > 4 * this.winLen) {
      this.env = this.env.slice(this.envDone);
      this.envDone = 0;
    }
  }

  /** Autocorrelation of one window of the envelope, after taking out its slow trend. */
  private windowAcf(start: number) {
    const n = this.winLen;
    const x = new Float32Array(n);
    // Subtract a moving average (about a third of a second) and keep only the rises above it.
    const half = Math.max(1, Math.round(this.fps * 0.15));
    for (let i = 0; i < n; i++) {
      let s = 0;
      let c = 0;
      for (let k = Math.max(0, i - half); k <= Math.min(n - 1, i + half); k++, c++) s += this.env[start + k];
      x[i] = Math.max(0, this.env[start + i] - s / c);
    }
    // Peaks above the window's typical level count as onsets.
    let mean = 0;
    for (let i = 0; i < n; i++) mean += x[i];
    mean /= n;
    const from = this.hasWindow ? Math.max(1, n - Math.min(n, this.winHop)) : 1;
    this.hasWindow = true;
    for (let i = from; i < n - 1; i++) if (x[i] > 2 * mean && x[i] > x[i - 1] && x[i] >= x[i + 1]) this.onsets++;
    for (let i = 0; i < n; i++) x[i] = (x[i] - mean) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n));
    const lags = Math.min(MAX_LAG, n - 1);
    const acf = new Float32Array(lags + 1);
    for (let l = 0; l <= lags; l++) {
      let s = 0;
      for (let i = 0; i + l < n; i++) s += x[i] * x[i + l];
      acf[l] = s;
    }
    if (acf[0] > 1e-9) {
      for (let l = lags; l >= 0; l--) acf[l] /= acf[0];
      this.windows.push(acf);
    }
  }

  features(): MusicFeatures {
    // A short sound gets one window over whatever envelope there is.
    if (!this.windows.length && this.env.length > this.fps * 2) {
      const keep = this.winLen;
      this.winLen = this.env.length - this.envDone;
      this.windowAcf(this.envDone);
      this.winLen = keep;
    }
    const seconds = this.samples / this.rate;
    const loudSeconds = this.loudFrames / this.fps;
    return {
      rate: this.rate,
      fps: this.fps,
      chroma: this.chroma,
      bassChroma: this.bass,
      tonalFrames: this.tonalFrames,
      windows: this.windows,
      onsetRate: loudSeconds > 1 ? this.onsets / loudSeconds : 0,
      seconds,
    };
  }
}

/** Adds `w` at frequency `f` to a 120-bin pitch-class profile, spread over a semitone (cos²). */
function spread(chroma: Float32Array, f: number, w: number) {
  const pos = (((12 * Math.log2(f / 440)) % 12) + 12) % 12 * 10; // bins from A
  const base = Math.floor(pos);
  for (let d = -5; d <= 6; d++) {
    const bin = base + d;
    const dist = Math.abs(bin - pos) / 10; // semitones
    if (dist >= 0.5) continue;
    const c = Math.cos(Math.PI * dist);
    chroma[((bin % CHROMA_BINS) + CHROMA_BINS) % CHROMA_BINS] += w * c * c;
  }
}
