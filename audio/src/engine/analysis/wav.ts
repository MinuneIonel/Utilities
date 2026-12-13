// Reads a WAV file's samples (16/24/32-bit PCM or 32/64-bit float) as one Float32Array per
// channel, for sounds a browser can't decode itself: ffmpeg turns them into WAV first.

export interface DecodedAudio {
  sampleRate: number;
  planes: Float32Array[];
}

export function readWav(bytes: Uint8Array): DecodedAudio {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (o: number) => String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);
  if (bytes.length < 12 || tag(0) !== "RIFF" || tag(8) !== "WAVE") throw new Error("Not a WAV file");
  let format = 0;
  let channels = 0;
  let rate = 0;
  let bits = 0;
  let o = 12;
  while (o + 8 <= bytes.length) {
    const id = tag(o);
    let size = v.getUint32(o + 4, true);
    const body = o + 8;
    if (id === "fmt ") {
      if (size < 16 || body + 16 > bytes.length) throw new Error("WAV format chunk is truncated");
      format = v.getUint16(body, true);
      channels = v.getUint16(body + 2, true);
      rate = v.getUint32(body + 4, true);
      bits = v.getUint16(body + 14, true);
      // WAVE_FORMAT_EXTENSIBLE: the real format is the first two bytes of the sub-format GUID.
      if (format === 0xfffe && size >= 26 && body + 26 <= bytes.length) format = v.getUint16(body + 24, true);
    } else if (id === "data") {
      if (!channels || !rate) throw new Error("WAV file has no format chunk before its samples");
      if (channels > 32) throw new Error(`Unsupported WAV channel count (${channels})`);
      const read =
        format === 3 && bits === 32 ? (p: number) => v.getFloat32(p, true)
        : format === 3 && bits === 64 ? (p: number) => v.getFloat64(p, true)
        : format === 1 && bits === 16 ? (p: number) => v.getInt16(p, true) / 32768
        : format === 1 && bits === 24 ? (p: number) => ((v.getUint8(p) | (v.getUint8(p + 1) << 8) | (v.getInt8(p + 2) << 16)) / 8388608)
        : format === 1 && bits === 32 ? (p: number) => v.getInt32(p, true) / 2147483648
        : format === 1 && bits === 8 ? (p: number) => (v.getUint8(p) - 128) / 128
        : undefined;
      if (!read) throw new Error(`WAV sample format ${format}/${bits}-bit isn't supported`);
      // ffmpeg writes 0 or 0xFFFFFFFF as the size when it streams; take the rest of the file.
      if (size === 0 || size === 0xffffffff || body + size > bytes.length) size = bytes.length - body;
      const width = bits / 8;
      const frames = Math.floor(size / (width * channels));
      const planes = Array.from({ length: channels }, () => new Float32Array(frames));
      for (let i = 0, p = body; i < frames; i++) for (let c = 0; c < channels; c++, p += width) planes[c][i] = read(p);
      return { sampleRate: rate, planes };
    }
    const next = body + size + (size & 1);
    if (next <= o) break;
    o = next;
  }
  throw new Error("WAV file has no samples");
}
