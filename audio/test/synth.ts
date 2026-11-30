// Made-up songs with a known key and tempo, for checking the analysis.
const NOTE: Record<string, number> = { C: 0, "C#": 1, Db: 1, D: 2, "D#": 3, Eb: 3, E: 4, F: 5, "F#": 6, Gb: 6, G: 7, "G#": 8, Ab: 8, A: 9, "A#": 10, Bb: 10, B: 11 };

export interface SongSpec {
  tonic: string;
  mode: "major" | "minor";
  bpm: number;
  seconds: number;
  rate?: number;
  /** Cents off A = 440. */
  detune?: number;
  drums?: boolean;
  seed?: number;
}

/** A pop-style loop: chords, a bass line, a melody and (optionally) kick, snare and hi-hats. */
export function song(spec: SongSpec): Float32Array[] {
  const rate = spec.rate ?? 44100;
  const n = Math.round(spec.seconds * rate);
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  let seed = spec.seed ?? 1;
  const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const tonic = NOTE[spec.tonic];
  const tune = Math.pow(2, (spec.detune ?? 0) / 1200);
  const freq = (midi: number) => 440 * tune * Math.pow(2, (midi - 69) / 12);
  const scale = spec.mode === "major" ? [0, 2, 4, 5, 7, 9, 11] : [0, 2, 3, 5, 7, 8, 10];
  // Scale degrees of each chord's root: I V vi IV, or i VI iv V (with the leading tone in V).
  const prog = spec.mode === "major" ? [0, 4, 5, 3] : [0, 5, 3, 4];
  const beat = 60 / spec.bpm;
  const bar = beat * 4;
  const deg = (d: number) => scale[((d % 7) + 7) % 7] + 12 * Math.floor(d / 7);
  // Minor keys raise the 7th in the V chord, as most minor-key music does.
  const chordNote = (root: number, d: number) => deg(root + d) + (spec.mode === "minor" && root === 4 && d === 2 ? 1 : 0);

  const tone = (start: number, dur: number, midi: number, amp: number, harmonics: number) => {
    const f = freq(midi);
    const s0 = Math.round(start * rate);
    const len = Math.min(n - s0, Math.round(dur * rate));
    const pan = 0.3 + 0.4 * rand();
    for (let i = 0; i < len; i++) {
      const t = i / rate;
      const env = Math.min(1, t / 0.01) * Math.exp(-t * 2.5) * Math.min(1, (len - i) / (0.02 * rate));
      let v = 0;
      for (let h = 1; h <= harmonics; h++) v += Math.sin(2 * Math.PI * f * h * t) / h;
      v *= amp * env;
      left[s0 + i] += v * (1 - pan);
      right[s0 + i] += v * pan;
    }
  };

  const bars = Math.ceil(spec.seconds / bar);
  for (let b = 0; b < bars; b++) {
    const root = prog[b % 4];
    const t0 = b * bar;
    // Chord: root, third, fifth around middle C, struck on beats 1 and 3.
    for (const half of [0, 2]) for (const d of [0, 2, 4]) tone(t0 + half * beat, beat * 2, 48 + tonic + chordNote(root, d) + 12, 0.08, 6);
    // Bass on every beat.
    for (let k = 0; k < 4; k++) tone(t0 + k * beat, beat * 0.9, 36 + tonic + deg(root), 0.15, 4);
    // Melody: chord tones and passing notes on eighths.
    for (let k = 0; k < 8; k++) {
      const d = root + [0, 2, 4, 2, 0, 4, 6, 4][k] + (rand() < 0.2 ? 1 : 0);
      tone(t0 + (k * beat) / 2, beat / 2, 72 + tonic + deg(d), 0.05, 3);
    }
  }

  if (spec.drums !== false) {
    const beats = Math.floor(spec.seconds / beat);
    for (let k = 0; k < beats; k++) {
      const s0 = Math.round(k * beat * rate);
      // Kick: a falling sine.
      for (let i = 0; i < 0.25 * rate && s0 + i < n; i++) {
        const t = i / rate;
        const v = 0.5 * Math.sin(2 * Math.PI * (50 + 100 * Math.exp(-t * 30)) * t) * Math.exp(-t * 12);
        left[s0 + i] += v;
        right[s0 + i] += v;
      }
      // Snare on 2 and 4, hi-hats on every eighth.
      const hits: [number, number, number][] = [[0, 0.04, 0.02], [beat / 2, 0.04, 0.02]];
      if (k % 2 === 1) hits.push([0, 0.25, 0.12]);
      for (const [off, amp, dur] of hits) {
        const h0 = Math.round((k * beat + off) * rate);
        for (let i = 0; i < dur * rate && h0 + i < n; i++) {
          const v = amp * (rand() * 2 - 1) * Math.exp((-i / rate) * (dur > 0.05 ? 25 : 120));
          left[h0 + i] += v;
          right[h0 + i] += v;
        }
      }
    }
  }
  return [left, right];
}

/** 16-bit stereo WAV of the planes, for ffmpeg. */
export function wav(planes: Float32Array[], rate: number): Uint8Array {
  const n = planes[0].length;
  const ch = planes.length;
  const buf = new ArrayBuffer(44 + n * ch * 2);
  const v = new DataView(buf);
  const str = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF");
  v.setUint32(4, 36 + n * ch * 2, true);
  str(8, "WAVE");
  str(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, ch, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * ch * 2, true);
  v.setUint16(32, ch * 2, true);
  v.setUint16(34, 16, true);
  str(36, "data");
  v.setUint32(40, n * ch * 2, true);
  for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++) v.setInt16(44 + (i * ch + c) * 2, Math.max(-1, Math.min(1, planes[c][i])) * 32767, true);
  return new Uint8Array(buf);
}
