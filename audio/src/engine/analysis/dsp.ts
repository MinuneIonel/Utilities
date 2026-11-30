// Small signal-processing helpers for the audio analysis: an FFT, a Hann window, a
// framer that cuts a stream into overlapping frames, and a decimator that lowers the
// sample rate for the musical features. No DOM, no dependencies.

const fftTables = new Map<number, { cos: Float64Array; sin: Float64Array; rev: Uint32Array }>();

function tables(n: number) {
  let t = fftTables.get(n);
  if (!t) {
    const cos = new Float64Array(n / 2);
    const sin = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) {
      cos[i] = Math.cos((2 * Math.PI * i) / n);
      sin[i] = -Math.sin((2 * Math.PI * i) / n);
    }
    const rev = new Uint32Array(n);
    const bits = Math.log2(n);
    for (let i = 0; i < n; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      rev[i] = r;
    }
    t = { cos, sin, rev };
    fftTables.set(n, t);
  }
  return t;
}

/**
 * Magnitudes of the first n/2 + 1 bins of a real frame (length a power of two). `re` and `im`
 * are scratch buffers of length n; `out` gets the magnitudes.
 */
export function magnitudes(frame: Float32Array, re: Float64Array, im: Float64Array, out: Float32Array): void {
  const n = frame.length;
  const { cos, sin, rev } = tables(n);
  for (let i = 0; i < n; i++) {
    re[rev[i]] = frame[i];
    im[rev[i]] = 0;
  }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const step = n / size;
    for (let start = 0; start < n; start += size) {
      for (let j = 0, k = 0; j < half; j++, k += step) {
        const a = start + j;
        const b = a + half;
        const tr = re[b] * cos[k] - im[b] * sin[k];
        const ti = re[b] * sin[k] + im[b] * cos[k];
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
      }
    }
  }
  for (let i = 0; i <= n / 2; i++) out[i] = Math.hypot(re[i], im[i]);
}

export function hann(n: number): Float32Array {
  const w = new Float32Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
  return w;
}

/** Cuts a stream of samples into frames of `size`, `hop` apart, windowed, and hands each to `onFrame`. */
export class Framer {
  private buf: Float32Array;
  private filled = 0;
  private frame: Float32Array;
  private window: Float32Array;

  readonly size: number;
  readonly hop: number;
  private onFrame: (frame: Float32Array) => void;

  constructor(size: number, hop: number, onFrame: (frame: Float32Array) => void) {
    this.size = size;
    this.hop = hop;
    this.onFrame = onFrame;
    this.buf = new Float32Array(size);
    this.frame = new Float32Array(size);
    this.window = hann(size);
  }

  push(x: Float32Array, from = 0, to = x.length): void {
    let i = from;
    while (i < to) {
      const take = Math.min(to - i, this.size - this.filled);
      this.buf.set(x.subarray(i, i + take), this.filled);
      this.filled += take;
      i += take;
      if (this.filled === this.size) {
        for (let k = 0; k < this.size; k++) this.frame[k] = this.buf[k] * this.window[k];
        this.onFrame(this.frame);
        this.buf.copyWithin(0, this.hop);
        this.filled = this.size - this.hop;
      }
    }
  }
}

/**
 * Lowers the sample rate by a whole factor, with a windowed-sinc low-pass first so nothing above
 * the new Nyquist folds back. Works on a stream: feed it blocks, it hands back the slower samples.
 */
export class Decimator {
  private taps: Float32Array;
  private hist: Float32Array;
  private pos = 0;
  /** Input samples until the next output sample. */
  private phase = 0;

  readonly factor: number;

  constructor(factor: number) {
    this.factor = factor;
    const n = factor === 1 ? 1 : 16 * factor + 1;
    this.taps = new Float32Array(n);
    const fc = 0.45 / factor;
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const m = i - (n - 1) / 2;
      const sinc = m === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * m) / (Math.PI * m);
      const w = n === 1 ? 1 : 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1)) + 0.08 * Math.cos((4 * Math.PI * i) / (n - 1));
      this.taps[i] = sinc * w;
      sum += this.taps[i];
    }
    for (let i = 0; i < n; i++) this.taps[i] /= sum;
    this.hist = new Float32Array(n * 2);
  }

  /** The slower samples for this block of input. */
  push(x: Float32Array): Float32Array {
    if (this.factor === 1) return x.slice();
    const n = this.taps.length;
    const out = new Float32Array(Math.ceil((x.length + this.phase) / this.factor) + 1);
    let o = 0;
    for (let i = 0; i < x.length; i++) {
      // A doubled ring buffer, so the taps always read one straight run.
      this.hist[this.pos] = this.hist[this.pos + n] = x[i];
      this.pos = (this.pos + 1) % n;
      if (this.phase === 0) {
        let acc = 0;
        for (let k = 0; k < n; k++) acc += this.taps[k] * this.hist[this.pos + k];
        out[o++] = acc;
        this.phase = this.factor;
      }
      this.phase--;
    }
    return out.subarray(0, o);
  }
}
