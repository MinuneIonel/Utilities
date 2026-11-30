# Audio Lab

Convert, compress, resample and trim audio in the browser. Nothing is uploaded: encoding runs locally in [ffmpeg.wasm](https://github.com/ffmpegwasm/ffmpeg.wasm), and the waveform and trim selection come from [wavesurfer.js](https://github.com/katspaugh/wavesurfer.js) with its Regions plugin.

- **Inputs:** anything ffmpeg reads, including MP3, WAV, FLAC, AAC/M4A, Ogg, Opus, AIFF, WMA, and the audio track of videos (MP4, MOV, MKV, WebM). Drop several files at once.
- **Outputs:** MP3, AAC (M4A), Opus, Ogg Vorbis, FLAC, WAV.
- **Compress:** pick a bitrate, sample rate and mono/stereo; the size estimate updates as you go.
- **Trim:** drag on the waveform or type start and end times (`1:23.5` or seconds). Each file keeps its own selection, so "Convert all" trims each one differently.
- **Shape:** fade in and out, gain, and loudness normalization to −16 LUFS.

## Run

```sh
npm install
npm run dev     # http://localhost:5173
npm run build   # static site in dist/ (includes the 31 MB ffmpeg core, served locally)
npm test        # engine tests; needs a native ffmpeg + ffprobe on PATH
```

## Engine

`src/engine` has no DOM code, so it can become a pipeline stage later:

```ts
convertAudio(ff: FfmpegLike, input: AudioInput, settings: AudioSettings): Promise<AudioOutput>
```

- `AudioInput` is `{ name, bytes, duration? }` and `AudioOutput` is `{ name, bytes, mime }`.
- `FfmpegLike` is the four methods of ffmpeg.wasm's `FFmpeg` class the engine uses. The tests pass a shim over native ffmpeg, so the exact argument lists the browser sends are checked against a real encoder.
- `buildArgs()` is the pure part: settings in, ffmpeg arguments out.

### Analysis

`src/engine/analysis` listens to decoded samples and reports a song's musical key (with its Camelot number), tempo in BPM, EBU R128 loudness (integrated LUFS, loudness range, true peak), tuning against A = 440 Hz and a rough 1–10 energy score. It has no dependencies and works on a stream, so a long mix never has to sit in memory whole:

```ts
const a = new AudioAnalyzer(sampleRate, channels);
a.push(planes);                     // Float32Array per channel, as many blocks as it takes
const result = describe(a.features(), { tempoRange: "auto" });
formatReport(result, "song.mp3");   // a few lines of plain text
// or, with the whole sound decoded already:
analyzeAudio(planes, sampleRate);
```

- Key: pitch classes from the spectrum's peaks (each peak also credits the notes it could be an overtone of), lined up with the recording's tuning, then matched against Krumhansl–Kessler key profiles.
- Tempo: a spectral-flux onset envelope, autocorrelated in 12-second windows; a beat's multiples count too, and Auto leans towards 120 BPM. `tempoRange` fixes half- or double-time answers.
- Loudness: BS.1770-4 K-weighting and gating; true peak from 4× oversampling. The tests check it against ffmpeg's `ebur128`.
- `readWav()` reads 8/16/24/32-bit and float WAVs, for sounds a browser can't decode (ffmpeg turns them into WAV first).
