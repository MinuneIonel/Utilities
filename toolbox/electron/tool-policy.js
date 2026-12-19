// Argument and URL validation for native command-line tools (ffmpeg, yt-dlp, sips).
// No Electron here, so the tests can run it in plain Node.

/** A single file name in the job's temp folder: no path separators, traversal, or control chars. */
export function isBareFile(s) {
  return (
    typeof s === "string" &&
    s.length > 0 &&
    s.length <= 200 &&
    s !== "." &&
    s !== ".." &&
    !s.includes("/") &&
    !s.includes("\\") &&
    !/[\x00-\x1f\x7f]/.test(s)
  );
}

const PRIVATE_IPV4 = (host) => {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  const [a, b, c, d] = m.slice(1).map(Number);
  if ([a, b, c, d].some((n) => n > 255)) return true;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
};

/** True when `raw` is a public http(s) URL (not localhost, loopback, link-local, metadata, or RFC1918). */
export function isPublicHttpUrl(raw) {
  if (typeof raw !== "string" || !raw.trim() || /[\x00-\x1f\x7f]/.test(raw)) return false;
  let u;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return false;
  const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host) return false;
  if (host === "localhost" || host.endsWith(".localhost") || host === "metadata.google.internal" || host === "metadata") return false;
  if (PRIVATE_IPV4(host)) return false;
  // IPv6 loopback, unspecified, ULA (fc00::/7), link-local (fe80::/10), or IPv4-mapped private addresses.
  if (host.includes(":")) {
    if (host === "::" || host === "::1" || host.startsWith("fc") || host.startsWith("fd") || /^fe[89ab]/i.test(host)) return false;
    const mapped = /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/i.exec(host);
    if (mapped && PRIVATE_IPV4(mapped[1])) return false;
    const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(host);
    if (mappedHex) {
      const hi = parseInt(mappedHex[1], 16);
      const lo = parseInt(mappedHex[2], 16);
      if (PRIVATE_IPV4(`${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`)) return false;
    }
  }
  return true;
}

const YTDLP_BOOL_FLAGS = new Set([
  "--yes-playlist",
  "--no-playlist",
  "--flat-playlist",
  "--skip-download",
  "--ignore-errors",
  "--newline",
  "--no-mtime",
  "-x",
]);

const YTDLP_BROWSERS = new Set(["chrome", "firefox", "safari", "edge", "brave"]);
const YTDLP_CONTAINERS = new Set(["mp4", "mkv", "webm"]);

const FFMPEG_BOOL_FLAGS = new Set(["-hide_banner", "-y", "-vn", "-an", "-shortest"]);

const FFMPEG_VALUE_FLAGS = new Set([
  "-hwaccel",
  "-ss",
  "-t",
  "-f",
  "-pix_fmt",
  "-s",
  "-framerate",
  "-i",
  "-map",
  "-map_metadata",
  "-af",
  "-vf",
  "-filter_complex",
  "-c",
  "-c:v",
  "-c:a",
  "-compression_level",
  "-profile:v",
  "-vendor",
  "-q:v",
  "-q:a",
  "-tag:v",
  "-preset",
  "-rc",
  "-cq",
  "-b:v",
  "-b:a",
  "-maxrate",
  "-bufsize",
  "-global_quality",
  "-quality",
  "-qp_i",
  "-qp_p",
  "-crf",
  "-r",
  "-ar",
  "-ac",
  "-movflags",
  "-deadline",
  "-cpu-used",
  "-auto-alt-ref",
  "-loop",
  "-stream_loop",
  "-vframes",
  "-frames:v",
]);

const FFMPEG_BLOCKED_FORMATS = new Set(["lavfi", "concat", "tee", "hls", "dash", "segment", "image2"]);
const FFMPEG_BLOCKED_FILTERS = /\b(a?movie|a?sendcmd|subtitles|ass|lut3d|haldclut)\b|stats_file|filename\s*=/i;

/**
 * Validates command-line arguments sent over IPC before spawning `ffmpeg`, `yt-dlp`, or `sips`.
 * Throws an Error when any flag, file name, or URL is outside Toolbox's narrow allow-list.
 */
export function validateToolArgs(tool, args) {
  if (!Array.isArray(args) || !args.every((a) => typeof a === "string" && !a.includes("\x00"))) {
    throw new Error(`Invalid arguments for ${tool}`);
  }

  if (tool === "sips") {
    const ok =
      args.length === 9 &&
      args[0] === "-s" &&
      args[1] === "format" &&
      args[2] === "jpeg" &&
      args[3] === "-s" &&
      args[4] === "formatOptions" &&
      /^\d{1,3}$/.test(args[5]) &&
      isBareFile(args[6]) &&
      args[7] === "--out" &&
      isBareFile(args[8]);
    if (!ok) throw new Error("Disallowed sips arguments");
    return;
  }

  if (tool === "yt-dlp") {
    if (args.length < 2 || args[args.length - 2] !== "--" || !isPublicHttpUrl(args[args.length - 1])) {
      throw new Error("yt-dlp requires a public http:// or https:// URL");
    }
    const opts = args.slice(0, -2);
    for (let i = 0; i < opts.length; i++) {
      const a = opts[i];
      if (YTDLP_BOOL_FLAGS.has(a)) continue;
      if (a === "--print-to-file") {
        const tmpl = opts[i + 1];
        const file = opts[i + 2];
        if (typeof tmpl !== "string" || !tmpl || !isBareFile(file)) throw new Error("Disallowed yt-dlp --print-to-file arguments");
        i += 2;
        continue;
      }
      const val = opts[i + 1];
      if (val === undefined) throw new Error(`Missing value for yt-dlp option ${a}`);
      if (a === "--cookies-from-browser") {
        if (!YTDLP_BROWSERS.has(val)) throw new Error(`Unsupported browser ${val}`);
      } else if (a === "-f") {
        if (!val || val.startsWith("-")) throw new Error("Disallowed yt-dlp format selector");
      } else if (a === "--audio-format") {
        if (!/^[a-z0-9]+$/i.test(val)) throw new Error("Disallowed yt-dlp audio format");
      } else if (a === "--audio-quality") {
        if (!/^\d+$/.test(val)) throw new Error("Disallowed yt-dlp audio quality");
      } else if (a === "--merge-output-format") {
        if (!YTDLP_CONTAINERS.has(val)) throw new Error("Disallowed yt-dlp merge format");
      } else if (a === "--sleep-requests") {
        if (!/^\d+(?:\.\d+)?$/.test(val)) throw new Error("Disallowed yt-dlp sleep value");
      } else if (a === "-o") {
        if (!val || val.includes("/") || val.includes("\\") || val.includes("..") || /[\x00-\x1f\x7f]/.test(val)) {
          throw new Error("Disallowed yt-dlp output template");
        }
      } else {
        throw new Error(`Disallowed yt-dlp option ${a}`);
      }
      i += 1;
    }
    return;
  }

  if (tool === "ffmpeg") {
    if (args.length < 3) throw new Error("Invalid ffmpeg arguments");
    const out = args[args.length - 1];
    if (out !== "-" && !isBareFile(out)) throw new Error("ffmpeg output must stay inside the job folder");
    const opts = args.slice(0, -1);
    for (let i = 0; i < opts.length; i++) {
      const a = opts[i];
      if (FFMPEG_BOOL_FLAGS.has(a)) continue;
      if (!FFMPEG_VALUE_FLAGS.has(a)) throw new Error(`Disallowed ffmpeg option ${a}`);
      const val = opts[i + 1];
      if (val === undefined) throw new Error(`Missing value for ffmpeg option ${a}`);
      if (a === "-i") {
        if (val !== "pipe:0" && !isBareFile(val)) throw new Error("ffmpeg input must stay inside the job folder");
      } else if (a === "-f") {
        if (FFMPEG_BLOCKED_FORMATS.has(val.toLowerCase())) throw new Error(`Disallowed ffmpeg format ${val}`);
      } else if (a === "-af" || a === "-vf" || a === "-filter_complex") {
        if (FFMPEG_BLOCKED_FILTERS.test(val)) throw new Error("Disallowed ffmpeg filter");
      } else if (a === "-stream_loop") {
        if (!/^-?\d{1,4}$/.test(val)) throw new Error("Disallowed ffmpeg -stream_loop value");
      } else if (a === "-compression_level") {
        if (!/^(?:[0-9]|1[0-2])$/.test(val)) throw new Error("Disallowed ffmpeg -compression_level value");
      }
      i += 1;
    }
    return;
  }

  throw new Error(`Unknown tool ${tool}`);
}
