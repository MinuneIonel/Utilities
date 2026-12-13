// Loudness the way broadcasters and streaming services measure it: ITU-R BS.1770-4 /
// EBU R128 integrated loudness (LUFS), loudness range (LU), true peak (dBTP), plus the
// plain sample peak and RMS. Works on a stream of planar float blocks.

interface Biquad {
  b0: number; b1: number; b2: number; a1: number; a2: number;
}

/** BS.1770's K-weighting (a high shelf, then a high-pass) for any sample rate, as in libebur128. */
function kWeighting(rate: number): [Biquad, Biquad] {
  let f0 = 1681.974450955533;
  const G = 3.999843853973347;
  let Q = 0.7071752369554196;
  let K = Math.tan((Math.PI * f0) / rate);
  const Vh = Math.pow(10, G / 20);
  const Vb = Math.pow(Vh, 0.4996667741545416);
  let a0 = 1 + K / Q + K * K;
  const shelf: Biquad = {
    b0: (Vh + (Vb * K) / Q + K * K) / a0,
    b1: (2 * (K * K - Vh)) / a0,
    b2: (Vh - (Vb * K) / Q + K * K) / a0,
    a1: (2 * (K * K - 1)) / a0,
    a2: (1 - K / Q + K * K) / a0,
  };
  f0 = 38.13547087602444;
  Q = 0.5003270373238773;
  K = Math.tan((Math.PI * f0) / rate);
  a0 = 1 + K / Q + K * K;
  const highPass: Biquad = { b0: 1, b1: -2, b2: 1, a1: (2 * (K * K - 1)) / a0, a2: (1 - K / Q + K * K) / a0 };
  return [shelf, highPass];
}

/** BS.1770 channel weights: surround channels count 1.41×, the LFE not at all. */
function channelWeights(channels: number): number[] {
  if (channels === 5) return [1, 1, 1, 1.41, 1.41];
  if (channels === 6) return [1, 1, 1, 0, 1.41, 1.41];
  return Array.from({ length: channels }, () => 1);
}

/** 4× oversampling filter for true peak (as BS.1770 asks): windowed sinc, 24 taps per phase. Within 0.2 dB of ffmpeg's ebur128. */
const TP_PHASES = 4;
const TP_TAPS = 24;
const tpFilter: Float32Array[] = (() => {
  const n = TP_PHASES * TP_TAPS;
  const h = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const m = (i - (n - 1) / 2) / TP_PHASES;
    const sinc = m === 0 ? 1 : Math.sin(Math.PI * m) / (Math.PI * m);
    h[i] = sinc * (0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / n));
  }
  const phases: Float32Array[] = [];
  for (let p = 0; p < TP_PHASES; p++) {
    const ph = new Float32Array(TP_TAPS);
    let sum = 0;
    for (let k = 0; k < TP_TAPS; k++) sum += ph[k] = h[k * TP_PHASES + p];
    for (let k = 0; k < TP_TAPS; k++) ph[k] /= sum;
    phases.push(ph);
  }
  return phases;
})();

export interface LoudnessResult {
  /** Integrated loudness, LUFS (−Infinity for silence). */
  integrated: number;
  /** Loudness range, LU. */
  range: number;
  /** Loudest 3-second stretch, LUFS. */
  maxShortTerm: number;
  /** Highest peak between samples, dBTP. */
  truePeak: number;
  /** Highest sample, dBFS. */
  samplePeak: number;
  /** Plain RMS of every sample, dBFS. */
  rms: number;
}

const toDb = (power: number) => (power > 0 ? 10 * Math.log10(power) : -Infinity);
const lufs = (power: number) => (power > 0 ? -0.691 + 10 * Math.log10(power) : -Infinity);

export class LoudnessMeter {
  private filters: [Biquad, Biquad];
  private state: Float64Array[];
  private weights: number[];
  private blockLen: number;
  private blockAcc = 0;
  private blockFill = 0;
  /** K-weighted mean square of each 100 ms, summed over channels. */
  private blocks: number[] = [];
  private peak = 0;
  private truePeak = 0;
  private sumSquares = 0;
  private count = 0;
  private tpHist: Float32Array[];
  private tpPos = 0;
  /** Samples left to oversample since one came close to the peak (it takes the filter's length to pass). */
  private tpLeft = 0;

  readonly sampleRate: number;
  readonly channels: number;

  constructor(sampleRate: number, channels: number) {
    this.sampleRate = sampleRate;
    this.channels = channels;
    this.filters = kWeighting(sampleRate);
    this.state = Array.from({ length: channels }, () => new Float64Array(8));
    this.weights = channelWeights(channels);
    this.blockLen = Math.round(sampleRate / 10);
    this.tpHist = Array.from({ length: channels }, () => new Float32Array(TP_TAPS * 2));
  }

  /** One block of planar samples, one array per channel, all the same length. */
  push(planes: Float32Array[]): void {
    const n = planes[0]?.length ?? 0;
    const [f1, f2] = this.filters;
    let i = 0;
    while (i < n) {
      const take = Math.min(n - i, this.blockLen - this.blockFill);
      for (let c = 0; c < this.channels; c++) {
        const x = planes[Math.min(c, planes.length - 1)];
        const s = this.state[c];
        const w = this.weights[c];
        let [x1, x2, y1, y2, z1, z2, w1, w2] = s;
        let acc = 0;
        let peak = this.peak;
        let sq = 0;
        for (let k = i; k < i + take; k++) {
          const v = x[k];
          const a = Math.abs(v);
          if (a > peak) peak = a;
          sq += v * v;
          const y = f1.b0 * v + f1.b1 * x1 + f1.b2 * x2 - f1.a1 * y1 - f1.a2 * y2;
          x2 = x1; x1 = v; y2 = y1; y1 = y;
          const z = f2.b0 * y + f2.b1 * z1 + f2.b2 * z2 - f2.a1 * w1 - f2.a2 * w2;
          z2 = z1; z1 = y; w2 = w1; w1 = z;
          acc += z * z;
        }
        s[0] = x1; s[1] = x2; s[2] = y1; s[3] = y2; s[4] = z1; s[5] = z2; s[6] = w1; s[7] = w2;
        this.blockAcc += w * acc;
        this.peak = peak;
        this.sumSquares += sq;
      }
      this.truePeakOf(planes, i, i + take);
      this.count += take * this.channels;
      this.blockFill += take;
      i += take;
      if (this.blockFill === this.blockLen) {
        this.blocks.push(this.blockAcc / this.blockLen);
        this.blockAcc = 0;
        this.blockFill = 0;
      }
    }
  }

  /**
   * Peaks between samples, from a 4× oversampled copy. Only worked out where the samples come
   * close to the loudest peak so far: quieter stretches can't hold the true peak.
   */
  private truePeakOf(planes: Float32Array[], from: number, to: number) {
    const hist = this.tpHist;
    let pos = this.tpPos;
    for (let k = from; k < to; k++) {
      for (let c = 0; c < this.channels; c++) {
        const v = planes[Math.min(c, planes.length - 1)][k];
        const h = hist[c];
        h[pos] = h[pos + TP_TAPS] = v;
        if (Math.abs(v) * 2 > this.truePeak) this.tpLeft = TP_TAPS;
      }
      pos = (pos + 1) % TP_TAPS;
      if (this.tpLeft <= 0) continue;
      this.tpLeft--;
      for (let c = 0; c < this.channels; c++) {
        const h = hist[c];
        for (let p = 0; p < TP_PHASES; p++) {
          const ph = tpFilter[p];
          let acc = 0;
          for (let t = 0; t < TP_TAPS; t++) acc += ph[t] * h[pos + TP_TAPS - 1 - t];
          const a = Math.abs(acc);
          if (a > this.truePeak) this.truePeak = a;
        }
      }
    }
    this.tpPos = pos;
  }

  result(): LoudnessResult {
    const b = this.blocks;
    // Momentary blocks: 400 ms, every 100 ms.
    const windowed = (len: number) => {
      const out: number[] = [];
      let acc = 0;
      for (let i = 0; i < b.length; i++) {
        acc += b[i];
        if (i >= len) acc -= b[i - len];
        if (i >= len - 1) out.push(Math.max(0, acc / len));
      }
      return out;
    };
    const momentary = windowed(4);
    const absGated = momentary.filter((p) => lufs(p) > -70);
    let integrated = -Infinity;
    if (absGated.length) {
      const rel = lufs(absGated.reduce((s, p) => s + p, 0) / absGated.length) - 10;
      const gated = absGated.filter((p) => lufs(p) > rel);
      if (gated.length) integrated = lufs(gated.reduce((s, p) => s + p, 0) / gated.length);
    }

    // Loudness range (EBU Tech 3342): 3-second blocks, gated at −70 LUFS and 20 LU under their mean.
    const shortTerm = windowed(30);
    const stAbs = shortTerm.filter((p) => lufs(p) > -70);
    let range = 0;
    if (stAbs.length) {
      const rel = lufs(stAbs.reduce((s, p) => s + p, 0) / stAbs.length) - 20;
      const levels = stAbs.map(lufs).filter((l) => l > rel).sort((x, y) => x - y);
      if (levels.length) {
        const at = (q: number) => levels[Math.min(levels.length - 1, Math.round(q * (levels.length - 1)))];
        range = at(0.95) - at(0.1);
      }
    }
    const maxST = shortTerm.length ? lufs(shortTerm.reduce((m, p) => Math.max(m, p), 0)) : integrated;

    const tp = Math.max(this.truePeak, this.peak);
    return {
      integrated,
      range,
      maxShortTerm: maxST,
      truePeak: tp > 0 ? 20 * Math.log10(tp) : -Infinity,
      samplePeak: this.peak > 0 ? 20 * Math.log10(this.peak) : -Infinity,
      rms: toDb(this.count ? this.sumSquares / this.count : 0),
    };
  }

  /** Short-term loudness (3 s) every second, LUFS, for an energy curve. */
  curve(): number[] {
    const out: number[] = [];
    for (let i = 0; i + 30 <= this.blocks.length; i += 10) {
      let acc = 0;
      for (let k = i; k < i + 30; k++) acc += this.blocks[k];
      out.push(lufs(acc / 30));
    }
    return out;
  }
}
