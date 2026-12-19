// Pure zero-dependency EXIF/PNG/JPEG/WebP metadata inspector & lossless metadata stripper.
// Unit-testable directly in Node.

export interface ImageMetadataReport {
  format: "jpeg" | "png" | "webp" | "gif" | "unknown";
  name?: string;
  bytes: number;
  width?: number;
  height?: number;
  colorProfile?: string;
  hasExif: boolean;
  hasXmp: boolean;
  hasIptc: boolean;
  hasGps: boolean;
  gps?: { lat: number; lon: number };
  camera?: string;
  lens?: string;
  software?: string;
  takenAt?: string;
  iso?: number;
  exposure?: string;
  fNumber?: string;
  focalLength?: string;
  orientation?: number;
  textChunks?: Record<string, string>;
}

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const hasSig = (b: Uint8Array, sig: number[]) => b.length >= sig.length && sig.every((v, i) => b[i] === v);

const u16be = (b: Uint8Array, o: number) => (b[o] << 8) | b[o + 1];
const u32be = (b: Uint8Array, o: number) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const ascii = (b: Uint8Array, start: number, len: number) =>
  new TextDecoder("latin1")
    .decode(b.subarray(start, Math.min(b.length, start + len)))
    .replace(/\0+$/, "")
    .trim();

/** Parses a TIFF/EXIF block (starting at `II` or `MM`) into tag fields + optional GPS coordinates. */
function parseTiffExif(tiff: Uint8Array, report: ImageMetadataReport) {
  if (tiff.length < 8) return;
  const le = tiff[0] === 0x49 && tiff[1] === 0x49; // "II"
  const be = tiff[0] === 0x4d && tiff[1] === 0x4d; // "MM"
  if (!le && !be) return;
  const r16 = (o: number) => (o + 2 <= tiff.length ? (le ? tiff[o] | (tiff[o + 1] << 8) : (tiff[o] << 8) | tiff[o + 1]) : 0);
  const r32 = (o: number) =>
    o + 4 <= tiff.length
      ? (le
          ? tiff[o] | (tiff[o + 1] << 8) | (tiff[o + 2] << 16) | (tiff[o + 3] << 24)
          : (tiff[o] << 24) | (tiff[o + 1] << 16) | (tiff[o + 2] << 8) | tiff[o + 3]) >>> 0
      : 0;
  if (r16(2) !== 42) return;

  const TYPE_SIZE: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 };
  const readIfd = (offset: number): Map<number, { type: number; count: number; dataOffset: number }> => {
    const map = new Map<number, { type: number; count: number; dataOffset: number }>();
    if (!offset || offset + 2 > tiff.length) return map;
    const entries = Math.min(r16(offset), 256);
    for (let i = 0; i < entries; i++) {
      const base = offset + 2 + i * 12;
      if (base + 12 > tiff.length) break;
      const tag = r16(base);
      const type = r16(base + 2);
      const count = r32(base + 4);
      const byteLen = (TYPE_SIZE[type] ?? 1) * count;
      const dataOffset = byteLen <= 4 ? base + 8 : r32(base + 8);
      if (dataOffset + Math.min(byteLen, 4) <= tiff.length) map.set(tag, { type, count, dataOffset });
    }
    return map;
  };
  const readStr = (e?: { count: number; dataOffset: number }) => (e ? ascii(tiff, e.dataOffset, Math.min(e.count, 256)) : undefined);
  const readNum = (e?: { type: number; dataOffset: number }) =>
    !e ? undefined : e.type === 3 ? r16(e.dataOffset) : e.type === 4 ? r32(e.dataOffset) : undefined;
  const readRat = (e?: { dataOffset: number }, idx = 0): number | undefined => {
    if (!e) return undefined;
    const o = e.dataOffset + idx * 8;
    if (o + 8 > tiff.length) return undefined;
    const num = r32(o);
    const den = r32(o + 4);
    return den ? num / den : undefined;
  };

  const ifd0 = readIfd(r32(4));
  const make = readStr(ifd0.get(0x010f));
  const model = readStr(ifd0.get(0x0110));
  if (make || model) report.camera = [make, model && make && model.toLowerCase().startsWith(make.toLowerCase()) ? "" : model].filter(Boolean).join(" ") || model || make;
  const software = readStr(ifd0.get(0x0131));
  if (software) report.software = software;
  const orient = readNum(ifd0.get(0x0112));
  if (orient) report.orientation = orient;
  // A single orientation tag is needed for display and contains no private data.
  const orientationOnly = tiff.length === 26 && r32(4) === 8 && r16(8) === 1 && r16(12) === 3 &&
    r32(14) === 1 && r16(20) === 0 && r32(22) === 0 && orient && orient <= 8;
  if (!orientationOnly) report.hasExif = true;

  const exifPtr = readNum(ifd0.get(0x8769));
  if (exifPtr) {
    const exif = readIfd(exifPtr);
    const dt = readStr(exif.get(0x9003)) ?? readStr(ifd0.get(0x0132));
    if (dt) report.takenAt = dt;
    const lens = readStr(exif.get(0xa434));
    if (lens) report.lens = lens;
    const iso = readNum(exif.get(0x8827));
    if (iso) report.iso = iso;
    const exp = readRat(exif.get(0x829a));
    if (exp && exp > 0) report.exposure = exp < 1 ? `1/${Math.round(1 / exp)}s` : `${Number(exp.toFixed(2))}s`;
    const fn = readRat(exif.get(0x829d));
    if (fn && fn > 0) report.fNumber = `f/${Number(fn.toFixed(1))}`;
    const fl = readRat(exif.get(0x920a));
    if (fl && fl > 0) report.focalLength = `${Number(fl.toFixed(1))}mm`;
    const cs = readNum(exif.get(0xa001));
    if (cs === 1 && !report.colorProfile) report.colorProfile = "sRGB";
  }

  const gpsPtr = readNum(ifd0.get(0x8825));
  if (gpsPtr) {
    const gps = readIfd(gpsPtr);
    if (gps.size > 0) report.hasGps = true;
    const latRef = readStr(gps.get(0x0001));
    const latE = gps.get(0x0002);
    const lonRef = readStr(gps.get(0x0003));
    const lonE = gps.get(0x0004);
    if (latE && lonE && latE.count >= 3 && lonE.count >= 3) {
      const latD = readRat(latE, 0);
      const latM = readRat(latE, 1);
      const latS = readRat(latE, 2);
      const lonD = readRat(lonE, 0);
      const lonM = readRat(lonE, 1);
      const lonS = readRat(lonE, 2);
      if (latD !== undefined && latM !== undefined && latS !== undefined && lonD !== undefined && lonM !== undefined && lonS !== undefined) {
        const lat = (latD + latM / 60 + latS / 3600) * (latRef === "S" ? -1 : 1);
        const lon = (lonD + lonM / 60 + lonS / 3600) * (lonRef === "W" ? -1 : 1);
        report.gps = { lat: Number(lat.toFixed(6)), lon: Number(lon.toFixed(6)) };
      }
    }
  }
}

/** Inspects raw JPEG/PNG/WebP/GIF bytes for dimensions, EXIF, GPS, XMP, IPTC, ICC, and PNG text chunks. */
export function inspectImageBytes(bytes: Uint8Array, name?: string): ImageMetadataReport {
  const report: ImageMetadataReport = {
    format: "unknown",
    name,
    bytes: bytes.byteLength,
    hasExif: false,
    hasXmp: false,
    hasIptc: false,
    hasGps: false,
  };

  // JPEG
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    report.format = "jpeg";
    let pos = 2;
    while (pos + 4 <= bytes.length) {
      if (bytes[pos] !== 0xff) break;
      while (pos < bytes.length && bytes[pos] === 0xff) pos++;
      if (pos >= bytes.length) break;
      const marker = bytes[pos++];
      if (marker === 0xd9 || marker === 0xda) break; // EOI / SOS
      if (marker >= 0xd0 && marker <= 0xd8) continue; // standalone
      if (pos + 2 > bytes.length) break;
      const len = u16be(bytes, pos);
      if (len < 2 || pos + len > bytes.length) break;
      const seg = bytes.subarray(pos + 2, pos + len);
      // SOF0..SOF3 (baseline / progressive / etc.)
      if ((marker >= 0xc0 && marker <= 0xc3) && seg.length >= 5) {
        report.height = u16be(seg, 1);
        report.width = u16be(seg, 3);
      } else if (marker === 0xe1) {
        // APP1: Exif or XMP
        if (seg.length >= 6 && ascii(seg, 0, 6) === "Exif") {
          parseTiffExif(seg.subarray(6), report);
        } else if (seg.length >= 28 && ascii(seg, 0, 29).startsWith("http://ns.adobe.com/xap/")) {
          report.hasXmp = true;
        }
      } else if (marker === 0xe2 && seg.length >= 12 && ascii(seg, 0, 11) === "ICC_PROFILE") {
        report.colorProfile = "Embedded ICC Profile";
      } else if (marker === 0xed) {
        report.hasIptc = true;
      }
      pos += len;
    }
    return report;
  }

  // PNG
  if (hasSig(bytes, PNG_SIG)) {
    report.format = "png";
    let pos = 8;
    const texts: Record<string, string> = {};
    while (pos + 12 <= bytes.length) {
      const len = u32be(bytes, pos);
      const type = ascii(bytes, pos + 4, 4);
      const dataStart = pos + 8;
      if (dataStart + len + 4 > bytes.length) break;
      const chunk = bytes.subarray(dataStart, dataStart + len);
      if (type === "IHDR" && len >= 8) {
        report.width = u32be(chunk, 0);
        report.height = u32be(chunk, 4);
      } else if (type === "eXIf") {
        parseTiffExif(chunk, report);
      } else if (type === "sRGB") {
        report.colorProfile = "sRGB";
      } else if (type === "iCCP") {
        const nul = chunk.indexOf(0);
        report.colorProfile = nul > 0 ? `ICC (${ascii(chunk, 0, nul)})` : "Embedded ICC Profile";
      } else if (type === "tEXt" || type === "iTXt") {
        const nul = chunk.indexOf(0);
        if (nul > 0) {
          const key = ascii(chunk, 0, nul);
          const val = type === "tEXt" ? ascii(chunk, nul + 1, Math.min(len - nul - 1, 200)) : ascii(chunk, nul + 5, Math.min(Math.max(0, len - nul - 5), 200));
          if (key) texts[key] = val;
          if (/xmp/i.test(key)) report.hasXmp = true;
        }
      }
      if (type === "IEND") break;
      pos = dataStart + len + 4;
    }
    if (Object.keys(texts).length) report.textChunks = texts;
    return report;
  }

  // WebP
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP") {
    report.format = "webp";
    let pos = 12;
    while (pos + 8 <= bytes.length) {
      const fourcc = ascii(bytes, pos, 4);
      const sz = (bytes[pos + 4] | (bytes[pos + 5] << 8) | (bytes[pos + 6] << 16) | (bytes[pos + 7] << 24)) >>> 0;
      if (fourcc === "EXIF") report.hasExif = true;
      if (fourcc === "XMP ") report.hasXmp = true;
      if (fourcc === "ICCP") report.colorProfile = "Embedded ICC Profile";
      pos += 8 + sz + (sz & 1);
    }
    return report;
  }

  // GIF
  if (bytes.length >= 10 && (ascii(bytes, 0, 6) === "GIF89a" || ascii(bytes, 0, 6) === "GIF87a")) {
    report.format = "gif";
    report.width = bytes[6] | (bytes[7] << 8);
    report.height = bytes[8] | (bytes[9] << 8);
    return report;
  }

  return report;
}

const PNG_KEEP_CHUNKS = new Set([
  "IHDR",
  "PLTE",
  "tRNS",
  "IDAT",
  "IEND",
  "sRGB",
  "gAMA",
  "cHRM",
  "iCCP",
  "pHYs",
  "bKGD",
  "acTL",
  "fcTL",
  "fdAT",
]);

/** Rebuild APP1 from scratch so no original offsets, thumbnails or padding survive. */
function orientationBlock(value: number): Uint8Array {
  return new Uint8Array([
    0xff, 0xe1, 0, 34, 0x45, 0x78, 0x69, 0x66, 0, 0,
    0x49, 0x49, 42, 0, 8, 0, 0, 0, // Little-endian TIFF, directory at byte 8
    1, 0, 0x12, 1, 3, 0, 1, 0, 0, 0, // One entry, Orientation, one SHORT
    value, 0, 0, 0, 0, 0, 0, 0,
  ]);
}

/**
 * Strips EXIF, GPS, IPTC, XMP, comments, and text chunks losslessly from JPEG and PNG bytes
 * (zero recompression!). Returns `{ bytes, stripped, lossless }`.
 */
export function stripImageMetadata(bytes: Uint8Array): { bytes: Uint8Array; stripped: number; lossless: boolean } {
  // JPEG lossless segment filter
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    const out: Uint8Array[] = [bytes.subarray(0, 2)];
    let { orientation } = inspectImageBytes(bytes);
    let pos = 2;
    let stripped = 0;
    while (pos + 2 <= bytes.length) {
      if (bytes[pos] !== 0xff) {
        out.push(bytes.subarray(pos));
        break;
      }
      const markerStart = pos;
      while (pos < bytes.length && bytes[pos] === 0xff) pos++;
      if (pos >= bytes.length) break;
      const marker = bytes[pos++];
      // SOS (0xDA) starts compressed entropy scan data through EOI: copy verbatim!
      if (marker === 0xda) {
        out.push(bytes.subarray(markerStart));
        break;
      }
      if (marker === 0xd9) {
        out.push(bytes.subarray(markerStart, pos));
        break;
      }
      if (marker >= 0xd0 && marker <= 0xd8) {
        out.push(bytes.subarray(markerStart, pos));
        continue;
      }
      if (pos + 2 > bytes.length) break;
      const len = u16be(bytes, pos);
      const segEnd = pos + len;
      if (len < 2 || segEnd > bytes.length) {
        out.push(bytes.subarray(markerStart));
        break;
      }
      // Strip APP1 (EXIF/XMP), APP3..APP15 (IPTC, Adobe, etc.), and COM (0xFE). Keep APP0 (JFIF) and APP2 (ICC).
      const isMetadata = marker === 0xe1 || (marker >= 0xe3 && marker <= 0xef) || marker === 0xfe;
      if (marker === 0xe1 && orientation && orientation >= 2 && orientation <= 8) {
        out.push(orientationBlock(orientation));
        orientation = undefined;
      }
      if (isMetadata) stripped++;
      else out.push(bytes.subarray(markerStart, segEnd));
      pos = segEnd;
    }
    const total = out.reduce((n, part) => n + part.byteLength, 0);
    const merged = new Uint8Array(total);
    let off = 0;
    for (const part of out) {
      merged.set(part, off);
      off += part.byteLength;
    }
    return { bytes: merged, stripped, lossless: true };
  }

  // PNG lossless chunk filter
  if (hasSig(bytes, PNG_SIG)) {
    const out: Uint8Array[] = [bytes.subarray(0, 8)];
    let pos = 8;
    let stripped = 0;
    while (pos + 12 <= bytes.length) {
      const len = u32be(bytes, pos);
      const type = ascii(bytes, pos + 4, 4);
      const end = pos + 12 + len;
      if (end > bytes.length) break;
      if (PNG_KEEP_CHUNKS.has(type)) out.push(bytes.subarray(pos, end));
      else stripped++;
      pos = end;
      if (type === "IEND") break;
    }
    const total = out.reduce((n, part) => n + part.byteLength, 0);
    const merged = new Uint8Array(total);
    let off = 0;
    for (const part of out) {
      merged.set(part, off);
      off += part.byteLength;
    }
    return { bytes: merged, stripped, lossless: true };
  }

  return { bytes, stripped: 0, lossless: false };
}

/** Formats an ImageMetadataReport as readable plain text or JSON. */
export function formatMetadataReport(r: ImageMetadataReport, format: "text" | "json" = "text"): string {
  if (format === "json") return JSON.stringify(r, null, 2);
  const lines: string[] = [];
  if (r.name) lines.push(`File: ${r.name}`);
  lines.push(`Format: ${r.format.toUpperCase()} · Size: ${(r.bytes / 1024).toFixed(1)} KB`);
  if (r.width && r.height) lines.push(`Dimensions: ${r.width} × ${r.height}`);
  if (r.colorProfile) lines.push(`Color profile: ${r.colorProfile}`);
  if (r.camera) lines.push(`Camera: ${r.camera}`);
  if (r.lens) lines.push(`Lens: ${r.lens}`);
  const shot = [r.focalLength, r.fNumber, r.exposure, r.iso ? `ISO ${r.iso}` : ""].filter(Boolean).join(" · ");
  if (shot) lines.push(`Exposure: ${shot}`);
  if (r.takenAt) lines.push(`Taken: ${r.takenAt}`);
  if (r.software) lines.push(`Software: ${r.software}`);
  if (r.hasGps) {
    lines.push(
      r.gps
        ? `⚠ GPS location found: ${r.gps.lat}, ${r.gps.lon}`
        : "⚠ GPS metadata tags present",
    );
  }
  const tags = [r.hasExif && "EXIF", r.hasXmp && "XMP", r.hasIptc && "IPTC", r.textChunks && `${Object.keys(r.textChunks).length} text tag(s)`].filter(Boolean);
  lines.push(tags.length ? `Metadata blocks: ${tags.join(", ")}` : "Metadata blocks: None detected (clean)");
  if (r.textChunks) {
    for (const [k, v] of Object.entries(r.textChunks).slice(0, 8)) lines.push(`  ${k}: ${v}`);
  }
  return lines.join("\n");
}
